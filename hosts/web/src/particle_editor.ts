// The FX editor: changes particle effects while the battle runs, and saves and loads them as JSON.
// It only builds effect data (`particle_effects.ts`); the game uses the same data without the editor.

import {
  DEFAULT_PARTICLE_EFFECTS,
  LAYER_CHOICES,
  LAYER_LIMITS,
  MAX_EFFECT_DEPTH,
  parseParticleEffect,
  type Gradient,
  type ParticleEffect,
  type ParticleEffects,
  type ParticleLayer,
} from './particle_effects';
import { layerDefaults, sampleCurve } from './particle_styles';
import type { ParticleEmitter, VisualParticleSystem } from './particles';

type LayerKey = keyof ParticleLayer;
type NumberKey = keyof typeof LAYER_LIMITS;
/** The effects a layer can hold. */
type Part = 'trail' | 'onHit' | 'onEnd';
const PARTS: ReadonlyArray<readonly [part: Part, name: string, title: string]> = [
  ['trail', 'trail', 'What this layer leaves on its way'],
  ['onHit', 'ground hit', 'What appears where it hits the ground'],
  ['onEnd', 'end', 'What appears where its life runs out'],
];

/** Sliders by section: key, label, slider range and step. Typed numbers may go to the field's own limits. */
const SECTIONS: ReadonlyArray<{ title: string; fields: ReadonlyArray<readonly [key: NumberKey, label: string, low: number, high: number, step: number]> }> = [
  {
    title: 'Emission',
    fields: [
      ['count', 'Burst', 0, 64, 1], ['rate', 'Per second', 0, 400, 1], ['life', 'Life (s)', 0.05, 8, 0.05], ['delay', 'Delay (s)', 0, 3, 0.05],
      ['spread', 'Shape radius (m)', 0, 10, 0.05], ['height', 'Start height (m)', 0, 10, 0.05],
    ],
  },
  {
    title: 'Speed (m/s)',
    fields: [['outward', 'Outward', 0, 25, 0.1], ['rise', 'Upward', -5, 25, 0.1], ['forward', 'Forward', 0, 40, 0.1], ['cone', 'Cone (°)', 0, 90, 1]],
  },
  {
    title: 'Forces',
    fields: [
      ['gravity', 'Gravity', -10, 25, 0.1], ['drag', 'Drag', 0, 8, 0.05], ['wind', 'Wind share', 0, 1, 0.05], ['turbulence', 'Turbulence (m/s)', 0, 6, 0.05],
      ['turbulenceSize', 'Swirl size (m)', 0.2, 12, 0.1], ['bounciness', 'Bounciness', 0, 1, 0.01], ['friction', 'Ground friction', 0, 1, 0.01],
    ],
  },
  {
    title: 'Look',
    fields: [
      ['size', 'Size start → end (m)', 0, 5, 0.01], ['glow', 'Brightness', 0, 6, 0.05], ['burn', 'Stays alight (share of life)', 0.05, 1.5, 0.05], ['shade', 'Shade variation', 0, 1, 0.01],
      ['spin', 'Spin (°/s)', -720, 720, 5], ['stretch', 'Stretch (s)', 0, 0.3, 0.005],
    ],
  },
];

const NEW_LAYER: ParticleLayer = {
  look: 'smoke', count: 6, spread: 0.4, outward: [0.5, 2], rise: [1, 3], size: [0.4, 1.6], life: [1, 2], color: [0.5, 0.5, 0.5], gravity: -0.4, drag: 1.2,
};

const NEW_RIBBON: ParticleLayer = { look: 'ribbon', count: 1, size: [0.12, 0.4], life: [1, 1], color: [0.7, 0.7, 0.7], gravity: -0.4, drag: 1.5 };

/** A first layer for an effect within a layer. */
function firstLayer(part: Part, isBorn: boolean): ParticleLayer {
  if (part !== 'trail') return { ...NEW_LAYER, size: [0.1, 0.5], life: [0.4, 0.8] };
  return isBorn ? { ...NEW_RIBBON } : { ...NEW_LAYER, count: 0, rate: 20, size: [0.1, 0.4], life: [0.4, 0.8] };
}

