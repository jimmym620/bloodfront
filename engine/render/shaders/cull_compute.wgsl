// Bloodfront GPU unit culling: sorts every unit into one bucket per view, mesh and LOD, and counts the
// instances of the indirect draws that render those buckets. `hosts/web/src/gpu_cull.ts` lays them out.

// Same layout as in tactical.wgsl
struct UnitPacked {
  posYaw: vec4<f32>,
  scaleTurret: vec4<f32>,
  // z: meshKind (low 16 bits) | flags << 16 | vet << 24
  bits: vec4<u32>,
}

struct UnitPrevPose {
  posYaw: vec4<f32>,
  turretLean: vec4<f32>,
}

struct CullParams {
  // Six normalized, inward-facing planes each for the camera, the near and the far shadow cascade
  planes: array<vec4<f32>, 18>,
  // xyz: camera position, w: squared distance past which LOD1 is drawn
  cameraLod0: vec4<f32>,
  lod1DistSq: f32,
  unitCount: u32,
  // Sub-tick GPU interpolation alpha [0..1] (1.0 = exact latest tick)
  interpAlpha: f32,
  // Bit 0: skip view 2 (far shadow cascade) on frames where Pass 1B is throttled
  flags: u32,
}

@group(0) @binding(0) var<uniform> params: CullParams;
@group(0) @binding(1) var<storage, read> units: array<UnitPacked>;
// By mesh, view and LOD tier. x: first slot in `visibleIndices`, y: first draw, z: number of draws
@group(0) @binding(2) var<storage, read> bucketTable: array<vec4<u32>>;
// Five words per draw: indexCount, instanceCount, firstIndex, baseVertex, firstInstance
@group(0) @binding(3) var<storage, read_write> indirectArgs: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> visibleIndices: array<u32>;
// Units inside and outside the camera's view
@group(0) @binding(5) var<storage, read_write> cullStats: array<atomic<u32>, 2>;
@group(0) @binding(6) var<storage, read> prevUnits: array<UnitPrevPose>;

fn sphere_in_view(view: u32, center: vec3<f32>, radius: f32) -> bool {
  for (var i = view * 6u; i < view * 6u + 6u; i = i + 1u) {
    let plane = params.planes[i];
    if (dot(plane.xyz, center) + plane.w < -radius) {
      return false;
    }
  }
  return true;
}

@compute @workgroup_size(64)
fn cull_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  let unitIndex = id.x;
  if (unitIndex >= params.unitCount) {
    return;
  }
  let unit = units[unitIndex];
  var pos = unit.posYaw.xyz;
  if (params.interpAlpha < 0.999) {
    pos = mix(prevUnits[unitIndex].posYaw.xyz, pos, params.interpAlpha);
  }
  let scale = unit.scaleTurret.xyz;
  let center = pos + vec3<f32>(0.0, scale.y * 0.5, 0.0);
  let radius = max(scale.x, max(scale.y, scale.z)) * 1.45 + 2.5;

  let toCamera = pos - params.cameraLod0.xyz;
  let distSq = dot(toCamera, toCamera);
  let tier = select(select(0u, 1u, distSq > params.cameraLod0.w), 2u, distSq > params.lod1DistSq);
  let meshBase = (unit.bits.z & 0xffffu) * 9u;
  let viewCount = select(3u, 2u, (params.flags & 1u) != 0u);

  for (var view = 0u; view < viewCount; view = view + 1u) {
    let visible = sphere_in_view(view, center, radius);
    if (view == 0u) {
      atomicAdd(&cullStats[select(1u, 0u, visible)], 1u);
    }
    if (!visible) {
      continue;
    }
    let bucket = bucketTable[meshBase + view * 3u + tier];
    let slot = atomicAdd(&indirectArgs[bucket.y * 5u + 1u], 1u);
    visibleIndices[bucket.x + slot] = unitIndex;
    // The other materials of the same mesh draw the same units
    for (var draw = 1u; draw < bucket.z; draw = draw + 1u) {
      atomicAdd(&indirectArgs[(bucket.y + draw) * 5u + 1u], 1u);
    }
  }
}
