import { TacticalCamera } from './camera';
import { type GridMode, WebGpuRenderer } from './renderer';
import { INSTANCE_STRIDE_FLOATS, WasmSim, formatStateHash } from './wasm';

const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const MAX_SUBSTEPS_PER_FRAME = 4;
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

function sampleHeightfield(
  heights: Float32Array,
  gridSize: number,
  cellSize: number,
  originX: number,
  originZ: number,
  wx: number,
  wz: number,
): number {
  const fx = (wx - originX) / cellSize;
  const fz = (wz - originZ) / cellSize;
  const ix = Math.min(gridSize - 1, Math.max(0, Math.round(fx)));
  const iz = Math.min(gridSize - 1, Math.max(0, Math.round(fz)));
  return heights[iz * gridSize + ix] ?? 0;
}

/**
 * Detects whether the WASM sim places the terrain grid centered at (0, 0) or anchored at [0, span],
 * and whether unit Y represents ground base elevation or box center elevation.
 */
function inferCoordinateConventions(
  heights: Float32Array,
  gridSize: number,
  cellSize: number,
  instances: Float32Array,
  unitCount: number,
): { centeredOrigin: boolean; unitYOffset: number } {
  if (unitCount <= 0) {
    return { centeredOrigin: false, unitYOffset: 0.0 };
  }

  let hasNegativeXZ = false;
  for (let i = 0; i < unitCount; i++) {
    const x = instances[i * INSTANCE_STRIDE_FLOATS] ?? 0;
    const z = instances[i * INSTANCE_STRIDE_FLOATS + 2] ?? 0;
    if (x < -1.0 || z < -1.0) {
      hasNegativeXZ = true;
      break;
    }
  }

  const span = (gridSize - 1) * cellSize;
  const originX = hasNegativeXZ ? -span * 0.5 : 0;
  const originZ = hasNegativeXZ ? -span * 0.5 : 0;

  // Compare first unit's Y against terrain ground height at its (x, z)
  const ux = instances[0] ?? 0;
  const uy = instances[1] ?? 0;
  const uz = instances[2] ?? 0;
  const sy = Math.max(instances[5] ?? 1, 0.01);
  const groundY = sampleHeightfield(heights, gridSize, cellSize, originX, originZ, ux, uz);
  const deltaY = uy - groundY;

  // If unit Y is already lifted by ~0.5 * scaleY above terrain, center the unit mesh vertically.
  const unitYOffset = Math.abs(deltaY - 0.5 * sy) < Math.abs(deltaY) ? -0.5 : 0.0;
  return { centeredOrigin: hasNegativeXZ, unitYOffset };
}

async function boot(): Promise<void> {
  const canvas = requireElement<HTMLCanvasElement>('viewport');
  const telTick = requireElement<HTMLElement>('tel-tick');
  const telUnits = requireElement<HTMLElement>('tel-units');
  const telFps = requireElement<HTMLElement>('tel-fps');
  const telHash = requireElement<HTMLElement>('tel-hash');
  const statusPill = requireElement<HTMLElement>('status-pill');
  const statusLabel = requireElement<HTMLElement>('status-label');
  const btnPlay = requireElement<HTMLButtonElement>('btn-play');
  const btnPlayLabel = requireElement<HTMLElement>('btn-play-label');
  const btnStep = requireElement<HTMLButtonElement>('btn-step');
  const btnResetSim = requireElement<HTMLButtonElement>('btn-reset-sim');
  const btnGrid = requireElement<HTMLButtonElement>('btn-grid');
  const btnGridLabel = requireElement<HTMLElement>('btn-grid-label');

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
      'Could not load /bloodfront_sim.wasm. Build the Blood simulation module and reload.',
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  const camera = new TacticalCamera(canvas);
  let paused = false;
  let gridMode: GridMode = 0;
  let lastHash = sim.stateHash();

  const syncTerrainAndCamera = (reframeCamera: boolean): void => {
    const heights = sim.readHeights();
    const { view: instView, count } = sim.readInstancesView();
    const { centeredOrigin, unitYOffset } = inferCoordinateConventions(
      heights,
      sim.gridSize,
      sim.cellSize,
      instView,
      count,
    );

    const stats = renderer.uploadTerrain(heights, sim.gridSize, sim.cellSize, centeredOrigin);
    renderer.setUnitYOffset(unitYOffset);
    renderer.uploadInstances(instView, count);

    if (reframeCamera) {
      camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.span);
    }
  };

  const syncHudState = (): void => {
    statusPill.classList.toggle('status-live', !paused);
    statusPill.classList.toggle('status-paused', paused);
    statusLabel.textContent = paused ? 'PAUSED' : 'LIVE';
    btnPlayLabel.textContent = paused ? 'PLAY' : 'PAUSE';
    btnGridLabel.textContent = GRID_MODE_LABELS[gridMode];
  };

  const syncTelemetry = (unitCount: number): void => {
    telTick.textContent = sim.tick().toString();
    telUnits.textContent = unitCount.toString();
    telHash.textContent = formatStateHash(lastHash);
  };

  const togglePause = (): void => {
    paused = !paused;
    syncHudState();
  };

  const stepOnce = (): void => {
    paused = true;
    lastHash = sim.step(1);
    const { view, count } = sim.readInstancesView();
    renderer.uploadInstances(view, count);
    syncHudState();
    syncTelemetry(count);
  };

  const resetSim = (): void => {
    sim.reset();
    lastHash = sim.stateHash();
    syncTerrainAndCamera(false);
    syncTelemetry(sim.unitCount());
  };

  const cycleGridMode = (): void => {
    gridMode = ((gridMode + 1) % 3) as GridMode;
    renderer.setGridMode(gridMode);
    syncHudState();
  };

  btnPlay.addEventListener('click', togglePause);
  btnStep.addEventListener('click', stepOnce);
  btnResetSim.addEventListener('click', resetSim);
  btnGrid.addEventListener('click', cycleGridMode);

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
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
    }
  });

  syncTerrainAndCamera(true);
  syncHudState();
  syncTelemetry(sim.unitCount());

  const resizeObserver = new ResizeObserver(() => {
    renderer.resize();
  });
  resizeObserver.observe(canvas);

  let lastFrameMs = performance.now();
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;

  const tickLoop = (nowMs: number): void => {
    const dt = Math.min((nowMs - lastFrameMs) / 1000, 0.1);
    lastFrameMs = nowMs;

    if (!paused) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= SIM_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
        accumulator -= SIM_DT;
        steps++;
      }
      if (steps > 0) {
        lastHash = sim.step(steps);
        const { view, count } = sim.readInstancesView();
        renderer.uploadInstances(view, count);
        syncTelemetry(count);
      }
    } else {
      accumulator = 0;
    }

    const { aspect } = renderer.resize();
    camera.update(dt, aspect);
    renderer.render(camera.viewProj, camera.eye, nowMs * 0.001);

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
