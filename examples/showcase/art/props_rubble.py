"""Build and bake Bloodfront showcase collapsed-house rubble heaps:
  rubble_a, rubble_b.

Run via headless Blender:
  blender -b --factory-startup -P examples/showcase/art/props_rubble.py -- \
    --textures-dir /tmp/bloodfront-pbr-scans --out /tmp/raw

Then compress and import into examples/showcase/page/public/assets/props/:
  ./bloodfront import-glb /tmp/raw/rubble_a.glb --name rubble_a \
    --out-dir /tmp/imported --max-tris 1800 --compress
  cp /tmp/imported/rubble_a_lod0.glb examples/showcase/page/public/assets/props/rubble_a.glb

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  red_brick/             (red_brick_{diff,rough,nor_gl,ao}_1k.jpg)
  painted_plaster_wall/  (painted_plaster_wall_{diff,rough,nor_gl,ao}_1k.jpg)
  clay_roof_tiles_02/    (clay_roof_tiles_02_{diff,rough,nor_gl,ao}_1k.jpg)
  roof_slates_02/        (roof_slates_02_{diff,rough,nor_gl,ao}_1k.jpg)
  weathered_brown_planks/(weathered_brown_planks_{diff,rough,nor_gl,ao}_1k.jpg)
  rustic_stone_wall_02/  (rustic_stone_wall_02_{diff,rough,nor_gl,ao}_1k.jpg)
"""

from __future__ import annotations

import math
import random
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import props_common as pc


MAX_RUBBLE_HEIGHT = 1.30
MAX_BEAM_HEIGHT = 1.80
SKIRT_DEPTH = -0.30
MAX_TRIS = 1800


