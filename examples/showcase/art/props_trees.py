"""Build and bake Bloodfront showcase trees and foliage props:
  pine_a, pine_b (shared conifer atlas),
  oak_a, oak_b (shared oak leaf-spray atlas, custom crown normals),
  birch_a (birch leaf-spray atlas, custom crown normals),
  bush_a (leaf-spray shrub, custom crown normals),
  dead_tree.

Run via headless Blender:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/props_trees.py -- --textures-dir /tmp/bloodfront-pbr-scans [--out <dir>]
  Optional: -- --only broadleaf   (rebuilds only oak_a, oak_b, birch_a, bush_a)

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  pine_bark/              (pine_bark_{diff,rough,nor_gl,ao}_1k.jpg)
  bark_brown_02/          (bark_brown_02_{diff,rough,nor_gl,ao}_1k.jpg)
  weathered_brown_planks/ (weathered_brown_planks_{diff,rough,nor_gl,ao}_1k.jpg)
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


# ---------------------------------------------------------------------------
# Conifers (pine_a, pine_b) — unchanged
# ---------------------------------------------------------------------------

def _bake_shared_pine_atlas(textures_dir: Path, size: int = 512) -> dict[str, bpy.types.Image]:
    """Bake a shared 2-region conifer atlas (left: scanned pine bark, right: drooping spruce needles)."""
    bm = bmesh.new()
    v0 = bm.verts.new((0.0, 0.0, 0.0))
    v1 = bm.verts.new((0.5, 0.0, 0.0))
    v2 = bm.verts.new((0.5, 1.0, 0.0))
    v3 = bm.verts.new((0.0, 1.0, 0.0))
    f_bark = bm.faces.new((v0, v1, v2, v3))
    f_bark.material_index = 0

    v4 = bm.verts.new((0.5, 0.0, 0.0))
    v5 = bm.verts.new((1.0, 0.0, 0.0))
    v6 = bm.verts.new((1.0, 1.0, 0.0))
    v7 = bm.verts.new((0.5, 1.0, 0.0))
    f_leaf = bm.faces.new((v4, v5, v6, v7))
    f_leaf.material_index = 1

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for f in (f_bark, f_leaf):
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (co.x, co.y)

    card = pc.new_mesh_object("pine_atlas_card", bm)

    mat_bark = pc.make_scanned_material(
        "pine_bark_src",
        textures_dir,
        "pine_bark",
        tile_meters=0.5,
        uv_layer_name="UVMap",
        color_value=0.85,
        roughness_scale=1.05,
        roughness_clamp=(0.72, 0.96),
        normal_strength=1.0,
        ground_dirt=0.0,
        ao_strength=0.0,
        edge_wear=0.0,
    )
    mat_leaf = pc.make_procedural_material(
        "pine_leaf_src",
        base_srgb=(0.15, 0.23, 0.13),
        alt_srgb=(0.24, 0.31, 0.17),
        roughness=0.84,
        roughness_var=0.10,
        pattern="foliage",
        noise_scale=28.0,
        detail=8.0,
        bump_strength=0.55,
        bump_distance=0.04,
        ground_dirt=0.0,
        ao_strength=0.0,
        edge_wear=0.0,
    )
    nt = mat_leaf.node_tree
    rr_alb = nt.nodes.get("BAKE_ALBEDO_OUT")
    if rr_alb and rr_alb.inputs[0].is_linked:
        src_sock = rr_alb.inputs[0].links[0].from_socket
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["UV"], sep.inputs["Vector"])
        shade_map = nt.nodes.new("ShaderNodeMapRange")
        shade_map.inputs["From Min"].default_value = 0.0
        shade_map.inputs["From Max"].default_value = 1.0
        shade_map.inputs["To Min"].default_value = 0.48
        shade_map.inputs["To Max"].default_value = 1.15
        nt.links.new(sep.outputs["Y"], shade_map.inputs["Value"])
        mul = nt.nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        nt.links.new(src_sock, mul.inputs["A"])
        nt.links.new(shade_map.outputs["Result"], mul.inputs["B"])
        nt.links.new(mul.outputs["Result"], rr_alb.inputs[0])

    card.data.materials.append(mat_bark)
    card.data.materials.append(mat_leaf)

    images = pc.bake_to_single_pbr_material(
        card,
        "pine_shared",
        albedo_size=size,
        data_size=256,
        bake_normal=True,
        bake_mr=False,
        bake_emissive=False,
        samples=8,
    )
    bpy.data.objects.remove(card, do_unlink=True)
    return images


def _add_pine_bough(
    bm: bmesh.types.BMesh,
    uv_layer,
    origin: Vector,
    azimuth: float,
    length: float,
    width: float,
    thickness: float,
    droop: float,
    rng: random.Random,
) -> None:
    fwd = Vector((math.cos(azimuth), math.sin(azimuth), 0.0))
    side = Vector((-math.sin(azimuth), math.cos(azimuth), 0.0))
    up = Vector((0.0, 0.0, 1.0))

    r_top = origin + up * (thickness * 0.6)
    r_l = origin - side * (width * 0.32) - up * (thickness * 0.3)
    r_r = origin + side * (width * 0.32) - up * (thickness * 0.3)

    mid_c = origin + fwd * (length * 0.56) - up * (droop * 0.38) + side * rng.uniform(-0.08, 0.08) * length
    m_top = mid_c + up * (thickness * 0.55)
    m_l = mid_c - side * (width * 0.55) - up * (thickness * 0.35)
    m_r = mid_c + side * (width * 0.55) - up * (thickness * 0.35)

    tip = origin + fwd * length - up * droop + side * rng.uniform(-0.1, 0.1) * length

    vr_t = bm.verts.new(r_top)
    vr_l = bm.verts.new(r_l)
    vr_r = bm.verts.new(r_r)
    vm_t = bm.verts.new(m_top)
    vm_l = bm.verts.new(m_l)
    vm_r = bm.verts.new(m_r)
    v_tip = bm.verts.new(tip)

    faces_uv = [
        ((vr_t, vr_l, vr_r), [(0.75, 0.08), (0.58, 0.08), (0.92, 0.08)]),
        ((vr_t, vm_t, vm_l, vr_l), [(0.75, 0.10), (0.75, 0.58), (0.56, 0.56), (0.58, 0.10)]),
        ((vr_r, vm_r, vm_t, vr_t), [(0.92, 0.10), (0.94, 0.56), (0.75, 0.58), (0.75, 0.10)]),
        ((vr_l, vm_l, vm_r, vr_r), [(0.58, 0.08), (0.56, 0.45), (0.94, 0.45), (0.92, 0.08)]),
        ((vm_t, v_tip, vm_l), [(0.75, 0.58), (0.75, 0.96), (0.56, 0.56)]),
        ((vm_r, v_tip, vm_t), [(0.94, 0.56), (0.75, 0.96), (0.75, 0.58)]),
        ((vm_l, v_tip, vm_r), [(0.56, 0.45), (0.75, 0.88), (0.94, 0.45)]),
    ]
    u_jitter = rng.uniform(-0.04, 0.04)
    for verts, uvs in faces_uv:
        f = bm.faces.new(verts)
        f.material_index = 0
        for loop, (u, v) in zip(f.loops, uvs):
            loop[uv_layer].uv = (max(0.54, min(0.96, u + u_jitter)), v)


def build_pine(name: str, height: float, seed: int, shared_atlas: dict[str, bpy.types.Image], out_dir: Path) -> None:
    rng = random.Random(seed)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    lean_x = rng.uniform(-0.18, 0.18)
    lean_y = rng.uniform(-0.18, 0.18)
    trunk_pts = [
        Vector((0.0, 0.0, -1.0)),
        Vector((0.0, 0.0, 0.0)),
        Vector((lean_x * 0.35, lean_y * 0.35, height * 0.30)),
        Vector((lean_x * 0.75, lean_y * 0.75, height * 0.65)),
        Vector((lean_x, lean_y, height * 0.96)),
    ]
    base_r = 0.28 * (height / 11.0)
    trunk_radii = [base_r * 1.25, base_r, base_r * 0.68, base_r * 0.38, 0.05]
    trunk_faces = pc.add_segmented_limb(bm, trunk_pts, trunk_radii, segments=5, mat_index=0)
    for f in trunk_faces:
        for loop in f.loops:
            z_norm = max(0.02, min(0.98, (loop.vert.co.z + 1.0) / (height + 1.0)))
            ang = (math.atan2(loop.vert.co.y, loop.vert.co.x) + math.pi) / math.tau
            loop[uv_layer].uv = (0.04 + ang * 0.40, z_norm)

    def trunk_at(z: float) -> Vector:
        t = max(0.0, min(1.0, z / (height * 0.96)))
        return Vector((lean_x * t, lean_y * t, z))

    whorl_specs = [
        (0.18, 5, 0.28, 0.16, 0.11),
        (0.31, 6, 0.26, 0.15, 0.10),
        (0.44, 6, 0.23, 0.14, 0.09),
        (0.57, 6, 0.19, 0.125, 0.075),
        (0.69, 5, 0.15, 0.11, 0.06),
        (0.80, 5, 0.11, 0.09, 0.045),
        (0.89, 4, 0.075, 0.065, 0.03),
    ]
    base_angle = rng.uniform(0.0, math.tau)
    for w_idx, (z_frac, count, r_frac, w_frac, d_frac) in enumerate(whorl_specs):
        base_angle += 0.63 + rng.uniform(-0.25, 0.25)
        for i in range(count):
            if w_idx == 0 and i == 4 and rng.random() < 0.45:
                continue
            az = base_angle + (math.tau * i) / count + rng.uniform(-0.26, 0.26)
            z = height * (z_frac + rng.uniform(-0.02, 0.02))
            length = height * r_frac * rng.uniform(0.82, 1.20)
            width = height * w_frac * rng.uniform(0.90, 1.18)
            thickness = max(0.24, width * 0.50)
            droop = height * d_frac * rng.uniform(0.75, 1.25)
            _add_pine_bough(bm, uv_layer, trunk_at(z), az, length, width, thickness, droop, rng)

    top_c = trunk_at(height * 0.88)
    top_res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=5,
        radius1=height * 0.072,
        radius2=0.015,
        depth=height * 0.16,
        matrix=Matrix.Translation(top_c + Vector((0.0, 0.0, height * 0.05))),
    )
    for v in top_res["verts"]:
        for f in v.link_faces:
            f.material_index = 0
            for loop in f.loops:
                v_coord = 0.65 + 0.30 * max(0.0, min(1.0, (loop.vert.co.z - top_c.z) / (height * 0.14)))
                loop[uv_layer].uv = (0.75, v_coord)

    obj = pc.new_mesh_object(name, bm)
    pc.set_smooth_by_angle(obj, 42.0)
    pc.apply_baked_pbr_material(obj, name, shared_atlas, default_roughness=0.86, default_metallic=0.0)
    pc.export_glb(obj, out_dir / f"{name}.glb", max_tris=450)
    bpy.data.objects.remove(obj, do_unlink=True)


# ---------------------------------------------------------------------------
# Broadleaf leaf-spray atlas & custom crown-normal builder
# (oak_a, oak_b, birch_a, bush_a)
# ---------------------------------------------------------------------------

def _bake_broadleaf_atlas(
    name: str,
    textures_dir: Path,
    bark_base: tuple[float, float, float],
    bark_alt: tuple[float, float, float],
    bark_pattern: str,
    leaf_mid: tuple[float, float, float],
    leaf_warm: tuple[float, float, float],
    leaf_cool: tuple[float, float, float],
    size: int = 512,
) -> dict[str, bpy.types.Image]:
    """Bake a 2-region broadleaf atlas (512x512 albedo + 256x256 subtle leaf-vein normal).

    UV layout:
      Bark:   U in [0.02, 0.24], V in [0.02, 0.98] (V=0 dirt base, V=1 upper bark)
      Leaves: U in [0.28, 0.98], V in [0.02, 0.98]
              - U shifts hue subtly from cool olive (0.28) -> mid (0.63) -> warm sunlit (0.98)
              - V shifts lightness from dark interior (0.04, ~0.32x) -> mid (0.50) -> sunlit outer/top (0.96, ~1.28x)
              - Multi-scale leaf dapple baked across the foliage region
    """
    bm = bmesh.new()
    # Left bark strip [0..0.25]
    vb = [
        bm.verts.new((0.0, 0.0, 0.0)),
        bm.verts.new((0.25, 0.0, 0.0)),
        bm.verts.new((0.25, 1.0, 0.0)),
        bm.verts.new((0.0, 1.0, 0.0)),
    ]
    fb = bm.faces.new(tuple(vb))
    fb.material_index = 0

    # Right foliage canvas [0.25..1.0]
    vl = [
        bm.verts.new((0.25, 0.0, 0.0)),
        bm.verts.new((1.0, 0.0, 0.0)),
        bm.verts.new((1.0, 1.0, 0.0)),
        bm.verts.new((0.25, 1.0, 0.0)),
    ]
    fl = bm.faces.new(tuple(vl))
    fl.material_index = 1

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for f in (fb, fl):
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)

    card = pc.new_mesh_object(f"{name}_atlas_card", bm)

    # Bark material (note: for birch, map U/V so lenticels run horizontally across U)
    mat_bark = bpy.data.materials.new(f"{name}_bark_src")
    mat_bark.use_nodes = True
    nt = mat_bark.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tc = nt.nodes.new("ShaderNodeTexCoord")

    if bark_pattern == "birch":
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = (6.0, 32.0, 1.0)
        nt.links.new(tc.outputs["UV"], mapping.inputs["Vector"])
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 3.5
        noise.inputs["Detail"].default_value = 5.0
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        ramp = nt.nodes.new("ShaderNodeMapRange")
        ramp.inputs["From Min"].default_value = 0.48
        ramp.inputs["From Max"].default_value = 0.64
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Value"])
        mix_b = nt.nodes.new("ShaderNodeMix")
        mix_b.data_type = "RGBA"
        mix_b.inputs["A"].default_value = pc._srgb_to_linear(bark_base)
        mix_b.inputs["B"].default_value = pc._srgb_to_linear(bark_alt)
        nt.links.new(ramp.outputs["Result"], mix_b.inputs["Factor"])
        bark_col = mix_b.outputs["Result"]
        # Use scanned bark normal for authentic tactile relief on birch trunk
        nor_path = pc._find_scan_map(textures_dir, "bark_brown_02", "nor_gl")
        if nor_path is not None:
            bmap = nt.nodes.new("ShaderNodeMapping")
            bmap.inputs["Scale"].default_value = (4.0, 2.0, 1.0)
            nt.links.new(tc.outputs["UV"], bmap.inputs["Vector"])
            tn = nt.nodes.new("ShaderNodeTexImage")
            tn.image = pc._load_scan_image(nor_path, "Non-Color")
            nt.links.new(bmap.outputs["Vector"], tn.inputs["Vector"])
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.inputs["Strength"].default_value = 0.55
            nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
            nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    else:
        diff_path = pc._find_scan_map(textures_dir, "bark_brown_02", "diff")
        nor_path = pc._find_scan_map(textures_dir, "bark_brown_02", "nor_gl")
        if diff_path is None:
            raise FileNotFoundError(f"Missing bark_brown_02 scan in {textures_dir}")
        bmap = nt.nodes.new("ShaderNodeMapping")
        bmap.inputs["Scale"].default_value = (4.0, 2.0, 1.0)
        nt.links.new(tc.outputs["UV"], bmap.inputs["Vector"])
        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = pc._load_scan_image(diff_path, "sRGB")
        nt.links.new(bmap.outputs["Vector"], td.inputs["Vector"])
        bark_col = td.outputs["Color"]
        if nor_path is not None:
            tn = nt.nodes.new("ShaderNodeTexImage")
            tn.image = pc._load_scan_image(nor_path, "Non-Color")
            nt.links.new(bmap.outputs["Vector"], tn.inputs["Vector"])
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.inputs["Strength"].default_value = 0.90
            nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
            nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # Ground dirt gradient near V=0
    sep_uv = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["UV"], sep_uv.inputs["Vector"])
    dirt_map = nt.nodes.new("ShaderNodeMapRange")
    dirt_map.inputs["From Min"].default_value = 0.0
    dirt_map.inputs["From Max"].default_value = 0.22
    dirt_map.inputs["To Min"].default_value = 0.55
    dirt_map.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_uv.outputs["Y"], dirt_map.inputs["Value"])
    mix_dirt = nt.nodes.new("ShaderNodeMix")
    mix_dirt.data_type = "RGBA"
    nt.links.new(dirt_map.outputs["Result"], mix_dirt.inputs["Factor"])
    nt.links.new(bark_col, mix_dirt.inputs["A"])
    mix_dirt.inputs["B"].default_value = pc._srgb_to_linear((0.16, 0.14, 0.11))

    rr_a = nt.nodes.new("NodeReroute")
    rr_a.name = "BAKE_ALBEDO_OUT"
    nt.links.new(mix_dirt.outputs["Result"], rr_a.inputs[0])
    nt.links.new(rr_a.outputs[0], bsdf.inputs["Base Color"])

    # Foliage material: U = hue variation (cool -> mid -> warm), V = dark inner -> sunlit outer + crisp leaf dapple
    mat_leaf = bpy.data.materials.new(f"{name}_leaf_src")
    mat_leaf.use_nodes = True
    nt = mat_leaf.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["UV"], sep.inputs["Vector"])

    # Normalize U from [0.25..1.0] -> [0..1]
    u_norm = nt.nodes.new("ShaderNodeMapRange")
    u_norm.inputs["From Min"].default_value = 0.25
    u_norm.inputs["From Max"].default_value = 1.0
    nt.links.new(sep.outputs["X"], u_norm.inputs["Value"])

    # Cool -> Mid -> Warm horizontal hue gradient
    mix_cm = nt.nodes.new("ShaderNodeMix")
    mix_cm.data_type = "RGBA"
    mix_cm.inputs["A"].default_value = pc._srgb_to_linear(leaf_cool)
    mix_cm.inputs["B"].default_value = pc._srgb_to_linear(leaf_mid)
    u_lo = nt.nodes.new("ShaderNodeMapRange")
    u_lo.inputs["From Min"].default_value = 0.0
    u_lo.inputs["From Max"].default_value = 0.5
    nt.links.new(u_norm.outputs["Result"], u_lo.inputs["Value"])
    nt.links.new(u_lo.outputs["Result"], mix_cm.inputs["Factor"])

    mix_mw = nt.nodes.new("ShaderNodeMix")
    mix_mw.data_type = "RGBA"
    nt.links.new(mix_cm.outputs["Result"], mix_mw.inputs["A"])
    mix_mw.inputs["B"].default_value = pc._srgb_to_linear(leaf_warm)
    u_hi = nt.nodes.new("ShaderNodeMapRange")
    u_hi.inputs["From Min"].default_value = 0.5
    u_hi.inputs["From Max"].default_value = 1.0
    nt.links.new(u_norm.outputs["Result"], u_hi.inputs["Value"])
    nt.links.new(u_hi.outputs["Result"], mix_mw.inputs["Factor"])

    # Crisp multi-scale leaf-blade dapple (Voronoi cells + fine noise)
    vor = nt.nodes.new("ShaderNodeTexVoronoi")
    vor.inputs["Scale"].default_value = 54.0
    nt.links.new(tc.outputs["UV"], vor.inputs["Vector"])
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 26.0
    noise.inputs["Detail"].default_value = 6.0
    nt.links.new(tc.outputs["UV"], noise.inputs["Vector"])

    dapple_map = nt.nodes.new("ShaderNodeMapRange")
    dapple_map.inputs["From Min"].default_value = 0.15
    dapple_map.inputs["From Max"].default_value = 0.85
    dapple_map.inputs["To Min"].default_value = 0.72
    dapple_map.inputs["To Max"].default_value = 1.18
    nt.links.new(vor.outputs["Distance"], dapple_map.inputs["Value"])

    # V brightness ramp: dark interior shadow at V=0 -> sunlit top/outer at V=1
    v_shade = nt.nodes.new("ShaderNodeMapRange")
    v_shade.inputs["From Min"].default_value = 0.0
    v_shade.inputs["From Max"].default_value = 1.0
    v_shade.inputs["To Min"].default_value = 0.24
    v_shade.inputs["To Max"].default_value = 1.32
    nt.links.new(sep.outputs["Y"], v_shade.inputs["Value"])

    shade_mul = nt.nodes.new("ShaderNodeMath")
    shade_mul.operation = "MULTIPLY"
    nt.links.new(dapple_map.outputs["Result"], shade_mul.inputs[0])
    nt.links.new(v_shade.outputs["Result"], shade_mul.inputs[1])

    col_mul = nt.nodes.new("ShaderNodeMix")
    col_mul.data_type = "RGBA"
    col_mul.blend_type = "MULTIPLY"
    col_mul.inputs["Factor"].default_value = 1.0
    nt.links.new(mix_mw.outputs["Result"], col_mul.inputs["A"])
    nt.links.new(shade_mul.outputs["Value"], col_mul.inputs["B"])

    # Subtle leaf-vein normal map (low strength so custom crown normals govern macro shading!)
    lbump = nt.nodes.new("ShaderNodeBump")
    lbump.inputs["Strength"].default_value = 0.16
    lbump.inputs["Distance"].default_value = 0.02
    nt.links.new(vor.outputs["Distance"], lbump.inputs["Height"])
    nt.links.new(lbump.outputs["Normal"], bsdf.inputs["Normal"])

    rr_l = nt.nodes.new("NodeReroute")
    rr_l.name = "BAKE_ALBEDO_OUT"
    nt.links.new(col_mul.outputs["Result"], rr_l.inputs[0])
    nt.links.new(rr_l.outputs[0], bsdf.inputs["Base Color"])

    card.data.materials.append(mat_bark)
    card.data.materials.append(mat_leaf)

    images = pc.bake_to_single_pbr_material(
        card,
        f"{name}_shared",
        albedo_size=size,
        data_size=256,
        bake_normal=True,
        bake_mr=False,
        bake_emissive=False,
        samples=8,
    )
    bpy.data.objects.remove(card, do_unlink=True)
    return images


def _add_leaf_spray(
    bm: bmesh.types.BMesh,
    uv_layer,
    spray_layer,
    origin: Vector,
    out_dir: Vector,
    size_len: float,
    size_wid: float,
    bend: float,
    uv_u: float,
    uv_v: float,
    rng: random.Random,
    droop_bias: float = 0.28,
) -> None:
    """Add one double-sided, V-bent, 6-point jagged leaf spray card (8 tris total).

    Marks its vertices with spray_layer = 1 so custom crown normals can be applied
    to all leaf-spray vertices while leaving bark normals untouched.
    """
    # Aim outward and slightly downward
    d = out_dir.normalized()
    d = (d + Vector((rng.uniform(-0.22, 0.22), rng.uniform(-0.22, 0.22), -droop_bias + rng.uniform(-0.14, 0.14)))).normalized()
    world_up = Vector((0.0, 0.0, 1.0))
    if abs(d.dot(world_up)) > 0.94:
        world_up = Vector((1.0, 0.0, 0.0))
    side = d.cross(world_up).normalized()
    up = side.cross(d).normalized()
    # Random roll around spray axis for natural leaf-cluster variety
    roll = rng.uniform(-0.55, 0.55)
    cr, sr = math.cos(roll), math.sin(roll)
    side_r = side * cr + up * sr
    up_r = -side * sr + up * cr

    # 6-point serrated leaf-spray outline bent along the middle spine (V-fold + slight arch):
    #   p0: stem base
    #   p1: lower-left lobe
    #   p2: upper-left jagged tip
    #   p3: apex tip (droops slightly)
    #   p4: upper-right jagged tip
    #   p5: lower-right lobe
    #   Center ridge rises by +bend along up_r, edges fold down slightly!
    # 6-point jagged serrated leaf-cluster spray (wider notched oak/birch cluster, not a narrow blade)
    L = size_len
    W = size_wid * 0.5
    j = lambda a, b: rng.uniform(a, b)
    pts = [
        origin - d * (L * 0.14) + up_r * (bend * 0.30),                                            # 0 stem base
        origin + d * (L * j(0.16, 0.28)) - side_r * (W * j(0.82, 1.12)) - up_r * (bend * 0.38),    # 1 low-left lobe
        origin + d * (L * j(0.58, 0.74)) - side_r * (W * j(0.75, 1.05)) - up_r * (bend * 0.22),    # 2 hi-left lobe
        origin + d * (L * j(0.90, 1.08)) + side_r * (W * j(-0.14, 0.14)) - up_r * (bend * 0.45),   # 3 jagged apex
        origin + d * (L * j(0.56, 0.72)) + side_r * (W * j(0.75, 1.05)) - up_r * (bend * 0.22),    # 4 hi-right lobe
        origin + d * (L * j(0.16, 0.28)) + side_r * (W * j(0.82, 1.12)) - up_r * (bend * 0.38),    # 5 low-right lobe
    ]
    # Add a slight midpoint bulge to p0..p3 spine via vertex 2/4 vs 1/5 bend — actually 6-vert polygon
    # triangulated as 4 crisp triangles across the spine (0-1-2, 0-2-3, 0-3-4, 0-4-5) naturally creases along 0-2, 0-3, 0-4!
    # Double-sided: create front verts and back verts offset by tiny epsilon along -up_r so no duplicate-face error in BMesh
    eps = up_r * 0.004
    vf = [bm.verts.new(p + eps) for p in pts]
    vb = [bm.verts.new(p - eps) for p in pts]
    for v in vf + vb:
        v[spray_layer] = 1

    # Local UV patch in the foliage atlas around (uv_u, uv_v)
    du = 0.055
    dv = 0.065
    u0 = max(0.28, min(0.92, uv_u))
    v0 = max(0.06, min(0.92, uv_v))
    local_uvs = [
        (u0, max(0.04, v0 - dv * 0.8)),
        (max(0.27, u0 - du), v0 - dv * 0.2),
        (max(0.27, u0 - du * 0.85), min(0.96, v0 + dv * 0.5)),
        (u0, min(0.96, v0 + dv)),
        (min(0.97, u0 + du * 0.85), min(0.96, v0 + dv * 0.5)),
        (min(0.97, u0 + du), v0 - dv * 0.2),
    ]

    # Front 4 triangles (CCW looking from +up_r)
    front_tris = [(0, 5, 4), (0, 4, 3), (0, 3, 2), (0, 2, 1)]
    for i0, i1, i2 in front_tris:
        f = bm.faces.new((vf[i0], vf[i1], vf[i2]))
        f.material_index = 0
        f.smooth = True
        for loop, idx in zip(f.loops, (i0, i1, i2)):
            loop[uv_layer].uv = local_uvs[idx]

    # Back 4 triangles (reversed winding, slightly darker V by -0.08 so undersides read naturally)
    back_tris = [(0, 4, 5), (0, 3, 4), (0, 2, 3), (0, 1, 2)]
    for i0, i1, i2 in back_tris:
        f = bm.faces.new((vb[i0], vb[i1], vb[i2]))
        f.material_index = 0
        f.smooth = True
        for loop, idx in zip(f.loops, (i0, i1, i2)):
            u_c, v_c = local_uvs[idx]
            loop[uv_layer].uv = (u_c, max(0.04, v_c - 0.08))


def _add_dark_inner_core(
    bm: bmesh.types.BMesh,
    uv_layer,
    spray_layer,
    center: Vector,
    radii: tuple[float, float, float],
    rng: random.Random,
) -> None:
    """Add a small dark-shaded inner foliage core lump (20 tris) to block far-side see-through."""
    faces = pc.add_displaced_clump(bm, center, radii, rng, subdivisions=1, jitter=0.28, flatten_bottom=0.65, mat_index=0)
    for f in faces:
        f.smooth = True
        for loop in f.loops:
            loop.vert[spray_layer] = 1
            loop[uv_layer].uv = (rng.uniform(0.32, 0.52), rng.uniform(0.04, 0.14))


def _map_bark_uvs(faces: list[bmesh.types.BMFace], uv_layer, z_max: float) -> None:
    for f in faces:
        f.smooth = True
        for loop in f.loops:
            co = loop.vert.co
            v_coord = max(0.02, min(0.98, (co.z + 1.0) / (z_max + 1.0)))
            ang = (math.atan2(co.y, co.x) + math.pi) / math.tau
            loop[uv_layer].uv = (0.03 + ang * 0.20, v_coord)


def _finalize_crown_normals_and_export(
    name: str,
    bm: bmesh.types.BMesh,
    spray_layer,
    crown_center: Vector,
    mass_centers: list[Vector],
    atlas: dict[str, bpy.types.Image],
    out_dir: Path,
    max_tris: int,
    z_scale_normal: float = 0.85,
) -> None:
    """Triangulate, compute spherical/ellipsoidal custom split normals for all leaf sprays,
    apply the shared PBR atlas, and export without overwriting custom normals.
    """
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="BEAUTY")

    # Record which vertex indices belong to leaf sprays vs bark
    bm.verts.ensure_lookup_table()
    is_spray = [bool(v[spray_layer]) for v in bm.verts]

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    # Ensure every polygon is smooth-shaded so custom split normals blend across vertices cleanly
    for p in mesh.polygons:
        p.use_smooth = True

    # Build per-loop custom normals:
    # - Bark loops keep their natural smooth vertex normal
    # - Leaf spray loops take a soft blended crown normal (65% overall crown ellipsoid + 35% nearest sub-mass)
    #   with a gentle upward bias so light rolls smoothly across the whole canopy!
    vert_normals = [v.normal.copy() for v in mesh.vertices]
    loop_normals: list[tuple[float, float, float]] = []
    for loop in mesh.loops:
        vi = loop.vertex_index
        if is_spray[vi]:
            co = mesh.vertices[vi].co
            # Macro crown normal
            macro = co - crown_center
            macro.z *= z_scale_normal
            if macro.length < 1e-4:
                macro = Vector((0.0, 0.0, 1.0))
            else:
                macro.normalize()
            # Nearest foliage mass normal for soft lobe shading
            nearest_c = min(mass_centers, key=lambda mc: (co - mc).length_squared)
            local = co - nearest_c
            if local.length < 1e-4:
                local = Vector((0.0, 0.0, 1.0))
            else:
                local.normalize()
            n = (macro * 0.65 + local * 0.35 + Vector((0.0, 0.0, 0.18))).normalized()
            loop_normals.append((n.x, n.y, n.z))
        else:
            vn = vert_normals[vi]
            loop_normals.append((vn.x, vn.y, vn.z))

    mesh.normals_split_custom_set(loop_normals)
    mesh.update()

    pc.apply_baked_pbr_material(obj, name, atlas, default_roughness=0.86, default_metallic=0.0)
    pc.export_glb(obj, out_dir / f"{name}.glb", max_tris=max_tris, already_triangulated=True)
    bpy.data.objects.remove(obj, do_unlink=True)


def _populate_foliage_mass(
    bm: bmesh.types.BMesh,
    uv_layer,
    spray_layer,
    mass_center: Vector,
    mass_radii: tuple[float, float, float],
    crown_center: Vector,
    crown_z_min: float,
    crown_z_max: float,
    crown_r_max: float,
    spray_count: int,
    spray_len_range: tuple[float, float],
    spray_wid_range: tuple[float, float],
    rng: random.Random,
    droop_bias: float = 0.28,
    add_core: bool = True,
) -> None:
    """Fill one uneven foliage mass with a small dark core + radiating leaf sprays."""
    rx, ry, rz = mass_radii
    if add_core:
        _add_dark_inner_core(bm, uv_layer, spray_layer, mass_center, (rx * 0.52, ry * 0.52, rz * 0.46), rng)

    # Distribute sprays around the mass envelope using golden-angle spiral + irregular jitter
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(spray_count):
        t = (i + 0.5) / spray_count
        z_u = 1.0 - 1.72 * t  # denser on upper/outer sides, slightly open underneath
        r_ring = math.sqrt(max(0.05, 1.0 - z_u * z_u))
        theta = i * golden + rng.uniform(-0.32, 0.32)

        local_dir = Vector((math.cos(theta) * r_ring, math.sin(theta) * r_ring, z_u))
        shell_scale = rng.uniform(0.45, 0.88)
        pos = mass_center + Vector((local_dir.x * rx * shell_scale, local_dir.y * ry * shell_scale, local_dir.z * rz * shell_scale))

        # Outward direction blends mass outward and overall crown outward
        out_dir = (local_dir * 0.72 + (pos - crown_center).normalized() * 0.28).normalized()

        # Lightness V: darker inside/low, brighter outside/top + per-spray variation
        z_frac = max(0.0, min(1.0, (pos.z - crown_z_min) / max(0.5, crown_z_max - crown_z_min)))
        r_frac = max(0.0, min(1.0, (pos - crown_center).length / max(0.5, crown_r_max)))
        uv_v = 0.28 + 0.44 * z_frac + 0.26 * r_frac + rng.uniform(-0.10, 0.10)
        uv_u = rng.uniform(0.32, 0.92)

        slen = rng.uniform(*spray_len_range)
        swid = rng.uniform(*spray_wid_range)
        bend = slen * rng.uniform(0.16, 0.26)
        _add_leaf_spray(bm, uv_layer, spray_layer, pos, out_dir, slen, swid, bend, uv_u, uv_v, rng, droop_bias=droop_bias)


def build_oak(
    name: str,
    height: float,
    spread: float,
    lopsided: bool,
    seed: int,
    oak_atlas: dict[str, bpy.types.Image],
    out_dir: Path,
) -> None:
    """Build a spreading irregular broadleaf oak (wider than tall) using jagged leaf sprays (<= 1,400 tris)."""
    rng = random.Random(seed)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    spray_layer = bm.verts.layers.int.new("is_spray")

    # Gnarled trunk (-1.0 to ~34% height)
    lean = Vector((0.35, -0.20, 0.0)) if lopsided else Vector((0.08, -0.06, 0.0))
    trunk_top_z = height * 0.34
    trunk_pts = [
        Vector((0.0, 0.0, -1.0)),
        Vector((0.0, 0.0, 0.0)),
        lean * 0.45 + Vector((0.0, 0.0, trunk_top_z * 0.48)),
        lean + Vector((0.0, 0.0, trunk_top_z)),
    ]
    r_scale = height / 9.0
    trunk_faces = pc.add_segmented_limb(
        bm, trunk_pts, [0.46 * r_scale, 0.38 * r_scale, 0.29 * r_scale, 0.24 * r_scale], segments=6, mat_index=0
    )
    _map_bark_uvs(trunk_faces, uv_layer, height)

    # 7-8 uneven foliage masses placed along real gnarled primary & secondary limbs (wider than tall!)
    if not lopsided:
        # oak_a: 9 m tall, ~10.2 m wide — 8 cohesive uneven leafy masses with strategic sky gaps
        limb_masses = [
            # (az_deg, reach_frac, z_end_frac, mass_radii_scale, sprays, has_core)
            (15,  0.39, 0.60, (1.42, 1.28, 1.05), 18, True),
            (75,  0.36, 0.70, (1.38, 1.24, 1.05), 17, True),
            (136, 0.42, 0.56, (1.46, 1.28, 1.05), 18, True),
            (204, 0.38, 0.66, (1.38, 1.25, 1.02), 17, True),
            (270, 0.41, 0.58, (1.42, 1.24, 1.02), 17, True),
            (326, 0.34, 0.74, (1.28, 1.18, 0.98), 16, False),
            (52,  0.16, 0.85, (1.35, 1.22, 1.00), 16, True),
            (230, 0.18, 0.82, (1.28, 1.18, 0.96), 15, False),
        ]
    else:
        # oak_b: 7 m smaller, lopsided leaning oak on the same atlas (~1,360 tris)
        limb_masses = [
            (12,  0.46, 0.62, (1.28, 1.15, 0.94), 22, True),
            (66,  0.42, 0.74, (1.22, 1.10, 0.92), 20, True),
            (144, 0.28, 0.58, (1.06, 0.98, 0.84), 17, True),
            (218, 0.26, 0.66, (1.02, 0.95, 0.82), 16, False),
            (296, 0.44, 0.54, (1.26, 1.12, 0.90), 21, True),
            (346, 0.36, 0.78, (1.18, 1.08, 0.88), 19, True),
            (32,  0.20, 0.86, (1.15, 1.05, 0.86), 18, False),
        ]

    crown_center = lean + Vector((0.35 if lopsided else 0.0, -0.15 if lopsided else 0.0, height * 0.64))
    mass_centers: list[Vector] = []
    for az_deg, reach_f, z_f, mrad, n_sprays, has_core in limb_masses:
        az = math.radians(az_deg + rng.uniform(-9.0, 9.0))
        d = Vector((math.cos(az), math.sin(az), 0.0))
        reach = spread * reach_f
        p0 = lean + Vector((0.0, 0.0, trunk_top_z * rng.uniform(0.82, 1.0)))
        p1 = p0 + d * (reach * 0.52) + Vector((0.0, 0.0, (height * z_f - p0.z) * 0.58))
        p2 = p0 + d * reach + Vector((0.0, 0.0, height * z_f - p0.z))
        lfaces = pc.add_segmented_limb(
            bm, [p0, p1, p2], [0.16 * r_scale, 0.10 * r_scale, 0.045 * r_scale], segments=4, mat_index=0
        )
        _map_bark_uvs(lfaces, uv_layer, height)

        mc = p2 + Vector((rng.uniform(-0.25, 0.25), rng.uniform(-0.25, 0.25), 0.15))
        mass_centers.append(mc)
        _populate_foliage_mass(
            bm,
            uv_layer,
            spray_layer,
            mass_center=mc,
            mass_radii=mrad,
            crown_center=crown_center,
            crown_z_min=height * 0.36,
            crown_z_max=height * 1.02,
            crown_r_max=spread * 0.58,
            spray_count=n_sprays,
            spray_len_range=(0.95, 1.32) if not lopsided else (0.82, 1.16),
            spray_wid_range=(0.86, 1.22) if not lopsided else (0.74, 1.08),
            rng=rng,
            droop_bias=0.26,
            add_core=has_core,
        )

    _finalize_crown_normals_and_export(
        name, bm, spray_layer, crown_center, mass_centers, oak_atlas, out_dir, max_tris=1400, z_scale_normal=1.15
    )


def build_birch(birch_atlas: dict[str, bpy.types.Image], out_dir: Path) -> None:
    """Build a 9 m tall, airy silver birch with drooping spray ends and visible white trunk (<= 1,400 tris)."""
    rng = random.Random(319)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    spray_layer = bm.verts.layers.int.new("is_spray")

    height = 9.2
    # Slender curving white trunk (-1.0 to 7.4 m) + secondary ascending fork
    trunk_pts = [
        Vector((0.0, 0.0, -1.0)),
        Vector((0.0, 0.0, 0.0)),
        Vector((0.14, 0.06, 2.2)),
        Vector((0.02, -0.08, 4.8)),
        Vector((-0.12, 0.05, 7.4)),
    ]
    _map_bark_uvs(pc.add_segmented_limb(bm, trunk_pts, [0.24, 0.19, 0.14, 0.095, 0.04], segments=5, mat_index=0), uv_layer, height)

    fork_pts = [
        Vector((0.10, 0.04, 1.9)),
        Vector((-0.46, -0.34, 4.1)),
        Vector((-0.82, -0.52, 6.2)),
    ]
    _map_bark_uvs(pc.add_segmented_limb(bm, fork_pts, [0.11, 0.07, 0.035], segments=4, mat_index=0), uv_layer, height)

    # 8 airy, vertically staggered foliage masses with generous sky gaps & drooping birch ends
    branch_masses = [
        # (p0, p1, mass_radii, sprays, has_core)
        (Vector((0.09, 0.02, 3.0)),  Vector((1.25, 0.52, 4.5)),   (1.10, 0.98, 1.10), 18, True),
        (Vector((0.04, -0.05, 3.7)), Vector((-0.62, 1.22, 5.2)),  (1.06, 0.96, 1.10), 17, True),
        (Vector((-0.48, -0.35, 4.2)), Vector((-1.36, -0.80, 5.6)), (1.10, 1.00, 1.15), 18, True),
        (Vector((0.02, -0.06, 4.6)), Vector((1.08, -1.08, 6.1)),  (1.06, 0.96, 1.10), 17, True),
        (Vector((-0.02, -0.02, 5.4)), Vector((0.80, 0.90, 6.9)),  (1.02, 0.92, 1.05), 17, False),
        (Vector((-0.72, -0.45, 5.8)), Vector((-1.00, 0.42, 7.1)), (0.98, 0.92, 1.05), 17, False),
        (Vector((-0.08, 0.02, 6.5)), Vector((0.32, -0.62, 7.9)),  (1.02, 0.92, 1.02), 17, True),
        (Vector((-0.12, 0.05, 7.2)), Vector((-0.24, 0.18, 8.6)),  (0.92, 0.88, 0.96), 16, False),
    ]

    crown_center = Vector((-0.10, 0.0, 6.1))
    mass_centers: list[Vector] = []
    for p0, p1, mrad, n_sprays, has_core in branch_masses:
        _map_bark_uvs(pc.add_segmented_limb(bm, [p0, p1], [0.065, 0.025], segments=4, mat_index=0), uv_layer, height)
        mass_centers.append(p1)
        _populate_foliage_mass(
            bm,
            uv_layer,
            spray_layer,
            mass_center=p1,
            mass_radii=mrad,
            crown_center=crown_center,
            crown_z_min=3.4,
            crown_z_max=9.4,
            crown_r_max=3.4,
            spray_count=n_sprays,
            spray_len_range=(0.76, 1.10),
            spray_wid_range=(0.62, 0.92),
            rng=rng,
            droop_bias=0.46,  # stronger downward droop for silver birch!
            add_core=has_core,
        )

    _finalize_crown_normals_and_export(
        "birch_a", bm, spray_layer, crown_center, mass_centers, birch_atlas, out_dir, max_tris=1400, z_scale_normal=0.72
    )


def build_bush(oak_atlas: dict[str, bpy.types.Image], out_dir: Path) -> None:
    """Build a 1.5 m irregular jagged leaf-spray shrub (<= 300 tris)."""
    rng = random.Random(422)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    spray_layer = bm.verts.layers.int.new("is_spray")

    # Rooted woody stem (-1.0 to 0.35 m, 12 tris)
    _map_bark_uvs(
        pc.add_segmented_limb(bm, [Vector((0.0, 0.0, -1.0)), Vector((0.0, 0.0, 0.35))], [0.14, 0.09], segments=4, mat_index=0),
        uv_layer,
        1.5,
    )

    # 3 uneven low bush masses (1 dark inner core = 20 tris, 31 sprays * 8 = 248 tris -> ~280 <= 300)
    crown_center = Vector((0.0, 0.0, 0.62))
    masses = [
        (Vector((0.05, 0.05, 0.72)), (0.68, 0.60, 0.52), 13, True),
        (Vector((-0.52, -0.22, 0.50)), (0.55, 0.48, 0.42), 9, False),
        (Vector((0.48, -0.30, 0.48)), (0.52, 0.50, 0.40), 9, False),
    ]
    mass_centers = [m[0] for m in masses]
    for mc, mrad, n_sprays, has_core in masses:
        _populate_foliage_mass(
            bm,
            uv_layer,
            spray_layer,
            mass_center=mc,
            mass_radii=mrad,
            crown_center=crown_center,
            crown_z_min=0.10,
            crown_z_max=1.50,
            crown_r_max=1.25,
            spray_count=n_sprays,
            spray_len_range=(0.58, 0.88),
            spray_wid_range=(0.48, 0.76),
            rng=rng,
            droop_bias=0.22,
            add_core=has_core,
        )

    _finalize_crown_normals_and_export(
        "bush_a", bm, spray_layer, crown_center, mass_centers, oak_atlas, out_dir, max_tris=300, z_scale_normal=1.10
    )


def build_dead_tree(out_dir: Path, textures_dir: Path) -> None:
    """Build a 6 m shell-blasted splintered tree trunk with broken stubs (<= 250 tris)."""
    bm = bmesh.new()
    trunk_pts = [
        Vector((0.0, 0.0, -1.0)),
        Vector((0.0, 0.0, 0.0)),
        Vector((0.10, -0.06, 1.5)),
        Vector((0.26, -0.14, 3.2)),
        Vector((0.36, -0.18, 4.9)),
    ]
    pc.add_segmented_limb(bm, trunk_pts, [0.42, 0.34, 0.26, 0.22, 0.17], segments=7, mat_index=0, cap_top=False)

    splinters = [
        (Vector((0.46, -0.12, 4.85)), Vector((0.52, -0.08, 6.02)), 0.08, 0.01),
        (Vector((0.26, -0.24, 4.80)), Vector((0.22, -0.32, 5.72)), 0.07, 0.01),
        (Vector((0.34, -0.06, 4.82)), Vector((0.38, 0.06, 5.55)), 0.06, 0.01),
        (Vector((0.40, -0.28, 4.78)), Vector((0.50, -0.35, 5.38)), 0.055, 0.01),
    ]
    for p0, p1, r0, r1 in splinters:
        pc.add_tapered_cylinder(bm, p0, p1, r0, r1, segments=4, mat_index=1)

    stubs = [
        ([Vector((0.18, -0.10, 2.3)), Vector((0.72, 0.32, 2.75)), Vector((1.12, 0.42, 2.82))], [0.15, 0.10, 0.055]),
        ([Vector((0.24, -0.12, 3.1)), Vector((-0.48, 0.36, 3.65)), Vector((-0.78, 0.62, 3.72))], [0.13, 0.09, 0.05]),
        ([Vector((0.30, -0.16, 3.8)), Vector((0.68, -0.72, 4.25))], [0.11, 0.055]),
    ]
    for pts, rads in stubs:
        pc.add_segmented_limb(bm, pts, rads, segments=4, mat_index=0)

    for k in range(3):
        az = k * 2.1 + 0.4
        p0 = Vector((math.cos(az) * 0.16, math.sin(az) * 0.16, 0.55))
        p1 = Vector((math.cos(az) * 0.58, math.sin(az) * 0.58, -0.35))
        pc.add_tapered_cylinder(bm, p0, p1, 0.12, 0.07, segments=4, mat_index=0)

    obj = pc.new_mesh_object("dead_tree", bm)
    pc.set_smooth_by_angle(obj, 36.0)

    mat_char = pc.make_scanned_material(
        "dead_bark",
        textures_dir,
        "bark_brown_02",
        tile_meters=1.0,
        color_value=0.42,
        color_saturation=0.50,
        roughness_scale=1.1,
        roughness_clamp=(0.76, 0.98),
        normal_strength=1.05,
        ground_dirt=0.45,
        dirt_height=1.2,
        ao_strength=0.55,
    )
    mat_splinter = pc.make_scanned_material(
        "dead_splinter",
        textures_dir,
        "weathered_brown_planks",
        tile_meters=0.8,
        color_value=0.92,
        roughness_scale=1.05,
        roughness_clamp=(0.68, 0.96),
        normal_strength=0.85,
        ground_dirt=0.0,
        ao_strength=0.40,
    )
    obj.data.materials.append(mat_char)
    obj.data.materials.append(mat_splinter)

    pc.smart_uv_unwrap(obj, angle_limit_deg=55.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "dead_tree", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "dead_tree.glb", max_tris=250)
    bpy.data.objects.remove(obj, do_unlink=True)


def main() -> None:
    args = pc.parse_cli_args()
    out_dir = Path(args["out"]) if "out" in args else pc.OUT_DIR
    textures_dir = pc.resolve_textures_dir(args)
    only = args.get("only")

    if only != "broadleaf":
        pc.clear_scene()
        shared_pine_atlas = _bake_shared_pine_atlas(textures_dir, size=512)
        build_pine("pine_a", height=11.0, seed=101, shared_atlas=shared_pine_atlas, out_dir=out_dir)
        build_pine("pine_b", height=8.0, seed=107, shared_atlas=shared_pine_atlas, out_dir=out_dir)

    # Oak & bush share one oak leaf-spray atlas (muted oak green ~ sRGB (0.28, 0.36, 0.16))
    pc.clear_scene()
    oak_atlas = _bake_broadleaf_atlas(
        "oak",
        textures_dir,
        bark_base=(0.26, 0.21, 0.16),
        bark_alt=(0.15, 0.12, 0.09),
        bark_pattern="wood",
        leaf_mid=(0.28, 0.36, 0.16),
        leaf_warm=(0.35, 0.41, 0.19),
        leaf_cool=(0.20, 0.29, 0.14),
        size=512,
    )
    build_oak("oak_a", height=9.0, spread=9.2, lopsided=False, seed=211, oak_atlas=oak_atlas, out_dir=out_dir)
    build_oak("oak_b", height=7.0, spread=7.2, lopsided=True, seed=229, oak_atlas=oak_atlas, out_dir=out_dir)
    build_bush(oak_atlas, out_dir)

    # Birch leaf-spray atlas (muted birch green ~ sRGB (0.36, 0.42, 0.20), white banded bark)
    pc.clear_scene()
    birch_atlas = _bake_broadleaf_atlas(
        "birch",
        textures_dir,
        bark_base=(0.76, 0.74, 0.69),
        bark_alt=(0.15, 0.14, 0.13),
        bark_pattern="birch",
        leaf_mid=(0.36, 0.42, 0.20),
        leaf_warm=(0.43, 0.47, 0.24),
        leaf_cool=(0.27, 0.35, 0.17),
        size=512,
    )
    build_birch(birch_atlas, out_dir)

    if only != "broadleaf":
        pc.clear_scene()
        build_dead_tree(out_dir, textures_dir)


if __name__ == "__main__":
    main()
