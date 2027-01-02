// The engine's WGSL sources: the only module that knows where they live. A game that vendors the
// engine elsewhere replaces this file and takes `renderer.ts` unchanged.

export { default as cullCode } from '../../../engine/render/shaders/cull_compute.wgsl?raw';
export { default as environmentCode } from '../../../engine/render/shaders/environment.wgsl?raw';
export { default as particleBakeCode } from '../../../engine/render/shaders/particles_bake.wgsl?raw';
export { default as particlesCode } from '../../../engine/render/shaders/particles_compute.wgsl?raw';
export { default as postfxCode } from '../../../engine/render/shaders/postfx.wgsl?raw';
export { default as shaderCode } from '../../../engine/render/shaders/tactical.wgsl?raw';
export { default as sunPassCode } from '../../../engine/render/shaders/sun_pass.wgsl?raw';
export { default as textCode } from '../../../engine/render/shaders/world_text.wgsl?raw';
