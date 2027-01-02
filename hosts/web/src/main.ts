// The engine's demo page: the tactical HUD plus the map editor, rigging studio, particle editor,
// space and galaxy theatres and hardware benchmark, all as a client of `createGame`.

import {
  BENCHMARK_SEED,
  type BenchmarkReport,
  BenchmarkRunner,
  type BenchmarkSystemInfo,
  benchmarkFilename,
  formatBenchmarkMarkdown,
  parseBenchmarkReportJson,
} from './benchmark';
import { DevBridgeClient } from './bridge';
import { resolveTurretMode, resolveUnitClip } from './clips';
import { MapEditorController } from './editor';
import { type Game, type GameView, GameStartError, createGame } from './game';
import { attachTacticalHud } from './game_hud';
import { type PbrMeshAsset, loadGlbPbrAsset } from './gltf_pbr';
import { BenchmarkModal } from './hud';
import { ParticleEditor } from './particle_editor';
import { topAt } from './props';
import type { GridMode } from './renderer';
import {
  type RigPreset,
  autoRigAsset,
  buildSkeletonGizmoLines,
  exportRiggedGlb,
  generateRiggedPresetGlb,
} from './rigging';
import { tauriInvoke } from './sim_client';
import { TheaterController, type TheaterMode } from './theaters';
import { isBiomeThemeName } from './theme';
import { startUpdater } from './updater';
import { RENDER_UNIT_STRIDE_FLOATS, formatStateHash } from './wasm';

const GRID_MODE_LABELS: Record<GridMode, string> = {
  0: 'CONTOURS',
  1: 'WIREFRAME',
  2: 'CLEAN',
};

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element #${id}`);
  return el as T;
}

function showError(title: string, message: string, detail?: string): void {
  const banner = document.getElementById('error-banner');
  const titleEl = document.getElementById('error-title');
  const msgEl = document.getElementById('error-message');
  const detailEl = document.getElementById('error-detail');

  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (detailEl) {
    if (detail) {
      detailEl.textContent = detail;
      detailEl.classList.remove('hidden');
    } else {
      detailEl.classList.add('hidden');
    }
  }
  banner?.classList.remove('hidden');
}

/**
 * The desktop WebView ignores `<a download>` clicks on blob URLs, which is how every export saves
 * its file. In the desktop app, hands those files to the shell to write instead.
 */
