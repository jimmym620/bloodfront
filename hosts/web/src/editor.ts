// Live Map & Scenario Editor Controller.
// Drives terrain sculpting (raise/lower/flatten), live obstacle placement, live unit spawning,
// and one-click scenario JSON export matching `engine/sim/loader.blood`'s schema.

import { type GroundPaint } from './ground_paint';
import { type SimClient } from './sim_client';

export type EditorTool = 'raise' | 'lower' | 'flatten' | 'obstacle' | 'spawn' | 'paint';

export interface EditorCallbacks {
  onWorldChanged: (opts: { terrainDirty: boolean; obstaclesDirty: boolean; unitsDirty: boolean }) => void;
  onToast: (msg: string, durationMs?: number) => void;
  onToolChanged?: (tool: EditorTool, active: boolean) => void;
}

interface PlacedObstacleRecord {
  cx: number;
  cz: number;
  sx: number;
  sy: number;
  sz: number;
}

interface SpawnedUnitRecord {
  archetype: number;
  faction: number;
  x: number;
  z: number;
  yaw: number;
}

export class MapEditorController {
  private readonly sim: SimClient;
  private readonly panelEl: HTMLElement;
  private readonly callbacks: EditorCallbacks;

  private active = false;
  private tool: EditorTool = 'raise';
  private brushRadius = 8;
  private brushStrength = 0.75;
  private archetypeIndex = 0;
  private factionIndex = 0;
  /** A ground layer's name, or `null` to bring back the natural ground. */
  private paintLayer: string | null = null;

  private readonly placedObstacles: PlacedObstacleRecord[] = [];
  private readonly spawnedUnits: SpawnedUnitRecord[] = [];