def _make_blended_mound_material(
    name: str,
    textures_dir: Path,
    variant_seed: int,
    brick_weight: float = 0.42,
) -> bpy.types.Material:
    """Seamless 3D-noise blended rubble mound shader (stone + crushed brick + dusty ground skirt).

    Avoids per-face material seams on the mound mesh while keeping pure matte roughness
    and Cycles + scanned AO in BAKE_AO_OUT for glTF ORM export.
    """
    rng = random.Random(3000 + variant_seed)
    stone_diff = pc._find_scan_map(textures_dir, "rustic_stone_wall_02", "diff")
    stone_rough = pc._find_scan_map(textures_dir, "rustic_stone_wall_02", "rough")
    stone_nor = pc._find_scan_map(textures_dir, "rustic_stone_wall_02", "nor_gl")
    stone_ao = pc._find_scan_map(textures_dir, "rustic_stone_wall_02", "ao")
    brick_diff = pc._find_scan_map(textures_dir, "red_brick", "diff")
    if stone_diff is None or brick_diff is None:
        raise FileNotFoundError(f"Missing rustic_stone_wall_02 or red_brick scans in {textures_dir}")

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    uv_node = nt.nodes.new("ShaderNodeUVMap")
    uv_node.uv_map = "UV_PBR"

    map_stone = nt.nodes.new("ShaderNodeMapping")
    map_stone.inputs["Location"].default_value = (rng.uniform(0.0, 1.0), rng.uniform(0.0, 1.0), 0.0)
    map_stone.inputs["Scale"].default_value = (1.0 / 1.4, 1.0 / 1.4, 1.0)
    nt.links.new(uv_node.outputs["UV"], map_stone.inputs["Vector"])

    map_brick = nt.nodes.new("ShaderNodeMapping")
    map_brick.inputs["Location"].default_value = (rng.uniform(0.0, 1.0), rng.uniform(0.0, 1.0), 0.0)
    map_brick.inputs["Scale"].default_value = (1.0 / 1.35, 1.0 / 1.35, 1.0)
    nt.links.new(uv_node.outputs["UV"], map_brick.inputs["Vector"])

    tex_stone = nt.nodes.new("ShaderNodeTexImage")
    tex_stone.image = pc._load_scan_image(stone_diff, "sRGB")
    nt.links.new(map_stone.outputs["Vector"], tex_stone.inputs["Vector"])

    tex_brick = nt.nodes.new("ShaderNodeTexImage")
    tex_brick.image = pc._load_scan_image(brick_diff, "sRGB")
    nt.links.new(map_brick.outputs["Vector"], tex_brick.inputs["Vector"])

    # World-space 3D noise for organic patches of crushed red brick vs grey-brown masonry dust
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 0.55
    noise.inputs["Detail"].default_value = 5.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    n_map = nt.nodes.new("ShaderNodeMapRange")
    n_map.inputs["From Min"].default_value = 0.36
    n_map.inputs["From Max"].default_value = 0.68
    n_map.inputs["To Min"].default_value = 0.0
    n_map.inputs["To Max"].default_value = brick_weight
    nt.links.new(noise.outputs["Fac"], n_map.inputs["Value"])

    # Keep brick patches concentrated on the inner mound (z > 0.16), fading to dusty earth at skirt
    sep_z = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tex_coord.outputs["Object"], sep_z.inputs["Vector"])

    inner_mask = nt.nodes.new("ShaderNodeMapRange")
    inner_mask.inputs["From Min"].default_value = 0.08
    inner_mask.inputs["From Max"].default_value = 0.42
    inner_mask.inputs["To Min"].default_value = 0.0
    inner_mask.inputs["To Max"].default_value = 1.0
    nt.links.new(sep_z.outputs["Z"], inner_mask.inputs["Value"])

    brick_fac = nt.nodes.new("ShaderNodeMath")
    brick_fac.operation = "MULTIPLY"
    nt.links.new(n_map.outputs["Result"], brick_fac.inputs[0])
    nt.links.new(inner_mask.outputs["Result"], brick_fac.inputs[1])

    mix_sb = nt.nodes.new("ShaderNodeMix")
    mix_sb.data_type = "RGBA"
    nt.links.new(brick_fac.outputs["Value"], mix_sb.inputs["Factor"])
    nt.links.new(tex_stone.outputs["Color"], mix_sb.inputs["A"])
    nt.links.new(tex_brick.outputs["Color"], mix_sb.inputs["B"])

    # Desaturate & darken slightly into soot/mortar dust
    hsv = nt.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Saturation"].default_value = 0.72
    hsv.inputs["Value"].default_value = 0.74
    nt.links.new(mix_sb.outputs["Result"], hsv.inputs["Color"])

    # Dusty earthy skirt blend near z = 0..-0.30 so edges dissolve naturally into terrain
    skirt_map = nt.nodes.new("ShaderNodeMapRange")
    skirt_map.inputs["From Min"].default_value = -0.05
    skirt_map.inputs["From Max"].default_value = 0.48
    skirt_map.inputs["To Min"].default_value = 0.72
    skirt_map.inputs["To Max"].default_value = 0.08
    nt.links.new(sep_z.outputs["Z"], skirt_map.inputs["Value"])

    mix_dust = nt.nodes.new("ShaderNodeMix")
    mix_dust.data_type = "RGBA"
    nt.links.new(skirt_map.outputs["Result"], mix_dust.inputs["Factor"])
    nt.links.new(hsv.outputs["Color"], mix_dust.inputs["A"])
    mix_dust.inputs["B"].default_value = pc._srgb_to_linear((0.25, 0.23, 0.17))
    color_sock = mix_dust.outputs["Result"]

    # Matte roughness (0.86..0.99)
    if stone_rough is not None:
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = pc._load_scan_image(stone_rough, "Non-Color")
        nt.links.new(map_stone.outputs["Vector"], tex_r.inputs["Vector"])
        r_ma = nt.nodes.new("ShaderNodeMath")
        r_ma.operation = "MULTIPLY_ADD"
        r_ma.inputs[1].default_value = 0.25
        r_ma.inputs[2].default_value = 0.78
        nt.links.new(tex_r.outputs["Color"], r_ma.inputs[0])
        r_clamp = nt.nodes.new("ShaderNodeClamp")
        r_clamp.inputs["Min"].default_value = 0.86
        r_clamp.inputs["Max"].default_value = 0.99
        nt.links.new(r_ma.outputs["Value"], r_clamp.inputs["Value"])
        rough_sock = r_clamp.outputs["Result"]
    else:
        rv = nt.nodes.new("ShaderNodeValue")
        rv.outputs[0].default_value = 0.94
        rough_sock = rv.outputs[0]

    # Separate AO (Cycles AO * scanned AO)
    ao_node = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao_node.samples = 8
    ao_node.inputs["Distance"].default_value = 1.5
    ao_range = nt.nodes.new("ShaderNodeMapRange")
    ao_range.inputs["From Min"].default_value = 0.0
    ao_range.inputs["From Max"].default_value = 1.0
    ao_range.inputs["To Min"].default_value = 0.36
    ao_range.inputs["To Max"].default_value = 1.0
    nt.links.new(ao_node.outputs["AO"], ao_range.inputs["Value"])
    ao_sock = ao_range.outputs["Result"]
    if stone_ao is not None:
        tex_ao = nt.nodes.new("ShaderNodeTexImage")
        tex_ao.image = pc._load_scan_image(stone_ao, "Non-Color")
        nt.links.new(map_stone.outputs["Vector"], tex_ao.inputs["Vector"])
        ao_mul = nt.nodes.new("ShaderNodeMath")
        ao_mul.operation = "MULTIPLY"
        ao_mul.use_clamp = True
        nt.links.new(ao_sock, ao_mul.inputs[0])
        nt.links.new(tex_ao.outputs["Color"], ao_mul.inputs[1])
        ao_sock = ao_mul.outputs["Result"] if "Result" in ao_mul.outputs else ao_mul.outputs[0]

    # Scanned normal map
    if stone_nor is not None:
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = pc._load_scan_image(stone_nor, "Non-Color")
        nt.links.new(map_stone.outputs["Vector"], tex_n.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.uv_map = "UV_PBR"
        nmap.inputs["Strength"].default_value = 1.05
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    rr_albedo = nt.nodes.new("NodeReroute")
    rr_albedo.name = "BAKE_ALBEDO_OUT"
    nt.links.new(color_sock, rr_albedo.inputs[0])

    rr_ao = nt.nodes.new("NodeReroute")
    rr_ao.name = "BAKE_AO_OUT"
    nt.links.new(ao_sock, rr_ao.inputs[0])

    rr_rough = nt.nodes.new("NodeReroute")
    rr_rough.name = "BAKE_ROUGH_OUT"
    nt.links.new(rough_sock, rr_rough.inputs[0])

    metal_val = nt.nodes.new("ShaderNodeValue")
    metal_val.name = "BAKE_METAL_OUT"
    metal_val.outputs[0].default_value = 0.0

    nt.links.new(rr_albedo.outputs[0], bsdf.inputs["Base Color"])
    nt.links.new(rr_rough.outputs[0], bsdf.inputs["Roughness"])
    nt.links.new(metal_val.outputs[0], bsdf.inputs["Metallic"])
    return mat


def _rubble_materials(
    textures_dir: Path,
    variant_seed: int,
    plaster_tint: tuple[float, float, float],
    mound_brick_weight: float = 0.42,
) -> dict[str, bpy.types.Material]:
    """Matte, dusty scanned PBR materials matching farmhouse_a and farmhouse_b."""
    rng = random.Random(2000 + variant_seed)
    off = lambda: (rng.uniform(0.0, 1.0), rng.uniform(0.0, 1.0))

    return {
        "mound": _make_blended_mound_material(
            f"rbl_mound_{variant_seed}", textures_dir, variant_seed, brick_weight=mound_brick_weight
        ),
        "rubble_stone": pc.make_scanned_material(
            "rbl_stone",
            textures_dir,
            "rustic_stone_wall_02",
            tile_meters=1.35,
            uv_offset=off(),
            tint_srgb=(0.38, 0.34, 0.28),
            tint_strength=0.34,
            color_value=0.76,
            color_saturation=0.76,
            roughness_scale=1.18,
            roughness_clamp=(0.86, 0.99),
            metallic=0.0,
            normal_strength=1.05,
            ground_dirt=0.48,
            dirt_height=0.65,
            dirt_srgb=(0.24, 0.21, 0.16),
            ao_strength=0.62,
            ao_distance=1.4,
            edge_wear=0.10,
        ),
        "brick": pc.make_scanned_material(
            "rbl_brick",
            textures_dir,
            "red_brick",
            tile_meters=1.35,
            uv_offset=off(),
            color_value=0.86,
            color_saturation=0.92,
            roughness_scale=1.18,
            roughness_clamp=(0.84, 0.99),
            metallic=0.0,
            normal_strength=1.08,
            ground_dirt=0.40,
            dirt_height=0.60,
            dirt_srgb=(0.25, 0.21, 0.16),
            ao_strength=0.60,
            ao_distance=1.3,
            edge_wear=0.12,
        ),
        "plaster": pc.make_scanned_material(
            "rbl_plaster",
            textures_dir,
            "painted_plaster_wall",
            tile_meters=1.8,
            uv_offset=off(),
            tint_srgb=plaster_tint,
            tint_strength=0.36,
            color_value=0.82,
            color_saturation=0.88,
            roughness_scale=1.18,
            roughness_clamp=(0.85, 0.99),
            metallic=0.0,
            normal_strength=0.95,
            ground_dirt=0.48,
            dirt_height=0.75,
            dirt_srgb=(0.26, 0.23, 0.18),
            ao_strength=0.60,
            ao_distance=1.3,
            edge_wear=0.10,
        ),
        "terracotta": pc.make_scanned_material(
            "rbl_terracotta",
            textures_dir,
            "clay_roof_tiles_02",
            tile_meters=1.9,
            uv_offset=off(),
            color_value=0.88,
            color_saturation=0.95,
            roughness_scale=1.15,
            roughness_clamp=(0.82, 0.98),
            metallic=0.0,
            normal_strength=1.08,
            ground_dirt=0.34,
            dirt_height=0.55,
            dirt_srgb=(0.25, 0.21, 0.16),
            ao_strength=0.58,
            ao_distance=1.2,
            edge_wear=0.10,
        ),
        "slate": pc.make_scanned_material(
            "rbl_slate",
            textures_dir,
            "roof_slates_02",
            tile_meters=2.0,
            uv_offset=off(),
            tint_srgb=(0.20, 0.24, 0.31),
            tint_strength=0.30,
            color_value=0.78,
            color_saturation=0.88,
            roughness_scale=1.15,
            roughness_clamp=(0.82, 0.98),
            metallic=0.0,
            normal_strength=1.05,
            ground_dirt=0.34,
            dirt_height=0.55,
            dirt_srgb=(0.24, 0.22, 0.18),
            ao_strength=0.58,
            ao_distance=1.2,
            edge_wear=0.12,
        ),
        "charred": pc.make_scanned_material(
            "rbl_charred",
            textures_dir,
            "weathered_brown_planks",
            tile_meters=1.4,
            uv_offset=off(),
            color_value=0.16,
            color_saturation=0.22,
            roughness_scale=1.22,
            roughness_clamp=(0.88, 0.99),
            metallic=0.0,
            normal_strength=1.08,
            ground_dirt=0.22,
            dirt_height=0.45,
            dirt_srgb=(0.18, 0.16, 0.13),
            ao_strength=0.64,
            ao_distance=1.1,
            edge_wear=0.06,
        ),
    }


def _outline_radius(
    ang: float,
    rx: float,
    ry: float,
    lobes: list[tuple[float, float, float]],
) -> tuple[float, float]:
    """Irregular house-collapse outline (soft rectangle + directional spill lobes)."""
    ca = math.cos(ang)
    sa = math.sin(ang)
    p = 2.6
    denom = (abs(ca) ** p + abs(sa) ** p) ** (1.0 / p)
    bx = (ca / max(denom, 1e-4)) * rx
    by = (sa / max(denom, 1e-4)) * ry
    mod = 1.0
    for freq, phase, amp in lobes:
        mod += amp * math.cos(freq * ang + phase)
    return bx * mod, by * mod


def _mound_height(
    x: float,
    y: float,
    r_frac: float,
    peaks: list[tuple[float, float, float, float]],
    hollow: tuple[float, float, float, float],
    rng_jitter: float = 0.0,
) -> float:
    """Compute sculpted rubble mound height at (x, y) with radial falloff to SKIRT_DEPTH."""
    if r_frac >= 0.999:
        return SKIRT_DEPTH
    if r_frac > 0.80:
        t = (r_frac - 0.80) / 0.20
        return (1.0 - t) * 0.05 + t * SKIRT_DEPTH

    env = max(0.0, 1.0 - (r_frac / 0.82) ** 1.60)
    h = 0.36 * env
    for px, py, sigma, amp in peaks:
        d2 = (x - px) ** 2 + (y - py) ** 2
        h += amp * math.exp(-d2 / (2.0 * sigma * sigma)) * (0.35 + 0.65 * env)
    hx, hy, hsig, hamp = hollow
    hd2 = (x - hx) ** 2 + (y - hy) ** 2
    h -= hamp * math.exp(-hd2 / (2.0 * hsig * hsig)) * env
    h += rng_jitter * env
    return max(0.02, min(1.02, h))


def _add_rubble_mound(
    bm: bmesh.types.BMesh,
    rx: float,
    ry: float,
    lobes: list[tuple[float, float, float]],
    peaks: list[tuple[float, float, float, float]],
    hollow: tuple[float, float, float, float],
    rng: random.Random,
    mat_mound: int,
) -> dict[str, object]:
    """Build a sculpted irregular rubble mound whose outer skirt drops to z = -0.30."""
    n_ang = 26
    ring_fracs = [0.22, 0.46, 0.70, 0.85, 1.00]

    center_z = _mound_height(0.0, 0.0, 0.0, peaks, hollow, rng.uniform(-0.04, 0.04))
    v_center = bm.verts.new((0.0, 0.0, center_z))

    rings: list[list[bmesh.types.BMVert]] = []
    for r_idx, rf in enumerate(ring_fracs):
        ring: list[bmesh.types.BMVert] = []
        for a_idx in range(n_ang):
            ang = (math.tau * a_idx) / n_ang
            ox, oy = _outline_radius(ang, rx, ry, lobes)
            r_jit = 1.0 if r_idx == len(ring_fracs) - 1 else rng.uniform(0.93, 1.07)
            x = ox * rf * r_jit
            y = oy * rf * r_jit
            z_jit = 0.0 if r_idx >= len(ring_fracs) - 1 else rng.uniform(-0.08, 0.10)
            z = _mound_height(x, y, rf, peaks, hollow, z_jit)
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)

    for a_idx in range(n_ang):
        an = (a_idx + 1) % n_ang
        f = bm.faces.new((v_center, rings[0][a_idx], rings[0][an]))
        f.material_index = mat_mound

    for r_idx in range(len(rings) - 1):
        r0 = rings[r_idx]
        r1 = rings[r_idx + 1]
        for a_idx in range(n_ang):
            an = (a_idx + 1) % n_ang
            f = bm.faces.new((r0[a_idx], r1[a_idx], r1[an], r0[an]))
            f.material_index = mat_mound

    def sample_z(x: float, y: float) -> float:
        ang = math.atan2(y, x)
        ox, oy = _outline_radius(ang, rx, ry, lobes)
        outer_r = math.hypot(ox, oy)
        rf = min(1.0, math.hypot(x, y) / max(outer_r, 1e-4))
        return _mound_height(x, y, rf, peaks, hollow, 0.0)

    return {"sample_z": sample_z}


