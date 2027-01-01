import { AssetManager, manifestUrlForMesh } from './assets';
import { WebAudioRuntime } from './audio';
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
import { TacticalCamera } from './camera';
import { MapEditorController } from './editor';
import { type PbrMeshAsset, parseGlbPbrAsset } from './gltf_pbr';
import { BenchmarkModal, TacticalHud } from './hud';
import { type InputAction, InputActionMap } from './input';
import {
  type CommittedNetCommand,
  LockstepClient,
  type NetCommand,
  base64ToBytes,
  bytesToBase64,
} from './net';
import { VFX_EXPLOSION, VFX_SKY_BEAM, VisualParticleSystem } from './particles';
import { RuntimeProfiler } from './profiler';
import {
  DynamicScaleController,
  type GraphicsQuality,
  type RenderScaleMode,
  loadGraphicsQuality,
  loadRenderScaleMode,
  saveGraphicsQuality,
  saveRenderScaleMode,
} from './quality';
import { resolveUnitClip } from './clips';
import { type DragOverlayState, type GridMode, WebGpuRenderer } from './renderer';
import {
  type RigPreset,
  autoRigAsset,
  buildSkeletonGizmoLines,
  exportRiggedGlb,
  generateRiggedPresetGlb,
} from './rigging';
import { SimClient, planSteps, tauriInvoke } from './sim_client';
import { type FramePacket } from './sim_worker';
import { TheaterController, type TheaterMode } from './theaters';
import { isBiomeThemeName } from './theme';
import { UnitInterpolator } from './unit_interp';
import { startUpdater } from './updater';
import { WreckManager } from './wrecks';
import {
  type AbilitySlotHud,
  type HudSnapshot,
  RENDER_UNIT_STRIDE_FLOATS,
  SPECTATOR_FACTION,
  VFX_STRIDE_FLOATS,
  formatStateHash,
} from './wasm';

