// WebAudio v3 playback runtime fed by Blood's `engine/audio` (`pkg/audio` + `pkg/audio/sfx`)
// plus optional external audio clips, dynamic procedural ambient/combat soundtrack on `ambientBus`,
// and gain/distance-based priority voice stealing (MAX_ACTIVE_VOICES = 32).

import { type SimClient } from './sim_client';
import { AUDIO_CUE_FLOATS } from './wasm';

type SfxSource = Pick<SimClient, 'audioSampleRate' | 'audioSfxCount' | 'synthesizeSfx'>;

export interface MixLevels {
  master: number;
  sfx: number;
  ui: number;
  ambient: number;
}

interface ActiveVoice {
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  gain: number;
  priority: number;
  startedAt: number;
  isUi: boolean;
}

interface AmbientRig {
  windSrc: AudioBufferSourceNode;
  windFilter: BiquadFilterNode;
  windGain: GainNode;
  droneOscA: OscillatorNode;
  droneOscB: OscillatorNode;
  droneGain: GainNode;
  calmGroupGain: GainNode;
  combatOscA: OscillatorNode;
  combatOscB: OscillatorNode;
  combatFilter: BiquadFilterNode;
  combatPulseLfo: OscillatorNode;
  combatPulseDepth: GainNode;
  combatPulseBase: GainNode;
  combatGroupGain: GainNode;
  externalMusicSrc: AudioBufferSourceNode | null;
  externalMusicGain: GainNode;
}

const MAX_ACTIVE_VOICES = 32;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Battle sounds, ambience and music: `game.audio`. Silent until `unlock` is called from a click or key. */
export class WebAudioRuntime {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private clips: AudioBuffer[] = [];
  private namedClips = new Map<string, AudioBuffer>();
  private pendingExternalLoads = new Map<number | string, string>();
  private pendingAmbientMusicUrl: string | null = null;
  private activeVoices: ActiveVoice[] = [];
  private ambientRig: AmbientRig | null = null;
  private combatIntensity = 0;
  private muted = false;
  private levels: MixLevels = { master: 0.78, sfx: 0.92, ui: 0.72, ambient: 0.35 };
  private unlocked = false;
  /** Opened ahead of `unlock`, which puts it to use. */
  private openedCtx: AudioContext | null;

  /**
   * Opens the browser's audio output right away, silent until `unlock`. The first time takes about a
   * quarter of a second: better while the game loads than as a freeze on the player's first click.
   */
  public constructor() {
    this.openedCtx = WebAudioRuntime.openContext();
  }

  private static openContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    try {
      return AudioCtx ? new AudioCtx() : null;
    } catch {
      return null;
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyLevels();
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public setBusLevels(partial: Partial<MixLevels>): void {
    this.levels = { ...this.levels, ...partial };
    this.applyLevels();
  }

  public getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  public getActiveVoiceCount(): number {
    return this.activeVoices.length;
  }

  public getCombatIntensity(): number {
    return this.combatIntensity;
  }

  private applyLevels(): void {
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.levels.master;
    }
    if (this.sfxBus) this.sfxBus.gain.value = this.levels.sfx;
    if (this.uiBus) this.uiBus.gain.value = this.levels.ui;
    if (this.ambientBus) this.ambientBus.gain.value = this.levels.ambient;
  }

