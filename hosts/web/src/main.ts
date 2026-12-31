import { WebAudioRuntime } from './audio';
import { DevBridgeClient } from './bridge';
import { TacticalCamera } from './camera';
import { parseGlbPbrAsset } from './gltf_pbr';
import { TacticalHud } from './hud';
import { LockstepClient } from './net';
import { VisualParticleSystem } from './particles';
import { type DragOverlayState, type GridMode, WebGpuRenderer } from './renderer';
import { type AbilitySlotHud, type HudSnapshot, WasmSim, formatStateHash } from './wasm';

const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const MAX_SUBSTEPS_PER_FRAME = 6;
const SPEED_OPTIONS = [0.5, 1.0, 2.0] as const;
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
  const btnAudio = requireElement<HTMLButtonElement>('btn-audio');
  const btnAudioLabel = requireElement<HTMLElement>('btn-audio-label');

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

  const camera = new TacticalCamera(canvas);
  const audio = new WebAudioRuntime();
  const particles = new VisualParticleSystem();

  let paused = false;
  let speedIdx = 1;
  let gridMode: GridMode = 0;
  let losEnabled = false;
  let ordersEnabled = true;
  let attackMoveArmed = false;
  let armedAbility: AbilitySlotHud | null = null;
  let lastHud: HudSnapshot | null = null;
  let lastHash = sim.stateHash();
  let terrainVersion = sim.terrainVersion();
  let cachedHeights = sim.readHeights();
  let losDirty = true;
  let hudDirty = true;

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
    hud.setModeBanner(null);
    hudDirty = true;
  };

  const hud = new TacticalHud({
    onSelectFaction: (factionIndex) => {
      audio.unlock(sim);
      sim.setPlayerFaction(factionIndex);
      clearArmedModes();
      losDirty = true;
      hudDirty = true;
    },
    onArmAbility: (slot) => {
      audio.unlock(sim);
      if (armedAbility && armedAbility.asset === slot.asset && armedAbility.slot === slot.slot) {
        clearArmedModes();
        return;
      }
      attackMoveArmed = false;
      armedAbility = slot;
      hud.setModeBanner(`TARGETING ${slot.label} — LMB ON MAP TO LAUNCH · RMB/ESC CANCEL`);
      hudDirty = true;
    },
    onActionAttackMove: () => {
      audio.unlock(sim);
      armedAbility = null;
      attackMoveArmed = !attackMoveArmed;
      hud.setModeBanner(
        attackMoveArmed ? 'ATTACK-MOVE ARMED — LMB/RMB ON MAP TO ADVANCE · ESC CANCEL' : null,
      );
      hudDirty = true;
    },
    onActionStop: () => {
      audio.unlock(sim);
      sim.orderStop();
      clearArmedModes();
    },
    onActionFocus: () => {
      audio.unlock(sim);
      focusOnSelection();
    },
    onMinimapPan: (wx, wz) => {
      camera.focusWorld(wx, sampleHeight(wx, wz), wz);
    },
    onMinimapOrder: (wx, wz) => {
      audio.unlock(sim);
      sim.orderMove(wx, wz, attackMoveArmed);
      clearArmedModes();
    },
  });

  const lockstep = LockstepClient.maybeConnect(1, {
    onJoined: (player, seed) => {
      sim.reset(BigInt(seed));
      sim.setPlayerFaction(player);
      syncTerrainFull(false);
    },
    onTurnCommit: (_turn, commands) => {
      for (const cmd of commands) {
        if (cmd.kind === 'Move' && cmd.x !== undefined && cmd.z !== undefined) {
          sim.orderMove(cmd.x, cmd.z, false);
        } else if (cmd.kind === 'AttackMove' && cmd.x !== undefined && cmd.z !== undefined) {
          sim.orderMove(cmd.x, cmd.z, true);
        } else if (cmd.kind === 'Stop') {
          sim.orderStop();
        } else if (cmd.kind === 'SetFacing' && cmd.yaw !== undefined) {
          sim.orderFacing(cmd.yaw);
        } else if (cmd.kind === 'CallSupport' && cmd.x !== undefined && cmd.z !== undefined) {
          sim.callSupport(cmd.asset ?? 0, cmd.slot ?? 0, cmd.x, cmd.z);
        }
      }
      hudDirty = true;
    },
    onDesync: (turn, hashes) => {
      console.error('[Bloodfront Lockstep Desync]', turn, hashes);
    },
    onToast: (msg) => hud.showToast(msg),
  });
  void lockstep;

  const syncTerrainFull = (reframeCamera: boolean): void => {
    cachedHeights = sim.readHeights();
    const stats = renderer.initTerrainChunks(sim, cachedHeights);
    terrainVersion = sim.terrainVersion();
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
    hudDirty = true;
    if (reframeCamera) {
      camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
    }
  };

  const syncHudControls = (): void => {
    statusPill.classList.toggle('status-live', !paused);
    statusPill.classList.toggle('status-paused', paused);
    statusLabel.textContent = paused ? 'PAUSED' : 'LIVE';
    btnPlayLabel.textContent = paused ? 'PLAY' : 'PAUSE';
    btnSpeedLabel.textContent = `${SPEED_OPTIONS[speedIdx]}x`;
    btnGridLabel.textContent = GRID_MODE_LABELS[gridMode];
    btnLos.classList.toggle('active', losEnabled);
    btnOrders.classList.toggle('active', ordersEnabled);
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
    syncHudControls();
  };

  const stepOnce = (): void => {
    audio.unlock(sim);
    paused = true;
    lastHash = sim.step(1);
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
    hudDirty = true;
    syncHudControls();
    syncTelemetry(sim.unitCount());
  };

  const resetSim = (): void => {
    audio.unlock(sim);
    sim.reset();
    particles.clear();
    lastHash = sim.stateHash();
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
  btnAudio.addEventListener('click', toggleAudio);

  // ============================================================================
  // Interactive RTS Pointer Controls (Click/Box Select, Right-Click Orders, Drag-Facing)
  // ============================================================================

  let lmbDown = false;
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

      if (armedAbility) {
        if (ground) {
          sim.callSupport(armedAbility.asset, armedAbility.slot, ground[0], ground[2]);
          hud.showToast(`DISPATCHED ${armedAbility.label}`);
        }
        clearArmedModes();
        return;
      }

      if (attackMoveArmed) {
        if (ground) {
          sim.orderMove(ground[0], ground[2], true);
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
      if (armedAbility || attackMoveArmed) {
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
          sim.orderMove(start[0], start[2], e.shiftKey, yaw);
        } else {
          // Right-click tap: FocusTarget if enemy clicked, else Move.
          const ray = camera.screenToRay(e.clientX, e.clientY);
          const hoveredTarget = sim.hoverUnit(ray.origin, ray.dir);
          const focused = hoveredTarget !== 0n ? sim.orderFocus(hoveredTarget) : 0;
          if (focused === 0) {
            sim.orderMove(start[0], start[2], e.shiftKey);
          }
        }
        hudDirty = true;
      }
    }
  });

  // Drag-and-drop custom `.glb` mesh loader onto viewport!
  canvas.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  canvas.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file || !file.name.toLowerCase().endsWith('.glb')) {
      hud.showToast('Drop a .glb (glTF 2.0 binary) mesh to override unit model');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const asset = parseGlbPbrAsset(buf);
      await renderer.registerPbrAsset(0, asset);
      const texNote = asset.material.albedoImageBytes ? ' + PBR texture' : '';
      hud.showToast(`Loaded glTF/GLB "${file.name}"${texNote} onto TrackedArmor`);
    } catch (err) {
      hud.showToast(`GLB error: ${err instanceof Error ? err.message : String(err)}`, 4000);
    }
  });

  // ============================================================================
  // Keyboard Shortcuts (Control Groups 1-9, Ability Hotkeys, Overlays, Camera)
  // ============================================================================

  let lastGroupKey = -1;
  let lastGroupTime = 0;

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    audio.unlock(sim);

    if (e.code === 'Escape') {
      clearArmedModes();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      togglePause();
    } else if (e.code === 'Period') {
      e.preventDefault();
      stepOnce();
    } else if (e.code === 'KeyR' && e.shiftKey) {
      e.preventDefault();
      resetSim();
    } else if (e.code === 'KeyR' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      camera.reset();
    } else if (e.code === 'KeyG' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      cycleGridMode();
    } else if (e.code === 'KeyL' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      toggleLos();
    } else if (e.code === 'KeyO' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      toggleOrders();
    } else if (e.code === 'KeyM' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      toggleAudio();
    } else if (e.code === 'KeyF' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      focusOnSelection();
    } else if (e.code === 'KeyX' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      sim.orderStop();
      hudDirty = true;
    } else if (e.code === 'KeyB' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      armedAbility = null;
      attackMoveArmed = !attackMoveArmed;
      hud.setModeBanner(attackMoveArmed ? 'ATTACK-MOVE ARMED — CLICK MAP TO ADVANCE' : null);
      hudDirty = true;
    } else if (e.code.startsWith('Digit')) {
      const digit = Number(e.code.slice(5));
      if (Number.isInteger(digit) && digit >= 0 && digit <= 9) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const n = sim.controlGroup(digit, true, false);
          hud.showToast(`CONTROL GROUP ${digit} ASSIGNED (${n})`);
          hudDirty = true;
        } else if (e.altKey && lastHud && digit >= 1 && digit <= lastHud.abilities.length) {
          e.preventDefault();
          const ab = lastHud.abilities[digit - 1]!;
          armedAbility = ab;
          hud.setModeBanner(`TARGETING ${ab.label} — LMB ON MAP TO LAUNCH`);
          hudDirty = true;
        } else {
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

  // Initial sync
  syncTerrainFull(true);
  syncHudControls();
  syncTelemetry(sim.unitCount());

  DevBridgeClient.maybeConnect({
    sim: () => sim,
    onToast: (msg) => hud.showToast(msg),
    onReloadRequested: () => window.location.reload(),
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

    let stepped = false;
    if (!paused) {
      accumulator += dt * SPEED_OPTIONS[speedIdx]!;
      let steps = 0;
      while (accumulator >= SIM_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
        accumulator -= SIM_DT;
        steps++;
      }
      if (steps > 0) {
        lastHash = sim.step(steps);
        stepped = true;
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
        }
      }
    } else {
      accumulator = 0;
      sim.stepVfx(dt);
    }

    const { aspect } = renderer.resize();
    camera.update(dt, aspect);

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

    // Upload units, VFX, and tactical overlay lines.
    const units = sim.readRenderUnits();
    const orderLines = ordersEnabled ? sim.readOrderLines() : { data: new Float32Array(0), count: 0 };
    const dragOverlay: DragOverlayState = {};
    if (rmbDown && rmbStartWorld && rmbCurrWorld) {
      dragOverlay.facingStart = rmbStartWorld;
      dragOverlay.facingEnd = rmbCurrWorld;
      dragOverlay.facingAttack = false;
    }
    if (armedAbility && hoverWorld) {
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = armedAbility.payload_kind === 'strike' ? 9.5 : 5.5;
      dragOverlay.targetColor =
        armedAbility.payload_kind === 'strike' ? [1.0, 0.56, 0.22] : [0.38, 0.92, 1.0];
    }
    renderer.uploadUnitsAndOverlays(units.data, units.count, orderLines.data, orderLines.count, dragOverlay);

    const simVfx = sim.readVfx();
    particles.reactToSimVfx(simVfx.data, simVfx.count, dt);
    const mergedVfx = particles.mergeWithSimVfx(simVfx.data, simVfx.count);
    renderer.uploadVfx(mergedVfx.data, mergedVfx.count);

    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, nowMs * 0.001);

    // Refresh HUD at ~15 Hz or immediately on user input.
    if (hudDirty || nowMs - hudTimerMs >= 66) {
      hudDirty = false;
      hudTimerMs = nowMs;
      syncTelemetry(units.count);
      const snap = sim.readHudSnapshot();
      if (snap) {
        lastHud = snap;
        hud.render(snap, camera.getGroundFrustumCorners(), armedAbility, attackMoveArmed);
      }
    }

    fpsFrames++;
    const fpsElapsed = nowMs - fpsWindowStart;
    if (fpsElapsed >= 250) {
      const fps = Math.round((fpsFrames * 1000) / fpsElapsed);
      telFps.textContent = fps.toString();
      fpsFrames = 0;
      fpsWindowStart = nowMs;
    }

    requestAnimationFrame(tickLoop);
  };

  requestAnimationFrame(tickLoop);
}

void boot();