const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const MAX_SUBSTEPS_PER_FRAME = 6;
const LOCKSTEP_TURN_TICKS = 6;
const HASH_REFRESH_INTERVAL_TICKS = 15;
const LOS_REFRESH_INTERVAL_TICKS = 6;
const VISION_REFRESH_INTERVAL_TICKS = 3;
const HUD_REFRESH_INTERVAL_MS = 66;
const MINIMAP_CRATER_BAKE_INTERVAL_MS = 250;
const SPEED_OPTIONS = [0.5, 1.0, 2.0] as const;
/** The seed every mode boots with (`WasmSim.load`); RESET returns to it after a benchmark. */
const BOOT_SEED = 0x51a7_c0de_2026n;
const GRID_MODE_LABELS: Record<GridMode, string> = {
  0: 'CONTOURS',
  1: 'WIREFRAME',
  2: 'CLEAN',
};
const ABILITY_ACTIONS: readonly InputAction[] = ['ability1', 'ability2', 'ability3', 'ability4'];
const STANCE_LABELS = ['AGGRESSIVE', 'DEFENSIVE', 'HOLD FIRE'] as const;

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
  const rigPresetSelect = requireElement<HTMLSelectElement>('rig-preset');
  const rigMeshSlotSelect = requireElement<HTMLSelectElement>('rig-mesh-slot');
  const btnRigGenerate = requireElement<HTMLButtonElement>('btn-rig-generate');
  const btnRigAutorig = requireElement<HTMLButtonElement>('btn-rig-autorig');
  const btnRigBones = requireElement<HTMLButtonElement>('btn-rig-bones');
  const btnRigExport = requireElement<HTMLButtonElement>('btn-rig-export');
  const groundHudSections = Array.from(
    document.querySelectorAll<HTMLElement>('#rts-panel, .panel-minimap, #selection-card, .panel-orbital'),
  );

  let renderer: WebGpuRenderer;
  let deviceLost = false;
  try {
    let gpuErrorShown = false;
    renderer = await WebGpuRenderer.create(canvas, (msg) => {
      if (gpuErrorShown) return;
      gpuErrorShown = true;
      showError('WebGPU Validation Error', 'The WebGPU renderer reported a validation error.', msg);
    }, (msg) => {
      deviceLost = true;
      showError('Graphics Device Lost', 'The browser lost the graphics device. Reload to continue.', msg);
      const reload = document.getElementById('error-reload');
      reload?.addEventListener('click', () => window.location.reload());
      reload?.classList.remove('hidden');
    });
  } catch (err) {
    showError(
      'WebGPU Unavailable',
      'Bloodfront requires WebGPU to render the 3D tactical battlefield.',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  let sim: SimClient;
  try {
    // The dev bridge answers its agent synchronously from the live `WasmSim`, so `?ws=` sessions
    // keep the simulation on this thread.
    const devBridge = new URLSearchParams(window.location.search).has('ws');
    sim = await SimClient.load('/bloodfront_sim.wasm', devBridge ? { useWorker: false } : {});
  } catch (err) {
    renderer.destroy();
    showError(
      'Simulation WASM Unavailable',
      'Could not load /bloodfront_sim.wasm. Run ./scripts/build-wasm.sh and reload.',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  const inputMap = new InputActionMap();
  const camera = new TacticalCamera(canvas, inputMap);
  const audio = new WebAudioRuntime();
  const particles = new VisualParticleSystem();
  const wrecks = new WreckManager();
  const assets = new AssetManager({
    gpuDevice: renderer.getDevice?.() ?? null,
    audioContext: () => audio.getAudioContext(),
  });

  // Draws units between ticks, at the display's refresh rate. `?interp=0` shows the raw ticks.
  const interpolator = new UnitInterpolator();
  const bootParams = new URLSearchParams(window.location.search);
  const interpEnabled = bootParams.get('interp') !== '0';
  const themeParam = bootParams.get('theme')?.trim().toLowerCase();

  let paused = false;
  let speedIdx = 1;
  let gridMode: GridMode = 0;
  if (themeParam && isBiomeThemeName(themeParam)) {
    const resolvedTheme = renderer.setTheme(themeParam, { applyDefaults: true });
    gridMode = resolvedTheme.defaultGridMode;
    btnGridLabel.textContent = GRID_MODE_LABELS[gridMode];
  }
  let losEnabled = false;
  let ordersEnabled = true;
  let fowEnabled = false;
  let profilerVisible = false;
  let rigDrawerOpen = false;
  let showRigBones = false;
  let rigMeshSlot = 0;
  /** A clip name, or `auto` to let each unit play what fits it. */
  let activeRigClip = 'auto';
  let lastDroppedGlbAsset: PbrMeshAsset | null = null;
  const EMPTY_GIZMO_VERTS = new Float32Array(0);
  let currentFaction = 0;
  let attackMoveArmed = false;
  let armedAbility: AbilitySlotHud | null = null;
  let armedBuildDefId: number | null = null;
  let lastHud: HudSnapshot | null = null;
  let lastHashTick = sim.tick;
  let lastLosTick = sim.tick;
  let lastVisionTick = sim.tick;
  let hashDirty = false;
  // Single steps asked for while paused, run by the next tick request.
  let manualSteps = 0;
  let cachedVisionBytes: Uint8Array | null = null;
  let losDirty = true;
  let fowDirty = true;
  // Passive crater edits piggyback onto the next real sim tick instead of firing a blocking
  // `steps: 0` worker round-trip between ticks.
  let terrainLosDirty = false;
  let terrainFowDirty = false;
  let minimapCraterDirty = false;
  let lastMinimapBakeMs = 0;
  // `hudDirty` redraws the HUD at once and, via `hudStale`, again with a fresh sim snapshot.
  let hudDirty = true;
  let hudStale = true;
  let lockstepNeedsInitialSubmit = false;
  // The committed turn whose tick is in flight; its result hash is submitted with the next turn.
  let lockstepTurnInFlight: number | null = null;
  // Non-zero while a join or snapshot sync is replacing the world: no turns run meanwhile.
  let lockstepSyncs = 0;
  let cuesSinceFrame = 0;
  let hudFresh = false;
  let combatIntensitySmooth = 0;
  let lastFps = 0;
  let smoothSimMs = 0;
  let smoothRenderMs = 0;
  let smoothGpuMs = 0;
  let gpuTimingInFlight = false;
  const profiler = new RuntimeProfiler();
  // The run in progress, and the unsmoothed timings it samples.
  let benchRunner: BenchmarkRunner | null = null;
  let benchBusy = false;
  let benchReframe = false;
  let benchReport: BenchmarkReport | null = null;
  let benchBaseline: BenchmarkReport | null = null;
  let lastGpuMs = 0;
  let newSimMs: number | null = null;
  // Incremented on every arrived FramePacket so renderer skips per-frame unit packing between ticks.
  let unitPacketSeq = 0;

  // Auto-load custom `.glb` PBR unit meshes declared by the loaded Blood scenario (mesh codes 16 + i).
  const loadCustomMeshes = async (): Promise<void> => {
    const uris = sim.customMeshUris;
    if (uris.length === 0) return;
    const manifestUrls = new Set(uris.map(manifestUrlForMesh).filter((url) => url !== null));
    await Promise.all(
      Array.from(manifestUrls, (url) =>
        assets.loadManifest(url).catch((err) => console.warn(`[assets] ${url} not loaded; using LOD0 only`, err)),
      ),
    );
    await Promise.all(
      uris.map(async (uri, idx) => {
        const { lod0, lod1, lod2 } = await assets.acquireMeshLodSet(uri, idx % 5);
        await renderer.registerPbrAsset(16 + idx, lod0, { lod1, lod2 });
      }),
    );
  };

  // Bilinear terrain height sampler for terrain-aware camera & ground raycasting.
  const sampleHeight = (wx: number, wz: number): number => {
    const gx = Math.min(sim.gridWidth - 1, Math.max(0, (wx - sim.originX) / sim.cellSize));
    const gz = Math.min(sim.gridDepth - 1, Math.max(0, (wz - sim.originZ) / sim.cellSize));
    const ix = Math.min(sim.gridWidth - 2, Math.floor(gx));
    const iz = Math.min(sim.gridDepth - 2, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const at = iz * sim.gridWidth + ix;
    const h00 = sim.heights[at] ?? 0;
    const h10 = sim.heights[at + 1] ?? 0;
    const h01 = sim.heights[at + sim.gridWidth] ?? 0;
    const h11 = sim.heights[at + sim.gridWidth + 1] ?? 0;
    const near = h00 + (h10 - h00) * fx;
    const far = h01 + (h11 - h01) * fx;
    return near + (far - near) * fz;
  };
  camera.setHeightSampler(sampleHeight);

  const focusOnSelection = async (): Promise<void> => {
    const c = await sim.selectionCenter();
    if (c) camera.focusWorld(c[0], c[1], c[2], 78);
  };

  const clearArmedModes = (): void => {
    attackMoveArmed = false;
    armedAbility = null;
    armedBuildDefId = null;
    hud.setModeBanner(null);
    hudDirty = true;
  };

  const bakeMinimap = (): void => {
    hud.bakeMinimapTerrain(
      sim.heights,
      sim.gridWidth,
      sim.gridDepth,
      sim.originX,
      sim.originZ,
      sim.worldWidth,
      sim.worldDepth,
      sim.obstacles,
    );
  };

  const parseEntityIds = (ids?: string[]): bigint[] | null => {
    if (ids === undefined) return null;
    const out: bigint[] = [];
    for (const raw of ids) {
      try {
        out.push(BigInt(raw));
      } catch {
        // ignore invalid entity id string
      }
    }
    return out;
  };

  // Fire-and-forget: the sim runs these in order, before any tick requested afterwards.
  const applySimCommand = (cmd: NetCommand | CommittedNetCommand): void => {
    const ids = parseEntityIds(cmd.entityIds);
    const cmdFaction =
      cmd.faction !== undefined
        ? cmd.faction
        : 'player' in cmd && typeof cmd.player === 'number' && cmd.player >= 0
          ? cmd.player
          : undefined;

    if (cmd.kind === 'Move' && cmd.x !== undefined && cmd.z !== undefined) {
      if (ids !== null) {
        if (cmdFaction !== undefined) void sim.orderMoveUnitsFor(cmdFaction, ids, cmd.x, cmd.z, false, cmd.yaw);
        else void sim.orderMoveUnits(ids, cmd.x, cmd.z, false, cmd.yaw);
      } else {
        void sim.orderMove(cmd.x, cmd.z, false, cmd.yaw);
      }
    } else if (cmd.kind === 'AttackMove' && cmd.x !== undefined && cmd.z !== undefined) {
      if (ids !== null) {
        if (cmdFaction !== undefined) void sim.orderMoveUnitsFor(cmdFaction, ids, cmd.x, cmd.z, true, cmd.yaw);
        else void sim.orderMoveUnits(ids, cmd.x, cmd.z, true, cmd.yaw);
      } else {
        void sim.orderMove(cmd.x, cmd.z, true, cmd.yaw);
      }
    } else if (cmd.kind === 'Stop') {
      if (ids !== null) {
        if (cmdFaction !== undefined) void sim.orderStopUnitsFor(cmdFaction, ids);
        else void sim.orderStopUnits(ids);
      } else {
        void sim.orderStop();
      }
    } else if (cmd.kind === 'SetFacing' && cmd.yaw !== undefined) {
      if (ids !== null) void sim.orderFacingUnits(ids, cmd.yaw);
      else void sim.orderFacing(cmd.yaw);
    } else if (cmd.kind === 'FocusTarget' && cmd.target !== undefined) {
      try {
        const targetId = BigInt(cmd.target);
        if (ids !== null) void sim.orderFocusUnits(ids, targetId);
        else void sim.orderFocus(targetId);
      } catch {
        // ignore invalid entity id string
      }
    } else if (cmd.kind === 'CallSupport' && cmd.x !== undefined && cmd.z !== undefined) {
      if (cmdFaction !== undefined) {
        void sim.callSupportFor(cmdFaction, cmd.asset ?? 0, cmd.slot ?? 0, cmd.x, cmd.z);
      } else {
        void sim.callSupport(cmd.asset ?? 0, cmd.slot ?? 0, cmd.x, cmd.z);
      }
    } else if (cmd.kind === 'PlaceStructure' && cmd.x !== undefined && cmd.z !== undefined) {
      const defId = Number(cmd.structureKind ?? 0);
      if (cmdFaction !== undefined) void sim.placeStructureFor(cmdFaction, defId, cmd.x, cmd.z);
      else void sim.placeStructure(defId, cmd.x, cmd.z);
    } else if (cmd.kind === 'QueueTrain') {
      const structure = Number(cmd.structureKind ?? 0);
      const recipe = Number(cmd.unitKind ?? 0);
      if (cmdFaction !== undefined) void sim.queueTrainFor(cmdFaction, structure, recipe);
      else void sim.queueTrain(structure, recipe);
    } else if (cmd.kind === 'StartResearch') {
      const tech = Number(cmd.techId ?? 0);
      if (cmdFaction !== undefined) void sim.startResearchFor(cmdFaction, tech);
      else void sim.startResearch(tech);
    } else if (cmd.kind === 'SetStance') {
      const stance = Number(cmd.stance ?? 0);
      if (ids !== null) {
        if (cmdFaction !== undefined) void sim.setStanceUnitsFor(cmdFaction, ids, stance);
        else void sim.setStanceUnits(ids, stance);
      } else {
        void sim.setStance(stance);
      }
    }
  };

  let lockstep: LockstepClient | null = null;

  /** Queues `cmd` for the next lockstep turn, for `ids` (read before later clicks change them). */
  const queueLockstepCommand = async (cmd: NetCommand, ids: Promise<bigint[]>): Promise<void> => {
    const faction =
      cmd.faction ??
      (currentFaction === SPECTATOR_FACTION ? Math.max(0, lockstep?.player ?? 0) : currentFaction);
    const entityIds = cmd.entityIds ?? (await ids).map((id) => id.toString());
    lockstep?.queueCommand({ ...cmd, entityIds, faction });
  };

  const dispatchCommand = (cmd: NetCommand): void => {
    if (lockstep && lockstep.connected) {
      void queueLockstepCommand(cmd, sim.selectedIds());
    } else {
      applySimCommand(cmd);
    }
    hudDirty = true;
  };

  const hud = new TacticalHud({
    onSelectFaction: (factionIndex) => {
      audio.unlock(sim);
      currentFaction = factionIndex;
      void sim.setPlayerFaction(factionIndex);
      clearArmedModes();
      losDirty = true;
      fowDirty = true;
      hudDirty = true;
    },
    onArmAbility: (slot) => {
      audio.unlock(sim);
      if (armedAbility && armedAbility.asset === slot.asset && armedAbility.slot === slot.slot) {
        clearArmedModes();
        return;
      }
      attackMoveArmed = false;
      armedBuildDefId = null;
      armedAbility = slot;
      hud.setModeBanner(`TARGETING ${slot.label} — LMB ON MAP TO LAUNCH · RMB/ESC CANCEL`);
      hudDirty = true;
    },
    onActionAttackMove: () => {
      audio.unlock(sim);
      armedAbility = null;
      armedBuildDefId = null;
      attackMoveArmed = !attackMoveArmed;
      hud.setModeBanner(
        attackMoveArmed ? 'ATTACK-MOVE ARMED — LMB/RMB ON MAP TO ADVANCE · ESC CANCEL' : null,
      );
      hudDirty = true;
    },
    onActionStop: () => {
      audio.unlock(sim);
      dispatchCommand({ kind: 'Stop' });
      clearArmedModes();
    },
    onActionFocus: () => {
      audio.unlock(sim);
      void focusOnSelection();
    },
    onSetStance: (stance) => {
      audio.unlock(sim);
      dispatchCommand({ kind: 'SetStance', stance });
      hud.showToast(`STANCE: ${STANCE_LABELS[stance]}`);
    },
    onArmBuildStructure: (defId) => {
      audio.unlock(sim);
      if (armedBuildDefId === defId) {
        clearArmedModes();
        return;
      }
      attackMoveArmed = false;
      armedAbility = null;
      armedBuildDefId = defId;
      const defName =
        lastHud?.rts?.structure_defs?.find((d) => d.index === defId)?.name ?? 'FACTORY';
      hud.setModeBanner(`BUILD ${defName.toUpperCase()} ARMED — LMB ON TERRAIN TO PLACE · RMB/ESC CANCEL`);
      hudDirty = true;
    },
    onQueueTrain: (structureIndex, recipeIndex) => {
      audio.unlock(sim);
      dispatchCommand({ kind: 'QueueTrain', structureKind: structureIndex, unitKind: recipeIndex });
    },
    onStartResearch: (techIndex) => {
      audio.unlock(sim);
      dispatchCommand({ kind: 'StartResearch', techId: techIndex });
    },
    onMinimapPan: (wx, wz) => {
      camera.focusWorld(wx, sampleHeight(wx, wz), wz);
    },
    onMinimapOrder: (wx, wz) => {
      audio.unlock(sim);
      dispatchCommand({ kind: attackMoveArmed ? 'AttackMove' : 'Move', x: wx, z: wz });
      clearArmedModes();
    },
    onSpawnStressUnits: (countPerSide) => {
      audio.unlock(sim);
      if (lockstep && lockstep.connected) {
        hud.showToast('STRESS TEST IS OFFLINE ONLY — IT WOULD DESYNC LOCKSTEP');
        return;
      }
      void sim.spawnStressWave(countPerSide).then((count) => {
        hud.showToast(count > 0 ? `STRESS WAVE: +${count} UNITS` : 'STRESS WAVE: NO UNITS COULD BE PLACED');
        hashDirty = true;
        hudDirty = true;
      });
    },
    onRunBenchmark: () => void openBenchmark(),
    onCopyTrace: () => {
      const speed = lockstep?.connected ? 1 : SPEED_OPTIONS[speedIdx]!;
      const targetSimHz = paused ? 0 : SIM_HZ * speed;
      const trace = profiler.exportTrace(performance.now(), targetSimHz, {
        simThread: sim.mode,
        simThreads: sim.simThreads,
        gfxQuality: renderer.getGraphicsQuality(),
        renderScale: { mode: renderScale.getMode(), ...renderer.getRenderResolution() },
        interpEnabled,
        fps: lastFps,
      });
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(trace).then(
          () => hud.showToast('COPIED TELEMETRY TRACE JSON'),
          () => hud.showToast('CLIPBOARD BLOCKED — SEE CONSOLE'),
        );
      } else {
        console.log(trace);
        hud.showToast('TRACE LOGGED TO CONSOLE');
      }
    },
    onSetGraphicsQuality: (quality) => {
      applyGraphicsQuality(quality);
      saveGraphicsQuality(quality);
    },
    onSetRenderScale: (mode) => {
      applyRenderScaleMode(mode);
      saveRenderScaleMode(mode);
    },
  });

  const applyGraphicsQuality = (quality: GraphicsQuality): void => {
    renderer.setGraphicsQuality(quality);
    particles.setCapacity(renderer.getGraphicsProfile().maxParticles);
    hud.setGraphicsQuality(quality);
  };
  applyGraphicsQuality(loadGraphicsQuality());

  const renderScale = new DynamicScaleController();
  const applyRenderScaleMode = (mode: RenderScaleMode): void => {
    renderScale.setMode(mode);
    renderer.setRenderScale(renderScale.getScale());
    hud.setRenderScaleMode(mode);
  };
  applyRenderScaleMode(loadRenderScaleMode(window.location.search));

  hud.bindKeybindEditor(inputMap);

  // Live Map & Scenario Editor controller
  const editor = new MapEditorController(sim, editorPanelEl, {
    // The edited terrain, obstacles and units themselves arrive with the next frame packet.
    onWorldChanged: ({ terrainDirty, obstaclesDirty, unitsDirty }) => {
      if (terrainDirty || obstaclesDirty) losDirty = true;
      if (terrainDirty) fowDirty = true;
      if (unitsDirty) hudDirty = true;
      hashDirty = true;
    },
    onToast: (msg, ms) => hud.showToast(msg, ms),
    onToolChanged: (tool, active) => {
      if (active) {
        hud.setModeBanner(`MAP EDITOR: ${tool.toUpperCase()} — LMB ON TERRAIN TO APPLY · ESC CLOSE`);
      } else {
        hud.setModeBanner(null);
      }
    },
  });

  // Multi-Theater Controller (Ground / Space / 4X Galaxy)
  const setTheaterMode = (mode: TheaterMode): void => {
    interpolator.reset();
    theater.setMode(mode);
    const isGround = mode === 'ground';
    btnTheaterGround.classList.toggle('active', mode === 'ground');
    btnTheaterSpace.classList.toggle('active', mode === 'space');
    btnTheaterGalaxy.classList.toggle('active', mode === 'galaxy');
    for (const sec of groundHudSections) {
      sec.classList.toggle('hidden', !isGround);
    }
    if (!isGround) {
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
    getActiveFaction: () => currentFaction,
    onToast: (msg, ms) => hud.showToast(msg, ms),
    onEscalateGround: (reason) => {
      setTheaterMode('ground');
      hud.showToast(reason, 3600);
    },
  });

  btnTheaterGround.addEventListener('click', () => setTheaterMode('ground'));
  btnTheaterSpace.addEventListener('click', () => setTheaterMode('space'));
  btnTheaterGalaxy.addEventListener('click', () => setTheaterMode('galaxy'));

  const setEditorDrawerOpen = (open: boolean): void => {
    if (open && theater.getMode() !== 'ground') setTheaterMode('ground');
    editor.setActive(open);
    btnEditor.classList.toggle('active', open);
    if (open) {
      rigDrawerOpen = false;
      rigPanelEl.classList.add('hidden');
      btnRig.classList.remove('active');
      if (profilerVisible) {
        profilerVisible = false;
        hud.setProfilerVisible(false);
        btnPerf.classList.remove('active');
      }
    }
  };

  const setRigDrawerOpen = (open: boolean): void => {
    if (open && theater.getMode() !== 'ground') setTheaterMode('ground');
    rigDrawerOpen = open;
    rigPanelEl.classList.toggle('hidden', !open);
    btnRig.classList.toggle('active', open);
    if (open) {
      if (editor.isActive()) {
        editor.setActive(false);
        btnEditor.classList.remove('active');
      }
      if (profilerVisible) {
        profilerVisible = false;
        hud.setProfilerVisible(false);
        btnPerf.classList.remove('active');
      }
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
      const asset = parseGlbPbrAsset(buffer);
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

  const syncTerrainFull = (reframeCamera: boolean): void => {
    const stats = renderer.initTerrainChunks(sim.terrainSource(), sim.heights);
    sim.releaseChunks();
    bakeMinimap();
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    if (reframeCamera) {
      camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
    }
  };

  // Audio cues and one-shot updates are consumed as each packet lands; units, VFX and order lines
  // are drawn from `sim.latestFrame` by the render loop.
  const applyFrameUpdates = (frame: FramePacket): void => {
    unitPacketSeq++;
    if (frame.deaths) wrecks.noteDeaths(frame.deaths);
    if (frame.audioCueCount > 0) {
      audio.playCues(frame.audioCues, frame.audioCueCount, camera.eye, camera.getRightAxis());
      cuesSinceFrame += frame.audioCueCount;
    }
    if (frame.stateHash !== null) lastHashTick = frame.tick;
    if (frame.hudSnapshot) {
      lastHud = frame.hudSnapshot;
      hudFresh = true;
    }
  };

  sim.onFrame = (frame) => {
    const arriveMs = performance.now();
    applyFrameUpdates(frame);
    if (frame.steps > 0) {
      newSimMs = frame.workerSimMs / frame.steps;
      smoothSimMs = smoothSimMs * 0.85 + newSimMs * 0.15;
    }

    const terrainApplyStartMs = performance.now();
    let chunksUpdated = 0;
    if (frame.chunks || frame.heights) {
      chunksUpdated = renderer.syncDirtyTerrainChunks(sim.terrainSource());
      sim.releaseChunks();
      terrainLosDirty = true;
      terrainFowDirty = true;
    }
    // Live RTS structure placement/destruction updates 3D obstacles + minimap immediately;
    // rapid crater height edits throttle minimap re-bake to 4 Hz so bombardment doesn't stall CPU.
    if (frame.obstacles) {
      renderer.uploadObstacles(frame.obstacles);
      bakeMinimap();
      minimapCraterDirty = false;
      lastMinimapBakeMs = arriveMs;
    } else if (frame.heights) {
      if (arriveMs - lastMinimapBakeMs >= MINIMAP_CRATER_BAKE_INTERVAL_MS) {
        bakeMinimap();
        minimapCraterDirty = false;
        lastMinimapBakeMs = arriveMs;
      } else {
        minimapCraterDirty = true;
      }
    }
    const terrainApplyMs = chunksUpdated > 0 || frame.obstacles ? performance.now() - terrainApplyStartMs : 0;

    profiler.recordSimPacket({
      nowMs: arriveMs,
      tick: frame.tick,
      steps: frame.steps,
      stepMs: frame.workerSimMs,
      readbackMs: frame.workerReadbackMs,
      terrainMs: frame.workerTerrainMs,
      terrainApplyMs,
      units: frame.unitCount,
      chunksUpdated,
      profile: frame.tickProfile,
    });

    if (frame.losBytes) renderer.uploadLosOverlay(frame.losBytes, sim.gridWidth, sim.gridDepth);
    if (frame.visionBytes && fowEnabled) {
      cachedVisionBytes = frame.visionBytes;
      renderer.uploadVisionOverlay(frame.visionBytes, sim.gridWidth, sim.gridDepth);
    }

    if (lockstepTurnInFlight !== null) {
      const turn = lockstepTurnInFlight;
      lockstepTurnInFlight = null;
      lockstep?.submitTurn(turn + 1, formatStateHash(sim.stateHash));
    }
  };

  sim.onWorld = (world) => {
    interpolator.reset();
    profiler.reset();
    terrainLosDirty = false;
    terrainFowDirty = false;
    minimapCraterDirty = false;
    lastMinimapBakeMs = performance.now();
    applyFrameUpdates(world);
    lastLosTick = world.tick;
    lastVisionTick = world.tick;
    particles.clear();
    wrecks.clear();
    renderer.setWrecks([]);
    syncTerrainFull(benchReframe);
  };

  sim.onError = (message) => {
    benchRunner?.cancel();
    showError('Simulation Stopped', 'The battle simulation crashed. Reload to restart it.', message);
  };

  const joinLockstep = async (player: number, seed: number): Promise<void> => {
    lockstepTurnInFlight = null;
    lockstepNeedsInitialSubmit = false;
    currentFaction = player;
    lockstepSyncs++;
    try {
      await sim.reset(BigInt(seed), player);
      lockstepNeedsInitialSubmit = true;
    } finally {
      lockstepSyncs--;
    }
  };

  const syncLockstepSnapshot = async (turn: number, bytes: Uint8Array): Promise<void> => {
    lockstepTurnInFlight = null;
    lockstepSyncs++;
    try {
      if (await restoreSnapshotBytes(bytes, 'LOCKSTEP SYNCED')) {
        lockstepNeedsInitialSubmit = false; // this turn stands in for the initial one
        lockstep?.submitTurn(turn, formatStateHash(sim.stateHash));
      }
    } finally {
      lockstepSyncs--;
    }
  };

  const sendLockstepSnapshot = async (targetPlayer: number): Promise<void> => {
    if (!lockstep) return;
    // Name the turn now: the snapshot is taken after every turn already handed to the sim.
    const turn = lockstep.pendingCommittedTurn()?.turn ?? lockstep.currentTurn;
    const snap = await sim.saveSnapshot();
    if (!snap) return;
    lockstep.sendSnapshot(targetPlayer, turn, formatStateHash(snap.stateHash), bytesToBase64(snap.bytes));
    hud.showToast(`SENT SNAPSHOT TO P${targetPlayer}`);
  };

  const reportLockstepError = (err: unknown): void => {
    hud.showToast(`LOCKSTEP SYNC ERROR: ${err instanceof Error ? err.message : String(err)}`, 4000);
  };

  lockstep = LockstepClient.maybeConnect(1, {
    onJoined: (player, seed) => {
      joinLockstep(player, seed).catch(reportLockstepError);
    },
    onTurnCommit: () => {
      // Buffered inside `lockstep` and consumed deterministically in `tickLoop` via `consumeTurn()`.
    },
    onDesync: (turn, hashes) => {
      console.error('[Bloodfront Lockstep Desync]', turn, hashes);
    },
    onToast: (msg) => hud.showToast(msg),
    onSnapshotRequested: (targetPlayer) => {
      sendLockstepSnapshot(targetPlayer).catch(reportLockstepError);
    },
    onSnapshotSync: (turn, _stateHash, snapshotBase64) => {
      if (!snapshotBase64) return;
      try {
        syncLockstepSnapshot(turn, base64ToBytes(snapshotBase64)).catch(reportLockstepError);
      } catch (err) {
        reportLockstepError(err);
      }
    },
  });

  const syncHudControls = (): void => {
    statusPill.classList.toggle('status-live', !paused);
    statusPill.classList.toggle('status-paused', paused);
    statusLabel.textContent = paused ? 'PAUSED' : 'LIVE';
    btnPlayLabel.textContent = paused ? 'PLAY' : 'PAUSE';
    btnSpeedLabel.textContent = `${SPEED_OPTIONS[speedIdx]}x`;
    btnGridLabel.textContent = GRID_MODE_LABELS[gridMode];
    btnLos.classList.toggle('active', losEnabled);
    btnOrders.classList.toggle('active', ordersEnabled);
    btnFow.classList.toggle('active', fowEnabled);
    btnPerf.classList.toggle('active', profilerVisible);
    btnAudioLabel.textContent = audio.isMuted() ? 'MUTED' : 'AUDIO';
    btnAudio.classList.toggle('active', !audio.isMuted());
  };

  const syncTelemetry = (): void => {
    telTick.textContent = sim.tick.toString();
    telUnits.textContent = sim.unitCount.toString();
    telHash.textContent = formatStateHash(sim.stateHash);
  };

  const togglePause = (): void => {
    paused = !paused;
    if (paused) hashDirty = true;
    syncHudControls();
  };

  const stepOnce = (): void => {
    audio.unlock(sim);
    paused = true;
    if (theater.getMode() !== 'ground') {
      theater.stepOnce();
      syncHudControls();
      return;
    }
    manualSteps++;
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    syncHudControls();
  };

  const resetSim = async (): Promise<void> => {
    audio.unlock(sim);
    manualSteps = 0;
    clearArmedModes();
    await sim.reset(undefined, undefined, fowEnabled);
    syncTelemetry();
  };

  const cycleSpeed = (): void => {
    speedIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    syncHudControls();
  };

  const cycleGridMode = (): void => {
    gridMode = ((gridMode + 1) % 3) as GridMode;
    renderer.setGridMode(gridMode);
    syncHudControls();
  };

  const toggleLos = (): void => {
    losEnabled = !losEnabled;
    renderer.setLosOverlayEnabled(losEnabled);
    losDirty = true;
    syncHudControls();
  };

  const toggleOrders = (): void => {
    ordersEnabled = !ordersEnabled;
    renderer.setOrderOverlayEnabled(ordersEnabled);
    syncHudControls();
  };

  const toggleFogOfWar = (): void => {
    fowEnabled = !fowEnabled;
    void sim.setFogOfWar(fowEnabled);
    renderer.setFogOfWarEnabled(fowEnabled);
    if (!fowEnabled) {
      cachedVisionBytes = null;
    }
    fowDirty = true;
    hudDirty = true;
    syncHudControls();
    hud.showToast(fowEnabled ? 'FOG OF WAR ENABLED' : 'FOG OF WAR DISABLED');
  };

  const toggleProfiler = (): void => {
    profilerVisible = !profilerVisible;
    hud.setProfilerVisible(profilerVisible);
    if (profilerVisible) {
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

  const restoreSnapshotBytes = async (bytes: Uint8Array, toastMsg = 'SNAPSHOT RESTORED'): Promise<boolean> => {
    if (!(await sim.loadSnapshot(bytes))) {
      hud.showToast('INVALID OR INCOMPATIBLE SNAPSHOT');
      return false;
    }
    clearArmedModes();
    syncTelemetry();
    hud.showToast(toastMsg);
    return true;
  };

  const toggleAudio = (): void => {
    audio.unlock(sim);
    audio.toggleMute();
    syncHudControls();
  };

  btnPlay.addEventListener('click', togglePause);
  btnStep.addEventListener('click', stepOnce);
  btnSpeed.addEventListener('click', cycleSpeed);
  btnResetSim.addEventListener('click', () => void resetSim());
  btnGrid.addEventListener('click', cycleGridMode);
  btnLos.addEventListener('click', toggleLos);
  btnOrders.addEventListener('click', toggleOrders);
  btnFow.addEventListener('click', toggleFogOfWar);
  btnPerf.addEventListener('click', toggleProfiler);
  btnBench.addEventListener('click', () => void openBenchmark());
  btnSave.addEventListener('click', () => void saveBinarySnapshot());
  btnLoadSnap.addEventListener('click', () => {
    audio.unlock(sim);
    inputLoadSnap.click();
  });
  inputLoadSnap.addEventListener('change', async () => {
    const file = inputLoadSnap.files?.[0];
    inputLoadSnap.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      await restoreSnapshotBytes(new Uint8Array(buf));
    } catch (err) {
      hud.showToast(`Snapshot load error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });
  btnAudio.addEventListener('click', toggleAudio);
  btnKeys.addEventListener('click', () => {
    audio.unlock(sim);
    hud.toggleKeybindModal();
  });

  // ============================================================================
  // Automated Hardware Benchmark
  // ============================================================================

  const captureView = () => ({
    paused, speedIdx, gridMode, losEnabled, ordersEnabled, fowEnabled, profilerVisible, showRigBones, currentFaction,
  });

  const applyView = (view: ReturnType<typeof captureView>): void => {
    ({ paused, speedIdx, gridMode, losEnabled, ordersEnabled, fowEnabled, profilerVisible, showRigBones, currentFaction } = view);
    renderer.setGridMode(gridMode);
    renderer.setLosOverlayEnabled(losEnabled);
    renderer.setOrderOverlayEnabled(ordersEnabled);
    renderer.setFogOfWarEnabled(fowEnabled);
    if (!fowEnabled) cachedVisionBytes = null;
    hud.setProfilerVisible(profilerVisible);
    btnRigBones.classList.toggle('active', showRigBones);
    if (!showRigBones) renderer.uploadRigGizmos(EMPTY_GIZMO_VERTS, 0);
    smoothSimMs = 0; // the last battle's tick cost says nothing about the next one's
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    syncHudControls();
  };

  const prepareBenchmark = async (): Promise<void> => {
    if (editor.isActive()) setEditorDrawerOpen(false);
    if (rigDrawerOpen) setRigDrawerOpen(false);
    clearArmedModes();
    if (theater.getMode() !== 'ground') setTheaterMode('ground');
    applyView({
      paused: false,
      speedIdx: SPEED_OPTIONS.indexOf(1.0),
      gridMode: 0,
      losEnabled: false,
      ordersEnabled: true,
      fowEnabled: false,
      profilerVisible: false,
      showRigBones: false,
      currentFaction: 0,
    });
    manualSteps = 0;
    accumulator = 0;
    // Snaps the camera to its default pose, which depends only on the map.
    camera.stopCinematic();
    benchReframe = true;
    try {
      await sim.reset(BENCHMARK_SEED, 0, false);
    } finally {
      benchReframe = false;
    }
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
        finalState: () => ({ hash: formatStateHash(sim.stateHash), tick: lastHashTick }),
        systemInfo: () => ({ ...system, width: canvas.width, height: canvas.height, ...readBenchScale() }),
        onProgress: (progress) => benchModal.setProgress(progress),
      });
      benchRunner = runner;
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
    syncBenchModal();

    applyView(view);
    camera.startCinematic([{ ...pose, duration: 0 }]);
    try {
      await sim.reset(BOOT_SEED, view.currentFaction, view.fowEnabled);
      if (battle && (await sim.loadSnapshot(battle.bytes))) await sim.setFogOfWar(view.fowEnabled);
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
    if (lockstep) {
      hud.showToast('BENCHMARK IS OFFLINE ONLY — IT WOULD DESYNC LOCKSTEP');
      return;
    }
    benchModal.setOpen(true);
    benchModal.setStatus('');
    syncBenchModal();
    benchModal.setSystem(benchReport?.system ?? (await readBenchSystem()));
    if (!benchReport && benchModal.isOpen()) await runBenchmark();
  };

  // ============================================================================
  // Interactive RTS Pointer Controls (Click/Box Select, Right-Click Orders, Drag-Facing)
  // ============================================================================

  let lmbDown = false;
  let editorDragging = false;
  let lmbStartX = 0;
  let lmbStartY = 0;
  let boxDragging = false;
  let lastClickMs = 0;

  let rmbDown = false;
  let rmbStartWorld: [number, number, number] | null = null;
  let rmbCurrWorld: [number, number, number] | null = null;
  let hoverWorld: [number, number, number] | null = null;
  let hoverCheckTimer = 0;

  /** Right-click in lockstep: what is under the cursor decides which command goes to the peers. */
  const orderContextLockstep = async (
    origin: [number, number, number],
    dir: [number, number, number],
    x: number,
    z: number,
    attack: boolean,
  ): Promise<void> => {
    const hovered = sim.hoverUnit(origin, dir);
    const ids = sim.selectedIds();
    const target = await hovered;
    await queueLockstepCommand(
      target !== 0n
        ? { kind: 'FocusTarget', target: target.toString() }
        : { kind: attack ? 'AttackMove' : 'Move', x, z },
      ids,
    );
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock(sim);
    if (e.button === 1 || (e.button === 0 && e.altKey)) return; // handled by camera

    if (e.button === 0) {
      const ray = camera.screenToRay(e.clientX, e.clientY);
      const ground = camera.raycastGround(ray.origin, ray.dir);

      if (editor.isActive()) {
        if (ground) {
          void editor.applyAtWorld(ground[0], ground[2], false);
          editorDragging = true;
          canvas.setPointerCapture(e.pointerId);
        }
        return;
      }

      if (armedBuildDefId !== null) {
        if (ground) {
          const defName =
            lastHud?.rts?.structure_defs?.find((d) => d.index === armedBuildDefId)?.name ?? 'FACTORY';
          dispatchCommand({
            kind: 'PlaceStructure',
            structureKind: armedBuildDefId,
            x: ground[0],
            z: ground[2],
          });
          hud.showToast(`${defName.toUpperCase()} PLACED`);
        }
        clearArmedModes();
        return;
      }

      if (armedAbility) {
        if (ground) {
          dispatchCommand({
            kind: 'CallSupport',
            asset: armedAbility.asset,
            slot: armedAbility.slot,
            x: ground[0],
            z: ground[2],
          });
          hud.showToast(`DISPATCHED ${armedAbility.label}`);
        }
        clearArmedModes();
        return;
      }

      if (attackMoveArmed) {
        if (ground) {
          dispatchCommand({ kind: 'AttackMove', x: ground[0], z: ground[2] });
        }
        clearArmedModes();
        return;
      }

      lmbDown = true;
      lmbStartX = e.clientX;
      lmbStartY = e.clientY;
      boxDragging = false;
      canvas.setPointerCapture(e.pointerId);
    } else if (e.button === 2) {
      if (armedAbility || attackMoveArmed || armedBuildDefId !== null) {
        clearArmedModes();
        return;
      }
      const ray = camera.screenToRay(e.clientX, e.clientY);
      const ground = camera.raycastGround(ray.origin, ray.dir);
      rmbDown = true;
      rmbStartWorld = ground;
      rmbCurrWorld = ground;
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const [nx, ny] = camera.clientToNdc(e.clientX, e.clientY);
    camera.updatePointerNdc(nx, ny);

    if (camera.isDragging()) return;

    if (lmbDown) {
      const dx = e.clientX - lmbStartX;
      const dy = e.clientY - lmbStartY;
      if (!boxDragging && Math.hypot(dx, dy) > 6) {
        boxDragging = true;
        marqueeEl.classList.remove('hidden');
      }
      if (boxDragging) {
        const left = Math.min(lmbStartX, e.clientX);
        const top = Math.min(lmbStartY, e.clientY);
        const w = Math.abs(dx);
        const h = Math.abs(dy);
        marqueeEl.style.left = `${left}px`;
        marqueeEl.style.top = `${top}px`;
        marqueeEl.style.width = `${w}px`;
        marqueeEl.style.height = `${h}px`;
      }
      return;
    }

    const ray = camera.screenToRay(e.clientX, e.clientY);
    hoverWorld = camera.raycastGround(ray.origin, ray.dir);

    if (editorDragging && editor.isActive() && hoverWorld) {
      void editor.applyAtWorld(hoverWorld[0], hoverWorld[2], true);
      return;
    }

    if (rmbDown) {
      rmbCurrWorld = hoverWorld;
      return;
    }

    const now = performance.now();
    if (now - hoverCheckTimer > 45) {
      hoverCheckTimer = now;
      void sim.hoverUnit(ray.origin, ray.dir);
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (e.button === 0 && editorDragging) {
      editorDragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      return;
    }
    if (e.button === 0 && lmbDown) {
      lmbDown = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

      if (boxDragging) {
        boxDragging = false;
        marqueeEl.classList.add('hidden');
        const [x0, y0] = camera.clientToNdc(lmbStartX, lmbStartY);
        const [x1, y1] = camera.clientToNdc(e.clientX, e.clientY);
        void sim.selectBox(camera.viewProj, x0, y0, x1, y1, e.shiftKey);
      } else {
        const now = performance.now();
        const isDouble = now - lastClickMs < 320;
        lastClickMs = now;
        const ray = camera.screenToRay(e.clientX, e.clientY);
        void sim.pickUnit(ray.origin, ray.dir, e.shiftKey, isDouble);
      }
      losDirty = true;
      hudDirty = true;
    } else if (e.button === 2 && rmbDown) {
      rmbDown = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

      const start = rmbStartWorld;
      const end = rmbCurrWorld;
      rmbStartWorld = null;
      rmbCurrWorld = null;

      if (start && end) {
        const dx = end[0] - start[0];
        const dz = end[2] - start[2];
        const dragDist = Math.hypot(dx, dz);
        if (dragDist >= 3.0) {
          // Right-click drag: Move + Drag-Facing orientation!
          const yaw = Math.atan2(dx, dz);
          dispatchCommand({
            kind: e.shiftKey ? 'AttackMove' : 'Move',
            x: start[0],
            z: start[2],
            yaw,
          });
        } else {
          // Right-click tap: FocusTarget if enemy clicked, else Move.
          const ray = camera.screenToRay(e.clientX, e.clientY);
          if (lockstep && lockstep.connected) {
            void orderContextLockstep(ray.origin, ray.dir, start[0], start[2], e.shiftKey);
          } else {
            void sim.orderContext(ray.origin, ray.dir, start[0], start[2], e.shiftKey);
          }
        }
        hudDirty = true;
      }
    }
  });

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
        await restoreSnapshotBytes(new Uint8Array(buf));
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
      const asset = parseGlbPbrAsset(buf);
      lastDroppedGlbAsset = asset;
      await renderer.registerPbrAsset(rigMeshSlot, asset);
      const texNote = asset.material.albedoImageBytes ? ' + PBR texture' : '';
      hud.showToast(`Loaded glTF/GLB "${file.name}"${texNote} onto slot ${rigMeshSlot}`);
    } catch (err) {
      hud.showToast(`GLB error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  // ============================================================================
  // Configurable Keyboard Shortcuts via InputActionMap
  // ============================================================================

  let lastGroupKey = -1;
  let lastGroupTime = 0;

  const armAbilityIndex = (idx: number): void => {
    if (!lastHud || idx < 0 || idx >= lastHud.abilities.length) return;
    const ab = lastHud.abilities[idx]!;
    attackMoveArmed = false;
    armedAbility = ab;
    hud.setModeBanner(`TARGETING ${ab.label} — LMB ON MAP TO LAUNCH · RMB/ESC CANCEL`);
    hudDirty = true;
  };

  window.addEventListener('keydown', (e) => {
    if (hud.isKeybindModalOpen()) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    audio.unlock(sim);

    const noMods = !e.metaKey && !e.ctrlKey && !e.altKey;

    if (e.code === 'Escape') {
      if (editor.isActive()) {
        setEditorDrawerOpen(false);
        return;
      }
      clearArmedModes();
      return;
    }

    // Ctrl+S / Cmd+S or bound saveSnapshot key (F5)
    if (((e.ctrlKey || e.metaKey) && e.code === 'KeyS') || (noMods && inputMap.matches('saveSnapshot', e))) {
      e.preventDefault();
      void saveBinarySnapshot();
      return;
    }

    if (noMods && inputMap.matches('pause', e)) {
      e.preventDefault();
      togglePause();
      return;
    }
    if (noMods && inputMap.matches('step', e)) {
      e.preventDefault();
      stepOnce();
      return;
    }
    if (inputMap.matches('resetSim', e) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) void resetSim();
      else camera.reset();
      return;
    }
    if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.code === 'KeyG') {
      e.preventDefault();
      cycleGridMode();
      return;
    }
    if (noMods && inputMap.matches('toggleFog', e)) {
      e.preventDefault();
      toggleFogOfWar();
      return;
    }
    if (noMods && inputMap.matches('toggleProfiler', e)) {
      e.preventDefault();
      toggleProfiler();
      return;
    }
    if (noMods && inputMap.matches('toggleLos', e)) {
      e.preventDefault();
      toggleLos();
      return;
    }
    if (noMods && inputMap.matches('toggleOrders', e)) {
      e.preventDefault();
      toggleOrders();
      return;
    }
    if (noMods && inputMap.matches('toggleMute', e)) {
      e.preventDefault();
      toggleAudio();
      return;
    }
    if (noMods && inputMap.matches('focus', e)) {
      e.preventDefault();
      void focusOnSelection();
      return;
    }
    if (noMods && inputMap.matches('stop', e)) {
      e.preventDefault();
      dispatchCommand({ kind: 'Stop' });
      return;
    }
    if (noMods && inputMap.matches('attackMove', e)) {
      e.preventDefault();
      armedAbility = null;
      attackMoveArmed = !attackMoveArmed;
      hud.setModeBanner(attackMoveArmed ? 'ATTACK-MOVE ARMED — CLICK MAP TO ADVANCE' : null);
      hudDirty = true;
      return;
    }

    // Alt + ability1..4 (or non-digit bound ability keys) arm orbital support slots
    for (let i = 0; i < ABILITY_ACTIONS.length; i++) {
      const action = ABILITY_ACTIONS[i]!;
      if (inputMap.matches(action, e) && (e.altKey || !e.code.startsWith('Digit'))) {
        e.preventDefault();
        armAbilityIndex(i);
        return;
      }
    }

    // Control Groups 0-9 (Ctrl+Digit assigns, Digit recalls, double-tap focuses)
    if (e.code.startsWith('Digit')) {
      const digit = Number(e.code.slice(5));
      if (Number.isInteger(digit) && digit >= 0 && digit <= 9) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          void sim.controlGroup(digit, true, false).then((n) => {
            hud.showToast(`CONTROL GROUP ${digit} ASSIGNED (${n})`);
          });
          hudDirty = true;
        } else if (!e.altKey) {
          e.preventDefault();
          const now = performance.now();
          const doubleTap = lastGroupKey === digit && now - lastGroupTime < 350;
          void sim.controlGroup(digit, false, e.shiftKey).then((n) => {
            if (n > 0 && doubleTap) return focusOnSelection();
          });
          lastGroupKey = digit;
          lastGroupTime = now;
          losDirty = true;
          hudDirty = true;
        }
      }
    }
  });

  // Initial sync & custom PBR mesh auto-loading
  syncTerrainFull(true);
  const initialSnap = sim.hudSnapshot;
  if (initialSnap) {
    lastHud = initialSnap;
    currentFaction = initialSnap.player_faction;
  }
  if (initialSnap?.rts?.fog_of_war) {
    fowEnabled = true;
    renderer.setFogOfWarEnabled(true);
    fowDirty = true;
  }
  syncHudControls();
  syncTelemetry();
  void loadCustomMeshes();

  const bridgeSim = sim.mainThreadSim;
  if (bridgeSim) {
    DevBridgeClient.maybeConnect({
      sim: () => bridgeSim,
      onToast: (msg) => hud.showToast(msg),
      onReloadRequested: () => {
        void assets.reloadAll().then(() => loadCustomMeshes());
        window.location.reload();
      },
    });
  }

  const resizeObserver = new ResizeObserver(() => {
    renderer.resize();
  });
  resizeObserver.observe(canvas);

  let lastFrameMs = performance.now();
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;
  let hudRequestMs = 0;
  let hudTimerMs = 0;

  /** Asks the sim for the next packet, with whatever overlays are due. No-op while one is in flight. */
  const requestFrame = (nowMs: number, steps: number, dtSec: number, useFastStep = true): boolean => {
    const tick = sim.tick + steps;
    const wantLos = losEnabled && (losDirty || (steps > 0 && terrainLosDirty) || tick - lastLosTick >= LOS_REFRESH_INTERVAL_TICKS);
    const wantVision = fowEnabled && (fowDirty || (steps > 0 && terrainFowDirty) || tick - lastVisionTick >= VISION_REFRESH_INTERVAL_TICKS);
    const wantHud = hudStale || nowMs - hudRequestMs >= HUD_REFRESH_INTERVAL_MS;
    const wantHash = hashDirty || tick - lastHashTick >= HASH_REFRESH_INTERVAL_TICKS;
    if (sim.inFlight) return false;

    // Clear before asking: on the main thread the packet, and what it dirties, arrives right away.
    if (wantLos) {
      losDirty = false;
      terrainLosDirty = false;
      lastLosTick = tick;
    }
    if (wantVision) {
      fowDirty = false;
      terrainFowDirty = false;
      lastVisionTick = tick;
    }
    if (wantHud) {
      hudStale = false;
      hudRequestMs = nowMs;
    }
    if (wantHash) hashDirty = false;
    return sim.requestTick({
      steps,
      dtSec,
      useFastStep,
      wantOrders: ordersEnabled,
      wantLos,
      wantVision,
      wantHud,
      wantHash,
    });
  };

  /** Advances battle time by `dt` seconds and keeps one request in flight when there is work. */
  const pumpSim = (nowMs: number, dt: number): void => {
    const inLockstep = lockstep !== null && lockstep.connected;
    if (lockstep && inLockstep && lockstepNeedsInitialSubmit && lockstepSyncs === 0) {
      lockstepNeedsInitialSubmit = false;
      lockstep.submitTurn(0, formatStateHash(sim.stateHash));
    }

    if (paused) {
      accumulator = 0;
      if (manualSteps > 0) {
        if (requestFrame(nowMs, manualSteps, 0, false)) manualSteps = 0;
      } else {
        requestFrame(nowMs, 0, dt);
      }
      return;
    }

    manualSteps = 0;
    if (lockstep && inLockstep) {
      const turnDt = SIM_DT * LOCKSTEP_TURN_TICKS;
      accumulator += dt;
      if (accumulator >= turnDt && !sim.inFlight && lockstepSyncs === 0) {
        const turn = lockstep.consumeTurn();
        if (turn) {
          accumulator -= turnDt;
          for (const cmd of turn.commands) applySimCommand(cmd);
          lockstepTurnInFlight = turn.turn;
          hudDirty = true;
          requestFrame(nowMs, LOCKSTEP_TURN_TICKS, 0, false);
          return;
        }
        accumulator = turnDt; // waiting for peer turn commit
      }
      accumulator = Math.min(accumulator, turnDt * 2);
    } else {
      // Never owe more than one packet's worth of ticks, however slow the sim is.
      accumulator = Math.min(accumulator + dt * SPEED_OPTIONS[speedIdx]!, MAX_SUBSTEPS_PER_FRAME * SIM_DT);
      const steps = planSteps(accumulator, SIM_DT, MAX_SUBSTEPS_PER_FRAME, smoothSimMs);
      if (steps > 0) {
        if (requestFrame(nowMs, steps, 0)) accumulator -= steps * SIM_DT;
        return;
      }
    }

    // Between ticks, refresh only when something the player did should show up.
    if (sim.frameStale || hudStale || (losEnabled && losDirty) || (fowEnabled && fowDirty)) {
      requestFrame(nowMs, 0, 0);
    }
  };

  const tickLoop = (nowMs: number): void => {
    if (deviceLost) return;
    const frameDeltaMs = nowMs - lastFrameMs;
    const dt = Math.min(frameDeltaMs / 1000, 0.1);
    lastFrameMs = nowMs;

    if (theater.getMode() !== 'ground') {
      theater.update(dt, paused, SPEED_OPTIONS[speedIdx]!, nowMs * 0.001);
      fpsFrames++;
      const fpsElapsed = nowMs - fpsWindowStart;
      if (fpsElapsed >= 250) {
        lastFps = Math.round((fpsFrames * 1000) / fpsElapsed);
        telFps.textContent = lastFps.toString();
        fpsFrames = 0;
        fpsWindowStart = nowMs;
      }
      requestAnimationFrame(tickLoop);
      return;
    }

    if (hudDirty) hudStale = true;
    if (minimapCraterDirty && nowMs - lastMinimapBakeMs >= MINIMAP_CRATER_BAKE_INTERVAL_MS) {
      bakeMinimap();
      minimapCraterDirty = false;
      lastMinimapBakeMs = nowMs;
    }
    pumpSim(nowMs, dt);

    const { aspect } = renderer.resize();
    camera.update(dt, aspect);
    renderer.setCameraForCulling(camera.viewProj, camera.eye);

    const renderStartMs = performance.now();

    // Upload units, VFX, and tactical overlay lines.
    const { units, unitCount, vfx, vfxCount, orderLines, orderLineCount } = sim.latestFrame;
    if (benchRunner) {
      wrecks.clear();
      renderer.setWrecks([]);
    } else {
      wrecks.ingestUnits(sim.tick, units, unitCount, RENDER_UNIT_STRIDE_FLOATS);
      renderer.setWrecks(wrecks.step(paused ? 0 : dt, particles));
    }
    if (!interpEnabled || paused || benchRunner) {
      // Show the exact tick, and start afresh later so the wait does not count as a slow tick.
      interpolator.reset();
    } else {
      // Lockstep turns ignore the speed setting.
      const speed = lockstep?.connected ? 1 : SPEED_OPTIONS[speedIdx]!;
      interpolator.ingest(units, unitCount, RENDER_UNIT_STRIDE_FLOATS, sim.tick, nowMs, (SIM_DT * 1000) / speed);
    }
    const unitAlpha = interpolator.alpha(nowMs, paused);
    const unitInterp = interpolator.packView(unitAlpha);
    const dragOverlay: DragOverlayState = {};
    if (rmbDown && rmbStartWorld && rmbCurrWorld) {
      dragOverlay.facingStart = rmbStartWorld;
      dragOverlay.facingEnd = rmbCurrWorld;
      dragOverlay.facingAttack = false;
    }
    if (editor.isActive() && hoverWorld) {
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = editor.getBrushRadius();
      dragOverlay.targetColor =
        editor.getTool() === 'lower'
          ? [0.95, 0.42, 0.34]
          : editor.getTool() === 'spawn'
            ? [0.32, 0.92, 0.62]
            : [0.96, 0.72, 0.3];
    } else if (armedBuildDefId !== null && hoverWorld) {
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = 4.5;
      dragOverlay.targetColor = [0.32, 0.92, 0.62];
    } else if (armedAbility && hoverWorld) {
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = armedAbility.payload_kind === 'strike' ? 9.5 : 5.5;
      dragOverlay.targetColor =
        armedAbility.payload_kind === 'strike' ? [1.0, 0.56, 0.22] : [0.38, 0.92, 1.0];
    }
    const packStartMs = performance.now();
    renderer.uploadUnitsAndOverlays(
      units,
      unitCount,
      orderLines,
      ordersEnabled ? orderLineCount : 0,
      dragOverlay,
      undefined,
      unitInterp,
      unitPacketSeq,
    );
    const packElapsedMs = performance.now() - packStartMs;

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
            ? resolveUnitClip(rigAsset.animations, units[b + 15] ?? 0, units[b + 7] ?? 1, units[b + 17] ?? 0)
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

    // Trigger camera trauma on heavy explosions (kind 2) & orbital sky beams (kind 6), and drive dynamic audio tension.
    let traumaImpulse = 0;
    for (let i = 0; i < vfxCount; i++) {
      const b = i * VFX_STRIDE_FLOATS;
      const alpha = vfx[b + 9] ?? 0;
      const rad = vfx[b + 10] ?? 1;
      const kind = Math.round(vfx[b + 11] ?? 0);
      if (kind === VFX_SKY_BEAM && alpha > 0.82) {
        traumaImpulse = Math.max(traumaImpulse, 0.55);
      } else if (kind === VFX_EXPLOSION && alpha > 0.85 && rad >= 1.8) {
        traumaImpulse = Math.max(traumaImpulse, 0.35);
      }
    }
    // No shake during a benchmark: every machine must draw the same view.
    if (traumaImpulse > 0 && !benchRunner) {
      camera.addTrauma(traumaImpulse);
    }

    const targetIntensity = Math.min(1, vfxCount / 18 + cuesSinceFrame / 10);
    cuesSinceFrame = 0;
    combatIntensitySmooth = combatIntensitySmooth * 0.94 + targetIntensity * 0.06;
    audio.setCombatIntensity(combatIntensitySmooth);

    particles.reactToSimVfx(vfx, vfxCount, dt, sampleHeight);
    const mergedVfx = particles.mergeWithSimVfx(vfx, vfxCount, unitAlpha);
    renderer.uploadVfx(mergedVfx.data, mergedVfx.count);
    renderer.uploadParticles(particles.takeGpuFrame());

    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, nowMs * 0.001);

    const renderElapsedMs = performance.now() - renderStartMs;
    smoothRenderMs = smoothRenderMs * 0.85 + renderElapsedMs * 0.15;

    // Prefer the GPU's hardware timestamp timer when available: `onSubmittedWorkDone` also includes
    // browser compositor / screenshot stalls that lower resolution cannot fix and that skew HUD/bench.
    const measuredGpuMs = renderer.getGpuFrameMs();
    if (measuredGpuMs !== null) {
      lastGpuMs = measuredGpuMs;
      smoothGpuMs = smoothGpuMs === 0 ? measuredGpuMs : smoothGpuMs * 0.8 + measuredGpuMs * 0.2;
      renderer.setRenderScale(renderScale.update(measuredGpuMs, nowMs));
    } else if ((profilerVisible || benchRunner || renderScale.getMode() === 'auto') && !gpuTimingInFlight) {
      gpuTimingInFlight = true;
      const gpuStartMs = performance.now();
      void renderer
        .getDevice()
        .queue.onSubmittedWorkDone()
        .then(() => {
          const gpuElapsedMs = performance.now() - gpuStartMs;
          lastGpuMs = gpuElapsedMs;
          smoothGpuMs = smoothGpuMs === 0 ? gpuElapsedMs : smoothGpuMs * 0.8 + gpuElapsedMs * 0.2;
          gpuTimingInFlight = false;
          if (renderer.getGpuFrameMs() === null) renderer.setRenderScale(renderScale.update(gpuElapsedMs, performance.now()));
        })
        .catch(() => {
          gpuTimingInFlight = false;
        });
    }

    profiler.recordRenderFrame({
      nowMs,
      tick: sim.tick,
      packMs: packElapsedMs,
      renderMs: renderElapsedMs,
      gpuMs: measuredGpuMs ?? (smoothGpuMs > 0 ? smoothGpuMs : renderElapsedMs),
      units: unitCount,
    });

    if (benchRunner) {
      const stats = renderer.getFrameStats();
      benchRunner.pushFrame(frameDeltaMs, {
        units: unitCount,
        vsyncFps: frameDeltaMs > 0 ? 1000 / frameDeltaMs : 0,
        renderMs: renderElapsedMs,
        gpuMs: lastGpuMs,
        simMs: newSimMs,
        draws: stats.drawCalls,
        gpuParticles: stats.particles,
      });
    }
    newSimMs = null;

    // Redraw the HUD immediately on user input, and whenever a fresh snapshot (~15 Hz) arrived.
    if (hudDirty || hudFresh || nowMs - hudTimerMs >= HUD_REFRESH_INTERVAL_MS) {
      hudDirty = false;
      hudFresh = false;
      hudTimerMs = nowMs;
      syncTelemetry();
      if (lastHud) {
        hud.render(
          lastHud,
          camera.getGroundFrustumCorners(),
          armedAbility,
          attackMoveArmed,
          fowEnabled ? cachedVisionBytes : null,
          sim.gridWidth,
          sim.gridDepth,
          armedBuildDefId,
          sim.latestFrame.units,
          sim.latestFrame.unitCount,
        );
      }
      if (profilerVisible) {
        const frameCostMs = Math.max(0.1, Math.max(smoothRenderMs, smoothGpuMs));
        const speed = lockstep?.connected ? 1 : SPEED_OPTIONS[speedIdx]!;
        const targetSimHz = paused ? 0 : SIM_HZ * speed;
        hud.renderProfiler({
          fps: lastFps,
          simThread: sim.mode,
          simThreads: sim.simThreads,
          simMs: smoothSimMs,
          renderMs: smoothRenderMs,
          gpuMs: smoothGpuMs > 0 ? smoothGpuMs : smoothRenderMs,
          uncappedFps: Math.round(1000 / frameCostMs),
          renderStats: renderer.getFrameStats(),
          renderScale: { mode: renderScale.getMode(), ...renderer.getRenderResolution() },
          telemetry: profiler.snapshot(nowMs, targetSimHz),
          lockstep: lockstep ? lockstep.getStats() : null,
        });
      }
    }

    fpsFrames++;
    const fpsElapsed = nowMs - fpsWindowStart;
    if (fpsElapsed >= 250) {
      lastFps = Math.round((fpsFrames * 1000) / fpsElapsed);
      telFps.textContent = lastFps.toString();
      fpsFrames = 0;
      fpsWindowStart = nowMs;
    }

    requestAnimationFrame(tickLoop);
  };

  requestAnimationFrame(tickLoop);
}

void boot();