def _add_broken_wall_slab(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    width: float,
    length: float,
    thickness: float,
    rot_euler: tuple[float, float, float],
    rng: random.Random,
    mat_face: int,
    mat_edge: int,
    max_z: float = MAX_RUBBLE_HEIGHT - 0.03,
) -> None:
    """Create a fractured rectangular wall or roof slab: 2 straight architectural edges + jagged broken break."""
    hw = width * 0.5
    hl = length * 0.5
    # 6-point fractured rectangle: clean bottom-left/bottom-right corner, jagged diagonal/stepped break across top
    pts_2d = [
        (-hw, -hl),
        (hw * rng.uniform(0.86, 1.02), -hl),
        (hw * rng.uniform(0.90, 1.04), hl * rng.uniform(-0.10, 0.25)),
        (hw * rng.uniform(0.32, 0.65), hl * rng.uniform(0.68, 1.00)),
        (-hw * rng.uniform(0.15, 0.55), hl * rng.uniform(0.72, 1.04)),
        (-hw * rng.uniform(0.92, 1.02), hl * rng.uniform(0.20, 0.68)),
    ]

    mat = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    ht = thickness * 0.5

    top_world = [mat @ Vector((px, py, ht)) for px, py in pts_2d]
    bot_world = [mat @ Vector((px, py, -ht)) for px, py in pts_2d]
    peak_z = max(v.z for v in top_world + bot_world)
    dz = min(0.0, max_z - peak_z)

    top_verts = [bm.verts.new((v.x, v.y, v.z + dz)) for v in top_world]
    bot_verts = [bm.verts.new((v.x, v.y, v.z + dz)) for v in bot_world]

    f_top = bm.faces.new(tuple(top_verts))
    f_top.material_index = mat_face
    f_bot = bm.faces.new(tuple(reversed(bot_verts)))
    f_bot.material_index = mat_edge

    n = len(pts_2d)
    for i in range(n):
        inext = (i + 1) % n
        f = bm.faces.new((bot_verts[i], bot_verts[inext], top_verts[inext], top_verts[i]))
        f.material_index = mat_edge


