// Inline 16x16 stroke SVG icons (1.7px stroke). No icon fonts or emoji.

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeSvg(paths: readonly string[], solid = false): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', solid ? 'bfe-icon-solid' : 'bfe-icon');
  for (const d of paths) {
    if (d.startsWith('circle:')) {
      const [, cx, cy, r] = d.split(':');
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', cx);
      c.setAttribute('cy', cy);
      c.setAttribute('r', r);
      svg.appendChild(c);
    } else if (d.startsWith('rect:')) {
      const [, x, y, w, h] = d.split(':');
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', x);
      rect.setAttribute('y', y);
      rect.setAttribute('width', w);
      rect.setAttribute('height', h);
      svg.appendChild(rect);
    } else {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  }
  return svg;
}

export type IconName =
  | 'chevronDown'
  | 'chevronUp'
  | 'save'
  | 'undo'
  | 'redo'
  | 'play'
  | 'stop'
  | 'select'
  | 'move'
  | 'rotate'
  | 'place'
  | 'raise'
  | 'lower'
  | 'flatten'
  | 'smooth'
  | 'paint'
  | 'passage'
  | 'water'
  | 'bridge'
  | 'tunnel'
  | 'sky'
  | 'upload';

const ICON_PATHS: Record<IconName, { paths: readonly string[]; solid?: boolean }> = {
  chevronDown: { paths: ['M4 6l4 4 4-4'] },
  chevronUp: { paths: ['M4 10l4-4 4 4'] },
  save: { paths: ['M3 2h8l2 2v10H3V2z', 'M5 2v4h5V2', 'M5 10h6v4H5z'] },
  undo: { paths: ['M4 7h6a3.5 3.5 0 1 1 0 7H8', 'M6.5 4.5L4 7l2.5 2.5'] },
  redo: { paths: ['M12 7H6a3.5 3.5 0 1 0 0 7h2', 'M9.5 4.5L12 7l-2.5 2.5'] },
  play: { paths: ['M4.5 3l8.5 5-8.5 5V3z'], solid: true },
  stop: { paths: ['rect:4:4:8:8'], solid: true },
  select: { paths: ['M3 2l4 11 1.8-3.8L13 7.5 3 2z'] },
  move: { paths: ['M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2'] },
  rotate: { paths: ['M12.5 8a4.5 4.5 0 1 1-1.3-3.2', 'M12.5 2.5v3h-3'] },
  place: { paths: ['M8 3v10M3 8h10'] },
  raise: { paths: ['M2 12c2.5 0 3.5-6 6-6s3.5 6 6 6', 'M8 2v3M6.5 3.5L8 2l1.5 1.5'] },
  lower: { paths: ['M2 6c2.5 0 3.5 6 6 6s3.5-6 6-6', 'M8 2v4M6.5 4.5L8 6l1.5-1.5'] },
  flatten: { paths: ['M2 10h12', 'M5 4l3 3 3-3'] },
  smooth: { paths: ['M2 10c2-3 4-3 6 0s4 3 6 0'] },
  paint: { paths: ['M10.5 2.5l3 3-6.5 6.5H4v-3l6.5-6.5z', 'M3 13.5h10'] },
  passage: { paths: ['circle:8:8:6', 'M3.8 3.8l8.4 8.4'] },
  water: { paths: ['M2 9c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 2-1 3 0', 'M2 12.5c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 2-1 3 0'] },
  bridge: { paths: ['M2 6h12', 'M3 12c0-3 2.2-5 5-5s5 2 5 5', 'M3 6v6M13 6v6'] },
  tunnel: { paths: ['M2 12h12', 'M4.5 12V8.5a3.5 3.5 0 0 1 7 0V12', 'M2 9l2-5h8l2 5'] },
  sky: { paths: ['circle:8:8:3', 'M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1'] },
  upload: { paths: ['M8 11V3M5 6l3-3 3 3', 'M3 12v1.5h10V12'] },
};

export function createIcon(name: IconName): SVGSVGElement {
  const def = ICON_PATHS[name];
  return makeSvg(def.paths, def.solid);
}

/** Placeholder thumbnail SVG for an asset card when `preview` is null. */
export function createAssetPlaceholder(kind: 'model' | 'texture', color: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  if (kind === 'texture') {
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '54');
    svg.setAttribute('viewBox', '0 0 120 54');
    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('width', '120');
    bg.setAttribute('height', '54');
    bg.setAttribute('fill', color);
    const grid = document.createElementNS(SVG_NS, 'path');
    grid.setAttribute('d', 'M0 18h120M0 36h120M30 0v54M60 0v54M90 0v54');
    grid.setAttribute('stroke', 'rgba(255,255,255,0.14)');
    grid.setAttribute('stroke-width', '1');
    svg.append(bg, grid);
  } else {
    svg.setAttribute('width', '64');
    svg.setAttribute('height', '44');
    svg.setAttribute('viewBox', '0 0 64 44');
    const faces: readonly [string, string][] = [
      ['32,6 54,18 32,30 10,18', '0.85'],
      ['10,18 32,30 32,40 10,28', '0.55'],
      ['54,18 32,30 32,40 54,28', '0.38'],
    ];
    for (const [points, opacity] of faces) {
      const poly = document.createElementNS(SVG_NS, 'polygon');
      poly.setAttribute('points', points);
      poly.setAttribute('fill', color);
      poly.setAttribute('opacity', opacity);
      svg.appendChild(poly);
    }
  }
  return svg;
}
