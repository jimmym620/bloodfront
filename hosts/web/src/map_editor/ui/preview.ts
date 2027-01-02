// Standalone preview entry point for hosts/web/editor-preview.html.
// Mounts createEditorShell with createFakeSession, a sample DataFieldTable, and a simple
// 2D tactical canvas inside `shell.viewport` so every panel can be exercised in Chrome.

import { type MapObject } from '../map_document';
import { createFakeSession } from './fake_session';
import { createEditorShell, type DataFieldTable } from './shell';

export const PREVIEW_DATA_FIELDS: DataFieldTable = {
  archetypes: [
    { key: 'name', label: 'ID', kind: 'text', group: 'Identity and combat' },
    { key: 'move_type', label: 'Movement type', kind: 'enum', group: 'Identity and combat', options: ['vehicle', 'infantry', 'air', 'naval'] },
    { key: 'max_health', label: 'Max health', kind: 'integer', group: 'Identity and combat', unit: 'hp', min: 1, step: 10 },
    { key: 'armor', label: 'Armour profile', kind: 'ref', group: 'Identity and combat', refSection: 'armors' },
    { key: 'weapon', label: 'Primary weapon', kind: 'ref', group: 'Identity and combat', refSection: 'weapons' },
    { key: 'speed', label: 'Forward speed', kind: 'number', group: 'Mobility and sensors', unit: 'm/s', min: 0, step: 0.5 },
    { key: 'reverse_speed', label: 'Reverse speed', kind: 'number', group: 'Mobility and sensors', unit: 'm/s', min: 0, step: 0.5 },
    { key: 'turn_rate', label: 'Turn rate', kind: 'number', group: 'Mobility and sensors', unit: '°/s', min: 1, step: 5 },
    { key: 'radius', label: 'Collision radius', kind: 'number', group: 'Mobility and sensors', unit: 'm', min: 0.2, step: 0.1 },
    { key: 'hull_height', label: 'Hull height', kind: 'number', group: 'Mobility and sensors', unit: 'm', min: 0.2, step: 0.1 },
    { key: 'sight_range', label: 'Sight range', kind: 'number', group: 'Mobility and sensors', unit: 'm', min: 5, step: 5 },
    { key: 'cost_credits', label: 'Credit cost', kind: 'integer', group: 'Economy and production', optional: true, unit: 'cr', min: 0, step: 10 },
    { key: 'pop_cost', label: 'Population', kind: 'integer', group: 'Economy and production', optional: true, unit: 'pop', min: 0, step: 1 },
  ],
  weapons: [
    { key: 'name', label: 'ID', kind: 'text', group: 'Ballistics' },
    { key: 'damage', label: 'Damage', kind: 'number', group: 'Ballistics', unit: 'hp', min: 1, step: 5 },
    { key: 'range', label: 'Range', kind: 'number', group: 'Ballistics', unit: 'm', min: 5, step: 5 },
    { key: 'reload_ticks', label: 'Reload time', kind: 'integer', group: 'Ballistics', unit: 'ticks', min: 1, step: 3 },
    { key: 'armor_pierce', label: 'Armour penetration', kind: 'number', group: 'Ballistics', unit: 'mm', min: 0, step: 5 },
    { key: 'splash_radius', label: 'Splash radius', kind: 'number', group: 'Area effect', optional: true, unit: 'm', min: 0, step: 0.5 },
  ],
  armors: [
    { key: 'name', label: 'ID', kind: 'text', group: 'Plate thickness' },
    { key: 'front', label: 'Front', kind: 'number', group: 'Plate thickness', unit: 'mm', min: 0, step: 5 },
    { key: 'side', label: 'Side', kind: 'number', group: 'Plate thickness', unit: 'mm', min: 0, step: 5 },
    { key: 'rear', label: 'Rear', kind: 'number', group: 'Plate thickness', unit: 'mm', min: 0, step: 5 },
    { key: 'top', label: 'Top', kind: 'number', group: 'Plate thickness', unit: 'mm', min: 0, step: 5 },
  ],
  structures: [
    { key: 'name', label: 'ID', kind: 'text', group: 'Building' },
    { key: 'max_health', label: 'Max health', kind: 'integer', group: 'Building', unit: 'hp', min: 1, step: 50 },
    { key: 'armor', label: 'Armour profile', kind: 'ref', group: 'Building', refSection: 'armors' },
    { key: 'footprint_x', label: 'Footprint width', kind: 'number', group: 'Building', unit: 'm', min: 1, step: 1 },
    { key: 'footprint_z', label: 'Footprint depth', kind: 'number', group: 'Building', unit: 'm', min: 1, step: 1 },
    { key: 'sight_range', label: 'Sight range', kind: 'number', group: 'Sensors', optional: true, unit: 'm', min: 5, step: 5 },
  ],
};

function createPlaceholderSlot(title: string, note: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'bfe-panel-body';
  const box = document.createElement('div');
  box.className = 'bfe-empty-state';
  const s = document.createElement('strong');
  s.textContent = title;
  const p = document.createElement('span');
  p.textContent = note;
  box.append(s, p);
  wrap.appendChild(box);
  return wrap;
}

const session = createFakeSession();
const root = document.getElementById('app');
if (!root) throw new Error('#app not found');

const shell = createEditorShell(
  root,
  session,
  {
    fx: createPlaceholderSlot('FX slot mounted', 'Hosted particle_editor.ts panel renders here.'),
    rigging: createPlaceholderSlot('Rigging slot mounted', 'Hosted rigging.ts panel renders here.'),
  },
  PREVIEW_DATA_FIELDS,
);

