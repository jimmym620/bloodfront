import { type NativeInvoke, tauriInvoke } from './sim_client';

/** Long enough for the battle to load first. */
const CHECK_DELAY_MS = 4000;

/** The answer of `check_app_update` in `hosts/desktop/src-tauri/src/lib.rs`. */
interface UpdateCheckResult {
  status: 'unconfigured' | 'up_to_date' | 'available';
  current_version: string;
  latest_version: string | null;
  notes: string | null;
}

export interface UpdateBanner {
  setDownloading(downloading: boolean): void;
  remove(): void;
}

export interface UpdaterOptions {
  onToast: (message: string, durationMs?: number) => void;
  /** Defaults to the Tauri shell this page runs in; `null` (a browser) disables the updater. */
  invoke?: NativeInvoke | null;
  delayMs?: number;
  showBanner?: (version: string, notes: string | null, onInstall: () => void) => UpdateBanner;
}

function showUpdateBanner(version: string, notes: string | null, onInstall: () => void): UpdateBanner {
  const banner = document.createElement('div');
  banner.className = 'update-banner';
  banner.setAttribute('role', 'status');
  const label = document.createElement('span');
  label.textContent = `Update v${version} available`;
  if (notes) label.title = notes;
  const button = (text: string, className: string, onClick: () => void): HTMLButtonElement => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.textContent = text;
    el.addEventListener('click', onClick);
    return el;
  };
  const installText = 'Install and restart';
  const install = button(installText, 'ctrl-btn ctrl-btn-primary', onInstall);
  const dismiss = button('Dismiss', 'ctrl-btn', () => banner.remove());
  banner.append(label, install, dismiss);
  document.querySelector('.top-banners')?.prepend(banner);
  return {
    setDownloading: (downloading) => {
      install.disabled = downloading;
      dismiss.disabled = downloading;
      install.textContent = downloading ? 'Downloading...' : installText;
    },
    remove: () => banner.remove(),
  };
}

/**
 * Desktop app only: shortly after boot, looks for a newer release and offers to install it. A
 * failed check (offline, say) is only logged. Resolves once the check is done.
 */
export async function startUpdater(options: UpdaterOptions): Promise<void> {
  const { onToast, invoke = tauriInvoke(), delayMs = CHECK_DELAY_MS, showBanner = showUpdateBanner } = options;
  if (!invoke) return;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  try {
    const update = (await invoke('check_app_update')) as UpdateCheckResult;
    if (update.status !== 'available' || !update.latest_version) return;

    let installing = false;
    const install = async (): Promise<void> => {
      if (installing) return;
      installing = true;
      banner.setDownloading(true);
      try {
        // On success the app restarts, normally before this returns.
        await invoke('install_app_update');
        banner.remove();
      } catch (err) {
        onToast(`Update failed: ${err instanceof Error ? err.message : String(err)}`, 6000);
        installing = false;
        banner.setDownloading(false);
      }
    };
    const banner = showBanner(update.latest_version, update.notes, () => void install());
  } catch (err) {
    console.warn('[Bloodfront] Update check failed.', err);
  }
}
