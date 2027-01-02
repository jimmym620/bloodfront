<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Sound

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`WebAudioRuntime`](#webaudioruntime)

## WebAudioRuntime

```ts
class WebAudioRuntime {
  /**
   * Opens the browser's audio output right away, silent until `unlock`. The first time takes about a
   * quarter of a second: better while the game loads than as a freeze on the player's first click.
   */
  constructor();
  isMuted(): boolean;
  setMuted(muted: boolean): void;
  toggleMute(): boolean;
  setBusLevels(partial: Partial<MixLevels>): void;
  getAudioContext(): AudioContext | null;
  getActiveVoiceCount(): number;
  getCombatIntensity(): number;
  /**
   * Smoothly crossfades the procedural soundtrack on `ambientBus` between calm tactical
   * wind/drone (`0`) and percussive combat tension (`1`).
   */
  setCombatIntensity(intensity: number): void;
  /**
   * Loads an optional external looping music track (`.mp3` / `.ogg` / `.wav`) onto `ambientBus`.
   * Falls back cleanly to the procedural soundtrack if fetch/decode fails or offline.
   */
  async loadAmbientMusic(url: string): Promise<boolean>;
  /**
   * Loads an external audio clip (`.wav` / `.ogg` / `.mp3`) via `ctx.decodeAudioData`,
   * registering it by numeric cue `kind` or logical string `name`.
   * Falls back cleanly to existing procedural clips (or synthesizes one) if offline/failed.
   */
  async loadExternalClip(kindOrName: number | string, url: string): Promise<boolean>;
  /** Must be called from a user gesture (pointerdown / keydown) to unlock WebAudio cleanly. */
  unlock(sim: SfxSource): void;
  /** Plays a named external clip loaded via `loadExternalClip(name, url)`. */
  playNamedClip(
    name: string,
    gain = 0.8,
    pitch = 1.0,
    isUi = false,
  ): boolean;
  /**
   * Plays drained audio cues `[kind, x, y, z, gain, pitch]` with 3D distance rolloff,
   * distance-proportional lowpass muffling, stereo panning, mix-bus routing, and
   * gain/distance-based priority voice stealing.
   * Negative `gain` plays crisp non-spatial UI SFX on `uiBus`.
   */
  playCues(
    cueData: Float32Array,
    count: number,
    cameraEye: Float32Array,
    cameraRight: [number, number, number],
  ): void;
  destroy(): void;
}
```

Battle sounds, ambience and music: `game.audio`. Silent until `unlock` is called from a click or key.
