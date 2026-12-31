// WebAudio v2 playback runtime fed directly by Blood's `engine/audio` (`pkg/audio` + `pkg/audio/sfx`).
// Features Master / SFX / UI / Ambient mix buses, distance-based lowpass muffling,
// procedural battlefield reverb send, and voice cap/priority limiting.

import { AUDIO_CUE_FLOATS, type WasmSim } from './wasm';

export interface MixLevels {
  master: number;
  sfx: number;
  ui: number;
  ambient: number;
}

const MAX_ACTIVE_VOICES = 28;

export class WebAudioRuntime {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private clips: AudioBuffer[] = [];
  private muted = false;
  private activeVoices = 0;
  private levels: MixLevels = { master: 0.78, sfx: 0.92, ui: 0.72, ambient: 0.35 };
  private unlocked = false;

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

  /** Must be called from a user gesture (pointerdown / keydown) to unlock WebAudio cleanly. */
  public unlock(sim: WasmSim): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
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

      const sampleRate = sim.audioSampleRate();
      const sfxCount = sim.audioSfxCount();
      this.clips = [];
      for (let i = 0; i < sfxCount; i++) {
        const interleaved = sim.readAudioSfx(i);
        const frames = Math.floor(interleaved.length / 2);
        if (frames <= 0) continue;
        const buf = ctx.createBuffer(2, frames, sampleRate);
        const chL = buf.getChannelData(0);
        const chR = buf.getChannelData(1);
        for (let f = 0; f < frames; f++) {
          chL[f] = interleaved[f * 2] ?? 0;
          chR[f] = interleaved[f * 2 + 1] ?? 0;
        }
        this.clips[i] = buf;
      }

      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      this.unlocked = true;
    } catch {
      this.ctx = null;
    }
  }

  /**
   * Plays drained audio cues `[kind, x, y, z, gain, pitch]` with 3D distance rolloff,
   * distance-proportional lowpass muffling, stereo panning, mix-bus routing, and voice capping.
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
      if (!isUi && this.activeVoices >= MAX_ACTIVE_VOICES) continue;

      let finalGain = Math.abs(rawGain);
      let pan = 0;
      let distNorm = 0;

      if (!isUi) {
        const dx = wx - (cameraEye[0] ?? 0);
        const dy = wy - (cameraEye[1] ?? 0);
        const dz = wz - (cameraEye[2] ?? 0);
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= maxDist) continue;
        distNorm = Math.min(1, Math.max(0, (dist - refDist) / Math.max(1, maxDist - refDist)));
        const atten = refDist / Math.max(refDist, dist);
        finalGain = Math.min(1, finalGain * atten * (0.28 + 0.72 * (1 - distNorm)));
        if (finalGain < 0.015) continue;
        if (dist > 0.01) {
          const dot = (dx * cameraRight[0] + dy * cameraRight[1] + dz * cameraRight[2]) / dist;
          pan = Math.max(-0.92, Math.min(0.92, dot));
        }
      }

      const src = this.ctx.createBufferSource();
      src.buffer = clip;
      src.playbackRate.value = Math.max(0.65, Math.min(1.45, pitch));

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

      this.activeVoices++;
      src.onended = () => {
        this.activeVoices = Math.max(0, this.activeVoices - 1);
      };
      src.start();
    }
  }

  public destroy(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
      this.sfxBus = null;
      this.uiBus = null;
      this.ambientBus = null;
      this.reverbSend = null;
      this.clips = [];
      this.activeVoices = 0;
      this.unlocked = false;
    }
  }
}
