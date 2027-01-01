import { AssetManager } from './assets';
import { WebAudioRuntime } from './audio';
import { DevBridgeClient } from './bridge';
import { TacticalCamera } from './camera';
import { MapEditorController } from './editor';
import { type PbrMeshAsset, parseGlbPbrAsset } from './gltf_pbr';
import { TacticalHud } from './hud';
import { type InputAction, InputActionMap } from './input';
import {
  type CommittedNetCommand,
  LockstepClient,
  type NetCommand,
  base64ToBytes,
  bytesToBase64,
} from './net';
import { VFX_EXPLOSION, VFX_SKY_BEAM, VisualParticleSystem } from './particles';
import { type DragOverlayState, type GridMode, WebGpuRenderer } from './renderer';
import {
  type RigPreset,
  autoRigAsset,
  buildSkeletonGizmoLines,
  exportRiggedGlb,
  generateRiggedPresetGlb,
} from './rigging';
import { TheaterController, type TheaterMode } from './theaters';
import {
  type AbilitySlotHud,
  type HudSnapshot,
  RENDER_UNIT_STRIDE_FLOATS,
  SPECTATOR_FACTION,
  VFX_STRIDE_FLOATS,
  WasmSim,
  formatStateHash,
} from './wasm';

const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const MAX_SUBSTEPS_PER_FRAME = 6;
const LOCKSTEP_TURN_TICKS = 6;
const HASH_REFRESH_INTERVAL_TICKS = 15;
const SPEED_OPTIONS = [0.5, 1.0, 2.0] as const;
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
  try {
    let gpuErrorShown = false;
    renderer = await WebGpuRenderer.create(canvas, (msg) => {
      if (gpuErrorShown) return;
      gpuErrorShown = true;
      showError('WebGPU Validation Error', 'The WebGPU renderer reported a validation error.', msg);
    });
  } catch (err) {
    showError(
      'WebGPU Unavailable',
      'Bloodfront requires WebGPU to render the 3D tactical battlefield.',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  let sim: WasmSim;
  try {
    sim = await WasmSim.load('/bloodfront_sim.wasm');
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
  const assets = new AssetManager({
    gpuDevice: renderer.getDevice?.() ?? null,
    audioContext: () => audio.getAudioContext(),
  });

  let paused = false;
  let speedIdx = 1;
  let gridMode: GridMode = 0;
  let losEnabled = false;
  let ordersEnabled = true;
  let fowEnabled = false;
  let profilerVisible = false;
  let rigDrawerOpen = false;
  let showRigBones = false;
  let rigMeshSlot = 0;
  let activeRigClip = 'idle';
  let lastDroppedGlbAsset: PbrMeshAsset | null = null;
  const EMPTY_GIZMO_VERTS = new Float32Array(0);
  let currentFaction = 0;
  let attackMoveArmed = false;
  let armedAbility: AbilitySlotHud | null = null;
  let armedBuildDefId: number | null = null;
  let lastHud: HudSnapshot | null = null;
  let lastHash = sim.stateHash();
  let lastHashTick = Number(sim.tick());
  let terrainVersion = sim.terrainVersion();
  let lastObstacleCount = sim.obstacleCount();
  let cachedHeights = sim.readHeights();
  let cachedVisionBytes: Uint8Array | null = null;
  let losDirty = true;
  let fowDirty = true;
  let hudDirty = true;
  let lockstepNeedsInitialSubmit = false;
  let combatIntensitySmooth = 0;
  let lastFps = 0;
  let smoothSimMs = 0;
  let smoothRenderMs = 0;

  // Auto-load custom `.glb` PBR unit meshes declared by the loaded Blood scenario (mesh codes 16 + i).
  const loadCustomMeshes = async (): Promise<void> => {
    const uris = sim.readCustomMeshUris();
    if (uris.length === 0) return;
    await Promise.all(
      uris.map(async (uri, idx) => {
        const mesh = await assets.acquireMesh(uri, 0, idx % 5);
        await renderer.registerPbrAsset(16 + idx, mesh);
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
    const h00 = cachedHeights[at] ?? 0;
    const h10 = cachedHeights[at + 1] ?? 0;
    const h01 = cachedHeights[at + sim.gridWidth] ?? 0;
    const h11 = cachedHeights[at + sim.gridWidth + 1] ?? 0;
    const near = h00 + (h10 - h00) * fx;
    const far = h01 + (h11 - h01) * fx;
    return near + (far - near) * fz;
  };
  camera.setHeightSampler(sampleHeight);

  const focusOnSelection = (): void => {
    const c = sim.selectionCenter();
    if (c) camera.focusWorld(c[0], c[1], c[2], 78);
  };

  const clearArmedModes = (): void => {
    attackMoveArmed = false;
    armedAbility = null;
    armedBuildDefId = null;
    hud.setModeBanner(null);
    hudDirty = true;
  };

  const refreshObstacles = (): void => {
    lastObstacleCount = sim.obstacleCount();
    const obstacles = sim.readObstacles();
    renderer.uploadObstacles(obstacles);
    hud.bakeMinimapTerrain(
      cachedHeights,
      sim.gridWidth,
      sim.gridDepth,
      sim.originX,
      sim.originZ,
      sim.worldWidth,
      sim.worldDepth,
      obstacles,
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
        if (cmdFaction !== undefined) sim.orderMoveUnitsFor(cmdFaction, ids, cmd.x, cmd.z, false, cmd.yaw);
        else sim.orderMoveUnits(ids, cmd.x, cmd.z, false, cmd.yaw);
      } else {
        sim.orderMove(cmd.x, cmd.z, false, cmd.yaw);
      }
    } else if (cmd.kind === 'AttackMove' && cmd.x !== undefined && cmd.z !== undefined) {
      if (ids !== null) {
        if (cmdFaction !== undefined) sim.orderMoveUnitsFor(cmdFaction, ids, cmd.x, cmd.z, true, cmd.yaw);
        else sim.orderMoveUnits(ids, cmd.x, cmd.z, true, cmd.yaw);
      } else {
        sim.orderMove(cmd.x, cmd.z, true, cmd.yaw);
      }
    } else if (cmd.kind === 'Stop') {
      if (ids !== null) {
        if (cmdFaction !== undefined) sim.orderStopUnitsFor(cmdFaction, ids);
        else sim.orderStopUnits(ids);
      } else {
        sim.orderStop();
      }
    } else if (cmd.kind === 'SetFacing' && cmd.yaw !== undefined) {
      if (ids !== null) sim.orderFacingUnits(ids, cmd.yaw);
      else sim.orderFacing(cmd.yaw);
    } else if (cmd.kind === 'FocusTarget' && cmd.target !== undefined) {
      try {
        const targetId = BigInt(cmd.target);
        if (ids !== null) sim.orderFocusUnits(ids, targetId);
        else sim.orderFocus(targetId);
      } catch {
        // ignore invalid entity id string
      }
    } else if (cmd.kind === 'CallSupport' && cmd.x !== undefined && cmd.z !== undefined) {
      if (cmdFaction !== undefined) {
        sim.callSupportFor(cmdFaction, cmd.asset ?? 0, cmd.slot ?? 0, cmd.x, cmd.z);
      } else {
        sim.callSupport(cmd.asset ?? 0, cmd.slot ?? 0, cmd.x, cmd.z);
      }
    } else if (cmd.kind === 'PlaceStructure' && cmd.x !== undefined && cmd.z !== undefined) {
      const defId = Number(cmd.structureKind ?? 0);
      if (cmdFaction !== undefined) sim.placeStructureFor(cmdFaction, defId, cmd.x, cmd.z);
      else sim.placeStructure(defId, cmd.x, cmd.z);
      refreshObstacles();
    } else if (cmd.kind === 'QueueTrain') {
      const structure = Number(cmd.structureKind ?? 0);
      const recipe = Number(cmd.unitKind ?? 0);
      if (cmdFaction !== undefined) sim.queueTrainFor(cmdFaction, structure, recipe);
      else sim.queueTrain(structure, recipe);
    } else if (cmd.kind === 'StartResearch') {
      const tech = Number(cmd.techId ?? 0);
      if (cmdFaction !== undefined) sim.startResearchFor(cmdFaction, tech);
      else sim.startResearch(tech);
    } else if (cmd.kind === 'SetStance') {
      const stance = Number(cmd.stance ?? 0);
      if (ids !== null) {
        if (cmdFaction !== undefined) sim.setStanceUnitsFor(cmdFaction, ids, stance);
        else sim.setStanceUnits(ids, stance);
      } else {
        sim.setStance(stance);
      }
    }
  };

  let lockstep: LockstepClient | null = null;

  const dispatchCommand = (cmd: NetCommand): void => {
    if (lockstep && lockstep.connected) {
      const effectiveFaction =
        cmd.faction ?? (currentFaction === SPECTATOR_FACTION ? Math.max(0, lockstep.player) : currentFaction);
      const enriched: NetCommand = {
        ...cmd,
        entityIds: cmd.entityIds ?? sim.readSelectedIds().map((id) => id.toString()),
        faction: effectiveFaction,
      };
      lockstep.queueCommand(enriched);
    } else {
      applySimCommand(cmd);
    }
    hudDirty = true;
  };

  const hud = new TacticalHud({
    onSelectFaction: (factionIndex) => {
      audio.unlock(sim);
      currentFaction = factionIndex;
      sim.setPlayerFaction(factionIndex);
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
      focusOnSelection();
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
  });

  hud.bindKeybindEditor(inputMap);

  // Live Map & Scenario Editor controller
  const editor = new MapEditorController(sim, editorPanelEl, {
    onWorldChanged: ({ terrainDirty, obstaclesDirty, unitsDirty }) => {
      if (terrainDirty) {
        terrainVersion = sim.terrainVersion();
        renderer.syncDirtyTerrainChunks(sim);
        cachedHeights = sim.readHeights();
        hud.bakeMinimapTerrain(
          cachedHeights,
          sim.gridWidth,
          sim.gridDepth,
          sim.originX,
          sim.originZ,
          sim.worldWidth,
          sim.worldDepth,
          sim.readObstacles(),
        );
        losDirty = true;
        fowDirty = true;
      }
      if (obstaclesDirty) {
        refreshObstacles();
        losDirty = true;
      }
      if (unitsDirty) {
        hudDirty = true;
      }
      lastHash = sim.stateHash();
      lastHashTick = Number(sim.tick());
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
    const units = sim.readRenderUnits();
    for (let i = 0; i < units.count; i++) {
      const b = i * RENDER_UNIT_STRIDE_FLOATS;
      const meshCode = Math.round(units.data[b + 11] ?? 0);
      if (meshCode === slot) {
        const ux = units.data[b] ?? 0;
        const uy = units.data[b + 1] ?? 0;
        const uz = units.data[b + 2] ?? 0;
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
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'model/gltf-binary' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bloodfront_rigged_${rigPresetSelect.value || 'unit'}.glb`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      hud.showToast(`EXPORTED RIGGED .GLB (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)`);
    } catch (err) {
      hud.showToast(`Export GLB error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  const syncTerrainFull = (reframeCamera: boolean): void => {
    cachedHeights = sim.readHeights();
    const stats = renderer.initTerrainChunks(sim, cachedHeights);
    terrainVersion = sim.terrainVersion();
    lastObstacleCount = sim.obstacleCount();
    hud.bakeMinimapTerrain(
      cachedHeights,
      sim.gridWidth,
      sim.gridDepth,
      sim.originX,
      sim.originZ,
      sim.worldWidth,
      sim.worldDepth,
      sim.readObstacles(),
    );
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    if (reframeCamera) {
      camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
    }
  };

  lockstep = LockstepClient.maybeConnect(1, {
    onJoined: (player, seed) => {
      sim.reset(BigInt(seed));
      currentFaction = player;
      sim.setPlayerFaction(player);
      lastHash = sim.stateHash();
      lastHashTick = Number(sim.tick());
      lockstepNeedsInitialSubmit = true;
      syncTerrainFull(false);
    },
    onTurnCommit: () => {
      // Buffered inside `lockstep` and consumed deterministically in `tickLoop` via `consumeTurn()`.
    },
    onDesync: (turn, hashes) => {
      console.error('[Bloodfront Lockstep Desync]', turn, hashes);
    },
    onToast: (msg) => hud.showToast(msg),
    onSnapshotRequested: (targetPlayer) => {
      if (!lockstep) return;
      const bytes = sim.saveSnapshot();
      if (!bytes) return;
      const snapshotBase64 = bytesToBase64(bytes);
      lockstep.sendSnapshot(
        targetPlayer,
        lockstep.pendingCommittedTurn()?.turn ?? lockstep.currentTurn,
        formatStateHash(sim.stateHash()),
        snapshotBase64,
      );
      hud.showToast(`SENT SNAPSHOT TO P${targetPlayer}`);
    },
    onSnapshotSync: (turn, _stateHash, snapshotBase64) => {
      if (!snapshotBase64) return;
      try {
        const bytes = base64ToBytes(snapshotBase64);
        const ok = restoreSnapshotBytes(bytes, 'LOCKSTEP SYNCED');
        if (ok && lockstep) {
          lockstepNeedsInitialSubmit = false;
          lockstep.submitTurn(turn, formatStateHash(lastHash));
        }
      } catch (err) {
        hud.showToast(
          `LOCKSTEP SYNC ERROR: ${err instanceof Error ? err.message : String(err)}`,
          4000,
        );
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

  const syncTelemetry = (unitCount: number): void => {
    telTick.textContent = sim.tick().toString();
    telUnits.textContent = unitCount.toString();
    telHash.textContent = formatStateHash(lastHash);
  };

  const togglePause = (): void => {
    paused = !paused;
    if (paused) {
      lastHash = sim.stateHash();
      lastHashTick = Number(sim.tick());
    }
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
    lastHash = sim.step(1);
    lastHashTick = Number(sim.tick());
    if (sim.terrainVersion() !== terrainVersion) {
      terrainVersion = sim.terrainVersion();
      renderer.syncDirtyTerrainChunks(sim);
      cachedHeights = sim.readHeights();
      hud.bakeMinimapTerrain(
        cachedHeights,
        sim.gridWidth,
        sim.gridDepth,
        sim.originX,
        sim.originZ,
        sim.worldWidth,
        sim.worldDepth,
        sim.readObstacles(),
      );
    }
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    syncHudControls();
    syncTelemetry(sim.unitCount());
  };

  const resetSim = (): void => {
    audio.unlock(sim);
    sim.reset();
    if (fowEnabled) {
      sim.setFogOfWar(true);
    }
    particles.clear();
    lastHash = sim.stateHash();
    lastHashTick = Number(sim.tick());
    clearArmedModes();
    syncTerrainFull(false);
    syncTelemetry(sim.unitCount());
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
    sim.setFogOfWar(fowEnabled);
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

  const saveBinarySnapshot = (): void => {
    const bytes = sim.saveSnapshot();
    if (!bytes) {
      hud.showToast('SNAPSHOT EXPORT UNAVAILABLE IN THIS WASM');
      return;
    }
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bloodfront_tick_${sim.tick().toString()}.bfsnap`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const kb = Math.max(1, Math.round(bytes.byteLength / 1024));
    hud.showToast(`SAVED SNAPSHOT (${kb} KB)`);
  };

  const restoreSnapshotBytes = (bytes: Uint8Array, toastMsg = 'SNAPSHOT RESTORED'): boolean => {
    const ok = sim.loadSnapshot(bytes);
    if (!ok) {
      hud.showToast('INVALID OR INCOMPATIBLE SNAPSHOT');
      return false;
    }
    particles.clear();
    clearArmedModes();
    lastHash = sim.stateHash();
    lastHashTick = Number(sim.tick());
    syncTerrainFull(false);
    refreshObstacles();
    if (fowEnabled) {
      cachedVisionBytes = sim.readVisionOverlay();
      renderer.uploadVisionOverlay(cachedVisionBytes, sim.gridWidth, sim.gridDepth);
      fowDirty = false;
    }
    losDirty = true;
    hudDirty = true;
    syncTelemetry(sim.unitCount());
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
  btnResetSim.addEventListener('click', resetSim);
  btnGrid.addEventListener('click', cycleGridMode);
  btnLos.addEventListener('click', toggleLos);
  btnOrders.addEventListener('click', toggleOrders);
  btnFow.addEventListener('click', toggleFogOfWar);
  btnPerf.addEventListener('click', toggleProfiler);
  btnSave.addEventListener('click', saveBinarySnapshot);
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
      restoreSnapshotBytes(new Uint8Array(buf));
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

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock(sim);
    if (e.button === 1 || (e.button === 0 && e.altKey)) return; // handled by camera

    if (e.button === 0) {
      const ray = camera.screenToRay(e.clientX, e.clientY);
      const ground = camera.raycastGround(ray.origin, ray.dir);

      if (editor.isActive()) {
        if (ground) {
          editor.applyAtWorld(ground[0], ground[2], false);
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
      editor.applyAtWorld(hoverWorld[0], hoverWorld[2], true);
      return;
    }

    if (rmbDown) {
      rmbCurrWorld = hoverWorld;
      return;
    }

    const now = performance.now();
    if (now - hoverCheckTimer > 45) {
      hoverCheckTimer = now;
      sim.hoverUnit(ray.origin, ray.dir);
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
        sim.selectBox(camera.viewProj, x0, y0, x1, y1, e.shiftKey);
      } else {
        const now = performance.now();
        const isDouble = now - lastClickMs < 320;
        lastClickMs = now;
        const ray = camera.screenToRay(e.clientX, e.clientY);
        sim.pickUnit(ray.origin, ray.dir, e.shiftKey, isDouble);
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
          const hoveredTarget = sim.hoverUnit(ray.origin, ray.dir);
          if (lockstep && lockstep.connected) {
            if (hoveredTarget !== 0n) {
              dispatchCommand({ kind: 'FocusTarget', target: hoveredTarget.toString() });
            } else {
              dispatchCommand({
                kind: e.shiftKey ? 'AttackMove' : 'Move',
                x: start[0],
                z: start[2],
              });
            }
          } else {
            const focused = hoveredTarget !== 0n ? sim.orderFocus(hoveredTarget) : 0;
            if (focused === 0) {
              sim.orderMove(start[0], start[2], e.shiftKey);
            }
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
        restoreSnapshotBytes(new Uint8Array(buf));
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
      saveBinarySnapshot();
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
      if (e.shiftKey) resetSim();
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
      focusOnSelection();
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
          const n = sim.controlGroup(digit, true, false);
          hud.showToast(`CONTROL GROUP ${digit} ASSIGNED (${n})`);
          hudDirty = true;
        } else if (!e.altKey) {
          e.preventDefault();
          const n = sim.controlGroup(digit, false, e.shiftKey);
          const now = performance.now();
          if (n > 0 && lastGroupKey === digit && now - lastGroupTime < 350) {
            focusOnSelection();
          }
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
  const initialSnap = sim.readHudSnapshot();
  if (initialSnap) {
    currentFaction = initialSnap.player_faction;
  }
  if (initialSnap?.rts?.fog_of_war) {
    fowEnabled = true;
    renderer.setFogOfWarEnabled(true);
    fowDirty = true;
  }
  syncHudControls();
  syncTelemetry(sim.unitCount());
  void loadCustomMeshes();

  DevBridgeClient.maybeConnect({
    sim: () => sim,
    onToast: (msg) => hud.showToast(msg),
    onReloadRequested: () => {
      void assets.reloadAll().then(() => loadCustomMeshes());
      window.location.reload();
    },
  });

  const resizeObserver = new ResizeObserver(() => {
    renderer.resize();
  });
  resizeObserver.observe(canvas);

  let lastFrameMs = performance.now();
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;
  let hudTimerMs = 0;

  const tickLoop = (nowMs: number): void => {
    const dt = Math.min((nowMs - lastFrameMs) / 1000, 0.1);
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

    const simStartMs = performance.now();
    let stepped = false;

    if (lockstep && lockstep.connected) {
      if (lockstepNeedsInitialSubmit) {
        lockstepNeedsInitialSubmit = false;
        lockstep.submitTurn(0, formatStateHash(lastHash));
      }
      if (!paused) {
        accumulator += dt;
        const turnDt = SIM_DT * LOCKSTEP_TURN_TICKS;
        if (accumulator >= turnDt) {
          const turn = lockstep.consumeTurn();
          if (turn) {
            accumulator -= turnDt;
            for (const cmd of turn.commands) {
              applySimCommand(cmd);
            }
            lastHash = sim.step(LOCKSTEP_TURN_TICKS);
            lastHashTick = Number(sim.tick());
            lockstep.submitTurn(turn.turn + 1, formatStateHash(lastHash));
            stepped = true;
            hudDirty = true;
          } else {
            // Waiting for peer turn commit
            accumulator = turnDt;
          }
        }
      } else {
        accumulator = 0;
        sim.stepVfx(dt);
      }
    } else if (!paused) {
      accumulator += dt * SPEED_OPTIONS[speedIdx]!;
      let steps = 0;
      while (accumulator >= SIM_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
        accumulator -= SIM_DT;
        steps++;
      }
      if (steps > 0) {
        sim.stepFast(steps);
        stepped = true;
        const curTick = Number(sim.tick());
        if (curTick - lastHashTick >= HASH_REFRESH_INTERVAL_TICKS) {
          lastHash = sim.stateHash();
          lastHashTick = curTick;
        }
      }
    } else {
      accumulator = 0;
      sim.stepVfx(dt);
    }

    if (stepped) {
      if (sim.terrainVersion() !== terrainVersion) {
        terrainVersion = sim.terrainVersion();
        renderer.syncDirtyTerrainChunks(sim);
        cachedHeights = sim.readHeights();
        hud.bakeMinimapTerrain(
          cachedHeights,
          sim.gridWidth,
          sim.gridDepth,
          sim.originX,
          sim.originZ,
          sim.worldWidth,
          sim.worldDepth,
          sim.readObstacles(),
        );
        losDirty = true;
        fowDirty = true;
      }

      // Live RTS structure placement/destruction updates 3D obstacles + minimap
      const curObsCount = sim.obstacleCount();
      if (curObsCount !== lastObstacleCount) {
        lastObstacleCount = curObsCount;
        const obstacles = sim.readObstacles();
        renderer.uploadObstacles(obstacles);
        hud.bakeMinimapTerrain(
          cachedHeights,
          sim.gridWidth,
          sim.gridDepth,
          sim.originX,
          sim.originZ,
          sim.worldWidth,
          sim.worldDepth,
          obstacles,
        );
      }
    }

    const simElapsedMs = performance.now() - simStartMs;
    smoothSimMs = smoothSimMs * 0.85 + simElapsedMs * 0.15;

    const { aspect } = renderer.resize();
    camera.update(dt, aspect);
    renderer.setCameraForCulling(camera.viewProj, camera.eye);

    // Drain & play spatialized procedural audio cues from Blood WASM.
    const cues = sim.drainAudioCues();
    if (cues.count > 0) {
      audio.playCues(cues.data, cues.count, camera.eye, camera.getRightAxis());
    }

    // Update LOS overlay texture when active & dirty.
    if (losEnabled && (losDirty || (stepped && Number(sim.tick()) % 6 === 0))) {
      const losBytes = sim.readLosOverlay();
      renderer.uploadLosOverlay(losBytes, sim.gridWidth, sim.gridDepth);
      losDirty = false;
    }

    // Update Fog of War vision overlay texture when active & dirty.
    if (fowEnabled && (fowDirty || (stepped && Number(sim.tick()) % 3 === 0))) {
      const visionBytes = sim.readVisionOverlay();
      cachedVisionBytes = visionBytes;
      renderer.uploadVisionOverlay(visionBytes, sim.gridWidth, sim.gridDepth);
      fowDirty = false;
    }

    const renderStartMs = performance.now();

    // Upload units, VFX, and tactical overlay lines.
    const units = sim.readRenderUnits();
    const orderLines = ordersEnabled ? sim.readOrderLines() : { data: new Float32Array(0), count: 0 };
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
    renderer.uploadUnitsAndOverlays(units.data, units.count, orderLines.data, orderLines.count, dragOverlay);

    // Live 3D Rig Studio skeleton gizmo overlay when SHOW BONES is toggled
    if (showRigBones) {
      const rigAsset = renderer.getMeshAsset(rigMeshSlot);
      if (rigAsset) {
        const chunks: Float32Array[] = [];
        let totalFloats = 0;
        const maxGizmoUnits = 16;
        for (let i = 0; i < units.count && chunks.length < maxGizmoUnits; i++) {
          const b = i * RENDER_UNIT_STRIDE_FLOATS;
          const meshCode = Math.round(units.data[b + 11] ?? 0);
          if (meshCode !== rigMeshSlot) continue;
          const wx = units.data[b] ?? 0;
          const wy = units.data[b + 1] ?? 0;
          const wz = units.data[b + 2] ?? 0;
          const yaw = units.data[b + 3] ?? 0;
          const uScale = Math.max(units.data[b + 4] ?? 1, units.data[b + 5] ?? 1, units.data[b + 6] ?? 1);
          const part = buildSkeletonGizmoLines(rigAsset, nowMs * 0.001, [wx, wy, wz], uScale, activeRigClip, yaw);
          chunks.push(part);
          totalFloats += part.length;
        }
        if (chunks.length === 0) {
          const cx = sim.originX + sim.worldWidth * 0.5;
          const cz = sim.originZ + sim.worldDepth * 0.5;
          const part = buildSkeletonGizmoLines(rigAsset, nowMs * 0.001, [cx, sampleHeight(cx, cz), cz], 4.5, activeRigClip, 0);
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

    const simVfx = sim.readVfx();
    // Trigger camera trauma on heavy explosions (kind 2) & orbital sky beams (kind 6), and drive dynamic audio tension.
    let traumaImpulse = 0;
    for (let i = 0; i < simVfx.count; i++) {
      const b = i * VFX_STRIDE_FLOATS;
      const alpha = simVfx.data[b + 9] ?? 0;
      const rad = simVfx.data[b + 10] ?? 1;
      const kind = Math.round(simVfx.data[b + 11] ?? 0);
      if (kind === VFX_SKY_BEAM && alpha > 0.82) {
        traumaImpulse = Math.max(traumaImpulse, 0.55);
      } else if (kind === VFX_EXPLOSION && alpha > 0.85 && rad >= 1.8) {
        traumaImpulse = Math.max(traumaImpulse, 0.35);
      }
    }
    if (traumaImpulse > 0) {
      camera.addTrauma(traumaImpulse);
    }

    const targetIntensity = Math.min(1, simVfx.count / 18 + cues.count / 10);
    combatIntensitySmooth = combatIntensitySmooth * 0.94 + targetIntensity * 0.06;
    audio.setCombatIntensity(combatIntensitySmooth);

    particles.reactToSimVfx(simVfx.data, simVfx.count, dt, sampleHeight);
    const mergedVfx = particles.mergeWithSimVfx(simVfx.data, simVfx.count);
    renderer.uploadVfx(mergedVfx.data, mergedVfx.count);

    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, nowMs * 0.001);

    const renderElapsedMs = performance.now() - renderStartMs;
    smoothRenderMs = smoothRenderMs * 0.85 + renderElapsedMs * 0.15;

    // Refresh HUD at ~15 Hz or immediately on user input.
    if (hudDirty || nowMs - hudTimerMs >= 66) {
      hudDirty = false;
      hudTimerMs = nowMs;
      syncTelemetry(units.count);
      const snap = sim.readHudSnapshot();
      if (snap) {
        lastHud = snap;
        hud.render(
          snap,
          camera.getGroundFrustumCorners(),
          armedAbility,
          attackMoveArmed,
          fowEnabled ? cachedVisionBytes : null,
          sim.gridWidth,
          sim.gridDepth,
          armedBuildDefId,
        );
      }
      if (profilerVisible) {
        hud.renderProfiler({
          fps: lastFps,
          simMs: smoothSimMs,
          renderMs: smoothRenderMs,
          renderStats: renderer.getFrameStats(),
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