/** The sliders that do something for a ribbon; the rest of a layer is about single particles. */
const RIBBON_FIELDS: ReadonlySet<string> = new Set(['life', 'gravity', 'drag', 'wind', 'turbulence', 'turbulenceSize', 'size', 'glow']);

/** Starting points that show what the system does beyond the engine's own effects. */
export const PRESETS: Readonly<Record<string, ParticleEffect>> = {
  'spark fountain': [
    { look: 'streak', count: 0, rate: 220, forward: [9, 15], cone: 14, size: [0.06, 0.02], life: [0.9, 1.8], color: [1, 0.72, 0.28], shade: 0.2, gravity: 12, drag: 0.3, collide: 'bounce', bounciness: 0.45 },
    { look: 'glow', count: 0, rate: 10, spread: 0.1, size: [0.5, 0.7], life: [0.15, 0.3], color: [1, 0.6, 0.2], gravity: 0, drag: 0 },
  ],
  'energy swirl': [
    { look: 'glow', count: 0, rate: 320, shape: 'ring', spread: 1.8, rise: [1.5, 4], size: [0.14, 0.05], life: [1, 2.2], gravity: -2, drag: 0.6, turbulence: 4, turbulenceSize: 2.4, color: [1, 1, 1], colorCurve: [[0, 0.3, 1, 1], [0.5, 0.3, 0.5, 1], [1, 0.9, 0.2, 1]], opacityCurve: [[0, 0], [0.1, 1], [0.7, 0.8], [1, 0]], glow: 2 },
  ],
  fireworks: [
    {
      look: 'spark', count: 3, rise: [14, 18], outward: [1, 5], size: [0.14, 0.1], life: [1.0, 1.2], color: [1, 0.8, 0.5], gravity: 8, drag: 0.1,
      trail: [{ look: 'ribbon', count: 1, size: [0.1, 0.02], life: [0.6, 0.6], color: [1, 0.6, 0.25], gravity: 0, drag: 0, blend: 'add' }],
      onEnd: [
        { look: 'heat', count: 1, size: [1, 3], life: [0.5, 0.7], gravity: 0, drag: 0 },
        {
          look: 'spark', count: 40, shape: 'ball', spread: 0.2, forward: [5, 9], cone: 180, size: [0.11, 0.05], life: [0.9, 1.5], color: [0.35, 0.75, 1], shade: 0.3, gravity: 4, drag: 1.2,
          trail: [{ look: 'ribbon', count: 1, size: [0.06, 0.01], life: [0.45, 0.45], gravity: 0, drag: 0, blend: 'add' }],
        },
      ],
    },
  ],
  'dust storm': [
    { look: 'smoke', count: 20, rate: 24, shape: 'box', spread: 9, size: [1.5, 3.5], life: [2.5, 5], color: [0.62, 0.52, 0.38], shade: 0.15, gravity: 0, drag: 0.8, wind: 3, turbulence: 2.5, turbulenceSize: 5, collide: 'slide', opacityCurve: [[0, 0], [0.3, 0.5], [0.7, 0.45], [1, 0]] },
  ],
};

/** What an effect file holds. */
export function effectToJson(name: string, effect: ParticleEffect): string {
  return `${JSON.stringify({ name, layers: effect }, null, 2)}\n`;
}

/** Reads an effect file, or a bare list of layers. Throws with the reason if it is not one. */
export function effectFromJson(text: string): { name: string; effect: ParticleEffect } {
  const data = JSON.parse(text) as unknown;
  const file = Array.isArray(data) ? { layers: data as unknown } : ((data ?? {}) as { name?: unknown; layers?: unknown });
  const name = 'name' in file && typeof file.name === 'string' ? file.name.slice(0, 40) : 'imported';
  return { name, effect: parseParticleEffect(file.layers, 'layers') };
}