// Simple 2D isometric preview canvas mounted inside `shell.viewport`
const canvas = document.createElement('canvas');
canvas.style.width = '100%';
canvas.style.height = '100%';
canvas.style.display = 'block';
shell.viewport.appendChild(canvas);

function drawPreview() {
  const rect = shell.viewport.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const doc = session.document;
  const hours = doc.environment.hours ?? 14;
  const night = hours < 6 || hours > 20 ? 0.55 : hours < 8 || hours > 17.5 ? 0.8 : 1;

  ctx.fillStyle = '#0a1017';
  ctx.fillRect(0, 0, w, h);

  const mapSize = 256;
  const scale = Math.min(w / 320, h / 250);
  const cx = w / 2;
  const cy = h / 2;
  const toScreen = (wx: number, wz: number): [number, number] => {
    const dx = (wx - mapSize / 2) * scale;
    const dz = (wz - mapSize / 2) * scale;
    return [cx + dx * 0.92 + dz * 0.22, cy + dz * 0.72 - dx * 0.14];
  };

  // Ground quad
  const corners = [toScreen(0, 0), toScreen(mapSize, 0), toScreen(mapSize, mapSize), toScreen(0, mapSize)];
  ctx.beginPath();
  ctx.moveTo(corners[0][0], corners[0][1]);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i][0], corners[i][1]);
  ctx.closePath();
  const gR = Math.round(45 * night);
  const gG = Math.round(62 * night);
  const gB = Math.round(42 * night);
  ctx.fillStyle = `rgb(${gR}, ${gG}, ${gB})`;
  ctx.fill();
  ctx.strokeStyle = '#263648';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  for (let g = 32; g < mapSize; g += 32) {
    const a = toScreen(g, 0);
    const b = toScreen(g, mapSize);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
    const c = toScreen(0, g);
    const d = toScreen(mapSize, g);
    ctx.beginPath();
    ctx.moveTo(c[0], c[1]);
    ctx.lineTo(d[0], d[1]);
    ctx.stroke();
  }

  // Water river channel
  if (doc.water !== null) {
    const r0 = toScreen(96, 0);
    const r1 = toScreen(116, 0);
    const r2 = toScreen(184, mapSize);
    const r3 = toScreen(164, mapSize);
    ctx.beginPath();
    ctx.moveTo(r0[0], r0[1]);
    ctx.lineTo(r1[0], r1[1]);
    ctx.lineTo(r2[0], r2[1]);
    ctx.lineTo(r3[0], r3[1]);
    ctx.closePath();
    ctx.fillStyle = `rgba(42, 108, 152, ${0.85 * night})`;
    ctx.fill();
  }

  // Objects
  const drawObj = (o: MapObject) => {
    const selected = session.selection.has(o.id);
    if ('from' in o) {
      const a = toScreen(o.from[0], o.from[2]);
      const b = toScreen(o.to[0], o.to[2]);
      ctx.save();
      ctx.strokeStyle = o.kind === 'bridge' ? '#68798a' : '#8b9aab';
      if (o.kind === 'tunnel') ctx.setLineDash([5, 4]);
      ctx.lineWidth = Math.max(4, o.width * scale * 0.55);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      if (selected) {
        ctx.setLineDash([]);
        ctx.strokeStyle = '#4cc9f0';
        ctx.lineWidth = 2;
        ctx.stroke();
        for (const pt of [a, b]) {
          ctx.fillStyle = '#4cc9f0';
          ctx.beginPath();
          ctx.arc(pt[0], pt[1], 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      return;
    }

    const [sx, sy] = toScreen(o.x, o.z);
    ctx.save();
    ctx.translate(sx, sy);
    if (selected) {
      ctx.strokeStyle = '#4cc9f0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, 14, 10, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (o.kind === 'unit') {
      ctx.fillStyle = o.faction === 'Dominion' ? '#d96352' : '#4cc9f0';
      ctx.fillRect(-7, -5, 14, 10);
      ctx.strokeStyle = '#0a1017';
      ctx.lineWidth = 1;
      ctx.strokeRect(-7, -5, 14, 10);
    } else if (o.kind === 'structure') {
      ctx.fillStyle = '#334559';
      ctx.fillRect(-10, -8, 20, 16);
      ctx.strokeStyle = o.faction === 'Dominion' ? '#d96352' : '#4cc9f0';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-10, -8, 20, 16);
    } else if (o.kind === 'obstacle') {
      ctx.fillStyle = '#7c8896';
      ctx.fillRect(-6, -3, 12, 6);
    } else {
      ctx.fillStyle = '#4d734b';
      ctx.beginPath();
      ctx.arc(0, 0, 6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  for (const o of doc.objects) drawObj(o);

  // Brush circle preview for terrain/paint tools
  if (['raise', 'lower', 'flatten', 'smooth', 'paint'].includes(session.tool) && session.cursor) {
    const [bx, by] = toScreen(session.cursor.x, session.cursor.z);
    ctx.strokeStyle = '#4cc9f0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(bx, by, session.settings.radius * scale, session.settings.radius * scale * 0.72, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Fog / rain overlay
  if (doc.environment.weather.fog > 0) {
    ctx.fillStyle = `rgba(175, 195, 210, ${doc.environment.weather.fog * 0.35})`;
    ctx.fillRect(0, 0, w, h);
  }
}

session.subscribe(() => drawPreview());
window.addEventListener('resize', drawPreview);
requestAnimationFrame(drawPreview);

// Expose handle for automated browser verification
(window as unknown as { __editorPreview: { session: typeof session; shell: typeof shell } }).__editorPreview = {
  session,
  shell,
};
