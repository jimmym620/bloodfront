<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfaudio`

Built-in sound effects and the spatial mixer. Source: [`engine/audio`](../../../engine/audio). [All packages](../README.md).

## Types

### AudioCue

```blood
pub struct AudioCue {
    pub kind: SfxKind
    pub pos: bfcore.Vec3
    pub gain: f32
    pub pitch: f32
    pub spatial: bool
}
```

### AudioMixer

```blood
pub struct AudioMixer {
    pub cues: Vec<AudioCue>
    pub max_cues_per_frame: u64
    // and fields of its own
}
```

#### AudioMixer.drain_cues

```blood
pub fn bfaudio.AudioMixer.drain_cues(mut m: AudioMixer, mut out: [f32]) -> u64
```

Drains queued cues into a flat `f32` buffer (`AUDIO_CUE_FLOATS` per cue).
Non-spatial UI cues encode negative gain (`-gain`) so the host plays them centered without rolloff.

#### AudioMixer.ingest_events

```blood
pub fn bfaudio.AudioMixer.ingest_events(mut m: AudioMixer, events: [bfground.Event])
```

Converts observational `bfground.Event`s from the latest sim ticks into spatial cues.

#### AudioMixer.new

```blood
pub fn bfaudio.AudioMixer.new(seed: u64) -> AudioMixer
```

#### AudioMixer.trigger_ui

```blood
pub fn bfaudio.AudioMixer.trigger_ui(mut m: AudioMixer, kind: SfxKind, gain: f32)
```

Triggers a non-spatial UI cue (e.g. unit selection click, order confirm chime).

### SfxKind

```blood
pub enum SfxKind {
    HeavyFire
    LightFire
    IndirectFire
    HeavyExplosion
    ArmorDeflect
    LightImpact
    OrbitalStrike
    DropPodLand
    SkyBeamFire
    UiSelect
    UiOrder
}
```

Generic tactical audio cue categories (zero game-specific names).

#### SfxKind.from_index

```blood
pub fn bfaudio.SfxKind.from_index(idx: u32) -> Option<SfxKind>
```

#### SfxKind.index

```blood
pub fn bfaudio.SfxKind.index(k: SfxKind) -> u32
```

## Functions

### spatial_gains

```blood
pub fn bfaudio.spatial_gains(
    listener_pos: bfcore.Vec3,
    listener_right: bfcore.Vec3,
    sound_pos: bfcore.Vec3,
    base_gain: f32,
    ref_dist: f32,
    max_dist: f32,
) -> (f32, f32)
```

Stereo `(left_gain, right_gain)` computed from listener position/right axis using
inverse-distance rolloff and `audio.equal_power_pan`.

### synthesize

```blood
pub fn bfaudio.synthesize(kind: SfxKind) -> audio.Buffer
```

Synthesizes one deterministic stereo `audio.Buffer` for `kind` using `audio.sfx.Track`.

## Constants

### AUDIO_CUE_FLOATS

```blood
pub const AUDIO_CUE_FLOATS: u64 = 6
```

Floats per spatial audio cue written to host scratch buffers:
`[sfx_kind, world_x, world_y, world_z, gain, pitch]`

### SAMPLE_RATE

```blood
pub const SAMPLE_RATE: u32 = 24000u32
```

Sample rate for procedural SFX clips (24 kHz: fast synthesis, crisp playback via WebAudio resampler).

### SFX_COUNT

```blood
pub const SFX_COUNT: u32 = 11u32
```

Total built-in procedural SFX clips.
