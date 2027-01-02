// The showcase page: starts the battle, dresses the valley and runs the show. Everything here uses the
// engine as a game would, through `sdk.ts`.

import { BIOME_THEMES, type BiomeTheme, GameStartError, createGame } from '../../../../hosts/web/src/sdk';
import { paintGround } from './ground';
import { drawRotors } from './rotors';
import { buildScenery } from './scenery';
import { Show, TICKS_PER_SECOND } from './show';
import { need, openCurtain, showError, wireUi } from './ui';

/** The engine's temperate valley under a clearer, brighter sky. */
const THEME = {
  ...BIOME_THEMES.temperate,
  sunDir: [0.5, 0.62, 0.46],
  sunRadiance: [3.5, 3.15, 2.62],
  skyZenith: [0.075, 0.17, 0.36],
  skyHorizon: [0.3, 0.42, 0.55],
  fogColor: [0.27, 0.35, 0.42],
  groundBounce: [0.045, 0.05, 0.046],
  defaultGridMode: 2,
  fogStart: 220,
  fogEnd: 900,
  nightLight: 0.22,
  clouds: 0.34,
  unitRim: 0.2,
  mist: { density: 0.00045, height: 26, level: -0.8 },
  horizon: { mountains: 420, level: 1 },
  waterShallow: [0.06, 0.1, 0.082],
  waterDeep: [0.018, 0.036, 0.038],
} satisfies BiomeTheme;

/** The showcase's one command, see `rules.blood`. */
const BLOW_BRIDGE = 1;

const WEBGPU_HINT = 'Open this page in a recent Chrome, Edge, Safari or Firefox with hardware acceleration turned on.';

try {
  const game = await createGame({
    canvas: need<HTMLCanvasElement>('viewport'),
    wasmUrl: 'bloodfront_sim.wasm',
    theme: THEME,
    // Only the bridge shakes the view, see `show.ts`.
    cameraShake: false,
    camera: { minPitch: 0.16, minDistance: 14, maxDistance: 420, far: 1400, pickDistance: 1000 },
    hooks: {
      onDraw: (draw) => drawRotors(game, draw),
      onError: (title, message) =>
        showError(`${title}: ${message}`, /webgpu|gpu|adapter|device/i.test(`${title} ${message}`) ? WEBGPU_HINT : undefined),
    },
  });
  game.setPaused(true);
  game.setOrderLines(false);
  game.measureGpu = true;
  const [, scenery] = await Promise.all([paintGround(game), buildScenery(game)]);
  const show = new Show(game, scenery);
  // For trying things in the browser's console, and for scripts that take pictures.
  Object.assign(window, { game, show });
  // `?at=110` starts that many seconds into the show.
  const start = Math.round(Number(new URLSearchParams(location.search).get('at') ?? 0) * TICKS_PER_SECOND);
  for (let i = 0; i < start; i++) game.step();
  while (game.sim.tick < start) await new Promise((done) => setTimeout(done, 50));
  game.setPaused(false);
  wireUi(game, show, BLOW_BRIDGE);
  openCurtain();
} catch (err) {
  const text = err instanceof Error ? err.message : String(err);
  if (err instanceof GameStartError && err.stage === 'gpu') {
    showError(`This page needs a browser with WebGPU. ${text}`, WEBGPU_HINT);
  } else {
    showError(`The valley did not load. ${text}`);
  }
  if (!(err instanceof GameStartError)) throw err;
}