def _add_foundation_stub(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    thickness: float,
    heights: list[float],
    mat_wall: int,
    mat_top: int,
) -> None:
    """Low jagged broken foundation/wall stub rooted at z = SKIRT_DEPTH, strictly <= 1.05 m."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4 or len(heights) < 2:
        return
    fwd = axis / length
    side = Vector((-fwd.y, fwd.x, 0.0)) * (thickness * 0.5)
    n = len(heights)
    cols = []
    for i, h in enumerate(heights):
        t = i / (n - 1)
        base = p0.lerp(p1, t)
        hc = min(1.05, h)
        fb = bm.verts.new(Vector((base.x, base.y, SKIRT_DEPTH)) + side)
        bb = bm.verts.new(Vector((base.x, base.y, SKIRT_DEPTH)) - side)
        bt = bm.verts.new(Vector((base.x, base.y, hc)) - side)
        ft = bm.verts.new(Vector((base.x, base.y, hc)) + side)
        cols.append((fb, bb, bt, ft))

    for i in range(n - 1):
        fb0, bb0, bt0, ft0 = cols[i]
        fb1, bb1, bt1, ft1 = cols[i + 1]
        for verts, mi in (
            ((fb0, fb1, ft1, ft0), mat_wall),
            ((bb1, bb0, bt0, bt1), mat_wall),
            ((ft0, ft1, bt1, bt0), mat_top),
        ):
            f = bm.faces.new(verts)
            f.material_index = mi
    f0 = bm.faces.new((cols[0][1], cols[0][0], cols[0][3], cols[0][2]))
    f0.material_index = mat_top
    f1 = bm.faces.new((cols[-1][0], cols[-1][1], cols[-1][2], cols[-1][3]))
    f1.material_index = mat_top


def _add_rubble_chunk(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    rot_euler: tuple[float, float, float],
    rng: random.Random,
    mat_index: int,
    max_z: float = MAX_RUBBLE_HEIGHT - 0.03,
) -> None:
    """Create an angular, asymmetrically fractured masonry chunk (12 tris)."""
    sx, sy, sz = size
    mat = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    res = bmesh.ops.create_cube(bm, size=1.0)
    verts = res["verts"]
    coords = []
    for v in verts:
        p = Vector((
            v.co.x * sx * rng.uniform(0.76, 1.22),
            v.co.y * sy * rng.uniform(0.76, 1.22),
            v.co.z * sz * rng.uniform(0.78, 1.18),
        ))
        coords.append(mat @ p)
    peak_z = max(c.z for c in coords)
    dz = min(0.0, max_z - peak_z)
    for v, c in zip(verts, coords):
        v.co = Vector((c.x, c.y, c.z + dz))
    for f in {f for v in verts for f in v.link_faces}:
        f.material_index = mat_index


def _add_charred_beam(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    width: float,
    thickness: float,
    mat_index: int,
    splinter_end: bool = True,
) -> None:
    """Add a charred timber beam from p0 to p1, optionally tapering to a splintered broken tip."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4:
        return
    fwd = axis / length
    up_ref = Vector((0.0, 0.0, 1.0)) if abs(fwd.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    side = fwd.cross(up_ref).normalized()
    up = side.cross(fwd).normalized()

    hw = width * 0.5
    ht = thickness * 0.5

    def ring_at(pos: Vector, sw: float, st: float) -> list[bmesh.types.BMVert]:
        return [
            bm.verts.new(pos - side * sw - up * st),
            bm.verts.new(pos + side * sw - up * st),
            bm.verts.new(pos + side * sw + up * st),
            bm.verts.new(pos - side * sw + up * st),
        ]

    r0 = ring_at(p0, hw, ht)
    if splinter_end:
        p_mid = p0.lerp(p1, 0.84)
        r1 = ring_at(p_mid, hw * 0.94, ht * 0.94)
        r2 = ring_at(p1, hw * 0.36, ht * 0.30)
        rings = [r0, r1, r2]
    else:
        r1 = ring_at(p1, hw * 0.92, ht * 0.92)
        rings = [r0, r1]

    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for s in range(4):
            sn = (s + 1) % 4
            f = bm.faces.new((a[s], a[sn], b[sn], b[s]))
            f.material_index = mat_index
    f_start = bm.faces.new(tuple(reversed(rings[0])))
    f_start.material_index = mat_index
    f_end = bm.faces.new(tuple(rings[-1]))
    f_end.material_index = mat_index


def _verify_bounds(obj: bpy.types.Object, beam_max_z: float) -> None:
    """Verify origin, footprint, skirt depth, and height caps before baking."""
    xs = [v.co.x for v in obj.data.vertices]
    ys = [v.co.y for v in obj.data.vertices]
    zs = [v.co.z for v in obj.data.vertices]
    span_x = max(xs) - min(xs)
    span_y = max(ys) - min(ys)
    min_z = min(zs)
    max_z = max(zs)
    tris = pc.tri_count(obj)
    print(
        f"CHECK {obj.name}: span=({span_x:.2f} x {span_y:.2f} m), "
        f"z=[{min_z:.2f}, {max_z:.2f}] m, tris={tris}/{MAX_TRIS}"
    )
    if max_z > beam_max_z + 0.02:
        raise RuntimeError(f"{obj.name}: max Z {max_z:.2f} m exceeds {beam_max_z:.2f} m")
    if min_z > -0.20:
        raise RuntimeError(f"{obj.name}: skirt min Z {min_z:.2f} m does not reach ~-0.3 m")
    if tris > MAX_TRIS:
        raise RuntimeError(f"{obj.name}: {tris} tris exceeds {MAX_TRIS}")


def build_rubble_a(out_dir: Path, textures_dir: Path) -> None:
    """Collapsed farmhouse_a: warm plaster slabs with exposed red brick edges, terracotta tiles, charred beams."""
    pc.clear_scene()
    rng = random.Random(901)
    mats = _rubble_materials(
        textures_dir, variant_seed=1, plaster_tint=(0.68, 0.63, 0.54), mound_brick_weight=0.40
    )
    mat_list = [
        mats["mound"],        # 0
        mats["rubble_stone"], # 1
        mats["brick"],        # 2
        mats["plaster"],      # 3
        mats["terracotta"],   # 4
        mats["charred"],      # 5
    ]
    bm = bmesh.new()

    lobes = [(2.0, 0.45, 0.055), (3.0, -0.80, 0.065), (5.0, 1.30, 0.035)]
    peaks = [
        (-1.35, 0.55, 1.85, 0.66),
        (1.55, -0.45, 1.75, 0.62),
        (0.25, 1.25, 1.50, 0.44),
    ]
    hollow = (0.1, -0.75, 1.35, 0.22)
    mound = _add_rubble_mound(
        bm, rx=4.85, ry=4.15, lobes=lobes, peaks=peaks, hollow=hollow, rng=rng, mat_mound=0
    )
    sample_z = mound["sample_z"]

    # Low broken corner foundation stubs echoing the original rectangular farmhouse footprint
    _add_foundation_stub(
        bm, Vector((-3.5, 2.25, 0)), Vector((-1.0, 2.25, 0)), 0.36,
        [0.42, 0.80, 0.94, 0.64, 0.32], mat_wall=3, mat_top=2,
    )
    _add_foundation_stub(
        bm, Vector((-3.5, 0.35, 0)), Vector((-3.5, 2.25, 0)), 0.36,
        [0.32, 0.68, 0.90, 0.52], mat_wall=1, mat_top=2,
    )
    _add_foundation_stub(
        bm, Vector((1.5, -2.4, 0)), Vector((3.55, -2.4, 0)), 0.36,
        [0.30, 0.72, 0.82, 0.46], mat_wall=3, mat_top=2,
    )

    # Large tilted fractured wall slabs: plaster face + exposed red brick broken edges
    wall_slabs = [
        # (x, y, w, l, thick, rot_xyz, mat_face, mat_edge)
        (-1.85, -0.75, 2.45, 1.55, 0.30, (0.28, 0.22, 0.28), 3, 2),
        (1.80, 0.80, 2.30, 1.45, 0.30, (-0.26, -0.24, -0.42), 3, 2),
        (-0.15, 1.60, 2.15, 1.35, 0.28, (0.32, -0.14, 0.16), 3, 2),
        (2.40, -1.20, 1.95, 1.25, 0.30, (-0.24, 0.30, 0.68), 2, 3),
        (-2.75, 1.00, 1.80, 1.15, 0.28, (0.22, -0.32, -0.52), 3, 2),
        (0.55, -1.85, 1.75, 1.15, 0.28, (-0.30, 0.18, 0.14), 3, 2),
    ]
    for sx, sy, sw, sl, st, rot, mf, me in wall_slabs:
        sz = sample_z(sx, sy) + 0.14
        _add_broken_wall_slab(bm, (sx, sy, sz), sw, sl, st, rot, rng, mat_face=mf, mat_edge=me)

    # Prominent broken terracotta roof-tile deck sections resting high on the heap
    roof_slabs = [
        (-0.75, 0.40, 2.35, 1.60, 0.14, (0.24, -0.20, 0.36)),
        (1.05, -0.35, 2.20, 1.45, 0.14, (-0.26, 0.22, -0.48)),
        (-2.35, -1.45, 1.65, 1.15, 0.13, (0.22, 0.26, 0.80)),
        (0.45, 2.05, 1.55, 1.05, 0.13, (-0.22, -0.18, 0.22)),
        (2.65, 0.20, 1.45, 1.00, 0.13, (0.18, -0.24, -0.28)),
    ]
    for rx_, ry_, rw, rl, rt, rot in roof_slabs:
        rz = sample_z(rx_, ry_) + 0.22
        _add_broken_wall_slab(bm, (rx_, ry_, rz), rw, rl, rt, rot, rng, mat_face=4, mat_edge=5)

    # Dense broken brick, plaster, terracotta tile, and stone masonry chunks heaped across the mound
    for k in range(58):
        ang = rng.uniform(0.0, math.tau)
        # Concentrate 75% in the inner/mid heap and 25% spilling onto the outer apron
        dist_frac = rng.uniform(0.08, 0.66) if k < 44 else rng.uniform(0.62, 0.78)
        ox, oy = _outline_radius(ang, 4.85, 4.15, lobes)
        px = ox * dist_frac
        py = oy * dist_frac
        pz = sample_z(px, py) + rng.uniform(0.05, 0.22) * (1.0 - 0.55 * dist_frac)
        scale_falloff = 1.0 - 0.38 * dist_frac
        sx = rng.uniform(0.30, 0.74) * scale_falloff
        sy = rng.uniform(0.24, 0.58) * scale_falloff
        sz = rng.uniform(0.16, 0.36) * scale_falloff
        rot = (rng.uniform(-0.65, 0.65), rng.uniform(-0.65, 0.65), rng.uniform(0.0, math.tau))
        mod = k % 8
        if mod in (0, 1, 2):
            mi = 2  # red brick
        elif mod in (3, 4):
            mi = 4  # terracotta tile cluster
        elif mod in (5, 6):
            mi = 3  # plaster chunk
        else:
            mi = 1  # stone rubble
        _add_rubble_chunk(bm, (px, py, pz), (sx, sy, sz), rot, rng, mat_index=mi)

    # 4 prominent charred timber beams sitting clearly atop the debris:
    # 2 long fallen ridge/rafter beams resting across the slabs (<= 1.26 m)
    _add_charred_beam(bm, Vector((-2.8, -0.25, 0.68)), Vector((0.85, 1.35, 1.22)), 0.21, 0.21, 5, splinter_end=True)
    _add_charred_beam(bm, Vector((0.15, -1.75, 0.72)), Vector((3.25, 0.25, 1.04)), 0.20, 0.20, 5, splinter_end=True)
    # 2 thin broken rafters jutting out diagonally (<= 1.80 m)
    _add_charred_beam(bm, Vector((-2.05, 0.85, 0.78)), Vector((-0.45, 0.05, 1.74)), 0.16, 0.16, 5, splinter_end=True)
    _add_charred_beam(bm, Vector((2.15, -0.65, 0.72)), Vector((0.85, 0.30, 1.60)), 0.15, 0.15, 5, splinter_end=True)

    obj = pc.new_mesh_object("rubble_a", bm)
    pc.set_smooth_by_angle(obj, 34.0)
    for m in mat_list:
        obj.data.materials.append(m)

    _verify_bounds(obj, MAX_BEAM_HEIGHT)
    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "rubble_a", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=False, samples=16
    )
    pc.export_glb(obj, out_dir / "rubble_a.glb", max_tris=MAX_TRIS)


