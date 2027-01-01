//! Bloodfront desktop shell.
//!
//! The window runs the same front end as `hosts/web`; the battle runs in a child process,
//! `<scenario binary> serve-native`, which steps it on every CPU core. `sim_rpc` passes opaque
//! binary messages between the two. The message layout is defined by
//! `tools/cli/native_server.blood` and `hosts/web/src/sim_client.ts`; here they are only framed
//! as `[u32 LE length][bytes]`.

use std::fs::OpenOptions;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_updater::UpdaterExt;

const OP_QUIT: u8 = 5;
/// Largest response accepted. Anything longer means the stream is out of step.
const MAX_RESPONSE_BYTES: usize = 1 << 30;
/// How long closing the app waits, first for a running request and then for the child to quit.
const QUIT_GRACE: Duration = Duration::from_millis(500);
/// How long installing an update waits for a running request. Longer than on exit, because Windows
/// cannot replace the simulation's program file while it runs.
const UPDATE_GRACE: Duration = Duration::from_secs(10);
const MAX_NAME_ATTEMPTS: u32 = 1000;

/// Writes one length-prefixed message and flushes it.
fn write_frame(out: &mut impl Write, payload: &[u8]) -> io::Result<()> {
    let len = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "request is too large"))?;
    out.write_all(&len.to_le_bytes())?;
    out.write_all(payload)?;
    out.flush()
}

/// Reads one length-prefixed message.
fn read_frame(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut len = [0u8; 4];
    input.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as usize;
    if len > MAX_RESPONSE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("implausible response length {len}"),
        ));
    }
    let mut bytes = vec![0u8; len];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// A running `serve-native` process. Dropping it kills the process.
struct NativeSimChild {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl NativeSimChild {
    fn spawn(bin: &Path) -> Result<Self, String> {
        let mut command = Command::new(bin);
        command
            .arg("serve-native")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .spawn()
            .map_err(|err| format!("could not start {}: {err}", bin.display()))?;
        let stdin = child.stdin.take().ok_or("the simulation has no stdin")?;
        let stdout = child.stdout.take().ok_or("the simulation has no stdout")?;
        Ok(Self {
            child,
            stdin: BufWriter::new(stdin),
            stdout: BufReader::new(stdout),
        })
    }

    fn has_exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    fn call(&mut self, request: &[u8]) -> io::Result<Vec<u8>> {
        write_frame(&mut self.stdin, request)?;
        read_frame(&mut self.stdout)
    }

