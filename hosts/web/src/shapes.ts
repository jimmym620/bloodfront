// Shapes a game draws in the world for one frame: lines, ground rings, triangles and domes. The
// renderer draws them after the units, depth-tested and blended, in one call for the triangles and
// one for the lines. No DOM or GPU access.

/** Red, green and blue, 0..1. */
export type ShapeColor = readonly [number, number, number];
export type ShapePoint = readonly [number, number, number];

/** Floats per vertex: position, then colour and alpha, as `overlay_vs` reads them. */
export const SHAPE_VERTEX_FLOATS = 7;

export interface DomeOptions {
  /** Height of the top above the centre; the radius if left out. */
  height?: number;
  /** Sides around. */
  segments?: number;
  /** Bands from the ground to the top. */
  rings?: number;
  /** Alpha at the top, for a dome that fades upwards; `alpha` if left out. */
  topAlpha?: number;
}

/** Whether a sphere may be on screen. */
export type ShapeVisibility = (x: number, y: number, z: number, radius: number) => boolean;

/** A growing array of vertices. */
export class ShapeVertices {
  public data = new Float32Array(1024 * SHAPE_VERTEX_FLOATS);
  public count = 0;

  public push(x: number, y: number, z: number, color: ShapeColor, alpha: number): void {
    let o = this.count * SHAPE_VERTEX_FLOATS;
    if (o + SHAPE_VERTEX_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const data = this.data;
    data[o++] = x;
    data[o++] = y;
    data[o++] = z;
    data[o++] = color[0];
    data[o++] = color[1];
    data[o++] = color[2];
    data[o] = alpha;
    this.count++;
  }
}

/** Lines, rings and domes to draw for one frame, filled in `onDraw`. */
export class ShapeList {
  public readonly lines = new ShapeVertices();
  public readonly triangles = new ShapeVertices();

  /** Shapes wholly outside `visible` are dropped as they are added. */
  constructor(private readonly visible: ShapeVisibility = () => true) {}

  /** Drops every shape. Call once a frame, before adding that frame's. */
  public clear(): void {
    this.lines.count = 0;
    this.triangles.count = 0;
  }

  public line(a: ShapePoint, b: ShapePoint, color: ShapeColor, alpha = 1): void {
    const half = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 0.5;
    if (!this.visible((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5, half)) return;
    this.lines.push(a[0], a[1], a[2], color, alpha);
    this.lines.push(b[0], b[1], b[2], color, alpha);
  }

  /** A flat circle of line segments around `center`. */
  public ring(center: ShapePoint, radius: number, color: ShapeColor, alpha = 1, segments = 32): void {
    const [x, y, z] = center;
    if (segments < 3 || !this.visible(x, y, z, radius)) return;
    let px = x + radius;
    let pz = z;
    for (let i = 1; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const nx = x + Math.cos(angle) * radius;
      const nz = z + Math.sin(angle) * radius;
      this.lines.push(px, y, pz, color, alpha);
      this.lines.push(nx, y, nz, color, alpha);
      px = nx;
      pz = nz;
    }
  }

  /** A filled triangle, seen from both sides. */
  public triangle(a: ShapePoint, b: ShapePoint, c: ShapePoint, color: ShapeColor, alpha = 1): void {
    const x = (a[0] + b[0] + c[0]) / 3;
    const y = (a[1] + b[1] + c[1]) / 3;
    const z = (a[2] + b[2] + c[2]) / 3;
    const reach = Math.max(...[a, b, c].map((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z)));
    if (!this.visible(x, y, z, reach)) return;
    for (const p of [a, b, c]) this.triangles.push(p[0], p[1], p[2], color, alpha);
  }

  /** A filled half ellipsoid standing on `center`, such as a shield. */
  public dome(center: ShapePoint, radius: number, color: ShapeColor, alpha = 0.3, options: DomeOptions = {}): void {
    const [x, y, z] = center;
    const { height = radius, segments = 24, rings = 6, topAlpha = alpha } = options;
    if (segments < 3 || rings < 1 || !this.visible(x, y, z, Math.max(radius, height))) return;
    const vertex = (ring: number, side: number): void => {
      const up = (ring / rings) * Math.PI * 0.5;
      const around = (side / segments) * Math.PI * 2;
      const out = Math.cos(up) * radius;
      this.triangles.push(
        x + Math.cos(around) * out,
        y + Math.sin(up) * height,
        z + Math.sin(around) * out,
        color,
        alpha + (topAlpha - alpha) * (ring / rings),
      );
    };
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segments; s++) {
        vertex(r, s);
        vertex(r + 1, s + 1);
        vertex(r, s + 1);
        // The top band closes to a point, so it has only the one triangle a side.
        if (r + 1 === rings) continue;
        vertex(r, s);
        vertex(r + 1, s);
        vertex(r + 1, s + 1);
      }
    }
  }
}