  constructor(sim: SimClient, panelEl: HTMLElement, callbacks: EditorCallbacks, private readonly ground: GroundPaint) {
    this.sim = sim;
    this.panelEl = panelEl;
    this.callbacks = callbacks;
    this.bindPanelControls();
    this.syncPanelUi();
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(next: boolean): void {
    this.active = next;
    this.panelEl.classList.toggle('hidden', !next);
    this.callbacks.onToolChanged?.(this.tool, this.active);
  }

  public toggle(): boolean {
    this.setActive(!this.active);
    return this.active;
  }

  public getTool(): EditorTool {
    return this.tool;
  }

  public getBrushRadius(): number {
    return this.brushRadius;
  }

  /** Applies the active editor tool at world coordinates `(wx, wz)`. */
  public async applyAtWorld(wx: number, wz: number, isDrag: boolean): Promise<boolean> {
    if (!this.active) return false;

    if (this.tool === 'paint') {
      const brush = { x: wx, z: wz, radius: this.brushRadius, strength: this.brushStrength, falloff: 0.25 };
      if (this.paintLayer === null) this.ground.erase(brush);
      else this.ground.paint({ ...brush, layer: this.paintLayer });
      return true;
    }

    if (this.tool === 'raise' || this.tool === 'lower' || this.tool === 'flatten') {
      const mode: 0 | 1 = this.tool === 'flatten' ? 1 : 0;
      const stepDelta = (isDrag ? 0.35 : 1.0) * this.brushStrength;
      const deltaH = this.tool === 'lower' ? -stepDelta : this.tool === 'raise' ? stepDelta : 0;
      const ok = await this.sim.sculptTerrain(wx, wz, this.brushRadius, deltaH, mode);
      if (ok !== 0) {
        this.callbacks.onWorldChanged({ terrainDirty: true, obstaclesDirty: false, unitsDirty: false });
        return true;
      }
      if (!isDrag) {
        this.callbacks.onToast('TERRAIN SCULPT UNAVAILABLE IN CURRENT WASM');
      }
      return false;
    }

    if (isDrag) return false;

    if (this.tool === 'obstacle') {
      const sx = Math.max(4, Math.round(this.brushRadius * 0.9));
      const sy = Math.max(2.5, Math.round(this.brushRadius * 0.45 * 10) / 10);
      const sz = sx;
      const ok = await this.sim.addObstacle(wx, wz, sx, sy, sz);
      if (ok !== 0) {
        this.placedObstacles.push({ cx: wx, cz: wz, sx, sy, sz });
        this.callbacks.onWorldChanged({ terrainDirty: false, obstaclesDirty: true, unitsDirty: false });
        this.callbacks.onToast(`OBSTACLE PLACED (${sx}x${sy}x${sz}m)`);
        return true;
      }
      this.callbacks.onToast('ADD OBSTACLE UNAVAILABLE IN CURRENT WASM');
      return false;
    }

    if (this.tool === 'spawn') {
      const archetype = this.archetypeIndex;
      const faction = this.factionIndex;
      const yaw = faction === 0 ? 0 : Math.PI;
      const id = await this.sim.spawnUnit(archetype, faction, wx, wz, yaw);
      if (id !== 0n) {
        this.spawnedUnits.push({ archetype, faction, x: wx, z: wz, yaw });
        this.callbacks.onWorldChanged({ terrainDirty: false, obstaclesDirty: false, unitsDirty: true });
        this.callbacks.onToast(`SPAWNED UNIT (ARCH ${archetype} · F${faction})`);
        return true;
      }
      this.callbacks.onToast('SPAWN UNIT UNAVAILABLE IN CURRENT WASM');
      return false;
    }

    return false;
  }

  /**
   * Builds a clean scenario JSON document matching `engine/sim/loader.blood`'s schema
   * (`armors`, `weapons`, `archetypes`, `factions`, `resources`, `techs`, `structures`)
   * plus optional `editor_map` metadata (ignored by `load_registry_json` / `load_rts_defs_json`).
   */
  public buildScenarioJson(heights: Float32Array = this.sim.heights): Record<string, unknown> {
    const roundedHeights = Array.from(heights, (h) => Math.round(h * 100) / 100);

    return {
      armors: [
        { name: 'composite_heavy', front: 120, side: 70, rear: 40, top: 30 },
        { name: 'scout_alloy', front: 45, side: 30, rear: 20, top: 15 },
        { name: 'infantry_vest', front: 12, side: 10, rear: 8, top: 8 },
      ],
      weapons: [
        {
          name: 'rail_cannon_120',
          trajectory: 'direct',
          range: 72,
          muzzle_speed: 140,
          cooldown_ticks: 48,
          damage: 42,
          penetration: 110,
          blast_radius: 2.2,
          crater_radius: 1.8,
          crater_depth: 0.45,
        },
        {
          name: 'autocannon_30',
          trajectory: 'direct',
          range: 54,
          muzzle_speed: 125,
          cooldown_ticks: 18,
          damage: 14,
          penetration: 45,
        },
        {
          name: 'siege_mortar',
          trajectory: 'arcing',
          range: 96,
          min_range: 18,
          muzzle_speed: 55,
          cooldown_ticks: 75,
          damage: 55,
          penetration: 60,
          blast_radius: 6.0,
          crater_radius: 4.5,
          crater_depth: 0.9,
          dispersion: 3.5,
        },
        {
          name: 'pulse_rifle',
          trajectory: 'direct',
          range: 36,
          muzzle_speed: 115,
          cooldown_ticks: 12,
          damage: 8,
          penetration: 16,
        },
      ],
      archetypes: [
        {
          name: 'mbt_vanguard',
          locomotion: 'vehicle',
          max_health: 220,
          speed: 8.5,
          reverse_speed: 4.2,
          turn_rate: 1.6,
          radius: 2.6,
          hull_height: 2.1,
          eye_height: 2.4,
          size: [3.6, 2.2, 5.4],
          sight_range: 80,
          armor: 'composite_heavy',
          weapon: 'rail_cannon_120',
        },
        {
          name: 'ifv_recon',
          locomotion: 'vehicle',
          max_health: 130,
          speed: 12.0,
          reverse_speed: 5.5,
          turn_rate: 2.4,
          radius: 2.0,
          hull_height: 1.8,
          eye_height: 2.1,
          size: [2.8, 1.9, 4.2],
          sight_range: 92,
          armor: 'scout_alloy',
          weapon: 'autocannon_30',
        },
        {
          name: 'artillery_spg',
          locomotion: 'vehicle',
          max_health: 120,
          speed: 6.5,
          reverse_speed: 3.0,
          turn_rate: 1.2,
          radius: 2.4,
          hull_height: 2.2,
          eye_height: 2.5,
          size: [3.2, 2.3, 5.0],
          sight_range: 70,
          armor: 'scout_alloy',
          weapon: 'siege_mortar',
        },
        {
          name: 'rifle_squad',
          locomotion: 'foot',
          max_health: 75,
          speed: 5.6,
          turn_rate: 4.5,
          radius: 1.1,
          hull_height: 1.6,
          eye_height: 1.5,
          size: [1.4, 1.7, 1.4],
          sight_range: 64,
          armor: 'infantry_vest',
          weapon: 'pulse_rifle',
        },
      ],
      factions: [
        { name: 'Vanguard', alliance: 0 },
        { name: 'Dominion', alliance: 1 },
      ],
      resources: [
        { name: 'credits', starting: 500, max_storage: 5000 },
        { name: 'alloys', starting: 250, max_storage: 2500 },
      ],
      techs: [
        {
          name: 'reactive_armor',
          research_ticks: 300,
          costs: { credits: 150, alloys: 80 },
          armor_mult: 1.18,
        },
        {
          name: 'overcharged_rails',
          research_ticks: 360,
          prereq: 'reactive_armor',
          costs: { credits: 220, alloys: 120 },
          damage_mult: 1.15,
        },
      ],
      structures: [
        {
          name: 'war_factory',
          max_health: 650,
          build_ticks: 180,
          radius: 5.0,
          supply_grant: 12,
          costs: { credits: 200, alloys: 100 },
          recipes: [
            {
              archetype: 'mbt_vanguard',
              train_ticks: 150,
              supply_cost: 3,
              costs: { credits: 120, alloys: 60 },
            },
            {
              archetype: 'ifv_recon',
              train_ticks: 105,
              supply_cost: 2,
              costs: { credits: 80, alloys: 35 },
            },
          ],
        },
      ],
      editor_map: {
        grid_width: this.sim.gridWidth,
        grid_depth: this.sim.gridDepth,
        cell_size: this.sim.cellSize,
        origin_x: this.sim.originX,
        origin_z: this.sim.originZ,
        heights: roundedHeights,
        placed_obstacles: this.placedObstacles,
        spawned_units: this.spawnedUnits,
      },
    };
  }

  public async exportScenarioJson(): Promise<void> {
    // Read back after every edit already issued, rather than from the last rendered frame.
    const doc = this.buildScenarioJson(await this.sim.readHeights());
    const text = JSON.stringify(doc, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bloodfront_scenario_t${this.sim.tick}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.callbacks.onToast('EXPORTED SCENARIO JSON');
  }

  private bindPanelControls(): void {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-editor-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.editorTool as EditorTool | undefined;
        if (!next) return;
        this.tool = next;
        this.syncPanelUi();
        this.callbacks.onToolChanged?.(this.tool, this.active);
      });
    });

    const radiusInput = this.panelEl.querySelector<HTMLInputElement>('#editor-radius');
    radiusInput?.addEventListener('input', () => {
      this.brushRadius = Math.max(2, Math.min(30, Number(radiusInput.value) || 8));
      this.syncPanelUi();
    });

    const archSelect = this.panelEl.querySelector<HTMLSelectElement>('#editor-archetype');
    archSelect?.addEventListener('change', () => {
      this.archetypeIndex = Math.max(0, Number(archSelect.value) || 0);
    });

    const facSelect = this.panelEl.querySelector<HTMLSelectElement>('#editor-faction');
    facSelect?.addEventListener('change', () => {
      this.factionIndex = Math.max(0, Number(facSelect.value) || 0);
    });

    const layerSelect = this.panelEl.querySelector<HTMLSelectElement>('#editor-layer');
    if (layerSelect) {
      const fill = (): void => {
        const chosen = layerSelect.value;
        layerSelect.replaceChildren(
          ...this.ground.layers.map(({ name }) => new Option(name.toUpperCase(), name)),
          new Option('ERASE', ''),
        );
        if (this.ground.layers.some((l) => l.name === chosen)) layerSelect.value = chosen;
        this.paintLayer = layerSelect.value || null;
      };
      fill();
      // A game may set its own layers after the editor is made
      layerSelect.addEventListener('focus', fill);
      layerSelect.addEventListener('change', () => {
        this.paintLayer = layerSelect.value || null;
      });
    }

    const btnExport = this.panelEl.querySelector<HTMLButtonElement>('#btn-editor-export');
    btnExport?.addEventListener('click', () => {
      void this.exportScenarioJson();
    });
  }

  private syncPanelUi(): void {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-editor-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.editorTool === this.tool);
    });
    const radiusVal = this.panelEl.querySelector<HTMLElement>('#editor-radius-val');
    if (radiusVal) radiusVal.textContent = `${this.brushRadius}m`;
  }
}