/** Seconds from the start of an effect until its last burst particle, and what that sets off, is gone. */
export function effectSeconds(effect: ParticleEffect): number {
  const after = (layer: ParticleLayer): number => Math.max(0, ...[...(layer.onHit ?? []), ...(layer.onEnd ?? [])].map(lasts));
  const lasts = (layer: ParticleLayer): number => layer.life[1] + (layer.delay?.[1] ?? 0) + after(layer);
  return Math.max(0.5, ...effect.map(lasts));
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label: string, title: string, onClick: () => void, className = 'ctrl-btn'): HTMLButtonElement {
  const node = make('button', className, label);
  node.type = 'button';
  node.title = title;
  node.addEventListener('click', onClick);
  return node;
}

const toHex = (rgb: readonly number[]): string =>
  `#${rgb.slice(0, 3).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`;
const fromHex = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => Math.round((parseInt(hex.slice(i, i + 2), 16) / 255) * 1000) / 1000) as [number, number, number];

export interface ParticleEditorHooks {
  /** Where to play the effect: a point on the ground in view. */
  getSpot: () => readonly [x: number, y: number, z: number];
  onToast: (message: string, ms?: number) => void;
  download: (data: string, type: string, filename: string) => void;
  /** Hands a picture to the renderer under a name. */
  registerTexture: (name: string, picture: ImageBitmapSource) => Promise<void>;
}

export class ParticleEditor {
  /** Effects being worked on by name: the engine's own, the presets and imported ones. */
  private readonly effects = new Map<string, ParticleEffect>();
  private name = 'explosion';
  private selected = 0;
  /** The way to the effect being edited, from layer to layer. Empty: the effect itself. */
  private path: ReadonlyArray<{ readonly layer: number; readonly part: Part }> = [];
  private readonly muted = new Set<ParticleLayer>();
  private looping = true;
  private open = false;
  private emitter: ParticleEmitter | null = null;
  private untilReplay = 0;
  private untilRestart = Infinity;
  private readonly textures: string[] = [];
  private readonly openSections = new Set(['Emission', 'Look']);

  constructor(
    private readonly panel: HTMLElement,
    private readonly particles: VisualParticleSystem,
    private readonly hooks: ParticleEditorHooks,
  ) {
    for (const [name, effect] of Object.entries(particles.getEffects())) this.effects.set(name, effect as ParticleEffect);
    for (const [name, effect] of Object.entries(PRESETS)) this.effects.set(name, effect);
  }

  public isOpen(): boolean {
    return this.open;
  }