function saveDownloadsNatively(onToast: (message: string, durationMs?: number) => void): void {
  const invoke = tauriInvoke();
  if (!invoke) return;
  document.addEventListener(
    'click',
    (ev) => {
      const link = ev.target instanceof Element ? ev.target.closest('a') : null;
      if (!link?.hasAttribute('download') || !link.href.startsWith('blob:')) return;
      ev.preventDefault();
      // Header values must be plain ASCII.
      const filename = link.download.replace(/[^\w.-]+/g, '_');
      void (async () => {
        try {
          const bytes = new Uint8Array(await (await fetch(link.href)).arrayBuffer());
          const path = await invoke('save_desktop_file', bytes, { headers: { 'x-filename': filename } });
          onToast(`SAVED TO ${String(path)}`, 4000);
        } catch (err) {
          onToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`, 4000);
        }
      })();
    },
    true,
  );
}

function downloadFile(data: BlobPart, type: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Some desktop WebViews have no async clipboard.
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) throw new Error('the clipboard is unavailable');
  }
}

type MachineInfo = Pick<BenchmarkSystemInfo, 'os' | 'arch' | 'cpuThreads' | 'desktop'>;

/** The desktop shell knows the machine exactly; a browser only hints at it. */
async function readMachineInfo(): Promise<MachineInfo> {
  const invoke = tauriInvoke();
  if (invoke) {
    try {
      const info = (await invoke('desktop_info')) as { threads: number; os: string; arch: string };
      return { os: info.os, arch: info.arch, cpuThreads: info.threads, desktop: true };
    } catch (err) {
      console.warn('[Bloodfront] desktop_info failed.', err);
    }
  }
  const uaData = (
    navigator as Navigator & {
      userAgentData?: {
        platform?: string;
        getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
      };
    }
  ).userAgentData;
  const platform = uaData?.platform || navigator.platform || 'unknown';
  const os = /mac/i.test(platform) ? 'macos' : /win/i.test(platform) ? 'windows' : /linux/i.test(platform) ? 'linux' : platform;
  const hints = await uaData?.getHighEntropyValues?.(['architecture']).catch(() => null);
  return { os, arch: hints?.architecture ?? '', cpuThreads: navigator.hardwareConcurrency || 1, desktop: invoke !== null };
}

async function boot(): Promise<void> {
  const canvas = requireElement<HTMLCanvasElement>('viewport');
  const marqueeEl = requireElement<HTMLElement>('select-marquee');
  const telTick = requireElement<HTMLElement>('tel-tick');
  const telUnits = requireElement<HTMLElement>('tel-units');
  const telFps = requireElement<HTMLElement>('tel-fps');
  const telHash = requireElement<HTMLElement>('tel-hash');
  const statusPill = requireElement<HTMLElement>('status-pill');
  const statusLabel = requireElement<HTMLElement>('status-label');

  const btnPlay = requireElement<HTMLButtonElement>('btn-play');
  const btnPlayLabel = requireElement<HTMLElement>('btn-play-label');
  const btnStep = requireElement<HTMLButtonElement>('btn-step');
  const btnSpeed = requireElement<HTMLButtonElement>('btn-speed');
  const btnSpeedLabel = requireElement<HTMLElement>('btn-speed-label');
  const btnResetSim = requireElement<HTMLButtonElement>('btn-reset-sim');
  const btnGrid = requireElement<HTMLButtonElement>('btn-grid');
  const btnGridLabel = requireElement<HTMLElement>('btn-grid-label');
  const btnLos = requireElement<HTMLButtonElement>('btn-los');
  const btnOrders = requireElement<HTMLButtonElement>('btn-orders');
  const btnFow = requireElement<HTMLButtonElement>('btn-fow');
  const btnPerf = requireElement<HTMLButtonElement>('btn-perf');
  const btnBench = requireElement<HTMLButtonElement>('btn-bench');
  const btnSave = requireElement<HTMLButtonElement>('btn-save');
  const btnLoadSnap = requireElement<HTMLButtonElement>('btn-load-snap');
  const inputLoadSnap = requireElement<HTMLInputElement>('input-load-snap');
  const btnAudio = requireElement<HTMLButtonElement>('btn-audio');
  const btnAudioLabel = requireElement<HTMLElement>('btn-audio-label');
  const btnKeys = requireElement<HTMLButtonElement>('btn-keys');

  const theaterCanvas = requireElement<HTMLCanvasElement>('theater-canvas');
  const theaterHudEl = requireElement<HTMLElement>('theater-hud');
  const btnTheaterGround = requireElement<HTMLButtonElement>('btn-theater-ground');
  const btnTheaterSpace = requireElement<HTMLButtonElement>('btn-theater-space');
  const btnTheaterGalaxy = requireElement<HTMLButtonElement>('btn-theater-galaxy');
  const btnEditor = requireElement<HTMLButtonElement>('btn-editor');
  const btnRig = requireElement<HTMLButtonElement>('btn-rig');
  const editorPanelEl = requireElement<HTMLElement>('editor-panel');
  const rigPanelEl = requireElement<HTMLElement>('rig-panel');
  const btnFx = requireElement<HTMLButtonElement>('btn-fx');
  const rigPresetSelect = requireElement<HTMLSelectElement>('rig-preset');
  const rigMeshSlotSelect = requireElement<HTMLSelectElement>('rig-mesh-slot');
  const btnRigGenerate = requireElement<HTMLButtonElement>('btn-rig-generate');
  const btnRigAutorig = requireElement<HTMLButtonElement>('btn-rig-autorig');
  const btnRigBones = requireElement<HTMLButtonElement>('btn-rig-bones');
  const btnRigExport = requireElement<HTMLButtonElement>('btn-rig-export');
  const groundHudSections = Array.from(
    document.querySelectorAll<HTMLElement>('#rts-panel, .panel-minimap, #selection-card, .panel-orbital'),
  );

  // `?interp=0` shows the raw ticks; `?net=<relay>&room=<name>` joins a lockstep match.
  const bootParams = new URLSearchParams(window.location.search);
  const themeParam = bootParams.get('theme')?.trim().toLowerCase();
  const lockstepUrl = bootParams.get('net');
  // The benchmark run in progress.
  let benchRunner: BenchmarkRunner | null = null;

  let game: Game;
  try {
    game = await createGame({
      canvas,
      marquee: marqueeEl,
      // The dev bridge answers its agent synchronously from the live `WasmSim`, so `?ws=` sessions
      // keep the simulation on this thread.
      sim: bootParams.has('ws') ? { useWorker: false } : {},
      theme: themeParam && isBiomeThemeName(themeParam) ? themeParam : undefined,
      interpolate: bootParams.get('interp') !== '0',
      lockstep: lockstepUrl ? { url: lockstepUrl, room: bootParams.get('room') ?? undefined } : undefined,
      hooks: {
        onGpuError: (msg) => {
          showError('WebGPU Validation Error', 'The WebGPU renderer reported a validation error.', msg);
        },
        onDeviceLost: (msg) => {
          showError('Graphics Device Lost', 'The browser lost the graphics device. Reload to continue.', msg);
          const reload = document.getElementById('error-reload');
          reload?.addEventListener('click', () => window.location.reload());
          reload?.classList.remove('hidden');
        },
        onError: (title, message, detail) => {
          benchRunner?.cancel();
          showError(title, message, detail);
        },
      },
    });
  } catch (err) {
    if (!(err instanceof GameStartError)) throw err;
    if (err.stage === 'gpu') {
      showError('WebGPU Unavailable', 'Bloodfront requires WebGPU to render the 3D tactical battlefield.', err.message);
    } else {
      showError(
        'Simulation WASM Unavailable',
        'Could not load /bloodfront_sim.wasm. Run ./scripts/build-wasm.sh and reload.',
        err.message,
      );
    }
    return;
  }

  const { renderer, sim, camera, inputMap, audio, particles, assets, interpolator, guard, renderScale, sampleHeight } =
    game;
  // Attached before the demo's own hooks, so the keybinding editor sees keys first.
  const tactical = attachTacticalHud(game, {
    onRunBenchmark: () => void openBenchmark(),
    onProfilerToggled: () => onProfilerToggled(),
  });
  const { hud } = tactical;

  let rigDrawerOpen = false;
  let showRigBones = false;
  let rigMeshSlot = 0;
  /** A clip name, or `auto` to let each unit play what fits it. */
  let activeRigClip = 'auto';
  let lastDroppedGlbAsset: PbrMeshAsset | null = null;
  const EMPTY_GIZMO_VERTS = new Float32Array(0);
  let benchBusy = false;
  let benchReport: BenchmarkReport | null = null;
  let benchBaseline: BenchmarkReport | null = null;

  // Live Map & Scenario Editor controller
  const editor = new MapEditorController(sim, editorPanelEl, {
    // The edited terrain, obstacles and units themselves arrive with the next frame packet.
    onWorldChanged: ({ terrainDirty, obstaclesDirty, unitsDirty }) => {
      game.invalidate({
        los: terrainDirty || obstaclesDirty,
        fog: terrainDirty,
        hud: unitsDirty,
        hash: true,
      });
    },
    onToast: (msg, ms) => hud.showToast(msg, ms),
    onToolChanged: (tool, active) => {
      if (active) {
        hud.setModeBanner(`MAP EDITOR: ${tool.toUpperCase()} — LMB ON TERRAIN TO APPLY · ESC CLOSE`);
      } else {
        hud.setModeBanner(null);
      }
    },
  }, game.ground);

  const fxEditor = new ParticleEditor(requireElement<HTMLElement>('fx-panel'), particles, {
    getSpot: () => {
      const { targetX, targetZ } = camera.getPose();
      // On the roof of a building rather than hidden inside it
      return [targetX, topAt(sim.obstacles, targetX, targetZ, sampleHeight(targetX, targetZ)) + 0.1, targetZ];
    },
    onToast: (msg, ms) => hud.showToast(msg, ms),
    download: downloadFile,
    registerTexture: (name, picture) => renderer.registerParticleTexture(name, picture),
  });
  const setFxDrawerOpen = (open: boolean): void => {
    if (open) {
      if (theater.getMode() !== 'ground') setTheaterMode('ground');
      if (editor.isActive()) setEditorDrawerOpen(false);
      if (rigDrawerOpen) setRigDrawerOpen(false);
      if (tactical.profilerVisible) toggleProfiler();
    }
    fxEditor.setOpen(open);
    btnFx.classList.toggle('active', open);
  };
  btnFx.addEventListener('click', () => setFxDrawerOpen(!fxEditor.isOpen()));

  // Multi-Theater Controller (Ground / Space / 4X Galaxy)
  const setTheaterMode = (mode: TheaterMode): void => {
    interpolator.reset();
    theater.setMode(mode);
    const isGround = mode === 'ground';
    btnTheaterGround.classList.toggle('active', mode === 'ground');
    btnTheaterSpace.classList.toggle('active', mode === 'space');
    btnTheaterGalaxy.classList.toggle('active', mode === 'galaxy');
    // Stepping the fleets trades fire with the ground battle, so they stay frozen in a match.
    if (mode === 'space') guard.allow('THE SPACE THEATER');
    for (const sec of groundHudSections) {
      sec.classList.toggle('hidden', !isGround);
    }
    if (!isGround) {
      setFxDrawerOpen(false);
      if (editor.isActive()) {
        editor.setActive(false);
        btnEditor.classList.remove('active');
      }
      if (rigDrawerOpen) {
        rigDrawerOpen = false;
        rigPanelEl.classList.add('hidden');
        btnRig.classList.remove('active');
      }
    }
  };

  const theater = new TheaterController(sim, theaterCanvas, theaterHudEl, {
    getActiveFaction: () => game.faction,
    onToast: (msg, ms) => hud.showToast(msg, ms),
    onEscalateGround: (reason) => {
      setTheaterMode('ground');
      hud.showToast(reason, 3600);
    },
  });

  btnTheaterGround.addEventListener('click', () => setTheaterMode('ground'));
  btnTheaterSpace.addEventListener('click', () => setTheaterMode('space'));
  btnTheaterGalaxy.addEventListener('click', () => setTheaterMode('galaxy'));

  const closeProfiler = (): void => {
    if (!tactical.profilerVisible) return;
    tactical.setProfilerVisible(false);
    btnPerf.classList.remove('active');
  };

  const setEditorDrawerOpen = (open: boolean): void => {
    if (open && !guard.allow('THE MAP EDITOR')) return;
    if (open && theater.getMode() !== 'ground') setTheaterMode('ground');
    editor.setActive(open);
    btnEditor.classList.toggle('active', open);
    if (open) {
      setFxDrawerOpen(false);
      rigDrawerOpen = false;
      rigPanelEl.classList.add('hidden');
      btnRig.classList.remove('active');
      closeProfiler();
    }
  };

  const setRigDrawerOpen = (open: boolean): void => {
    if (open && theater.getMode() !== 'ground') setTheaterMode('ground');
    rigDrawerOpen = open;
    rigPanelEl.classList.toggle('hidden', !open);
    btnRig.classList.toggle('active', open);
    if (open) {
      setFxDrawerOpen(false);
      if (editor.isActive()) {
        editor.setActive(false);
        btnEditor.classList.remove('active');
      }
      closeProfiler();
    }
  };

  btnEditor.addEventListener('click', () => setEditorDrawerOpen(!editor.isActive()));
  btnRig.addEventListener('click', () => setRigDrawerOpen(!rigDrawerOpen));

  // Browser Rigging Studio drawer wiring
  rigMeshSlotSelect.addEventListener('change', () => {
    rigMeshSlot = Math.max(0, Number(rigMeshSlotSelect.value) || 0);
  });

  const focusRigSlotUnit = (slot: number): void => {
    const { units, unitCount } = sim.latestFrame;
    for (let i = 0; i < unitCount; i++) {
      const b = i * RENDER_UNIT_STRIDE_FLOATS;
      const meshCode = Math.round(units[b + 11] ?? 0);
      if (meshCode === slot) {
        const ux = units[b] ?? 0;
        const uy = units[b + 1] ?? 0;
        const uz = units[b + 2] ?? 0;
        camera.focusWorld(ux, uy + 1.5, uz, 22);
        return;
      }
    }
  };

  btnRigGenerate.addEventListener('click', async () => {
    const preset = (rigPresetSelect.value as RigPreset) || 'humanoid';
    try {
      const glbBytes = generateRiggedPresetGlb(preset);
      const buffer = glbBytes.buffer.slice(
        glbBytes.byteOffset,
        glbBytes.byteOffset + glbBytes.byteLength,
      ) as ArrayBuffer;
      const asset = await loadGlbPbrAsset(buffer);
      lastDroppedGlbAsset = asset;
      await renderer.registerPbrAsset(rigMeshSlot, asset);
      renderer.setActiveClipForMesh(rigMeshSlot, activeRigClip, 1.0);
      focusRigSlotUnit(rigMeshSlot);
      hud.showToast(`RIGGED ${preset.toUpperCase()} GLB LIVE ON SLOT ${rigMeshSlot}`);
    } catch (err) {
      hud.showToast(`Rig generate error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  btnRigAutorig.addEventListener('click', async () => {
    const preset = (rigPresetSelect.value as RigPreset) || 'humanoid';
    const current = renderer.getMeshAsset(rigMeshSlot) ?? lastDroppedGlbAsset;
    if (!current) {
      hud.showToast('LOAD OR DROP A .GLB FIRST (OR CLICK GENERATE RIGGED GLB)');
      return;
    }
    try {
      const rigged = autoRigAsset(current, preset);
      lastDroppedGlbAsset = rigged;
      await renderer.registerPbrAsset(rigMeshSlot, rigged);
      renderer.setActiveClipForMesh(rigMeshSlot, activeRigClip, 1.0);
      focusRigSlotUnit(rigMeshSlot);
      hud.showToast(`AUTO-RIGGED SLOT ${rigMeshSlot} AS ${preset.toUpperCase()}`);
    } catch (err) {
      hud.showToast(`Auto-rig error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  rigPanelEl.querySelectorAll<HTMLButtonElement>('[data-rig-clip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const clip = btn.dataset.rigClip;
      if (!clip) return;
      activeRigClip = clip;
      rigPanelEl.querySelectorAll<HTMLButtonElement>('[data-rig-clip]').forEach((b) => {
        b.classList.toggle('active', b.dataset.rigClip === clip);
      });
      renderer.setActiveClipForMesh(rigMeshSlot, clip, 1.0);
      hud.showToast(`SLOT ${rigMeshSlot} CLIP → ${clip.toUpperCase()}`);
    });
  });

  btnRigBones.addEventListener('click', () => {
    showRigBones = !showRigBones;
    btnRigBones.classList.toggle('active', showRigBones);
    if (!showRigBones) {
      renderer.uploadRigGizmos(EMPTY_GIZMO_VERTS, 0);
    }
  });

  btnRigExport.addEventListener('click', () => {
    const asset = renderer.getMeshAsset(rigMeshSlot) ?? lastDroppedGlbAsset;
    if (!asset) {
      hud.showToast('NO RIGGED ASSET ON SELECTED SLOT');
      return;
    }
    try {
      const bytes = exportRiggedGlb(asset);
      downloadFile(
        bytes.buffer as ArrayBuffer,
        'model/gltf-binary',
        `bloodfront_rigged_${rigPresetSelect.value || 'unit'}.glb`,
      );
      hud.showToast(`EXPORTED RIGGED .GLB (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)`);
    } catch (err) {
      hud.showToast(`Export GLB error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  /** The benchmark modal covers the toast, so it repeats the message in its own status line. */
  const notify = (message: string, durationMs?: number): void => {
    hud.showToast(message, durationMs);
    if (benchModal.isOpen()) benchModal.setStatus(message);
  };
  saveDownloadsNatively(notify);
  void startUpdater({ onToast: notify });

  const syncHudControls = (): void => {
    const { paused, match } = game;
    statusPill.classList.toggle('status-live', !paused);
    statusPill.classList.toggle('status-paused', paused);
    statusLabel.textContent =
      match && match.state !== 'running' ? match.state.toUpperCase() : paused ? 'PAUSED' : 'LIVE';
    btnPlayLabel.textContent = paused ? 'PLAY' : 'PAUSE';
    btnSpeedLabel.textContent = `${game.speed}x`;
    btnGridLabel.textContent = GRID_MODE_LABELS[game.gridMode];
    btnLos.classList.toggle('active', game.losEnabled);
    btnOrders.classList.toggle('active', game.ordersEnabled);
    btnFow.classList.toggle('active', game.fogEnabled);
    btnPerf.classList.toggle('active', tactical.profilerVisible);
    btnAudioLabel.textContent = audio.isMuted() ? 'MUTED' : 'AUDIO';
    btnAudio.classList.toggle('active', !audio.isMuted());
  };

  const syncTelemetry = (): void => {
    telTick.textContent = sim.tick.toString();
    telUnits.textContent = sim.unitCount.toString();
    telHash.textContent = formatStateHash(sim.stateHash);
  };

  const stepOnce = (): void => {
    if (theater.getMode() === 'ground') {
      game.step();
      return;
    }
    // The theatres step their own battles; the ground one only has to stand still.
    audio.unlock(sim);
    if (!guard.allow('SINGLE STEP')) return;
    game.setPaused(true);
    theater.stepOnce();
  };

  const onProfilerToggled = (): void => {
    if (tactical.profilerVisible) {
      setFxDrawerOpen(false);
      if (editor.isActive()) {
        editor.setActive(false);
        btnEditor.classList.remove('active');
      }
      if (rigDrawerOpen) {
        rigDrawerOpen = false;
        rigPanelEl.classList.add('hidden');
        btnRig.classList.remove('active');
      }
    }
    syncHudControls();
  };

  const toggleProfiler = (): void => {
    tactical.setProfilerVisible(!tactical.profilerVisible);
    onProfilerToggled();
  };

  const saveBinarySnapshot = async (): Promise<void> => {
    const snap = await sim.saveSnapshot();
    if (!snap) {
      hud.showToast('SNAPSHOT EXPORT UNAVAILABLE IN THIS WASM');
      return;
    }
    const { bytes, tick } = snap;
    downloadFile(bytes.buffer as ArrayBuffer, 'application/octet-stream', `bloodfront_tick_${tick}.bfsnap`);
    const kb = Math.max(1, Math.round(bytes.byteLength / 1024));
    hud.showToast(`SAVED SNAPSHOT (${kb} KB)`);
  };

  btnPlay.addEventListener('click', () => game.setPaused(!game.paused));
  btnStep.addEventListener('click', stepOnce);
  btnSpeed.addEventListener('click', () => game.cycleSpeed());
  btnResetSim.addEventListener('click', () => void game.reset());
  btnGrid.addEventListener('click', () => game.cycleGridMode());
  btnLos.addEventListener('click', () => game.setLos(!game.losEnabled));
  btnOrders.addEventListener('click', () => game.setOrderLines(!game.ordersEnabled));
  btnFow.addEventListener('click', () => game.toggleFogOfWar());
  btnPerf.addEventListener('click', toggleProfiler);
  btnBench.addEventListener('click', () => void openBenchmark());
  btnSave.addEventListener('click', () => void saveBinarySnapshot());
  btnLoadSnap.addEventListener('click', () => {
    audio.unlock(sim);
    if (guard.allow('LOADING A SNAPSHOT')) inputLoadSnap.click();
  });
  inputLoadSnap.addEventListener('change', async () => {
    const file = inputLoadSnap.files?.[0];
    inputLoadSnap.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      await game.loadSnapshot(new Uint8Array(buf));
    } catch (err) {
      hud.showToast(`Snapshot load error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });
  btnAudio.addEventListener('click', () => game.toggleAudio());
  btnKeys.addEventListener('click', () => {
    audio.unlock(sim);
    hud.toggleKeybindModal();
  });

  // ============================================================================
  // Automated Hardware Benchmark
  // ============================================================================

  interface DemoView {
    view: GameView;
    profilerVisible: boolean;
    showRigBones: boolean;
  }

  const captureView = (): DemoView => ({
    view: game.captureView(),
    profilerVisible: tactical.profilerVisible,
    showRigBones,
  });

  const applyView = (demo: DemoView): void => {
    showRigBones = demo.showRigBones;
    tactical.setProfilerVisible(demo.profilerVisible);
    btnRigBones.classList.toggle('active', showRigBones);
    if (!showRigBones) renderer.uploadRigGizmos(EMPTY_GIZMO_VERTS, 0);
    game.applyView(demo.view);
  };

  const prepareBenchmark = async (): Promise<void> => {
    if (editor.isActive()) setEditorDrawerOpen(false);
    if (rigDrawerOpen) setRigDrawerOpen(false);
    setFxDrawerOpen(false);
    game.clearArmed();
    if (theater.getMode() !== 'ground') setTheaterMode('ground');
    applyView({
      view: { paused: false, speed: 1, gridMode: 0, los: false, orders: true, fog: false, faction: 0 },
      profilerVisible: false,
      showRigBones: false,
    });
    // Snaps the camera to its default pose, which depends only on the map.
    camera.stopCinematic();
    await game.reset(BENCHMARK_SEED, { faction: 0, fogOfWar: false, reframe: true });
  };

  const syncBenchModal = (): void => {
    benchModal.setState({ running: benchRunner !== null, busy: benchBusy, hasReport: benchReport !== null });
  };

  const readBenchScale = (): Pick<BenchmarkSystemInfo, 'renderScaleMode' | 'effectiveRenderScale'> => ({
    renderScaleMode: renderScale.getMode(),
    effectiveRenderScale: renderer.getRenderResolution().scale,
  });

  const readBenchSystem = async (): Promise<BenchmarkSystemInfo> => ({
    ...(await readMachineInfo()),
    gpu: renderer.getAdapterLabel(),
    simMode: sim.mode,
    simThreads: sim.simThreads,
    width: canvas.width,
    height: canvas.height,
    dpr: Math.min(window.devicePixelRatio || 1, renderer.getGraphicsProfile().maxDpr),
    gfxQuality: renderer.getGraphicsQuality(),
    ...readBenchScale(),
  });

  /** Runs every stage, then puts the player's battle, view and camera back. */
  const runBenchmark = async (): Promise<void> => {
    if (benchBusy) return;
    benchBusy = true;
    const view = captureView();
    const pose = camera.getPose();
    const theaterMode = theater.getMode();
    let battle: Awaited<ReturnType<typeof sim.saveSnapshot>> = null;
    let status = '';
    try {
      const system = await readBenchSystem();
      const runner = new BenchmarkRunner({
        prepare: prepareBenchmark,
        spawn: (perSide) => sim.spawnStressWave(perSide),
        finalState: () => ({ hash: formatStateHash(sim.stateHash), tick: game.hashTick }),
        systemInfo: () => ({ ...system, width: canvas.width, height: canvas.height, ...readBenchScale() }),
        onProgress: (progress) => benchModal.setProgress(progress),
      });
      benchRunner = runner;
      // Every machine must draw the same view.
      game.exactView = true;
      if (!benchModal.isOpen()) runner.cancel(); // closed while starting
      benchModal.setStatus('');
      syncBenchModal();
      battle = await sim.saveSnapshot();
      const report = await runner.run();
      if (report) {
        benchReport = report;
        benchModal.setSystem(report.system);
        benchModal.setResults(benchReport, benchBaseline);
      } else {
        status = document.hidden ? 'CANCELLED: THE WINDOW WAS HIDDEN' : 'BENCHMARK CANCELLED';
      }
    } catch (err) {
      status = `BENCHMARK FAILED: ${err instanceof Error ? err.message : String(err)}`;
    }
    benchRunner = null;
    game.exactView = false;
    syncBenchModal();

    applyView(view);
    camera.startCinematic([{ ...pose, duration: 0 }]);
    try {
      await sim.reset(game.seed, view.view.faction, view.view.fog);
      if (battle && (await sim.loadSnapshot(battle.bytes))) await sim.setFogOfWar(view.view.fog);
    } catch (err) {
      status ||= `COULD NOT RESTORE THE BATTLE: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (theaterMode !== 'ground') setTheaterMode(theaterMode);
    benchBusy = false;
    syncBenchModal();
    if (status) notify(status, 4000);
  };

  const benchModal = new BenchmarkModal({
    onStart: () => void runBenchmark(),
    onCancel: () => benchRunner?.cancel(),
    onClose: () => {
      benchRunner?.cancel();
      benchModal.setOpen(false);
    },
    onCopy: () => {
      if (!benchReport) return;
      copyText(formatBenchmarkMarkdown(benchReport, benchBaseline)).then(
        () => notify('BENCHMARK REPORT COPIED'),
        (err: unknown) => notify(`COPY FAILED: ${err instanceof Error ? err.message : String(err)}`, 4000),
      );
    },
    onSave: () => {
      if (!benchReport) return;
      const filename = benchmarkFilename(benchReport.system);
      downloadFile(`${JSON.stringify(benchReport, null, 2)}\n`, 'application/json', filename);
      notify(`SAVING ${filename}`);
    },
    onLoadBaseline: (file) => {
      void file.text().then((text) => {
        const baseline = parseBenchmarkReportJson(text);
        if (!baseline) {
          notify(`${file.name} IS NOT A BENCHMARK REPORT`, 4000);
          return;
        }
        benchBaseline = baseline;
        benchModal.setResults(benchReport, benchBaseline);
        notify(benchReport ? `COMPARING WITH ${file.name}` : `LOADED ${file.name} — RUN THE BENCHMARK TO COMPARE`);
      });
    },
  });

  // Hidden windows stop drawing, which would stall a run and spoil its numbers.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) benchRunner?.cancel();
  });

  /** Opens the modal, and starts right away unless there are results to show. */
  const openBenchmark = async (): Promise<void> => {
    audio.unlock(sim);
    if (!guard.allow('THE BENCHMARK')) return;
    benchModal.setOpen(true);
    benchModal.setStatus('');
    syncBenchModal();
    benchModal.setSystem(benchReport?.system ?? (await readBenchSystem()));
    if (!benchReport && benchModal.isOpen()) await runBenchmark();
  };

  // ============================================================================
  // What the demo adds to the engine's controls
  // ============================================================================

  let editorDragging = false;

  // Drag-and-drop custom `.glb` mesh or `.bfsnap` binary snapshot onto viewport!
  canvas.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  canvas.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) {
      hud.showToast('Drop a .glb mesh or .bfsnap snapshot file');
      return;
    }
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.bfsnap')) {
      try {
        const buf = await file.arrayBuffer();
        await game.loadSnapshot(new Uint8Array(buf));
      } catch (err) {
        hud.showToast(`Snapshot error: ${err instanceof Error ? err.message : String(err)}`, 4000);
      }
      return;
    }
    if (!lowerName.endsWith('.glb')) {
      hud.showToast('Drop a .glb mesh or .bfsnap snapshot file');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const asset = await loadGlbPbrAsset(buf);
      lastDroppedGlbAsset = asset;
      await renderer.registerPbrAsset(rigMeshSlot, asset);
      const texNote = asset.material.albedoImageBytes ? ' + PBR texture' : '';
      hud.showToast(`Loaded glTF/GLB "${file.name}"${texNote} onto slot ${rigMeshSlot}`);
    } catch (err) {
      hud.showToast(`GLB error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  // The engine lets go of its own drags when a pointer is taken away; so does the editor.
  canvas.addEventListener('pointercancel', () => {
    editorDragging = false;
  });

  game.on({
    pointerArmed: () => editor.isActive(),
    pointerBlocked: () => benchRunner !== null || theater.getMode() !== 'ground',
    onStateChange: () => {
      syncHudControls();
      syncTelemetry();
    },
    onHud: syncTelemetry,
    onFps: (fps) => {
      telFps.textContent = fps.toString();
    },
    onPointerDown: (e, ground) => {
      if (e.button !== 0 || !editor.isActive()) return false;
      if (ground) {
        void editor.applyAtWorld(ground[0], ground[2], false);
        editorDragging = true;
        canvas.setPointerCapture(e.pointerId);
      }
      return true;
    },
    onPointerMove: (_e, ground) => {
      if (!editorDragging || !editor.isActive() || !ground) return false;
      void editor.applyAtWorld(ground[0], ground[2], true);
      return true;
    },
    onPointerUp: (e) => {
      if (e.button !== 0 || !editorDragging) return false;
      editorDragging = false;
      return true;
    },
    onKeyDown: (e) => {
      const noMods = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (e.code === 'Escape' && editor.isActive()) {
        setEditorDrawerOpen(false);
        return true;
      }
      // Ctrl+S / Cmd+S or bound saveSnapshot key (F5)
      if (((e.ctrlKey || e.metaKey) && e.code === 'KeyS') || (noMods && inputMap.matches('saveSnapshot', e))) {
        e.preventDefault();
        void saveBinarySnapshot();
        return true;
      }
      if (noMods && theater.getMode() !== 'ground' && inputMap.matches('step', e)) {
        e.preventDefault();
        stepOnce();
        return true;
      }
      return false;
    },
    replaceFrame: (dt, nowMs) => {
      const mode = theater.getMode();
      if (mode === 'ground') return false;
      // A match goes on whichever view is open, and the fleets stand still in one.
      theater.update(dt, game.paused || (game.match !== null && mode === 'space'), game.speed, nowMs * 0.001);
      return true;
    },
    onVfx: (_vfx, _count, dt) => fxEditor.step(dt),
    onDraw: ({ overlay, nowMs, unitInterp }) => {
      const hoverWorld = game.hoverWorld;
      if (editor.isActive() && hoverWorld) {
        overlay.targetReticle = hoverWorld;
        overlay.targetRadius = editor.getBrushRadius();
        overlay.targetColor =
          editor.getTool() === 'lower'
            ? [0.95, 0.42, 0.34]
            : editor.getTool() === 'spawn'
              ? [0.32, 0.92, 0.62]
              : [0.96, 0.72, 0.3];
      }

      const { units, unitCount } = sim.latestFrame;
      // Live 3D Rig Studio skeleton gizmo overlay when SHOW BONES is toggled
      if (showRigBones) {
        const rigAsset = renderer.getMeshAsset(rigMeshSlot);
        if (rigAsset) {
          const chunks: Float32Array[] = [];
          let totalFloats = 0;
          const maxGizmoUnits = 16;
          for (let i = 0; i < unitCount && chunks.length < maxGizmoUnits; i++) {
            const b = i * RENDER_UNIT_STRIDE_FLOATS;
            const meshCode = Math.round(units[b + 11] ?? 0);
            if (meshCode !== rigMeshSlot) continue;
            const [wx, wy, wz, yaw] = interpolator.sampleUnit(units, b, unitInterp);
            const uScale = Math.max(units[b + 4] ?? 1, units[b + 5] ?? 1, units[b + 6] ?? 1);
            // Meshes without a skin share one pose, which `auto` leaves on the first clip.
            const auto = activeRigClip === 'auto' && rigAsset.skins.length > 0
              ? resolveUnitClip(rigAsset.animations, units[b + 15] ?? 0, units[b + 7] ?? 1, units[b + 17] ?? 0, resolveTurretMode(rigAsset))
              : null;
            const clipTime = nowMs * 0.001 + (auto?.timeOffset ?? 0);
            const part = buildSkeletonGizmoLines(rigAsset, clipTime, [wx, wy, wz], uScale, auto?.clip.name ?? activeRigClip, yaw);
            chunks.push(part);
            totalFloats += part.length;
          }
          if (chunks.length === 0) {
            const cx = sim.originX + sim.worldWidth * 0.5;
            const cz = sim.originZ + sim.worldDepth * 0.5;
            const clipName = activeRigClip === 'auto' ? 'idle' : activeRigClip;
            const part = buildSkeletonGizmoLines(rigAsset, nowMs * 0.001, [cx, sampleHeight(cx, cz), cz], 4.5, clipName, 0);
            renderer.uploadRigGizmos(part, Math.floor(part.length / 7));
          } else if (chunks.length === 1) {
            renderer.uploadRigGizmos(chunks[0]!, Math.floor(chunks[0]!.length / 7));
          } else {
            const merged = new Float32Array(totalFloats);
            let off = 0;
            for (const part of chunks) {
              merged.set(part, off);
              off += part.length;
            }
            renderer.uploadRigGizmos(merged, Math.floor(totalFloats / 7));
          }
        } else {
          renderer.uploadRigGizmos(EMPTY_GIZMO_VERTS, 0);
        }
      }
    },
    onFrame: ({ frameDeltaMs, renderMs, gpuMs, simMs, unitCount }) => {
      if (!benchRunner) return;
      const stats = renderer.getFrameStats();
      benchRunner.pushFrame(frameDeltaMs, {
        units: unitCount,
        vsyncFps: frameDeltaMs > 0 ? 1000 / frameDeltaMs : 0,
        renderMs,
        gpuMs,
        simMs,
        draws: stats.drawCalls,
        gpuParticles: stats.particles,
      });
    },
  });

  syncHudControls();
  syncTelemetry();

  const bridgeSim = sim.mainThreadSim;
  if (bridgeSim) {
    DevBridgeClient.maybeConnect({
      sim: () => bridgeSim,
      guard,
      onToast: (msg) => hud.showToast(msg),
      onReloadRequested: () => {
        void assets.reloadAll().then(() => game.loadCustomMeshes());
        window.location.reload();
      },
    });
  }
}

void boot();
