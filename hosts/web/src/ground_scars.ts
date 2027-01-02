// Shelling that turns the ground to mud for good, by painting into the ground paint (`ground_paint.ts`).
// Only drawn: the simulation neither knows of it nor changes.

import type { Blast, GroundHeight } from './bodies';
import type { GroundPaint, GroundSnapshot } from './ground_paint';

/** What `GroundScars` paints. */
export interface GroundScarOptions {
  /** Name of the ground layer that shelled ground turns into. `mud` if left out, which the engine's layers have. */
  layer?: string;
  /** How far one blast at its centre moves the ground to that layer, 0 to 1. 0.45 if left out. */
  strength?: number;
  /** Radius of the scar as a share of the blast's. 0.65 if left out. */
  reach?: number;
}

/** Side of the squares of paint kept from before the first scar, in texels. */
const TILE = 32;
/** Seconds between two paintings, as each is sent to the GPU. */
const PAINT_EVERY = 0.25;
/** Blasts below this radius leave nothing. */
const SMALLEST = 1.5;
/** Blasts waiting to be painted; more than these in a quarter of a second add nothing. */
const MAX_WAITING = 256;

export class GroundScars {
  private readonly waiting: Blast[] = [];
  /** The paint as it was before the first scar, by tile. */
  private readonly before = new Map<string, GroundSnapshot>();
  private version = -1;
  private since = PAINT_EVERY;
  private seed = 0x517cc1b7;
  private warned = false;

  constructor(private readonly ground: GroundPaint, private readonly options: GroundScarOptions = {}) {}

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }

  /** Takes the blasts of a frame, such as `particles.blasts`: those near the ground will scar it. */
  public note(blasts: readonly Blast[], height: GroundHeight): void {
    for (const blast of blasts) {
      if (blast.radius < SMALLEST || this.waiting.length >= MAX_WAITING) continue;
      if (blast.y - height(blast.x, blast.z) > blast.radius * 0.5) continue;
      this.waiting.push({ ...blast });
    }
  }

  /** Paints what is waiting, at most four times a second. */
  public step(dtSec: number): void {
    this.since += dtSec;
    if (this.since < PAINT_EVERY || this.waiting.length === 0) return;
    this.since = 0;
    const map = this.ground.map;
    const layer = this.options.layer ?? 'mud';
    if (!map || !this.ground.layers.some((l) => l.name === layer)) {
      if (map && !this.warned) console.warn(`[Bloodfront] No ground layer "${layer}" to scar the ground with.`);
      this.warned ||= map !== null;
      this.waiting.length = 0;
      return;
    }
    // Another map has other paint: nothing to bring back
    if (this.version !== this.ground.mapVersion) this.before.clear();
    this.version = this.ground.mapVersion;

    const { strength = 0.45, reach = 0.65 } = this.options;
    for (const { x, z, radius } of this.waiting) {
      const scar = radius * reach;
      // A few uneven patches, as a round stamp looks like one
      for (let k = 0; k < 4; k++) {
        const angle = this.random() * Math.PI * 2;
        const off = k === 0 ? 0 : scar * (0.4 + this.random() * 0.5);
        const brush = {
          x: x + Math.cos(angle) * off, z: z + Math.sin(angle) * off,
          radius: k === 0 ? scar : scar * (0.3 + this.random() * 0.35),
          layer, strength: k === 0 ? strength : strength * 0.75, falloff: 0.7,
        };
        this.keep(brush.x, brush.z, brush.radius);
        this.ground.paint(brush);
      }
    }
    this.waiting.length = 0;
  }

  /** Takes the scars away, as when another battle starts. Paint of the game's own over them goes too. */
  public clear(): void {
    this.waiting.length = 0;
    if (this.version === this.ground.mapVersion) for (const snapshot of this.before.values()) this.ground.restore(snapshot);
    this.before.clear();
  }

  private keep(x: number, z: number, radius: number): void {
    const { map, texel } = this.ground;
    const size = TILE * texel;
    for (let tx = Math.floor((x - radius - map!.originX) / size); tx <= Math.floor((x + radius - map!.originX) / size); tx++) {
      for (let tz = Math.floor((z - radius - map!.originZ) / size); tz <= Math.floor((z + radius - map!.originZ) / size); tz++) {
        const key = `${tx},${tz}`;
        if (this.before.has(key) || tx < 0 || tz < 0 || tx * TILE >= this.ground.width || tz * TILE >= this.ground.depth) continue;
        this.before.set(key, this.ground.snapshot({
          x0: map!.originX + tx * size, z0: map!.originZ + tz * size,
          x1: map!.originX + (tx + 1) * size, z1: map!.originZ + (tz + 1) * size,
        }));
      }
    }
  }
}