  public setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    this.panel.classList.toggle('hidden', !open);
    if (open) {
      this.render();
      this.replay();
    } else {
      this.emitter?.stop();
      this.emitter = null;
    }
  }

  /** Call every frame: replays the effect while it loops. */
  public step(dt: number): void {
    if (!this.open) return;
    this.untilRestart -= dt;
    this.untilReplay -= dt;
    if (this.untilRestart <= 0 || (this.looping && this.untilReplay <= 0)) this.replay();
  }

  private replay(): void {
    this.untilRestart = Infinity;
    this.emitter?.stop();
    const effect = this.current.filter((layer) => !this.muted.has(layer));
    const seconds = effectSeconds(effect);
    const isSteady = effect.some((layer) => layer.rate);
    this.emitter = this.particles.play(effect, ...this.hooks.getSpot(), {
      dir: isSteady ? [0, 1, 0] : [0.68, 0.27, 0.68],
      color: [1, 0.7, 0.3],
      seconds: isSteady ? (this.looping ? Infinity : 3) : seconds,
    });
    // Steady effects run on; the rest start over once they are gone
    this.untilReplay = isSteady ? Infinity : seconds + 0.4;
  }

  private get current(): ParticleEffect {
    return this.effects.get(this.name) ?? [];
  }

  /** The list of layers on show: the effect's, or those of an effect within one of its layers. */
  private get layers(): ParticleEffect {
    return this.path.reduce<ParticleEffect>((layers, { layer, part }) => layers[layer]?.[part] ?? [], this.current);
  }

  private setLayers(layers: ParticleEffect): void {
    const replace = (effect: ParticleEffect, depth: number): ParticleEffect => {
      const at = this.path[depth];
      return at ? effect.map((layer, i) => (i === at.layer ? { ...layer, [at.part]: replace(layer[at.part] ?? [], depth + 1) } : layer)) : layers;
    };
    const effect = replace(this.current, 0);
    this.effects.set(this.name, effect);
    if (Object.hasOwn(DEFAULT_PARTICLE_EFFECTS, this.name)) this.particles.setEffects({ [this.name]: effect } as Partial<ParticleEffects>);
    // Wait for the end of a drag, or every step of it would set off the effect again
    this.untilRestart = 0.15;
  }

  /** Changes fields of the selected layer; `undefined` goes back to the default. */
  private change(fields: Partial<Record<LayerKey, unknown>>, redraw = false): void {
    const before = this.layers[this.selected];
    if (!before) return;
    const after = Object.fromEntries(Object.entries({ ...before, ...fields }).filter(([, v]) => v !== undefined)) as unknown as ParticleLayer;
    if (this.muted.delete(before)) this.muted.add(after);
    this.setLayers(this.layers.map((layer, i) => (i === this.selected ? after : layer)));
    if (redraw) this.render();
  }

  private select(name: string): void {
    this.name = name;
    this.selected = 0;
    this.path = [];
    this.render();
    this.replay();
  }

  // ---- Files ----

  private pickFile(accept: string, use: (file: File) => Promise<void>): void {
    const input = make('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      use(file).catch((err: unknown) => this.hooks.onToast(`${file.name}: ${err instanceof Error ? err.message : String(err)}`, 5000));
    });
    input.click();
  }

  private importEffect(): void {
    this.pickFile('.json,application/json', async (file) => {
      const { name, effect } = effectFromJson(await file.text());
      this.effects.set(name, effect);
      if (Object.hasOwn(DEFAULT_PARTICLE_EFFECTS, name)) this.particles.setEffects({ [name]: effect } as Partial<ParticleEffects>);
      this.select(name);
      this.hooks.onToast(`Loaded ${name}: ${effect.length} layers`);
    });
  }

  private loadTexture(): void {
    this.pickFile('image/*', async (file) => {
      const name = file.name.replace(/\.[^.]*$/, '').slice(0, 64);
      await this.hooks.registerTexture(name, file);
      if (!this.textures.includes(name)) this.textures.push(name);
      this.change({ look: this.layers[this.selected]?.look === 'ribbon' ? 'ribbon' : 'sprite', texture: name }, true);
    });
  }

  private reset(): void {
    const original = (DEFAULT_PARTICLE_EFFECTS as unknown as Record<string, ParticleEffect>)[this.name] ?? PRESETS[this.name];
    if (!original) return;
    this.path = [];
    this.setLayers(original);
    this.select(this.name);
  }

  // ---- Panel ----

  private render(): void {
    const scroll = this.panel.querySelector('.fx-body')?.scrollTop ?? 0;
    this.selected = Math.min(this.selected, Math.max(0, this.layers.length - 1));

    const header = make('header', 'drawer-header');
    header.append(make('span', '', 'FX editor'), make('span', 'drawer-hint', 'Plays at screen center'));

    const effect = this.choice([...this.effects.keys()], this.name, (name) => this.select(name));
    effect.setAttribute('aria-label', 'Effect');
    const transport = make('div', 'fx-row');
    const loop = button('Loop', 'Play it over and over', () => {
      this.looping = !this.looping;
      this.render();
      this.replay();
    });
    loop.classList.toggle('active', this.looping);
    loop.setAttribute('aria-pressed', String(this.looping));
    transport.append(effect, button('Play', 'Play it now', () => this.replay(), 'ctrl-btn ctrl-btn-primary'), loop);

    const files = make('div', 'fx-row fx-files');
    files.append(
      button('Import', 'Load an effect from a JSON file', () => this.importEffect()),
      button('Export', 'Save this effect as a JSON file', () => {
        this.hooks.download(effectToJson(this.name, this.current), 'application/json', `${this.name.replace(/\W+/g, '_')}.fx.json`);
      }),
      button('Reset', 'Undo all changes to this effect', () => this.reset()),
    );

    const body = make('div', 'fx-body');
    body.append(this.layerList());
    const layer = this.layers[this.selected];
    if (layer) body.append(...this.layerFields(layer));
    this.panel.replaceChildren(header, transport, files, body);
    body.scrollTop = scroll;
  }

  private layerList(): HTMLElement {
    const list = make('div', 'fx-layers');
    const inside = this.path[this.path.length - 1];
    if (inside) {
      const name = PARTS.find(([part]) => part === inside.part)![1];
      list.append(button(`← ${name} of layer ${inside.layer + 1}`, 'Back to that layer', () => {
        this.selected = inside.layer;
        this.path = this.path.slice(0, -1);
        this.render();
      }, 'ctrl-btn fx-back'));
    }
    this.layers.forEach((layer, i) => {
      const row = make('div', `fx-layer${i === this.selected ? ' selected' : ''}`);
      const swatch = make('span', 'fx-swatch');
      swatch.style.background = toHex(layer.color ?? [1, 0.7, 0.3]);
      const amount = [layer.count ? `×${layer.count}` : '', layer.rate ? `${layer.rate}/s` : ''].filter(Boolean).join(' ');
      const pick = button('', 'Edit this layer', () => {
        this.selected = i;
        this.render();
      }, 'fx-layer-name');
      pick.append(swatch, make('span', '', layer.look), make('span', 'fx-amount', amount));
      if (i === this.selected) pick.setAttribute('aria-current', 'true');
      const isMuted = this.muted.has(layer);
      const mute = button(isMuted ? 'Off' : 'On', 'Leave this layer out of the preview', () => {
        if (!this.muted.delete(layer)) this.muted.add(layer);
        this.render();
        this.replay();
      }, `fx-small${isMuted ? ' off' : ''}`);
      row.append(
        pick,
        ...(inside ? [] : [mute]),
        button('⧉', 'Duplicate this layer', () => {
          this.setLayers([...this.layers.slice(0, i + 1), { ...layer }, ...this.layers.slice(i + 1)]);
          this.selected = i + 1;
          this.render();
        }, 'fx-small'),
        button('✕', 'Delete this layer', () => {
          this.setLayers(this.layers.filter((_, k) => k !== i));
          this.render();
        }, 'fx-small'),
      );
      list.append(row);
    });
    list.append(button('+ Add layer', 'Add a layer', () => {
      this.setLayers([...this.layers, inside ? firstLayer(inside.part, this.isBorn) : { ...NEW_LAYER }]);
      this.selected = this.layers.length - 1;
      this.render();
    }, 'ctrl-btn drawer-full-btn'));
    return list;
  }

  private layerFields(layer: ParticleLayer): HTMLElement[] {
    const choices = make('div', 'drawer-two-col');
    const addChoice = (key: keyof typeof LAYER_CHOICES, label: string, fallback: string): void => {
      const field = make('label', 'drawer-field');
      field.append(make('span', '', label), this.choice([...LAYER_CHOICES[key]], (layer[key] as string | undefined) ?? fallback, (v) => this.change({ [key]: v }, key === 'look')));
      choices.append(field);
    };
    addChoice('look', 'Look', 'smoke');
    const isRibbon = layer.look === 'ribbon';
    if (!isRibbon) {
      addChoice('shape', 'Shape', 'disc');
      addChoice('collide', 'On the ground', 'none');
    }
    if (layer.look === 'sprite' || layer.look === 'glow') addChoice('facing', 'Facing', 'camera');
    if (layer.look === 'sprite' || isRibbon) addChoice('blend', 'Blend', 'cover');

    const sections = SECTIONS.flatMap(({ title, fields }) => {
      const rows = fields.filter(([key]) => (isRibbon ? RIBBON_FIELDS.has(key) : key !== 'burn' || layer.look === 'fire')).map((field) => this.numberField(layer, ...field));
      if (title === 'Look' && layer.look !== 'heat') rows.unshift(this.colorField(layer));
      if (title === 'Look' && (layer.look === 'sprite' || isRibbon)) rows.unshift(...this.spriteFields(layer));
      return rows.length > 0 ? [this.section(title, rows)] : [];
    });
    sections.push(this.section('Over its life', [
      this.curveField(layer, 'sizeCurve', 'Size: start → end', [[0, 0], [1, 1]]),
      this.curveField(layer, 'opacityCurve', 'Opacity', [[0, 1], [1, 0]]),
      this.gradientField(layer),
    ]));
    const depth = this.path.filter(({ part }) => part !== 'trail').length;
    for (const [part, name, title] of PARTS) {
      // A trail has no trail of its own, and a ribbon has no particles
      if (isRibbon || (part === 'trail' ? this.path[this.path.length - 1]?.part === 'trail' : depth >= MAX_EFFECT_DEPTH)) continue;
      const row = make('div', 'fx-row');
      const held = layer[part];
      row.append(button(held ? `Edit ${name} (${held.length})` : `Add ${name}`, title, () => {
        // Nothing hits the ground that passes through it
        if (!held) this.change({ [part]: [firstLayer(part, this.isBorn)], ...(part === 'onHit' && { collide: layer.collide && layer.collide !== 'none' ? layer.collide : 'bounce' }) });
        this.path = [...this.path, { layer: this.selected, part }];
        this.selected = 0;
        this.render();
      }));
      if (held) row.append(button(`Remove ${name}`, 'Take it out of this layer', () => this.change({ [part]: undefined }, true)));
      sections.push(row);
    }
    return [choices, ...sections];
  }

  /** Whether the layers on show are spawned by the GPU. */
  private get isBorn(): boolean {
    return this.path.some(({ part }) => part !== 'trail');
  }

  private section(title: string, rows: HTMLElement[]): HTMLElement {
    const details = make('details', 'fx-section');
    details.open = this.openSections.has(title);
    details.addEventListener('toggle', () => {
      if (details.open) this.openSections.add(title);
      else this.openSections.delete(title);
    });
    details.append(make('summary', '', title), ...rows);
    return details;
  }

  private choice(options: string[], value: string, onPick: (value: string) => void): HTMLSelectElement {
    const select = make('select', 'drawer-select');
    for (const option of options) select.append(new Option(option, option, false, option === value));
    select.addEventListener('change', () => onPick(select.value));
    return select;
  }

  /** One slider, or two for a lowest and highest value, each with a box to type in. */
  private numberField(layer: ParticleLayer, key: NumberKey, label: string, low: number, high: number, step: number): HTMLElement {
    const field = make('div', 'fx-field');
    field.append(make('span', 'fx-label', label));
    const [least, most] = LAYER_LIMITS[key];
    const given = layer[key] as number | readonly number[] | undefined;
    const isPair = ['life', 'delay', 'height', 'outward', 'rise', 'forward', 'size', 'spin'].includes(key);
    const fallback = (layerDefaults(layer) as Partial<Record<NumberKey, number | readonly number[]>>)[key];
    const values = isPair ? [...((given ?? fallback ?? [0, 0]) as readonly number[])] : [(given ?? fallback ?? 0) as number];
    const inputs: HTMLInputElement[][] = [];
    const set = (i: number, value: number): void => {
      if (!Number.isFinite(value)) return;
      values[i] = Math.min(most, Math.max(least, value));
      // A range stays in order; a size may shrink
      if (isPair && key !== 'size' && values[0]! > values[1]!) values[1 - i] = values[i]!;
      inputs.forEach((pair, k) => pair.forEach((input) => { input.value = String(values[k]); }));
      this.change({ [key]: isPair ? [...values] : values[0] });
    };
    values.forEach((value, i) => {
      const row = make('div', 'fx-slider');
      const name = isPair ? `${label}, ${key === 'size' ? ['start', 'end'][i] : ['lowest', 'highest'][i]}` : label;
      const slider = make('input', 'drawer-range');
      const box = make('input', 'fx-number');
      slider.type = 'range';
      box.type = 'number';
      for (const input of [slider, box]) {
        input.step = input === slider ? String(step) : 'any';
        input.min = String(input === slider ? Math.min(low, value) : least);
        input.max = String(input === slider ? Math.max(high, value) : most);
        input.value = String(value);
        input.setAttribute('aria-label', name);
      }
      slider.addEventListener('input', () => set(i, Number(slider.value)));
      box.addEventListener('change', () => set(i, Number(box.value)));
      inputs.push([slider, box]);
      row.append(slider, box);
      field.append(row);
    });
    return field;
  }

  private colorInput(rgb: readonly number[], label: string, onPick: (rgb: [number, number, number]) => void): HTMLInputElement {
    const input = make('input', 'fx-color');
    input.type = 'color';
    input.value = toHex(rgb);
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => onPick(fromHex(input.value)));
    return input;
  }

  private colorField(layer: ParticleLayer): HTMLElement {
    const field = make('div', 'fx-field fx-inline');
    field.append(make('span', 'fx-label', 'Color'), this.colorInput(layer.color ?? [1, 0.7, 0.3], 'Color', (color) => this.change({ color })));
    return field;
  }

  private spriteFields(layer: ParticleLayer): HTMLElement[] {
    const picture = make('div', 'fx-row');
    picture.append(
      this.choice(['(soft dot)', ...this.textures], layer.texture ?? '(soft dot)', (v) => this.change({ texture: v === '(soft dot)' ? undefined : v })),
      button('Load picture', 'Use a picture or flipbook from a file', () => this.loadTexture()),
    );
    const frames = { columns: 1, rows: 1, fps: 0, ...layer.frames };
    const grid = make('div', 'fx-row fx-frames');
    for (const [key, label, most] of [['columns', 'Columns', 32], ['rows', 'Rows', 32], ['fps', 'FPS', 240]] as const) {
      const field = make('label', 'fx-field');
      const box = make('input', 'fx-number');
      box.type = 'number';
      box.min = key === 'fps' ? '0' : '1';
      box.max = String(most);
      box.value = String(frames[key]);
      box.addEventListener('change', () => {
        frames[key] = Math.min(most, Math.max(Number(box.min), Math.round(Number(box.value)) || 0));
        box.value = String(frames[key]);
        this.change({ frames: { ...frames } });
      });
      field.append(make('span', 'fx-label', label), box);
      grid.append(field);
    }
    const lit = make('label', 'fx-field fx-inline');
    const tick = make('input');
    tick.type = 'checkbox';
    tick.checked = layer.lit === true;
    tick.addEventListener('change', () => this.change({ lit: tick.checked || undefined }));
    lit.append(make('span', 'fx-label', 'Lit by sun and explosions'), tick);
    return layer.look === 'ribbon' ? [picture, lit] : [picture, grid, lit];
  }

  /** A curve from 0 to 1 with points to drag. Double-click adds or removes one. */
  private curveField(layer: ParticleLayer, key: 'sizeCurve' | 'opacityCurve', label: string, start: ReadonlyArray<readonly [number, number]>): HTMLElement {
    const given = layer[key];
    const field = make('div', 'fx-field');
    const title = make('div', 'fx-inline');
    title.append(make('span', 'fx-label', label), given
      ? button('Default', 'Back to the usual curve', () => this.change({ [key]: undefined }, true), 'fx-small')
      : button('Edit', 'Draw a curve of your own', () => this.change({ [key]: start }, true), 'fx-small'));
    field.append(title);
    if (!given) return field;

    const W = 232;
    const H = 64;
    const points = given.map((p) => [p[0], p[1]] as [number, number]);
    const canvas = make('canvas', 'fx-curve');
    const ratio = window.devicePixelRatio || 1;
    canvas.width = W * ratio;
    canvas.height = H * ratio;
    canvas.title = 'Drag points. Double-click to add or remove one.';
    const ctx = canvas.getContext('2d')!;
    const px = (p: readonly [number, number]): [number, number] => [6 + p[0] * (W - 12), H - 6 - p[1] * (H - 12)];
    const draw = (): void => {
      const style = getComputedStyle(this.panel);
      const border = style.getPropertyValue('--panel-border').trim() || 'rgba(232, 236, 240, 0.14)';
      const line = style.getPropertyValue('--accent-cyan').trim() || '#c8d3de';
      const ink = style.getPropertyValue('--text-primary').trim() || '#eef1f4';
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = border;
      ctx.strokeRect(6.5, 6.5, W - 13, H - 13);
      ctx.strokeStyle = line;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i <= W - 12; i++) ctx.lineTo(...px([i / (W - 12), Math.min(1, Math.max(0, sampleCurve(points, i / (W - 12))))]));
      ctx.stroke();
      ctx.fillStyle = ink;
      for (const p of points) {
        ctx.beginPath();
        ctx.arc(...px(p), 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    const at = (e: MouseEvent): [number, number] => {
      const box = canvas.getBoundingClientRect();
      const unit = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
      return [unit(((e.clientX - box.left) * (W / box.width) - 6) / (W - 12)), unit((H - 6 - (e.clientY - box.top) * (H / box.height)) / (H - 12))];
    };
    const nearest = (e: MouseEvent): number => {
      const [x, y] = px(at(e));
      return points.findIndex((p) => Math.hypot(px(p)[0] - x, px(p)[1] - y) < 9);
    };
    const save = (): void => {
      draw();
      this.change({ [key]: points.map((p) => [...p]) });
    };
    let held = -1;
    canvas.addEventListener('pointerdown', (e) => {
      held = nearest(e);
      if (held >= 0) canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (held < 0) return;
      const [x, y] = at(e);
      points[held] = [Math.min(points[held + 1]?.[0] ?? 1, Math.max(points[held - 1]?.[0] ?? 0, x)), y];
      save();
    });
    for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => { held = -1; });
    canvas.addEventListener('dblclick', (e) => {
      const hit = nearest(e);
      if (hit >= 0 && points.length > 1) points.splice(hit, 1);
      else if (hit < 0 && points.length < 32) points.push(at(e));
      points.sort((a, b) => a[0] - b[0]);
      save();
    });
    draw();
    field.append(canvas);
    return field;
  }

  private gradientField(layer: ParticleLayer): HTMLElement {
    const field = make('div', 'fx-field');
    const title = make('div', 'fx-inline');
    const given = layer.colorCurve;
    title.append(make('span', 'fx-label', 'Tint'), given
      ? button('Default', 'Keep one colour', () => this.change({ colorCurve: undefined }, true), 'fx-small')
      : button('Edit', 'Change the colour over its life', () => this.change({ colorCurve: [[0, 1, 1, 1], [1, 1, 1, 1]] satisfies Gradient }, true), 'fx-small'));
    field.append(title);
    if (!given) return field;

    const stops = given.map((s) => [...s] as [number, number, number, number]);
    const bar = make('div', 'fx-gradient');
    const row = make('div', 'fx-stops');
    const paint = (): void => {
      bar.style.background = `linear-gradient(90deg, ${stops.map((s) => `${toHex(s.slice(1))} ${s[0] * 100}%`).join(', ')}${stops.length === 1 ? `, ${toHex(stops[0]!.slice(1))}` : ''})`;
    };
    const save = (redraw = false): void => {
      paint();
      this.change({ colorCurve: stops.map((s) => [...s]) }, redraw);
    };
    stops.forEach((stop, i) => {
      const cell = make('div', 'fx-stop');
      const box = make('input', 'fx-number');
      box.type = 'number';
      box.min = '0';
      box.max = '100';
      box.value = String(Math.round(stop[0] * 100));
      box.setAttribute('aria-label', `Stop ${i + 1}, percent of its life`);
      box.addEventListener('change', () => {
        stop[0] = Math.min(1, Math.max(0, (Number(box.value) || 0) / 100));
        stops.sort((a, b) => a[0] - b[0]);
        save(true);
      });
      cell.append(this.colorInput(stop.slice(1), `Stop ${i + 1}, color`, (rgb) => {
        [stop[1], stop[2], stop[3]] = rgb;
        save();
      }), box);
      if (stops.length > 1) cell.append(button('✕', 'Remove this stop', () => { stops.splice(i, 1); save(true); }, 'fx-small'));
      row.append(cell);
    });
    row.append(button('+', 'Add a stop', () => {
      const last = stops[stops.length - 1]!;
      const before = stops[stops.length - 2] ?? [0, 1, 1, 1];
      stops.push([(before[0]! + last[0]) / 2, last[1], last[2], last[3]]);
      stops.sort((a, b) => a[0] - b[0]);
      save(true);
    }, 'fx-small'));
    paint();
    field.append(bar, row);
    return field;
  }
}