  /** Creates a lightweight procedural outdoor battlefield reverb impulse response (no asset files). */
  private buildOutdoorImpulse(ctx: AudioContext, seconds = 1.15): AudioBuffer {
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    let seed = 0x51a7f319;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, 2.6) * (i < 480 ? i / 480 : 1);
        data[i] = rand() * env * 0.24;
      }
    }
    return buf;
  }

  /** Builds a seamless procedural pink-ish wind noise loop for the calm tactical ambient bed. */
  private buildWindNoiseBuffer(ctx: AudioContext, seconds = 4.0): AudioBuffer {
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    let seed = 0x9e3779b9;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = rand();
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.015) * 0.45;
      }
      // Crossfade loop seam (last 2048 samples into first 2048 samples)
      const fade = Math.min(2048, Math.floor(len / 8));
      for (let i = 0; i < fade; i++) {
        const a = i / fade;
        const tailIdx = len - fade + i;
        data[i] = data[i]! * a + data[tailIdx]! * (1 - a);
      }
    }
    return buf;
  }

  /** Builds a short procedural fallback clip when an external audio URI fails to load. */
  private buildProceduralFallbackClip(ctx: AudioContext, seedHint: number | string): AudioBuffer {
    const sampleRate = ctx.sampleRate || 44100;
    const frames = Math.max(1, Math.floor(sampleRate * 0.16));
    const buf = ctx.createBuffer(2, frames, sampleRate);
    const chL = buf.getChannelData(0);
    const chR = buf.getChannelData(1);
    let hash = typeof seedHint === 'number' ? seedHint * 2654435761 : 2166136261;
    if (typeof seedHint === 'string') {
      for (let i = 0; i < seedHint.length; i++) {
        hash = Math.imul(hash ^ seedHint.charCodeAt(i), 16777619);
      }
    }
    const baseFreq = 140 + (Math.abs(hash) % 240);
    for (let i = 0; i < frames; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 24);
      const s = (Math.sin(2 * Math.PI * baseFreq * t) * 0.6 + Math.sin(2 * Math.PI * baseFreq * 1.5 * t) * 0.25) * env * 0.35;
      chL[i] = s;
      chR[i] = s;
    }
    return buf;
  }

  /** Initializes the zero-asset procedural ambient & combat soundtrack routed to `ambientBus`. */
  private initAmbientSoundtrack(ctx: AudioContext, ambientBus: GainNode): void {
    if (this.ambientRig) return;

    // Calm tactical layer: filtered battlefield wind + warm low drone
    const calmGroupGain = ctx.createGain();
    calmGroupGain.gain.value = 0.55;
    calmGroupGain.connect(ambientBus);

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.buildWindNoiseBuffer(ctx, 4.0);
    windSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 320;
    windFilter.Q.value = 0.8;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.28;

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(calmGroupGain);

    const droneOscA = ctx.createOscillator();
    droneOscA.type = 'sine';
    droneOscA.frequency.value = 55; // A1

    const droneOscB = ctx.createOscillator();
    droneOscB.type = 'triangle';
    droneOscB.frequency.value = 82.41; // E2 fifth

    const droneLpf = ctx.createBiquadFilter();
    droneLpf.type = 'lowpass';
    droneLpf.frequency.value = 180;

    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.14;

    droneOscA.connect(droneLpf);
    droneOscB.connect(droneLpf);
    droneLpf.connect(droneGain);
    droneGain.connect(calmGroupGain);

    // Combat tension layer: rhythmic low-end pulse + tense harmonic pad
    const combatGroupGain = ctx.createGain();
    combatGroupGain.gain.value = 0.0;
    combatGroupGain.connect(ambientBus);

    const combatOscA = ctx.createOscillator();
    combatOscA.type = 'sawtooth';
    combatOscA.frequency.value = 55; // A1 tension root

    const combatOscB = ctx.createOscillator();
    combatOscB.type = 'sawtooth';
    combatOscB.frequency.value = 58.27; // Bb1 minor-2nd tension beat

    const combatFilter = ctx.createBiquadFilter();
    combatFilter.type = 'lowpass';
    combatFilter.frequency.value = 260;
    combatFilter.Q.value = 3.2;

    const combatPulseBase = ctx.createGain();
    combatPulseBase.gain.value = 0.16;

    const combatPulseLfo = ctx.createOscillator();
    combatPulseLfo.type = 'triangle';
    combatPulseLfo.frequency.value = 3.2; // rhythmic combat pulse (~192 BPM eighth-note tension)

    const combatPulseDepth = ctx.createGain();
    combatPulseDepth.gain.value = 0.11;

    combatPulseLfo.connect(combatPulseDepth);
    combatPulseDepth.connect(combatPulseBase.gain);

    combatOscA.connect(combatFilter);
    combatOscB.connect(combatFilter);
    combatFilter.connect(combatPulseBase);
    combatPulseBase.connect(combatGroupGain);

    const externalMusicGain = ctx.createGain();
    externalMusicGain.gain.value = 0.65;
    externalMusicGain.connect(ambientBus);

    windSrc.start();
    droneOscA.start();
    droneOscB.start();
    combatOscA.start();
    combatOscB.start();
    combatPulseLfo.start();

    this.ambientRig = {
      windSrc,
      windFilter,
      windGain,
      droneOscA,
      droneOscB,
      droneGain,
      calmGroupGain,
      combatOscA,
      combatOscB,
      combatFilter,
      combatPulseLfo,
      combatPulseDepth,
      combatPulseBase,
      combatGroupGain,
      externalMusicSrc: null,
      externalMusicGain,
    };

    this.applyCombatIntensity(true);
  }

  private applyCombatIntensity(immediate = false): void {
    if (!this.ctx || !this.ambientRig) return;
    const now = this.ctx.currentTime;
    const t = clamp(this.combatIntensity, 0, 1);
    const hasExtMusic = this.ambientRig.externalMusicSrc !== null;
    const bedScale = hasExtMusic ? 0.35 : 1.0;

    const calmTarget = (0.55 - t * 0.28) * bedScale;
    const combatTarget = t * t * 0.58 * bedScale;
    const filterTarget = 220 + t * 620;
    const pulseRate = 2.6 + t * 2.2;
    const windFreq = 300 + t * 220;

    if (immediate) {
      this.ambientRig.calmGroupGain.gain.value = calmTarget;
      this.ambientRig.combatGroupGain.gain.value = combatTarget;
      this.ambientRig.combatFilter.frequency.value = filterTarget;
      this.ambientRig.combatPulseLfo.frequency.value = pulseRate;
      this.ambientRig.windFilter.frequency.value = windFreq;
    } else {
      const tc = 0.35;
      this.ambientRig.calmGroupGain.gain.setTargetAtTime(calmTarget, now, tc);
      this.ambientRig.combatGroupGain.gain.setTargetAtTime(combatTarget, now, tc);
      this.ambientRig.combatFilter.frequency.setTargetAtTime(filterTarget, now, tc);
      this.ambientRig.combatPulseLfo.frequency.setTargetAtTime(pulseRate, now, tc);
      this.ambientRig.windFilter.frequency.setTargetAtTime(windFreq, now, tc);
    }
  }

  /**
   * Smoothly crossfades the procedural soundtrack on `ambientBus` between calm tactical
   * wind/drone (`0`) and percussive combat tension (`1`).
   */
  public setCombatIntensity(intensity: number): void {
    this.combatIntensity = clamp(intensity, 0, 1);
    this.applyCombatIntensity(false);
  }

  /**
   * Loads an optional external looping music track (`.mp3` / `.ogg` / `.wav`) onto `ambientBus`.
   * Falls back cleanly to the procedural soundtrack if fetch/decode fails or offline.
   */
  public async loadAmbientMusic(url: string): Promise<boolean> {
    if (!this.unlocked || !this.ctx || !this.ambientRig) {
      this.pendingAmbientMusicUrl = url;
      return false;
    }
    try {
      const resp = await fetch(url);
      if (!resp.ok) return false;
      const bytes = await resp.arrayBuffer();
      if (!this.ctx || !this.ambientRig) return false;
      const buffer = await this.ctx.decodeAudioData(bytes.slice(0));
      if (!this.ctx || !this.ambientRig) return false;

      if (this.ambientRig.externalMusicSrc) {
        try {
          this.ambientRig.externalMusicSrc.stop();
          this.ambientRig.externalMusicSrc.disconnect();
        } catch {
          // already stopped
        }
      }

      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(this.ambientRig.externalMusicGain);
      src.start();
      this.ambientRig.externalMusicSrc = src;
      this.applyCombatIntensity(false);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Loads an external audio clip (`.wav` / `.ogg` / `.mp3`) via `ctx.decodeAudioData`,
   * registering it by numeric cue `kind` or logical string `name`.
   * Falls back cleanly to existing procedural clips (or synthesizes one) if offline/failed.
   */
  public async loadExternalClip(kindOrName: number | string, url: string): Promise<boolean> {
    if (!this.unlocked || !this.ctx) {
      this.pendingExternalLoads.set(kindOrName, url);
      return false;
    }
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bytes = await resp.arrayBuffer();
      if (!this.ctx) return false;
      const decoded = await this.ctx.decodeAudioData(bytes.slice(0));
      if (typeof kindOrName === 'number') {
        this.clips[kindOrName] = decoded;
      } else {
        this.namedClips.set(kindOrName, decoded);
      }
      return true;
    } catch {
      // Retain existing procedural clip if present; otherwise create a lightweight fallback clip.
      if (this.ctx) {
        if (typeof kindOrName === 'number') {
          if (!this.clips[kindOrName]) {
            this.clips[kindOrName] = this.buildProceduralFallbackClip(this.ctx, kindOrName);
          }
        } else if (!this.namedClips.has(kindOrName)) {
          this.namedClips.set(kindOrName, this.buildProceduralFallbackClip(this.ctx, kindOrName));
        }
      }
      return false;
    }
  }

  /** Must be called from a user gesture (pointerdown / keydown) to unlock WebAudio cleanly. */
  public unlock(sim: SfxSource): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const ctx = this.openedCtx ?? WebAudioRuntime.openContext();
    if (!ctx) return;

    try {
      this.openedCtx = null;
      this.ctx = ctx;

      // Master compressor -> masterGain -> destination
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.knee.value = 12;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.004;
      limiter.release.value = 0.14;

      this.masterGain = ctx.createGain();
      this.sfxBus = ctx.createGain();
      this.uiBus = ctx.createGain();
      this.ambientBus = ctx.createGain();

      // Subtle battlefield outdoor reverb send
      const convolver = ctx.createConvolver();
      convolver.buffer = this.buildOutdoorImpulse(ctx);
      this.reverbSend = ctx.createGain();
      this.reverbSend.gain.value = 0.18;

      this.sfxBus.connect(limiter);
      this.sfxBus.connect(this.reverbSend);
      this.reverbSend.connect(convolver);
      convolver.connect(limiter);

      this.uiBus.connect(limiter);
      this.ambientBus.connect(limiter);
      limiter.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);
      this.applyLevels();

      this.initAmbientSoundtrack(ctx, this.ambientBus);

      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      this.unlocked = true;
      void this.loadProceduralClips(ctx, sim);

      if (this.pendingAmbientMusicUrl) {
        const url = this.pendingAmbientMusicUrl;
        this.pendingAmbientMusicUrl = null;
        void this.loadAmbientMusic(url);
      }
    } catch {
      this.ctx = null;
    }
  }

  /**
   * Fetches the sim's procedural SFX bank one clip at a time, so ticks run in between, then loads
   * external clips queued before the unlock on top. Cues whose clip is not in yet stay silent.
   */
  private async loadProceduralClips(ctx: AudioContext, sim: SfxSource): Promise<void> {
    this.clips = [];
    for (let i = 0; i < sim.audioSfxCount; i++) {
      try {
        const interleaved = await sim.synthesizeSfx(i);
        const frames = Math.floor(interleaved.length / 2);
        if (frames <= 0 || this.clips[i]) continue;
        const buf = ctx.createBuffer(2, frames, sim.audioSampleRate);
        const chL = buf.getChannelData(0);
        const chR = buf.getChannelData(1);
        for (let f = 0; f < frames; f++) {
          chL[f] = interleaved[f * 2] ?? 0;
          chR[f] = interleaved[f * 2 + 1] ?? 0;
        }
        this.clips[i] = buf;
      } catch (err) {
        console.warn(`[Bloodfront] Could not synthesize sound effect ${i}.`, err);
      }
    }

    const queued = Array.from(this.pendingExternalLoads.entries());
    this.pendingExternalLoads.clear();
    for (const [k, url] of queued) {
      void this.loadExternalClip(k, url);
    }
  }

  /**
   * Ensures a voice slot is available using gain/distance-based priority voice stealing.
   * Returns `false` only if the voice pool is full of strictly higher-priority active voices.
   */
  private reserveVoiceSlot(priority: number, isUi: boolean): boolean {
    if (this.activeVoices.length < MAX_ACTIVE_VOICES) return true;

    let victimIdx = -1;
    let victimPriority = Number.POSITIVE_INFINITY;
    let victimGain = Number.POSITIVE_INFINITY;
    let victimStartedAt = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.activeVoices.length; i++) {
      const v = this.activeVoices[i]!;
      // Never steal a UI voice for a non-UI spatial sound.
      if (v.isUi && !isUi) continue;
      if (
        v.priority < victimPriority ||
        (v.priority === victimPriority && v.gain < victimGain) ||
        (v.priority === victimPriority && v.gain === victimGain && v.startedAt < victimStartedAt)
      ) {
        victimIdx = i;
        victimPriority = v.priority;
        victimGain = v.gain;
        victimStartedAt = v.startedAt;
      }
    }

    if (victimIdx < 0) return false;
    if (!isUi && priority <= victimPriority) return false;

    const [victim] = this.activeVoices.splice(victimIdx, 1);
    if (victim) {
      victim.source.onended = null;
      try {
        if (this.ctx) {
          const now = this.ctx.currentTime;
          victim.gainNode.gain.cancelScheduledValues(now);
          victim.gainNode.gain.setTargetAtTime(0.0001, now, 0.008);
          victim.source.stop(now + 0.03);
        } else {
          victim.source.stop();
        }
      } catch {
        // voice already stopped
      }
    }
    return true;
  }

  private removeActiveVoice(voice: ActiveVoice): void {
    const idx = this.activeVoices.indexOf(voice);
    if (idx >= 0) this.activeVoices.splice(idx, 1);
  }

  private spawnVoice(
    clip: AudioBuffer,
    finalGain: number,
    pitch: number,
    priority: number,
    isUi: boolean,
    pan: number,
    distNorm: number,
  ): boolean {
    if (!this.ctx || !this.sfxBus || !this.uiBus) return false;
    if (!this.reserveVoiceSlot(priority, isUi)) return false;

    const src = this.ctx.createBufferSource();
    src.buffer = clip;
    src.playbackRate.value = clamp(pitch, 0.65, 1.45);

    const gainNode = this.ctx.createGain();
    gainNode.gain.value = finalGain;

    const targetBus = isUi ? this.uiBus : this.sfxBus;
    let tail: AudioNode = gainNode;
    src.connect(gainNode);

    // Distant explosions & gunfire lose high-frequency crispness naturally
    if (!isUi && distNorm > 0.15) {
      const lpf = this.ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 18000 * Math.pow(0.12, distNorm);
      tail.connect(lpf);
      tail = lpf;
    }

    if (!isUi && typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      tail.connect(panner);
      tail = panner;
    }

    tail.connect(targetBus);

    const voice: ActiveVoice = {
      source: src,
      gainNode,
      gain: finalGain,
      priority,
      startedAt: this.ctx.currentTime,
      isUi,
    };
    this.activeVoices.push(voice);
    src.onended = () => {
      this.removeActiveVoice(voice);
    };
    src.start();
    return true;
  }

  /** Plays a named external clip loaded via `loadExternalClip(name, url)`. */
  public playNamedClip(
    name: string,
    gain = 0.8,
    pitch = 1.0,
    isUi = false,
  ): boolean {
    if (!this.unlocked || !this.ctx || this.muted || this.ctx.state !== 'running') return false;
    const clip = this.namedClips.get(name);
    if (!clip) return false;
    const clampedGain = clamp(Math.abs(gain), 0.01, 1);
    const priority = isUi ? 10 + clampedGain : clampedGain;
    return this.spawnVoice(clip, clampedGain, pitch, priority, isUi, 0, 0);
  }

  /**
   * Plays drained audio cues `[kind, x, y, z, gain, pitch]` with 3D distance rolloff,
   * distance-proportional lowpass muffling, stereo panning, mix-bus routing, and
   * gain/distance-based priority voice stealing.
   * Negative `gain` plays crisp non-spatial UI SFX on `uiBus`.
   */
  public playCues(
    cueData: Float32Array,
    count: number,
    cameraEye: Float32Array,
    cameraRight: [number, number, number],
  ): void {
    if (!this.unlocked || !this.ctx || !this.sfxBus || !this.uiBus || this.muted || count <= 0) return;
    if (this.ctx.state !== 'running') return;

    const refDist = 42;
    const maxDist = 280;

    for (let i = 0; i < count; i++) {
      const base = i * AUDIO_CUE_FLOATS;
      const kind = Math.round(cueData[base] ?? 0);
      const wx = cueData[base + 1] ?? 0;
      const wy = cueData[base + 2] ?? 0;
      const wz = cueData[base + 3] ?? 0;
      const rawGain = cueData[base + 4] ?? 0;
      const pitch = cueData[base + 5] ?? 1.0;

      const clip = this.clips[kind];
      if (!clip) continue;

      const isUi = rawGain < 0;
      let finalGain = Math.abs(rawGain);
      let pan = 0;
      let distNorm = 0;

      if (!isUi) {
        const dx = wx - (cameraEye[0] ?? 0);
        const dy = wy - (cameraEye[1] ?? 0);
        const dz = wz - (cameraEye[2] ?? 0);
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= maxDist) continue;
        distNorm = clamp((dist - refDist) / Math.max(1, maxDist - refDist), 0, 1);
        const atten = refDist / Math.max(refDist, dist);
        finalGain = Math.min(1, finalGain * atten * (0.28 + 0.72 * (1 - distNorm)));
        if (finalGain < 0.015) continue;
        if (dist > 0.01) {
          const dot = (dx * cameraRight[0] + dy * cameraRight[1] + dz * cameraRight[2]) / dist;
          pan = clamp(dot, -0.92, 0.92);
        }
      }

      // Priority favors UI cues first, then loud nearby impacts/explosions over quiet distant gunfire.
      const proximityWeight = 1 - distNorm * 0.65;
      const priority = isUi ? 10 + finalGain : finalGain * proximityWeight;

      this.spawnVoice(clip, finalGain, pitch, priority, isUi, pan, distNorm);
    }
  }

  public destroy(): void {
    for (const v of this.activeVoices) {
      v.source.onended = null;
      try {
        v.source.stop();
      } catch {
        // ignore
      }
    }
    this.activeVoices = [];

    if (this.ambientRig) {
      const rig = this.ambientRig;
      for (const node of [
        rig.windSrc,
        rig.droneOscA,
        rig.droneOscB,
        rig.combatOscA,
        rig.combatOscB,
        rig.combatPulseLfo,
        rig.externalMusicSrc,
      ]) {
        try {
          node?.stop();
        } catch {
          // ignore
        }
      }
      this.ambientRig = null;
    }

    void this.openedCtx?.close();
    this.openedCtx = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
      this.sfxBus = null;
      this.uiBus = null;
      this.ambientBus = null;
      this.reverbSend = null;
      this.clips = [];
      this.namedClips.clear();
      this.pendingExternalLoads.clear();
      this.pendingAmbientMusicUrl = null;
      this.unlocked = false;
    }
  }
}