    /// Asks the process to quit and gives it a moment to do so; `drop` handles the rest.
    fn quit(mut self) {
        if write_frame(&mut self.stdin, &[OP_QUIT]).is_err() {
            return;
        }
        let deadline = Instant::now() + QUIT_GRACE;
        while !self.has_exited() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for NativeSimChild {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The simulation process, started by the first `sim_rpc`. The lock is held for a whole round
/// trip, so that a request always reads its own response.
#[derive(Clone, Default)]
struct NativeSimState {
    child: Arc<Mutex<Option<NativeSimChild>>>,
    /// Set while an update installs: requests wait, so that none restarts the process.
    updating: Arc<AtomicBool>,
}

impl NativeSimState {
    fn lock(&self) -> MutexGuard<'_, Option<NativeSimChild>> {
        self.child.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `resource_dir` is where the installer put the simulation; see `find_sim_bin`.
    fn call(&self, request: &[u8], resource_dir: Option<&Path>) -> Result<Vec<u8>, String> {
        let mut slot = loop {
            let slot = self.lock();
            if !self.updating.load(Ordering::SeqCst) {
                break slot;
            }
            drop(slot);
            std::thread::sleep(Duration::from_millis(50));
        };
        if slot.as_mut().is_some_and(NativeSimChild::has_exited) {
            *slot = None;
        }
        let sim = match slot.as_mut() {
            Some(sim) => sim,
            None => {
                let bin = find_sim_bin(resource_dir).ok_or(
                    "native simulation binary not found; run scripts/run-desktop.sh or set BLOODFRONT_SIM_BIN",
                )?;
                slot.insert(NativeSimChild::spawn(&bin)?)
            }
        };
        sim.call(request).map_err(|err| {
            // The stream may be mid-message, so this process cannot be used again.
            *slot = None;
            format!("the native simulation stopped responding: {err}")
        })
    }

    /// Stops the process, waiting up to `grace` for a running request. Returns whether it stopped.
    fn shut_down(&self, grace: Duration) -> bool {
        let deadline = Instant::now() + grace;
        loop {
            let mut slot = match self.child.try_lock() {
                Ok(slot) => slot,
                Err(TryLockError::Poisoned(err)) => err.into_inner(),
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                // Still simulating: it exits by itself when our end of its stdin closes.
                Err(TryLockError::WouldBlock) => return false,
            };
            if let Some(sim) = slot.take() {
                sim.quit();
            }
            return true;
        }
    }
}

/// `BLOODFRONT_SIM_BIN`, else the copy next to this program, else the one in the installed app's
/// resources (`Contents/Resources` on macOS, the program's own folder on Windows), else the
/// workspace build.
fn find_sim_bin(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(bin) = std::env::var_os("BLOODFRONT_SIM_BIN").map(PathBuf::from) {
        if bin.is_file() {
            return Some(bin);
        }
    }
    let name = format!("skirmish_demo{}", std::env::consts::EXE_SUFFIX);
    let bundled = [
        std::env::current_exe().ok().map(|exe| exe.with_file_name(&name)),
        resource_dir.map(|dir| dir.join(&name)),
    ];
    if let Some(bin) = bundled.into_iter().flatten().find(|bin| bin.is_file()) {
        return Some(bin);
    }
    let built = Path::new("target/bloodfront").join(name);
    let starts = [
        std::env::current_dir().ok(),
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR"))),
    ];
    starts
        .iter()
        .flatten()
        .flat_map(|start| start.ancestors())
        .map(|dir| dir.join(&built))
        .find(|bin| bin.is_file())
}

/// One raw request to the simulation, answered with its raw response (an `ArrayBuffer` in JS).
#[tauri::command]
async fn sim_rpc(
    app: AppHandle,
    request: Request<'_>,
    state: State<'_, NativeSimState>,
) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("sim_rpc takes a binary payload".into());
    };
    let bytes = bytes.clone();
    let sim = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sim.call(&bytes, app.path().resource_dir().ok().as_deref()))
        .await
        .map_err(|err| err.to_string())?
        .map(Response::new)
}

#[derive(Serialize)]
struct DesktopInfo {
    threads: usize,
    os: String,
    arch: String,
    sim_bin: Option<String>,
}

#[tauri::command]
fn desktop_info(app: AppHandle) -> DesktopInfo {
    DesktopInfo {
        threads: std::thread::available_parallelism().map_or(1, |n| n.get()),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        sim_bin: find_sim_bin(app.path().resource_dir().ok().as_deref()).map(|bin| bin.display().to_string()),
    }
}

/// The last path component of `name`, keeping only characters safe on every platform.
fn sanitize_filename(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || "._- ".contains(c) { c } else { '_' })
        .collect();
    let clean = clean.trim_matches(['.', ' ']);
    (!clean.is_empty()).then(|| clean.to_owned())
}

/// Writes `bytes` to a new file in `dir`, numbering the name rather than overwriting a file.
fn write_new_file(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    for n in 0..MAX_NAME_ATTEMPTS {
        let path = match n {
            0 => dir.join(name),
            n => dir.join(format!("{stem} ({n}){ext}")),
        };
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(bytes)?;
                return Ok(path);
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "too many files with this name"))
}

/// Saves the raw payload to Downloads, or else Documents/Bloodfront, and returns its path.
///
/// Tauri cannot pass named arguments next to a raw payload, so the name is the `x-filename` header.
#[tauri::command]
async fn save_desktop_file(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("save_desktop_file takes a binary payload".into());
    };
    let name = request
        .headers()
        .get("x-filename")
        .and_then(|value| value.to_str().ok())
        .and_then(sanitize_filename)
        .ok_or("save_desktop_file needs a usable x-filename header")?;
    let paths = app.path();
    let dirs = [
        paths.download_dir().ok(),
        paths.document_dir().ok().map(|dir| dir.join("Bloodfront")),
    ];
    let mut failure = "no Downloads or Documents folder".to_string();
    for dir in dirs.iter().flatten() {
        match write_new_file(dir, &name, bytes) {
            Ok(path) => return Ok(path.display().to_string()),
            Err(err) => failure = format!("{}: {err}", dir.display()),
        }
    }
    Err(format!("could not save {name}: {failure}"))
}

/// The answer to `check_app_update`, read by `hosts/web/src/updater.ts`.
#[derive(Serialize)]
struct UpdateCheckResult {
    /// `unconfigured`, `up_to_date` or `available`.
    status: &'static str,
    current_version: String,
    latest_version: Option<String>,
    notes: Option<String>,
}

/// Whether this build carries the public key that updates are verified with. Only release builds
/// made with a signing key do; see `.github/workflows/release.yml`.
fn has_updater_pubkey(config: &tauri::Config) -> bool {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(|pubkey| pubkey.as_str())
        .is_some_and(|pubkey| !pubkey.trim().is_empty())
}

#[tauri::command]
async fn check_app_update(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    if !has_updater_pubkey(app.config()) {
        return Ok(UpdateCheckResult {
            status: "unconfigured",
            current_version,
            latest_version: None,
            notes: None,
        });
    }
    let updater = app.updater().map_err(|err| err.to_string())?;
    let update = updater.check().await.map_err(|err| err.to_string())?;
    Ok(UpdateCheckResult {
        status: if update.is_some() { "available" } else { "up_to_date" },
        current_version,
        latest_version: update.as_ref().map(|update| update.version.clone()),
        notes: update.and_then(|update| update.body),
    })
}

