"""Build and bake Bloodfront showcase tactical and village dressing props:
  stone_wall, sandbags, lamp_post, hay_bale, cart, crates, tank_trap.

Run via headless Blender:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/props_dressing.py -- --textures-dir /tmp/bloodfront-pbr-scans [--out <dir>]

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  rustic_stone_wall_02/   (rustic_stone_wall_02_{diff,rough,nor_gl,ao}_1k.jpg)
  hessian_230/            (hessian_230_{diff,rough,nor_gl,ao}_1k.jpg)
  metal_plate/            (metal_plate_{diff,rough,nor_gl,ao,metal}_1k.jpg)
  thatch_roof_angled/     (thatch_roof_angled_{diff,rough,nor_gl,ao}_1k.jpg)
  weathered_brown_planks/ (weathered_brown_planks_{diff,rough,nor_gl,ao}_1k.jpg)
  green_metal_rust/       (green_metal_rust_{diff,rough,nor_gl,ao}_1k.jpg)
  rusty_metal_02/         (rusty_metal_02_{diff,rough,nor_gl,ao}_1k.jpg)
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


def build_stone_wall(out_dir: Path, textures_dir: Path) -> None:
    """6 m dry stone wall along X (-3..+3 m), tiles end-to-end, 1 m foundation (<= 200 tris)."""
    pc.clear_scene()
    rng = random.Random(701)
    bm = bmesh.new()

    # Tapered wall cross-section extruded along X from -3.0 to +3.0 in 6 segments
    # Ends at x=-3.0 and x=+3.0 have identical profile for seamless end-to-end tiling!
    xs = [-3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0]
    profile_base = [
        (-0.34, -1.00),
        (0.34, -1.00),
        (0.33, 0.05),
        (0.28, 0.60),
        (0.25, 1.02),
        (0.28, 1.08),  # coping overhang
        (0.20, 1.18),  # bevelled coping top
        (-0.20, 1.18),
        (-0.28, 1.08),
        (-0.25, 1.02),
        (-0.28, 0.60),
        (-0.33, 0.05),
    ]
    rings: list[list[bmesh.types.BMVert]] = []
    for i, x in enumerate(xs):
        is_end = i == 0 or i == len(xs) - 1
        ring = []
        for py, pz in profile_base:
            dy = 0.0 if is_end or pz < 0.0 else rng.uniform(-0.025, 0.025)
            dz = 0.0 if is_end or pz < 0.0 else rng.uniform(-0.02, 0.02)
            ring.append(bm.verts.new((x, py + dy, pz + dz)))
        rings.append(ring)

    n_p = len(profile_base)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(n_p):
            kn = (k + 1) % n_p
            f = bm.faces.new((r0[k], r1[k], r1[kn], r0[kn]))
            f.material_index = 1 if (5 <= k <= 7) else 0
    # End caps
    f0 = bm.faces.new(tuple(reversed(rings[0])))
    f0.material_index = 0
    f1 = bm.faces.new(tuple(rings[-1]))
    f1.material_index = 0

    obj = pc.new_mesh_object("stone_wall", bm)
    pc.set_smooth_by_angle(obj, 34.0)

    mat_wall = pc.make_scanned_material(
        "dry_stone_wall",
        textures_dir,
        "rustic_stone_wall_02",
        tile_meters=1.35,
        color_value=0.90,
        color_saturation=0.86,
        roughness_scale=1.05,
        roughness_clamp=(0.62, 0.96),
        normal_strength=1.1,
        ground_dirt=0.55,
        dirt_height=0.55,
        ao_strength=0.55,
        edge_wear=0.14,
    )
    mat_coping = pc.make_scanned_material(
        "dry_stone_coping",
        textures_dir,
        "rustic_stone_wall_02",
        tile_meters=1.6,
        uv_offset=(0.35, 0.20),
        color_value=0.98,
        color_saturation=0.82,
        roughness_scale=1.0,
        roughness_clamp=(0.58, 0.94),
        normal_strength=0.95,
        ground_dirt=0.0,
        ao_strength=0.45,
        edge_wear=0.18,
    )
    obj.data.materials.append(mat_wall)
    obj.data.materials.append(mat_coping)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "stone_wall", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "stone_wall.glb", max_tris=200)


def _add_sandbag(
    bm: bmesh.types.BMesh,
    center: Vector,
    yaw: float,
    length: float,
    width: float,
    height: float,
    mat_index: int,
) -> None:
    """Create a plump 12-triangle pillowed sandbag."""
    # Octahedron-like box with pinched ends: 8 verts -> 12 tris
    hl, hw, hh = length * 0.5, width * 0.5, height * 0.5
    rot = Euler((0.0, 0.0, yaw), "XYZ").to_matrix()
    pts = [
        Vector((-hl, -hw * 0.85, -hh)),
        Vector((hl, -hw * 0.85, -hh)),
        Vector((hl, hw * 0.85, -hh)),
        Vector((-hl, hw * 0.85, -hh)),
        Vector((-hl * 0.88, -hw * 0.72, hh)),
        Vector((hl * 0.88, -hw * 0.72, hh)),
        Vector((hl * 0.88, hw * 0.72, hh)),
        Vector((-hl * 0.88, hw * 0.72, hh)),
    ]
    verts = [bm.verts.new(center + (rot @ p)) for p in pts]
    faces_idx = [
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (1, 2, 6, 5),
        (2, 3, 7, 6),
        (3, 0, 4, 7),
    ]
    for idxs in faces_idx:
        f = bm.faces.new(tuple(verts[i] for i in idxs))
        f.material_index = mat_index


def build_sandbags(out_dir: Path, textures_dir: Path) -> None:
    """Curved 6 m sandbag breastwork with staggered burlap courses and earth base (<= 400 tris)."""
    pc.clear_scene()
    rng = random.Random(709)
    bm = bmesh.new()

    # Curve arc: radius ~5.5 m, spanning ~6 m chord along X (-3..+3)
    def arc_pt(u: float) -> tuple[float, float, float]:
        # u in [-1, 1] -> x in [-2.95, 2.95], y bows forward to +0.85 at center
        ang = u * 0.56
        x = math.sin(ang) * 5.55
        y = (math.cos(ang) - math.cos(0.56)) * 5.55 - 0.35
        yaw = -ang
        return x, y, yaw

    # Ground earth berm/foundation reaching z = -0.85 m so breastwork never floats
    berm_rings = []
    for i in range(7):
        u = -1.0 + 2.0 * (i / 6.0)
        x, y, yaw = arc_pt(u)
        n = Vector((-math.sin(yaw), math.cos(yaw), 0.0))
        base = Vector((x, y, 0.0))
        ring = [
            bm.verts.new(base - n * 0.55 + Vector((0, 0, -0.85))),
            bm.verts.new(base + n * 0.55 + Vector((0, 0, -0.85))),
            bm.verts.new(base + n * 0.48 + Vector((0, 0, 0.14))),
            bm.verts.new(base - n * 0.48 + Vector((0, 0, 0.14))),
        ]
        berm_rings.append(ring)
    for i in range(len(berm_rings) - 1):
        r0, r1 = berm_rings[i], berm_rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            f = bm.faces.new((r0[k], r1[k], r1[kn], r0[kn]))
            f.material_index = 1
    bm.faces.new(tuple(reversed(berm_rings[0]))).material_index = 1
    bm.faces.new(tuple(berm_rings[-1])).material_index = 1

    # 4 staggered courses of tightly packed plump sandbags (27 bags * 12 tris = 324 tris + berm 52 = ~376 <= 400)
    courses = [
        (0.21, 8, 0.00, 0.96, 0.56, 0.26),
        (0.45, 7, 0.04, 0.98, 0.52, 0.26),
        (0.69, 7, -0.04, 0.96, 0.48, 0.25),
        (0.92, 5, 0.00, 0.96, 0.45, 0.24),
    ]
    for z, count, u_off, blen, bw, bh in courses:
        span = 0.86 if count >= 7 else 0.66
        for i in range(count):
            u = -span + (2.0 * span * i) / max(1, count - 1) + u_off
            x, y, yaw = arc_pt(u)
            jitter_y = rng.uniform(-0.025, 0.025)
            jitter_yaw = rng.uniform(-0.05, 0.05)
            _add_sandbag(bm, Vector((x, y + jitter_y, z)), yaw + jitter_yaw, blen, bw, bh, mat_index=0)

    obj = pc.new_mesh_object("sandbags", bm)
    pc.set_smooth_by_angle(obj, 70.0)

    mat_burlap = pc.make_scanned_material(
        "sandbag_burlap",
        textures_dir,
        "hessian_230",
        tile_meters=0.45,
        tint_srgb=(0.52, 0.46, 0.34),
        tint_strength=0.30,
        color_value=0.92,
        roughness_scale=1.05,
        roughness_clamp=(0.74, 0.98),
        normal_strength=1.0,
        ground_dirt=0.48,
        dirt_height=0.50,
        ao_strength=0.60,
        ao_distance=0.75,
        edge_wear=0.10,
    )
    mat_dirt = pc.make_scanned_material(
        "sandbag_earth",
        textures_dir,
        "rustic_stone_wall_02",
        tile_meters=1.0,
        tint_srgb=(0.22, 0.18, 0.12),
        tint_strength=0.65,
        color_value=0.65,
        roughness_scale=1.15,
        roughness_clamp=(0.82, 0.98),
        normal_strength=0.85,
        ground_dirt=0.0,
        ao_strength=0.55,
    )
    obj.data.materials.append(mat_burlap)
    obj.data.materials.append(mat_dirt)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "sandbags", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "sandbags.glb", max_tris=400)


def build_lamp_post(out_dir: Path, textures_dir: Path) -> None:
    """6 m European cast-iron street lamp with warm emissive lantern glass (<= 200 tris)."""
    pc.clear_scene()
    bm = bmesh.new()

    # Fluted octagonal plinth & anchor from z=-1.0 to z=1.15 m
    pc.add_segmented_limb(
        bm,
        [
            Vector((0.0, 0.0, -1.0)),
            Vector((0.0, 0.0, 0.0)),
            Vector((0.0, 0.0, 0.35)),
            Vector((0.0, 0.0, 1.15)),
            Vector((0.0, 0.0, 1.32)),
            Vector((0.0, 0.0, 5.15)),
        ],
        [0.24, 0.24, 0.22, 0.14, 0.17, 0.075],
        segments=6,
        mat_index=0,
    )
    # Curved top bracket arm curving slightly toward +Y and up to lantern
    pc.add_segmented_limb(
        bm,
        [
            Vector((0.0, 0.0, 5.05)),
            Vector((0.0, 0.25, 5.65)),
            Vector((0.0, 0.68, 5.88)),
            Vector((0.0, 0.82, 5.72)),
        ],
        [0.06, 0.05, 0.045, 0.04],
        segments=5,
        mat_index=0,
    )
    # Lantern cap hood + finial
    pc.add_tapered_cylinder(bm, Vector((0.0, 0.82, 5.58)), Vector((0.0, 0.82, 5.82)), 0.26, 0.05, 6, mat_index=0)
    # Warm glowing emissive lantern glass cage (tapered hexagonal glass)
    pc.add_tapered_cylinder(bm, Vector((0.0, 0.82, 5.16)), Vector((0.0, 0.82, 5.58)), 0.14, 0.21, 6, mat_index=1)
    # Bottom lantern cup
    pc.add_tapered_cylinder(bm, Vector((0.0, 0.82, 5.04)), Vector((0.0, 0.82, 5.16)), 0.06, 0.15, 6, mat_index=0)

    obj = pc.new_mesh_object("lamp_post", bm)
    pc.set_smooth_by_angle(obj, 38.0)

    mat_iron = pc.make_scanned_material(
        "lamp_iron",
        textures_dir,
        "metal_plate",
        tile_meters=0.6,
        tint_srgb=(0.15, 0.16, 0.17),
        tint_strength=0.65,
        color_value=0.55,
        roughness_scale=0.95,
        roughness_clamp=(0.36, 0.72),
        metallic=0.74,
        normal_strength=0.65,
        ground_dirt=0.45,
        dirt_height=0.80,
        ao_strength=0.48,
        edge_wear=0.22,
        edge_srgb=(0.32, 0.33, 0.34),
    )
    mat_glass = pc.make_procedural_material(
        "lamp_glass",
        base_srgb=(0.95, 0.78, 0.42),
        alt_srgb=(0.88, 0.66, 0.30),
        roughness=0.18,
        roughness_var=0.05,
        metallic=0.0,
        bump_strength=0.0,
        ground_dirt=0.0,
        ao_strength=0.0,
        emissive_srgb=(0.96, 0.72, 0.32),
    )
    obj.data.materials.append(mat_iron)
    obj.data.materials.append(mat_glass)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "lamp_post", albedo_size=512, data_size=256, bake_normal=False, bake_mr=True, bake_emissive=True, samples=16
    )
    pc.export_glb(obj, out_dir / "lamp_post.glb", max_tris=200)


def build_hay_bale(out_dir: Path, textures_dir: Path) -> None:
    """Rustic pair of cylindrical rolled hay bales with twine bindings (<= 300 tris)."""
    pc.clear_scene()
    rng = random.Random(715)
    bm = bmesh.new()

    def add_bale(center: Vector, rot_z: float, radius: float, length: float) -> None:
        mat = Matrix.Translation(center) @ Euler((0.0, math.pi * 0.5, rot_z), "XYZ").to_matrix().to_4x4()
        res = bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=10,
            radius1=radius,
            radius2=radius * 0.98,
            depth=length,
            matrix=mat,
        )
        for v in res["verts"]:
            v.co += Vector((rng.uniform(-0.025, 0.025), rng.uniform(-0.025, 0.025), rng.uniform(-0.015, 0.015)))
            for f in v.link_faces:
                f.material_index = 0
        # Two twine bands
        for off in (-length * 0.28, length * 0.28):
            d = Vector((math.cos(rot_z), math.sin(rot_z), 0.0)) * off
            band_mat = Matrix.Translation(center + d) @ Euler((0.0, math.pi * 0.5, rot_z), "XYZ").to_matrix().to_4x4()
            bres = bmesh.ops.create_cone(
                bm,
                cap_ends=False,
                segments=10,
                radius1=radius * 1.02,
                radius2=radius * 1.02,
                depth=0.06,
                matrix=band_mat,
            )
            for v in bres["verts"]:
                for f in v.link_faces:
                    f.material_index = 1

    # Grounded pair of hay bales (sunk 0.12 m into ground so no floating on slopes)
    add_bale(Vector((-0.55, 0.05, 0.62)), 0.18, 0.74, 1.45)
    add_bale(Vector((0.88, -0.22, 0.58)), -0.72, 0.70, 1.38)

    obj = pc.new_mesh_object("hay_bale", bm)
    pc.set_smooth_by_angle(obj, 42.0)

    mat_hay = pc.make_scanned_material(
        "hay_straw",
        textures_dir,
        "thatch_roof_angled",
        tile_meters=0.65,
        tint_srgb=(0.62, 0.52, 0.28),
        tint_strength=0.28,
        color_value=1.05,
        color_saturation=1.10,
        roughness_scale=1.1,
        roughness_clamp=(0.76, 0.98),
        normal_strength=1.1,
        ground_dirt=0.42,
        dirt_height=0.35,
        ao_strength=0.52,
    )
    mat_twine = pc.make_scanned_material(
        "hay_twine",
        textures_dir,
        "hessian_230",
        tile_meters=0.3,
        tint_srgb=(0.24, 0.18, 0.12),
        tint_strength=0.65,
        color_value=0.55,
        roughness_clamp=(0.78, 0.98),
        normal_strength=0.7,
        ground_dirt=0.0,
        ao_strength=0.40,
    )
    obj.data.materials.append(mat_hay)
    obj.data.materials.append(mat_twine)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "hay_bale", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "hay_bale.glb", max_tris=300)


def build_cart(out_dir: Path, textures_dir: Path) -> None:
    """Wooden European farm cart (~2.8 m long) with spoked wheels, rails, and shafts (<= 300 tris)."""
    pc.clear_scene()
    bm = bmesh.new()

    # Main cart bed (slightly tilted forward as shafts rest toward ground)
    tilt = 0.09
    pc.add_box(bm, (-0.15, 0.0, 0.62), (1.90, 1.28, 0.12), (0.0, tilt, 0.0), mat_index=0)
    # Slatted side rails (left/right) + front/back boards
    for sy in (-0.60, 0.60):
        pc.add_box(bm, (-0.15, sy, 0.96), (1.88, 0.08, 0.56), (0.0, tilt, 0.0), mat_index=0)
    pc.add_box(bm, (-1.06, 0.0, 0.92), (0.08, 1.26, 0.52), (0.0, tilt, 0.0), mat_index=0)
    pc.add_box(bm, (0.76, 0.0, 0.84), (0.08, 1.26, 0.44), (0.0, tilt, 0.0), mat_index=0)

    # Pulling shafts extending forward (+X) resting near ground
    for sy in (-0.42, 0.42):
        pc.add_box(bm, (1.25, sy, 0.44), (1.55, 0.08, 0.08), (0.0, 0.28, 0.0), mat_index=0)

    # Heavy axle + two spoked wheels (y = +-0.76, radius = 0.54 m)
    pc.add_box(bm, (-0.20, 0.0, 0.50), (0.14, 1.72, 0.14), mat_index=1)
    for sy in (-0.76, 0.76):
        w_center = Vector((-0.20, sy, 0.50))
        # Outer rim segments (6-sided ring built from 6 rim blocks so spokes show open gaps!)
        for k in range(6):
            a0 = (math.tau * k) / 6.0
            a1 = (math.tau * (k + 1)) / 6.0
            am = 0.5 * (a0 + a1)
            rc = w_center + Vector((math.cos(am) * 0.49, 0.0, math.sin(am) * 0.49))
            pc.add_box(bm, tuple(rc), (0.09, 0.09, 0.54), (0.0, -am, 0.0), mat_index=1)
        # 2 crossed wooden spokes (4 radial arms)
        pc.add_box(bm, tuple(w_center), (0.96, 0.06, 0.07), (0.0, 0.0, 0.0), mat_index=0)
        pc.add_box(bm, tuple(w_center), (0.07, 0.06, 0.96), (0.0, 0.0, 0.0), mat_index=0)

    obj = pc.new_mesh_object("cart", bm)
    pc.set_smooth_by_angle(obj, 34.0)

    mat_wood = pc.make_scanned_material(
        "cart_wood",
        textures_dir,
        "weathered_brown_planks",
        tile_meters=1.2,
        color_value=0.88,
        color_saturation=1.05,
        roughness_scale=1.05,
        roughness_clamp=(0.62, 0.96),
        normal_strength=0.95,
        ground_dirt=0.50,
        dirt_height=0.55,
        ao_strength=0.52,
        edge_wear=0.16,
    )
    mat_iron = pc.make_scanned_material(
        "cart_iron",
        textures_dir,
        "rusty_metal_02",
        tile_meters=0.8,
        color_value=0.58,
        color_saturation=0.70,
        roughness_scale=1.0,
        roughness_clamp=(0.45, 0.88),
        metallic=0.58,
        normal_strength=0.80,
        ground_dirt=0.55,
        dirt_height=0.45,
        ao_strength=0.50,
    )
    obj.data.materials.append(mat_wood)
    obj.data.materials.append(mat_iron)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "cart", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "cart.glb", max_tris=300)


def build_crates(out_dir: Path, textures_dir: Path) -> None:
    """Cluster of wooden supply crates, military ammo box, and steel fuel drum (<= 300 tris)."""
    pc.clear_scene()
    bm = bmesh.new()

    # Low wooden pallet base (sunk slightly to z=-0.15)
    pc.add_box(bm, (0.0, 0.0, -0.02), (2.10, 1.55, 0.26), (0.0, 0.0, 0.04), mat_index=0)
    # Large wooden crate 1 with proud top/bottom framing rails and corner battens
    pc.add_box(bm, (-0.42, -0.10, 0.56), (0.94, 0.88, 0.86), (0.0, 0.0, 0.06), mat_index=0)
    pc.add_box(bm, (-0.42, -0.10, 0.96), (1.02, 0.96, 0.10), (0.0, 0.0, 0.06), mat_index=0)
    pc.add_box(bm, (-0.42, -0.10, 0.18), (1.02, 0.96, 0.10), (0.0, 0.0, 0.06), mat_index=0)
    # Medium wooden crate 2 beside it with lid rim
    pc.add_box(bm, (0.56, 0.16, 0.44), (0.80, 0.76, 0.64), (0.0, 0.0, -0.12), mat_index=0)
    pc.add_box(bm, (0.56, 0.16, 0.74), (0.86, 0.82, 0.09), (0.0, 0.0, -0.12), mat_index=0)
    # Angled olive-drab military ammo case stacked on top with lid lip
    pc.add_box(bm, (-0.28, -0.04, 1.21), (0.78, 0.44, 0.38), (0.0, 0.0, 0.38), mat_index=1)
    pc.add_box(bm, (-0.28, -0.04, 1.38), (0.82, 0.48, 0.07), (0.0, 0.0, 0.38), mat_index=1)
    # Small steel fuel drum standing beside the crates with rolling hoops
    drum_mat = Matrix.Translation((0.72, -0.58, 0.46))
    dres = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=10, radius1=0.30, radius2=0.30, depth=0.92, matrix=drum_mat
    )
    for v in dres["verts"]:
        for f in v.link_faces:
            f.material_index = 2
    for hz in (0.30, 0.62):
        hres = bmesh.ops.create_cone(
            bm, cap_ends=False, segments=10, radius1=0.32, radius2=0.32, depth=0.05, matrix=Matrix.Translation((0.72, -0.58, hz))
        )
        for v in hres["verts"]:
            for f in v.link_faces:
                f.material_index = 2

    obj = pc.new_mesh_object("crates", bm)
    pc.set_smooth_by_angle(obj, 34.0)

    mat_wood = pc.make_scanned_material(
        "crate_wood",
        textures_dir,
        "weathered_brown_planks",
        tile_meters=1.1,
        tint_srgb=(0.48, 0.38, 0.24),
        tint_strength=0.22,
        color_value=1.02,
        roughness_scale=1.02,
        roughness_clamp=(0.60, 0.95),
        normal_strength=0.95,
        ground_dirt=0.45,
        dirt_height=0.45,
        ao_strength=0.55,
        edge_wear=0.16,
    )
    mat_olive = pc.make_scanned_material(
        "crate_olive",
        textures_dir,
        "green_metal_rust",
        tile_meters=0.8,
        tint_srgb=(0.26, 0.30, 0.20),
        tint_strength=0.45,
        color_value=0.82,
        roughness_scale=0.95,
        roughness_clamp=(0.45, 0.88),
        metallic=0.18,
        normal_strength=0.75,
        ground_dirt=0.25,
        ao_strength=0.50,
        edge_wear=0.24,
        edge_srgb=(0.44, 0.42, 0.36),
    )
    mat_drum = pc.make_scanned_material(
        "crate_drum",
        textures_dir,
        "rusty_metal_02",
        tile_meters=0.9,
        tint_srgb=(0.36, 0.22, 0.16),
        tint_strength=0.28,
        color_value=0.82,
        roughness_scale=0.95,
        roughness_clamp=(0.40, 0.85),
        metallic=0.58,
        normal_strength=0.85,
        ground_dirt=0.45,
        dirt_height=0.45,
        ao_strength=0.50,
        edge_wear=0.22,
    )
    obj.data.materials.append(mat_wood)
    obj.data.materials.append(mat_olive)
    obj.data.materials.append(mat_drum)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "crates", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "crates.glb", max_tris=300)


def build_tank_trap(out_dir: Path, textures_dir: Path) -> None:
    """1.8 m rusty steel Czech hedgehog anti-tank obstacle (<= 120 tris)."""
    pc.clear_scene()
    bm = bmesh.new()

    # 3 mutually perpendicular heavy steel beams tilted so 3 legs rest firmly on the ground
    # Rotation that puts (1, 1, 1) along +Z: each beam lies at 54.7 deg from vertical
    # Center raised to z = 0.86 m, beam length = 2.30 m -> top tips at ~1.82 m, bottom tips at -0.10 m
    center = Vector((0.0, 0.0, 0.82))
    tilt_quat = Vector((1.0, 1.0, 1.0)).normalized().rotation_difference(Vector((0.0, 0.0, 1.0)))
    tilt_mat = tilt_quat.to_matrix().to_4x4()

    beam_specs = [
        ((2.65, 0.16, 0.16), (0.0, 0.0, 0.0)),
        ((0.16, 2.65, 0.16), (0.0, 0.0, 0.0)),
        ((0.16, 0.16, 2.65), (0.0, 0.0, 0.0)),
    ]
    # Add 3 crossed beams + 3 perpendicular flange plates for unmistakable I-beam/gusset silhouette
    for size, off in beam_specs:
        mat = Matrix.Translation(center) @ tilt_mat @ Matrix.Translation(Vector(off)) @ Matrix.Diagonal((*size, 1.0))
        res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
        for v in res["verts"]:
            for f in v.link_faces:
                f.material_index = 0

    # Central bolted steel gusset collar
    g_mat = Matrix.Translation(center) @ tilt_mat @ Matrix.Diagonal((0.36, 0.36, 0.36, 1.0))
    gres = bmesh.ops.create_cube(bm, size=1.0, matrix=g_mat)
    for v in gres["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    # Ground foot plates on the 3 lower legs (seated slightly below ground at z ~ -0.08)
    for axis_vec in (Vector((-1, 0, 0)), Vector((0, -1, 0)), Vector((0, 0, -1))):
        tip = center + (tilt_mat @ (axis_vec * 1.28))
        pc.add_box(bm, (tip.x, tip.y, tip.z - 0.05), (0.32, 0.32, 0.12), mat_index=1)

    obj = pc.new_mesh_object("tank_trap", bm)
    pc.set_smooth_by_angle(obj, 30.0)

    mat_rust = pc.make_scanned_material(
        "trap_rust",
        textures_dir,
        "rusty_metal_02",
        tile_meters=0.85,
        color_value=0.82,
        roughness_scale=0.95,
        roughness_clamp=(0.42, 0.88),
        metallic=0.62,
        normal_strength=0.90,
        ground_dirt=0.45,
        dirt_height=0.45,
        ao_strength=0.55,
        edge_wear=0.26,
        edge_srgb=(0.48, 0.46, 0.44),
    )
    mat_steel = pc.make_scanned_material(
        "trap_steel",
        textures_dir,
        "metal_plate",
        tile_meters=0.65,
        color_value=0.65,
        roughness_scale=0.90,
        roughness_clamp=(0.34, 0.72),
        metallic=0.78,
        normal_strength=0.75,
        ground_dirt=0.35,
        dirt_height=0.40,
        ao_strength=0.52,
    )
    obj.data.materials.append(mat_rust)
    obj.data.materials.append(mat_steel)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.015)
    pc.bake_to_single_pbr_material(
        obj, "tank_trap", albedo_size=512, data_size=256, bake_normal=True, bake_mr=True, samples=16
    )
    pc.export_glb(obj, out_dir / "tank_trap.glb", max_tris=120)


def main() -> None:
    args = pc.parse_cli_args()
    out_dir = Path(args["out"]) if "out" in args else pc.OUT_DIR
    textures_dir = pc.resolve_textures_dir(args)
    build_stone_wall(out_dir, textures_dir)
    build_sandbags(out_dir, textures_dir)
    build_lamp_post(out_dir, textures_dir)
    build_hay_bale(out_dir, textures_dir)
    build_cart(out_dir, textures_dir)
    build_crates(out_dir, textures_dir)
    build_tank_trap(out_dir, textures_dir)


if __name__ == "__main__":
    main()
