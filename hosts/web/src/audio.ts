// WebAudio playback runtime fed directly by Blood's `engine/audio` (`pkg/audio` + `pkg/audio/sfx`).
// Synthesizes stereo PCM clips once from WASM into cached AudioBuffers and plays spatialized cues.

import { AUDIO_CUE_FLOATS, type WasmSim } from './wasm';

export class WebAudioRuntime {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private clips: AudioBuffer[] = [];
  private muted = false;
  private volume = 0.72;
  private unlocked = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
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
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);

      const sampleRate = sim.audioSampleRate();
      const sfxCount = sim.audioSfxCount();
      this.clips = [];
      for (let i = 0; i < sfxCount; i++) {
        const interleaved = sim.readAudioSfx(i);
        const frames = Math.floor(interleaved.length / 2);
        if (frames <= 0) continue;
        const buf = this.ctx.createBuffer(2, frames, sampleRate);
        const chL = buf.getChannelData(0);
        const chR = buf.getChannelData(1);
        for (let f = 0; f < frames; f++) {
          chL[f] = interleaved[f * 2] ?? 0;
          chR[f] = interleaved[f * 2 + 1] ?? 0;
        }
        this.clips[i] = buf;
      }

      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.unlocked = true;
    } catch {
      this.ctx = null;
    }
  }

  /**
   * Plays drained audio cues `[kind, x, y, z, gain, pitch]` with 3D distance rolloff and
   * stereo panning relative to camera eye & right axis. Negative `gain` plays non-spatial UI SFX.
   */
  public playCues(
    cueData: Float32Array,
    count: number,
    cameraEye: Float32Array,
    cameraRight: [number, number, number],
  ): void {
    if (!this.unlocked || !this.ctx || !this.masterGain || this.muted || count <= 0) return;
    if (this.ctx.state !== 'running') return;

    const refDist = 42;
    const maxDist = 260;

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

      let finalGain = Math.abs(rawGain);
      let pan = 0;

      if (rawGain > 0) {
        const dx = wx - (cameraEye[0] ?? 0);
        const dy = wy - (cameraEye[1] ?? 0);
        const dz = wz - (cameraEye[2] ?? 0);
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= maxDist) continue;
        const atten = refDist / Math.max(refDist, dist);
        const fade = 1 - Math.min(1, Math.max(0, (dist - refDist) / Math.max(1, maxDist - refDist)));
        finalGain = Math.min(1, finalGain * atten * (0.28 + 0.72 * fade));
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

      if (typeof this.ctx.createStereoPanner === 'function') {
        const panner = this.ctx.createStereoPanner();
        panner.pan.value = pan;
        src.connect(gainNode);
        gainNode.connect(panner);
        panner.connect(this.masterGain);
      } else {
        src.connect(gainNode);
        gainNode.connect(this.masterGain);
      }

      src.start();
    }
  }

  public destroy(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
      this.clips = [];
      this.unlocked = false;
    }
  }
}