/// Downloads and verifies the newest release, then stops the simulation, installs and restarts.
/// The battle keeps running until the download is complete, and survives a failed one.
#[tauri::command]
async fn install_app_update(app: AppHandle) -> Result<(), String> {
    if !has_updater_pubkey(app.config()) {
        return Err("this build cannot update itself".into());
    }
    let updater = app.updater().map_err(|err| err.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|err| err.to_string())?
        .ok_or("there is no update to install")?;
    let package = update.download(|_, _| {}, || {}).await.map_err(|err| err.to_string())?;

    let sim = app.state::<NativeSimState>().inner().clone();
    let installed = tauri::async_runtime::spawn_blocking(move || {
        sim.updating.store(true, Ordering::SeqCst);
        let result = if sim.shut_down(UPDATE_GRACE) {
            // On Windows this starts the installer, which reopens the app, and exits.
            update
                .install(package)
                .map_err(|err| format!("{err}. Restart Bloodfront to keep playing"))
        } else {
            Err("the simulation is busy; try again".to_string())
        };
        if result.is_err() {
            sim.updating.store(false, Ordering::SeqCst);
        }
        result
    });
    installed.await.map_err(|err| err.to_string())??;
    app.restart()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(NativeSimState::default())
        .invoke_handler(tauri::generate_handler![
            sim_rpc,
            desktop_info,
            save_desktop_file,
            check_app_update,
            install_app_update
        ])
        .build(tauri::generate_context!())
        .expect("could not start the Bloodfront window")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<NativeSimState>().shut_down(QUIT_GRACE);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let mut wire = Vec::new();
        write_frame(&mut wire, &[2, 0, 255]).unwrap();
        assert_eq!(wire, [3, 0, 0, 0, 2, 0, 255]);
        assert_eq!(read_frame(&mut wire.as_slice()).unwrap(), [2, 0, 255]);
        assert!(read_frame(&mut &wire[..5]).is_err());
        assert!(read_frame(&mut &[255u8; 8][..]).is_err());
    }

    #[test]
    fn finds_the_simulation_in_the_installed_resources() {
        let dir = std::env::temp_dir().join(format!("bloodfront-resources-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin = dir.join(format!("skirmish_demo{}", std::env::consts::EXE_SUFFIX));
        assert_ne!(find_sim_bin(Some(&dir)).as_ref(), Some(&bin));
        std::fs::write(&bin, b"").unwrap();
        assert_eq!(find_sim_bin(Some(&dir)), Some(bin));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn updates_need_a_public_key() {
        let mut config: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(!has_updater_pubkey(&config), "never commit a key: CI supplies it");
        config.plugins.0.get_mut("updater").unwrap()["pubkey"] = "key".into();
        assert!(has_updater_pubkey(&config));
        config.plugins.0.remove("updater");
        assert!(!has_updater_pubkey(&config));
    }

    #[test]
    fn requests_wait_while_an_update_installs() {
        let sim = NativeSimState::default();
        assert!(sim.shut_down(Duration::ZERO), "nothing was running");
        let busy = sim.lock();
        assert!(!sim.shut_down(Duration::ZERO), "a request was running");
        drop(busy);

        sim.updating.store(true, Ordering::SeqCst);
        let caller = sim.clone();
        let request = std::thread::spawn(move || {
            // Any answer will do; what matters is when it comes.
            let _ = caller.call(&[OP_QUIT], None);
        });
        std::thread::sleep(Duration::from_millis(120));
        assert!(!request.is_finished());
        assert!(sim.lock().is_none(), "the process must not restart");
        sim.updating.store(false, Ordering::SeqCst);
        request.join().unwrap();
        sim.shut_down(QUIT_GRACE);
    }

    #[test]
    fn filenames_cannot_leave_the_folder() {
        assert_eq!(sanitize_filename("../../etc/a b.glb").as_deref(), Some("a b.glb"));
        assert_eq!(sanitize_filename("c:\\x\\t:1.json").as_deref(), Some("t_1.json"));
        assert_eq!(sanitize_filename(".."), None);
        assert_eq!(sanitize_filename("dir/"), None);
    }

    #[test]
    fn saving_twice_keeps_both_files() {
        let dir = std::env::temp_dir().join(format!("bloodfront-save-{}", std::process::id()));
        let first = write_new_file(&dir, "a.bfsnap", b"1").unwrap();
        let second = write_new_file(&dir, "a.bfsnap", b"2").unwrap();
        assert_eq!(std::fs::read(first).unwrap(), b"1");
        assert_eq!(second.file_name().unwrap(), "a (1).bfsnap");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