def build_rubble_b(out_dir: Path, textures_dir: Path) -> None:
    """Collapsed farmhouse_b: red brick wall slabs, slate roof fragments, plaster chunks, charred beams."""
    pc.clear_scene()
    rng = random.Random(907)
    mats = _rubble_materials(
        textures_dir, variant_seed=2, plaster_tint=(0.64, 0.60, 0.54), mound_brick_weight=0.58
    )
    mat_list = [
        mats["mound"],        # 0
        mats["rubble_stone"], # 1
        mats["brick"],        # 2
        mats["plaster"],      # 3
        mats["slate"],        # 4
        mats["charred"],      # 5
        mats["terracotta"],   # 6
    ]
    bm = bmesh.new()

    lobes = [(2.0, -0.70, 0.055), (3.0, 1.15, 0.065), (5.0, -0.40, 0.035)]
    peaks = [
        (1.25, 0.80, 1.80, 0.68),
        (-1.60, -0.45, 1.75, 0.60),
        (-0.25, -1.35, 1.45, 0.44),
    ]
    hollow = (-0.2, 0.70, 1.35, 0.24)
    mound = _add_rubble_mound(
        bm, rx=4.75, ry=4.15, lobes=lobes, peaks=peaks, hollow=hollow, rng=rng, mat_mound=0
    )
    sample_z = mound["sample_z"]

    # Low broken brick & stone foundation corner stubs (different corners from rubble_a)
    _add_foundation_stub(
        bm, Vector((1.1, 2.3, 0)), Vector((3.45, 2.3, 0)), 0.38,
        [0.36, 0.74, 0.94, 0.68, 0.34], mat_wall=2, mat_top=1,
    )
    _add_foundation_stub(
        bm, Vector((3.45, 0.25, 0)), Vector((3.45, 2.3, 0)), 0.38,
        [0.32, 0.62, 0.84, 0.56], mat_wall=2, mat_top=3,
    )
    _add_foundation_stub(
        bm, Vector((-3.45, -2.1, 0)), Vector((-1.25, -2.1, 0)), 0.36,
        [0.40, 0.78, 0.70, 0.32], mat_wall=1, mat_top=2,
    )

    # Large tilted fractured brick & plaster wall slabs
    wall_slabs = [
        (1.60, 0.50, 2.45, 1.55, 0.32, (-0.26, -0.22, -0.35), 2, 3),
        (-1.75, -0.65, 2.30, 1.45, 0.30, (0.28, 0.20, 0.48), 2, 3),
        (2.25, -1.10, 1.95, 1.30, 0.28, (-0.24, 0.28, -0.62), 3, 2),  # fallen plaster annex wall
        (-0.50, 1.65, 2.05, 1.30, 0.30, (0.30, -0.16, 0.22), 2, 3),
        (-2.65, 0.90, 1.75, 1.15, 0.28, (0.22, -0.30, 0.74), 3, 2),
        (0.35, -1.85, 1.85, 1.20, 0.30, (-0.28, 0.20, -0.18), 2, 1),
    ]
    for sx, sy, sw, sl, st, rot, mf, me in wall_slabs:
        sz = sample_z(sx, sy) + 0.14
        _add_broken_wall_slab(bm, (sx, sy, sz), sw, sl, st, rot, rng, mat_face=mf, mat_edge=me)

    # Prominent broken dark slate roof-deck sections + chimney clay tile shard
    roof_slabs = [
        (0.70, -0.30, 2.35, 1.55, 0.14, (-0.26, 0.20, 0.35), 4),
        (-1.05, 0.60, 2.15, 1.40, 0.14, (0.24, -0.22, -0.42), 4),
        (2.05, 1.55, 1.55, 1.10, 0.13, (-0.22, -0.24, 0.68), 4),
        (-2.15, -1.55, 1.60, 1.10, 0.13, (0.22, 0.24, -0.78), 4),
        (0.15, 0.10, 1.25, 0.90, 0.13, (0.18, 0.24, 0.15), 6),  # broken terracotta ridge/chimney shard
    ]
    for rx_, ry_, rw, rl, rt, rot, mf in roof_slabs:
        rz = sample_z(rx_, ry_) + 0.22
        _add_broken_wall_slab(bm, (rx_, ry_, rz), rw, rl, rt, rot, rng, mat_face=mf, mat_edge=5)

    # Dense broken brick, slate, plaster, and stone masonry chunks
    for k in range(58):
        ang = rng.uniform(0.0, math.tau)
        dist_frac = rng.uniform(0.08, 0.66) if k < 44 else rng.uniform(0.62, 0.78)
        ox, oy = _outline_radius(ang, 4.75, 4.15, lobes)
        px = ox * dist_frac
        py = oy * dist_frac
        pz = sample_z(px, py) + rng.uniform(0.05, 0.22) * (1.0 - 0.55 * dist_frac)
        scale_falloff = 1.0 - 0.38 * dist_frac
        sx = rng.uniform(0.30, 0.74) * scale_falloff
        sy = rng.uniform(0.24, 0.58) * scale_falloff
        sz = rng.uniform(0.16, 0.36) * scale_falloff
        rot = (rng.uniform(-0.65, 0.65), rng.uniform(-0.65, 0.65), rng.uniform(0.0, math.tau))
        mod = k % 8
        if mod in (0, 1, 2):
            mi = 2  # red brick
        elif mod in (3, 4):
            mi = 4  # dark slate
        elif mod in (5, 6):
            mi = 3  # pale plaster
        else:
            mi = 1  # stone rubble
        _add_rubble_chunk(bm, (px, py, pz), (sx, sy, sz), rot, rng, mat_index=mi)

    # 3 prominent charred timber beams sitting clearly atop the debris (1 broken beam jutting to 1.72 m)
    _add_charred_beam(bm, Vector((-2.85, 0.60, 0.68)), Vector((0.65, -1.20, 1.18)), 0.21, 0.21, 5, splinter_end=True)
    _add_charred_beam(bm, Vector((-0.25, 1.85, 0.72)), Vector((2.85, -0.35, 1.04)), 0.20, 0.20, 5, splinter_end=True)
    _add_charred_beam(bm, Vector((2.10, 0.80, 0.76)), Vector((0.50, 0.00, 1.72)), 0.16, 0.16, 5, splinter_end=True)

    obj = pc.new_mesh_object("rubble_b", bm)
    pc.set_smooth_by_angle(obj, 34.0)
    for m in mat_list:
        obj.data.materials.append(m)

    _verify_bounds(obj, MAX_BEAM_HEIGHT)
    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "rubble_b", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=False, samples=16
    )
    pc.export_glb(obj, out_dir / "rubble_b.glb", max_tris=MAX_TRIS)


def main() -> None:
    args = pc.parse_cli_args()
    out_dir = Path(args["out"]) if "out" in args else pc.OUT_DIR
    textures_dir = pc.resolve_textures_dir(args)
    build_rubble_a(out_dir, textures_dir)
    build_rubble_b(out_dir, textures_dir)


if __name__ == "__main__":
    main()
