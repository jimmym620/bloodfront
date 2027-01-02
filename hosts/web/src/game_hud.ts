// Puts the engine's own HUD (`TacticalHud`) on a game: selection card, radar, RTS panel, ability
// bar, faction switcher, toasts, keybinding editor and profiler panel. A game with a HUD of its own
// leaves this out and reads `game.hud` in `onHud`. Styled by `style.css`.

import { type Game, SIM_HZ } from './game';
import { pickBridge } from './decks';
import { type MinimapColors, TacticalHud } from './hud';

const STANCE_LABELS = ['Aggressive', 'Defensive', 'Hold fire'] as const;

export interface TacticalHudOptions {
  minimap?: MinimapColors;
  /** Behind the profiler panel's benchmark button. */
  onRunBenchmark?: () => void;
  /** The profiler panel was opened or closed by its key. */
  onProfilerToggled?: (visible: boolean) => void;
}

/** Puts the engine's HUD on a game. It needs `bloodfront/style.css`. */
export function attachTacticalHud(game: Game, options: TacticalHudOptions = {}) {
  const unlock = (): void => game.audio.unlock(game.sim);
  let profilerVisible = false;

  const hud: TacticalHud = new TacticalHud(
    {
      onSelectFaction: (faction) => {
        unlock();
        game.setFaction(faction);
      },
      onArmAbility: (slot) => {
        unlock();
        const armed = game.armed.ability;
        if (armed && armed.asset === slot.asset && armed.slot === slot.slot) game.clearArmed();
        else game.armAbility(slot);
      },
      onActionAttackMove: () => {
        unlock();
        game.toggleAttackMove();
      },
      onActionStop: () => {
        unlock();
        game.dispatch({ kind: 'Stop' });
        game.clearArmed();
      },
      onActionFocus: () => {
        unlock();
        void game.focusOnSelection();
      },
      onSetStance: (stance) => {
        unlock();
        game.dispatch({ kind: 'SetStance', stance });
        game.toast(`Stance: ${STANCE_LABELS[stance]}`);
      },
      onArmBuildStructure: (defId) => {
        unlock();
        if (game.armed.buildDefId === defId) game.clearArmed();
        else game.armBuild(defId);
      },
      onQueueTrain: (structureIndex, recipeIndex) => {
        unlock();
        game.dispatch({ kind: 'QueueTrain', structureKind: structureIndex, unitKind: recipeIndex });
      },
      onStartResearch: (techIndex) => {
        unlock();
        game.dispatch({ kind: 'StartResearch', techId: techIndex });
      },
      onMinimapPan: (x, z) => {
        game.camera.focusWorld(x, game.sampleSurface(x, z), z);
      },
      onMinimapOrder: (x, z) => {
        unlock();
        // Onto the bridge, where the map shows one
        const bridge = pickBridge(game.sim.layers.decks, [x, 1e4, z], [0, -1, 0]);
        game.dispatch(game.moveOrder(bridge ?? [x, game.sampleSurface(x, z), z], game.armed.attackMove));
        game.clearArmed();
      },
      onSpawnStressUnits: (countPerSide) => game.spawnStressWave(countPerSide),
      onRunBenchmark: options.onRunBenchmark,
      onCopyTrace: () => {
        const trace = game.exportTrace();
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(trace).then(
            () => hud.showToast('Copied telemetry trace JSON'),
            () => hud.showToast('Clipboard blocked — see console'),
          );
        } else {
          console.log(trace);
          hud.showToast('Trace logged to console');
        }
      },
      onSetGraphicsQuality: (quality) => game.setGraphicsQuality(quality),
      onSetRenderScale: (mode) => game.setRenderScaleMode(mode),
    },
    options.minimap,
  );

  const setProfilerVisible = (visible: boolean): void => {
    profilerVisible = visible;
    hud.setProfilerVisible(visible);
    game.measureGpu = visible;
  };

  const bakeMinimap = (): void => {
    const { sim } = game;
    hud.bakeMinimapTerrain(
      sim.heights,
      sim.gridWidth,
      sim.gridDepth,
      sim.originX,
      sim.originZ,
      sim.worldWidth,
      sim.worldDepth,
      sim.obstacles,
      sim.layers,
    );
  };

  const syncSettings = (): void => {
    hud.setGraphicsQuality(game.renderer.getGraphicsQuality());
    hud.setRenderScaleMode(game.renderScale.getMode());
  };

  const renderProfiler = (): void => {
    const { fps, simMs, renderMs, gpuMs } = game.stats;
    const frameCostMs = Math.max(0.1, Math.max(renderMs, gpuMs));
    const targetSimHz = game.paused ? 0 : SIM_HZ * game.effectiveSpeed;
    hud.renderProfiler({
      fps,
      simThread: game.sim.mode,
      simThreads: game.sim.simThreads,
      simMs,
      renderMs,
      gpuMs: gpuMs > 0 ? gpuMs : renderMs,
      uncappedFps: Math.round(1000 / frameCostMs),
      renderStats: game.renderer.getFrameStats(),
      renderScale: { mode: game.renderScale.getMode(), ...game.renderer.getRenderResolution() },
      telemetry: game.profiler.snapshot(performance.now(), targetSimHz),
      lockstep: game.match ? game.match.client.getStats() : null,
    });
  };

  game.on({
    onToast: (message, durationMs) => hud.showToast(message, durationMs),
    onModeBanner: (text) => hud.setModeBanner(text),
    onStateChange: syncSettings,
    onMapChanged: bakeMinimap,
    pointerBlocked: () => hud.isKeybindModalOpen(),
    onHud: (snapshot) => {
      if (snapshot) {
        const { ability, attackMove, buildDefId } = game.armed;
        const { units, unitCount } = game.sim.latestFrame;
        hud.render(
          snapshot,
          game.camera.getGroundFrustumCorners(),
          ability,
          attackMove,
          game.visionBytes,
          game.sim.gridWidth,
          game.sim.gridDepth,
          buildDefId,
          units,
          unitCount,
        );
      }
      if (profilerVisible) renderProfiler();
    },
    onKeyDown: (e) => {
      // The keybinding editor takes every key while it is open.
      if (hud.isKeybindModalOpen()) return true;
      if (e.metaKey || e.ctrlKey || e.altKey || !game.inputMap.matches('toggleProfiler', e)) return false;
      e.preventDefault();
      setProfilerVisible(!profilerVisible);
      options.onProfilerToggled?.(profilerVisible);
      return true;
    },
  });

  hud.bindKeybindEditor(game.inputMap);
  syncSettings();
  bakeMinimap();

  return {
    hud,
    setProfilerVisible,
    get profilerVisible(): boolean {
      return profilerVisible;
    },
  };
}
