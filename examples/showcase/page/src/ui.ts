// Overlay controls, opening title, captions, army strength, timeline and curtain for the showcase page.

import type { Game } from '../../../../hosts/web/src/sdk';
import { BRIDGE_SECONDS, SHOW_SECONDS, type Show, type WeatherName } from './show';

const OPENING_SECONDS = 6;
const IDLE_HIDE_MS = 3000;

const CAPTIONS: readonly (readonly [number, string])[] = [
  [2, 'Two armies, 1,500 units each'],
  [17, 'Azure attacks over the north ford'],
  [33, 'Ember attacks in the south'],
  [48, 'Both sides push onto the bridge'],
  [BRIDGE_SECONDS - 7, 'Charges set'],
  [BRIDGE_SECONDS + 1, 'The bridge is gone'],
  [134, 'The storm'],
  [181, 'Night'],
];

export function need<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing`);
  return el as T;
}

const curtain = need('curtain');
const curtainText = need('curtain-text');
const curtainHint = need('curtain-hint');
const curtainRetry = need<HTMLButtonElement>('curtain-retry');

curtainRetry.addEventListener('click', () => location.reload());

/** Show a plain status message on the loading curtain. */
export function showCurtain(text: string): void {
  curtain.setAttribute('role', 'status');
  curtain.classList.remove('is-error', 'open');
  curtainText.textContent = text;
  curtainHint.hidden = true;
  curtainRetry.hidden = true;
}

/** Hide the curtain once the valley is ready. */
export function openCurtain(): void {
  curtain.classList.add('open');
}

/** Show a readable error over the page with plain guidance when WebGPU is missing. */
export function showError(text: string, hint?: string): void {
  curtain.setAttribute('role', 'alert');
  curtain.classList.add('is-error');
  curtain.classList.remove('open');
  curtainText.textContent = text;
  if (hint) {
    curtainHint.textContent = hint;
    curtainHint.hidden = false;
  } else {
    curtainHint.hidden = true;
  }
  curtainRetry.hidden = false;
}

function formatShowTime(seconds: number): string {
  const clamped = Math.max(0, Math.min(SHOW_SECONDS, Math.floor(seconds)));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function wireUi(game: Game, show: Show, blowBridgeCommand: number): void {
  const title = need('title');
  const play = need<HTMLButtonElement>('play');
  const playLabel = need('play-label');
  const camera = need<HTMLButtonElement>('camera');
  const cameraLabel = need('camera-label');
  const more = need<HTMLButtonElement>('more');
  const bar = need('bar');
  const hour = need<HTMLInputElement>('hour');
  const weather = need('weather');
  const weatherButtons = Array.from(weather.querySelectorAll<HTMLButtonElement>('[data-weather]'));
  const bridge = need<HTMLButtonElement>('bridge');
  const clock = need('clock');
  const caption = need('caption');

  const timeline = need('timeline');
  const timelineFill = need('timeline-fill');
  const timelineHead = need('timeline-head');
  const elapsed = need('elapsed');

  const aliveEl = need('alive');
  const fpsEl = need('fps');
  const simEl = need('sim');
  const gpuEl = need('gpu');

  const nameWest = need('name-west');
  const nameEast = need('name-east');
  const countWest = need('count-west');
  const countEast = need('count-east');
  const barWest = need('bar-west');
  const barEast = need('bar-east');
  const swatchWest = need('swatch-west');
  const swatchEast = need('swatch-east');

  // Auto-fade controls after 3 s without input while the show runs.
  let idleTimer = 0;
  const barHasFocus = (): boolean => bar.contains(document.activeElement);
  const scheduleIdleFade = (): void => {
    window.clearTimeout(idleTimer);
    if (game.paused || barHasFocus() || bar.matches(':hover')) {
      document.body.classList.remove('controls-idle');
      return;
    }
    idleTimer = window.setTimeout(() => {
      if (!game.paused && !barHasFocus() && !bar.matches(':hover')) {
        document.body.classList.add('controls-idle');
      }
    }, IDLE_HIDE_MS);
  };
  const wakeControls = (): void => {
    document.body.classList.remove('controls-idle');
    scheduleIdleFade();
  };

  window.addEventListener('pointermove', wakeControls, { passive: true });
  window.addEventListener('pointerdown', wakeControls, { passive: true });
  window.addEventListener('keydown', wakeControls);
  window.addEventListener('wheel', wakeControls, { passive: true });
  bar.addEventListener('focusin', wakeControls);
  bar.addEventListener('focusout', () => window.setTimeout(scheduleIdleFade, 0));
  bar.addEventListener('pointerenter', wakeControls);
  bar.addEventListener('pointerleave', scheduleIdleFade);

  const setDirected = (on: boolean): void => {
    show.directed = on;
    camera.setAttribute('aria-pressed', String(on));
    cameraLabel.textContent = on ? 'Follow the show' : 'Free camera';
  };

  const setPlaying = (on: boolean): void => {
    game.setPaused(!on);
    play.classList.toggle('is-paused', !on);
    play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    playLabel.textContent = on ? 'Pause' : 'Play';
    if (!on) {
      document.body.classList.remove('controls-idle');
      window.clearTimeout(idleTimer);
    } else {
      scheduleIdleFade();
    }
  };

  const setWeather = (value: WeatherName): void => {
    show.weather = value;
    for (const btn of weatherButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.weather === value));
    }
  };

  const restart = async (): Promise<void> => {
    showCurtain('');
    await show.restart();
    setDirected(true);
    setPlaying(true);
    setWeather('show');
    title.classList.add('opening');
    openCurtain();
    wakeControls();
  };

  play.addEventListener('click', () => setPlaying(game.paused));
  camera.addEventListener('click', () => setDirected(!show.directed));
  more.addEventListener('click', () => {
    const open = bar.classList.toggle('extra-open');
    more.setAttribute('aria-expanded', String(open));
  });
  hour.addEventListener('input', () => (show.hour = Number(hour.value)));
  for (const btn of weatherButtons) {
    btn.addEventListener('click', () => {
      const value = btn.dataset.weather as WeatherName | undefined;
      if (value) setWeather(value);
    });
  }
  need('restart').addEventListener('click', () => void restart());
  bridge.addEventListener('click', () => {
    game.sim.gameCommandFor(0, [], blowBridgeCommand, 0n, 0, 0);
  });

  let seconds = show.seconds;
  let restarting = false;
  let lastTimelineSecond = -1;

  // Skip the opening title card if the page jumped straight into the battle (`?at=...`).
  title.classList.toggle('opening', seconds < OPENING_SECONDS);

  game.on({
    // Moving the view by hand takes over from the show.
    onPointerDown: () => {
      setDirected(false);
    },
    onKeyDown: (event) => {
      if (event.code === 'KeyH') {
        document.body.classList.toggle('bare');
      } else if (event.code === 'Space') {
        // Let focused buttons or selects handle Space themselves.
        if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLSelectElement) {
          return false;
        }
        setPlaying(game.paused);
      } else if (/^(Key[WASDQE]|Arrow)/.test(event.code)) {
        setDirected(false);
        return false;
      } else {
        return false;
      }
      event.preventDefault();
      return true;
    },
    onFrame: ({ dt }) => {
      // Smooth between ticks, and never far from the battle's own clock.
      if (!game.paused) seconds += dt * game.speed;
      if (Math.abs(seconds - show.seconds) > 0.25) seconds = show.seconds;
      show.update(seconds);

      title.classList.toggle('opening', seconds < OPENING_SECONDS);

      const line = CAPTIONS.filter(([at]) => seconds >= at).at(-1);
      const shown = line && seconds < line[0] + 5 ? line[1] : '';
      if (shown) caption.textContent = shown;
      caption.classList.toggle('shown', shown !== '');
      bridge.disabled = show.bridgeDown;

      const pct = Math.max(0, Math.min(100, (seconds / SHOW_SECONDS) * 100));
      timelineFill.style.width = `${pct.toFixed(2)}%`;
      timelineHead.style.left = `${pct.toFixed(2)}%`;

      const wholeSecond = Math.floor(seconds);
      if (wholeSecond !== lastTimelineSecond) {
        lastTimelineSecond = wholeSecond;
        const label = `${formatShowTime(seconds)} / ${formatShowTime(SHOW_SECONDS)}`;
        elapsed.textContent = label;
        timeline.setAttribute('aria-valuenow', String(Math.min(SHOW_SECONDS, Math.max(0, wholeSecond))));
        timeline.setAttribute('aria-valuetext', `${formatShowTime(seconds)} of ${formatShowTime(SHOW_SECONDS)}`);
      }

      if (show.directed && seconds >= SHOW_SECONDS && !restarting) {
        restarting = true;
        void restart().finally(() => (restarting = false));
      }
    },
  });
  game.canvas.addEventListener('wheel', () => setDirected(false), { passive: true });

  const refreshStats = (): void => {
    const { fps, simMs, gpuMs } = game.stats;
    aliveEl.textContent = game.sim.unitCount.toLocaleString('en');
    fpsEl.textContent = fps.toFixed(0);
    simEl.textContent = `${simMs.toFixed(1)} ms`;
    gpuEl.textContent = `${gpuMs.toFixed(1)} ms`;

    const factions = game.hud?.factions;
    if (factions && factions.length >= 2) {
      const west = factions[0]!;
      const east = factions[1]!;
      nameWest.textContent = west.name;
      nameEast.textContent = east.name;
      countWest.textContent = west.alive.toLocaleString('en');
      countEast.textContent = east.alive.toLocaleString('en');
      if (west.color) {
        barWest.style.backgroundColor = west.color;
        swatchWest.style.backgroundColor = west.color;
      }
      if (east.color) {
        barEast.style.backgroundColor = east.color;
        swatchEast.style.backgroundColor = east.color;
      }
      const total = west.alive + east.alive;
      const westPct = total > 0 ? (west.alive / total) * 100 : 50;
      barWest.style.width = `${westPct.toFixed(1)}%`;
      barEast.style.width = `${(100 - westPct).toFixed(1)}%`;
    }

    const now = show.hours;
    if (document.activeElement !== hour) hour.value = String(now);
    clock.textContent = `${String(Math.floor(now) % 24).padStart(2, '0')}:${String(Math.floor((now % 1) * 60)).padStart(2, '0')}`;
  };

  refreshStats();
  window.setInterval(refreshStats, 250);
  scheduleIdleFade();
}
