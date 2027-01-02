"""Build and bake Bloodfront showcase buildings and ruins:
  farmhouse_a, farmhouse_b, barn, chapel, ruin_a, ruin_b.

Run via headless Blender:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/props_buildings.py -- --textures-dir /tmp/bloodfront-pbr-scans [--out <dir>]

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


def _add_gable_prism(
    bm: bmesh.types.BMesh,
    cx: float,
    cy: float,
    z_base: float,
    length_x: float,
    width_y: float,
    ridge_h: float,
    mat_index: int,
    along_x: bool = True,
) -> None:
    """Create a closed triangular prism (gable wall upper fill)."""
    hx = length_x * 0.5
    hy = width_y * 0.5
    if along_x:
        verts = [
            bm.verts.new((cx - hx, cy - hy, z_base)),
            bm.verts.new((cx + hx, cy - hy, z_base)),
            bm.verts.new((cx + hx, cy + hy, z_base)),
            bm.verts.new((cx - hx, cy + hy, z_base)),
            bm.verts.new((cx - hx, cy, z_base + ridge_h)),
            bm.verts.new((cx + hx, cy, z_base + ridge_h)),
        ]
        faces_idx = [
            (0, 3, 2, 1),
            (0, 1, 5, 4),
            (2, 3, 4, 5),
            (0, 4, 3),
            (1, 2, 5),
        ]
    else:
        verts = [
            bm.verts.new((cx - hx, cy - hy, z_base)),
            bm.verts.new((cx + hx, cy - hy, z_base)),
            bm.verts.new((cx + hx, cy + hy, z_base)),
            bm.verts.new((cx - hx, cy + hy, z_base)),
            bm.verts.new((cx, cy - hy, z_base + ridge_h)),
            bm.verts.new((cx, cy + hy, z_base + ridge_h)),
        ]
        faces_idx = [
            (0, 3, 2, 1),
            (0, 4, 5, 3),
            (1, 2, 5, 4),
            (0, 1, 4),
            (2, 3, 5),
        ]
    for idxs in faces_idx:
        f = bm.faces.new(tuple(verts[i] for i in idxs))
        f.material_index = mat_index


def _add_pitched_roof(
    bm: bmesh.types.BMesh,
    cx: float,
    cy: float,
    z_eave: float,
    length_x: float,
    width_y: float,
    ridge_h: float,
    overhang_x: float,
    overhang_y: float,
    thickness: float,
    mat_roof: int,
    mat_trim: int,
    along_x: bool = True,
) -> None:
    """Create a thick overhanging pitched roof with ridge cap."""
    lx = length_x + 2.0 * overhang_x
    wy = width_y + 2.0 * overhang_y
    half_span = (wy if along_x else lx) * 0.5
    slope_len = math.hypot(half_span, ridge_h) + 0.08
    angle = math.atan2(ridge_h, half_span)
    mid_z = z_eave + ridge_h * 0.5 + thickness * 0.35

    if along_x:
        # South (-Y) and North (+Y) slopes
        pc.add_box(bm, (cx, cy - half_span * 0.5, mid_z), (lx, slope_len, thickness), (angle, 0.0, 0.0), mat_roof)
        pc.add_box(bm, (cx, cy + half_span * 0.5, mid_z), (lx, slope_len, thickness), (-angle, 0.0, 0.0), mat_roof)
        # Ridge tile beam
        pc.add_box(bm, (cx, cy, z_eave + ridge_h + thickness * 0.55), (lx + 0.08, 0.28, 0.22), (0.0, 0.0, 0.0), mat_trim)
    else:
        pc.add_box(bm, (cx - half_span * 0.5, cy, mid_z), (slope_len, wy, thickness), (0.0, -angle, 0.0), mat_roof)
        pc.add_box(bm, (cx + half_span * 0.5, cy, mid_z), (slope_len, wy, thickness), (0.0, angle, 0.0), mat_roof)
        pc.add_box(bm, (cx, cy, z_eave + ridge_h + thickness * 0.55), (0.28, wy + 0.08, 0.22), (0.0, 0.0, 0.0), mat_trim)


def _add_window(
    bm: bmesh.types.BMesh,
    pos: tuple[float, float, float],
    normal_axis: str,
    width: float,
    height: float,
    mat_frame: int,
    mat_shutter: int,
    mat_glass: int,
    shutters: bool = True,
) -> None:
    """Add a projecting window frame, sill, pane, and optional paired shutters."""
    x, y, z = pos
    # Orientation based on outward wall normal
    if normal_axis == "+Y":
        rot = (0.0, 0.0, 0.0)
        n = Vector((0.0, 1.0, 0.0))
        r = Vector((1.0, 0.0, 0.0))
    elif normal_axis == "-Y":
        rot = (0.0, 0.0, math.pi)
        n = Vector((0.0, -1.0, 0.0))
        r = Vector((-1.0, 0.0, 0.0))
    elif normal_axis == "+X":
        rot = (0.0, 0.0, -math.pi * 0.5)
        n = Vector((1.0, 0.0, 0.0))
        r = Vector((0.0, -1.0, 0.0))
    else:  # -X
        rot = (0.0, 0.0, math.pi * 0.5)
        n = Vector((-1.0, 0.0, 0.0))
        r = Vector((0.0, 1.0, 0.0))

    c = Vector((x, y, z))
    # Frame backing + pane + thin cross muntins so windows never read as flat stickers
    pc.add_box(bm, tuple(c + n * 0.05), (width + 0.16, 0.10, height + 0.16), rot, mat_frame)
    pc.add_box(bm, tuple(c + n * 0.08), (width, 0.06, height), rot, mat_glass)
    pc.add_box(bm, tuple(c + n * 0.11), (0.06, 0.04, height), rot, mat_frame)
    pc.add_box(bm, tuple(c + n * 0.11), (width, 0.04, 0.06), rot, mat_frame)
    # Stone/wood sill
    pc.add_box(bm, tuple(c + n * 0.11 + Vector((0.0, 0.0, -height * 0.5 - 0.07))), (width + 0.28, 0.18, 0.10), rot, mat_frame)
    # Optional shutters flanking left and right
    if shutters:
        sw = width * 0.46
        pc.add_box(bm, tuple(c + n * 0.07 - r * (width * 0.5 + sw * 0.5 + 0.06)), (sw, 0.06, height + 0.06), rot, mat_shutter)
        pc.add_box(bm, tuple(c + n * 0.07 + r * (width * 0.5 + sw * 0.5 + 0.06)), (sw, 0.06, height + 0.06), rot, mat_shutter)


def _add_door(
    bm: bmesh.types.BMesh,
    pos: tuple[float, float, float],
    normal_axis: str,
    width: float,
    height: float,
    mat_frame: int,
    mat_wood: int,
    mat_stone: int,
) -> None:
    x, y, z = pos
    if normal_axis == "+Y":
        rot = (0.0, 0.0, 0.0)
        n = Vector((0.0, 1.0, 0.0))
    elif normal_axis == "-Y":
        rot = (0.0, 0.0, math.pi)
        n = Vector((0.0, -1.0, 0.0))
    elif normal_axis == "+X":
        rot = (0.0, 0.0, -math.pi * 0.5)
        n = Vector((1.0, 0.0, 0.0))
    else:
        rot = (0.0, 0.0, math.pi * 0.5)
        n = Vector((-1.0, 0.0, 0.0))

    c = Vector((x, y, z + height * 0.5))
    pc.add_box(bm, tuple(c + n * 0.06), (width + 0.22, 0.14, height + 0.14), rot, mat_frame)
    pc.add_box(bm, tuple(c + n * 0.08), (width, 0.10, height), rot, mat_wood)
    # Threshold step
    pc.add_box(bm, tuple(Vector((x, y, z + 0.10)) + n * 0.24), (width + 0.45, 0.48, 0.22), rot, mat_stone)


def _add_chimney(
    bm: bmesh.types.BMesh,
    x: float,
    y: float,
    z_base: float,
    z_top: float,
    mat_brick: int,
    mat_stone: int,
) -> None:
    h = z_top - z_base
    pc.add_box(bm, (x, y, z_base + h * 0.5), (0.85, 0.85, h), (0.0, 0.0, 0.0), mat_brick)
    pc.add_box(bm, (x, y, z_top + 0.08), (1.02, 1.02, 0.18), (0.0, 0.0, 0.0), mat_stone)
    # Two clay chimney pots
    pc.add_tapered_cylinder(bm, Vector((x - 0.20, y, z_top + 0.14)), Vector((x - 0.20, y, z_top + 0.52)), 0.13, 0.10, 6, mat_brick)
    pc.add_tapered_cylinder(bm, Vector((x + 0.20, y, z_top + 0.14)), Vector((x + 0.20, y, z_top + 0.52)), 0.13, 0.10, 6, mat_brick)


def _common_building_materials(
    textures_dir: Path,
    variant_seed: int = 0,
    plaster_tint: tuple[float, float, float] | None = None,
    roof_value: float = 1.0,
) -> dict[str, bpy.types.Material]:
    """Create shared palette of European village building materials from scanned CC0 PBR sets."""
    rng = random.Random(1000 + variant_seed)
    off = lambda: (rng.uniform(0.0, 1.0), rng.uniform(0.0, 1.0))

    return {
        "stone": pc.make_scanned_material(
            "bld_stone",
            textures_dir,
            "rustic_stone_wall_02",
            tile_meters=1.5,
            uv_offset=off(),
            color_value=0.92,
            color_saturation=0.88,
            roughness_scale=1.05,
            roughness_clamp=(0.55, 0.96),
            normal_strength=1.0,
            ground_dirt=0.45,
            dirt_height=1.1,
            ao_strength=0.55,
            edge_wear=0.14,
        ),
        "plaster": pc.make_scanned_material(
            "bld_plaster",
            textures_dir,
            "painted_plaster_wall",
            tile_meters=2.0,
            uv_offset=off(),
            tint_srgb=plaster_tint or (0.68, 0.63, 0.54),
            tint_strength=0.22,
            color_value=0.94,
            roughness_scale=1.05,
            roughness_clamp=(0.62, 0.96),
            normal_strength=0.85,
            ground_dirt=0.48,
            dirt_height=1.8,
            ao_strength=0.55,
            edge_wear=0.12,
        ),
        "brick": pc.make_scanned_material(
            "bld_brick",
            textures_dir,
            "red_brick",
            tile_meters=1.4,  # ~22 x 7 cm real-world brick courses
            uv_offset=off(),
            color_value=0.90,
            color_saturation=0.94,
            roughness_scale=1.05,
            roughness_clamp=(0.60, 0.96),
            normal_strength=1.05,
            ground_dirt=0.45,
            dirt_height=1.5,
            ao_strength=0.55,
            edge_wear=0.12,
        ),
        "terracotta": pc.make_scanned_material(
            "bld_terracotta",
            textures_dir,
            "clay_roof_tiles_02",
            tile_meters=2.2,  # ~30 cm real-world roof tiles
            uv_offset=off(),
            color_value=0.92 * roof_value,
            color_saturation=0.92,
            roughness_scale=1.0,
            roughness_clamp=(0.52, 0.94),
            normal_strength=1.0,
            ground_dirt=0.0,
            ao_strength=0.50,
            edge_wear=0.12,
        ),
        "slate": pc.make_scanned_material(
            "bld_slate",
            textures_dir,
            "roof_slates_02",
            tile_meters=2.4,  # ~30 cm real-world roof slates
            uv_offset=off(),
            tint_srgb=(0.20, 0.24, 0.29),
            tint_strength=0.22,
            color_value=0.80 * roof_value,
            roughness_scale=0.95,
            roughness_clamp=(0.48, 0.92),
            normal_strength=1.0,
            ground_dirt=0.0,
            ao_strength=0.50,
            edge_wear=0.14,
        ),
        "timber": pc.make_scanned_material(
            "bld_timber",
            textures_dir,
            "weathered_brown_planks",
            tile_meters=1.8,
            uv_offset=off(),
            uv_rotation_deg=90.0 if variant_seed == 3 else 0.0,
            color_value=0.72,
            color_saturation=1.10,
            roughness_scale=1.05,
            roughness_clamp=(0.60, 0.96),
            normal_strength=0.95,
            ground_dirt=0.40,
            dirt_height=1.5,
            ao_strength=0.55,
            edge_wear=0.14,
        ),
        "shutter_green": pc.make_scanned_material(
            "bld_shutter_green",
            textures_dir,
            "weathered_brown_planks",
            tile_meters=1.2,
            uv_offset=off(),
            tint_srgb=(0.18, 0.27, 0.20),
            tint_strength=0.68,
            color_value=0.85,
            roughness_scale=0.95,
            roughness_clamp=(0.55, 0.92),
            normal_strength=0.75,
            ground_dirt=0.0,
            ao_strength=0.45,
        ),
        "shutter_blue": pc.make_scanned_material(
            "bld_shutter_blue",
            textures_dir,
            "weathered_brown_planks",
            tile_meters=1.2,
            uv_offset=off(),
            tint_srgb=(0.20, 0.26, 0.34),
            tint_strength=0.68,
            color_value=0.85,
            roughness_scale=0.95,
            roughness_clamp=(0.55, 0.92),
            normal_strength=0.75,
            ground_dirt=0.0,
            ao_strength=0.45,
        ),
        "glass_dark": pc.make_procedural_material(
            "bld_glass_dark",
            base_srgb=(0.10, 0.13, 0.16),
            alt_srgb=(0.06, 0.08, 0.11),
            roughness=0.22,
            roughness_var=0.04,
            metallic=0.10,
            bump_strength=0.0,
            ground_dirt=0.0,
            ao_strength=0.25,
        ),
        "glass_lit": pc.make_procedural_material(
            "bld_glass_lit",
            base_srgb=(0.24, 0.19, 0.12),
            alt_srgb=(0.18, 0.14, 0.09),
            roughness=0.26,
            roughness_var=0.04,
            bump_strength=0.0,
            ground_dirt=0.0,
            ao_strength=0.10,
            emissive_srgb=(0.56, 0.36, 0.14),
        ),
        "charred": pc.make_scanned_material(
            "bld_charred",
            textures_dir,
            "weathered_brown_planks",
            tile_meters=1.4,
            uv_offset=off(),
            color_value=0.22,
            color_saturation=0.28,
            roughness_scale=1.15,
            roughness_clamp=(0.78, 0.98),
            normal_strength=1.0,
            ground_dirt=0.25,
            ao_strength=0.60,
        ),
        "rubble": pc.make_scanned_material(
            "bld_rubble",
            textures_dir,
            "rustic_stone_wall_02",
            tile_meters=1.2,
            uv_offset=off(),
            tint_srgb=(0.36, 0.31, 0.26),
            tint_strength=0.30,
            color_value=0.78,
            roughness_scale=1.1,
            roughness_clamp=(0.70, 0.98),
            normal_strength=1.0,
            ground_dirt=0.50,
            dirt_height=1.2,
            ao_strength=0.60,
        ),
    }


def build_farmhouse_a(out_dir: Path, textures_dir: Path) -> None:
    """10 x 8 m plaster European farmhouse with terracotta roof, chimney, shutters, dim lit windows (<= 1,500 tris)."""
    pc.clear_scene()
    mats = _common_building_materials(textures_dir, variant_seed=1, plaster_tint=(0.72, 0.66, 0.56), roof_value=1.0)
    mat_list = [
        mats["stone"],         # 0
        mats["plaster"],       # 1
        mats["terracotta"],    # 2
        mats["timber"],        # 3
        mats["shutter_green"], # 4
        mats["brick"],         # 5
        mats["glass_dark"],    # 6
        mats["glass_lit"],     # 7
    ]
    bm = bmesh.new()

    # Stone plinth extending 1 m below ground (-1.0 to +0.75)
    pc.add_box(bm, (0.0, 0.0, -0.125), (10.25, 8.25, 1.75), mat_index=0)
    # Main plaster walls (0.70 to 4.30)
    pc.add_box(bm, (0.0, 0.0, 2.50), (10.0, 8.0, 3.60), mat_index=1)
    # Gable triangles (4.25 to 7.15)
    _add_gable_prism(bm, 0.0, 0.0, 4.25, 10.0, 8.0, 2.90, mat_index=1, along_x=True)
    # Overhanging terracotta roof
    _add_pitched_roof(bm, 0.0, 0.0, 4.20, 10.0, 8.0, 2.95, 0.50, 0.55, 0.24, mat_roof=2, mat_trim=5, along_x=True)

    # Corner timber posts & horizontal eave beam
    for sx in (-4.96, 4.96):
        for sy in (-3.96, 3.96):
            pc.add_box(bm, (sx, sy, 2.50), (0.24, 0.24, 3.65), mat_index=3)
    pc.add_box(bm, (0.0, -4.02, 4.18), (10.1, 0.16, 0.22), mat_index=3)
    pc.add_box(bm, (0.0, 4.02, 4.18), (10.1, 0.16, 0.22), mat_index=3)

    # Brick chimney rising above roof
    _add_chimney(bm, 2.6, 1.6, 4.5, 7.85, mat_brick=5, mat_stone=0)

    # Front door (+Y facade) with small timber awning
    _add_door(bm, (-0.2, 4.0, 0.70), "+Y", 1.15, 2.15, mat_frame=0, mat_wood=3, mat_stone=0)
    pc.add_box(bm, (-0.2, 4.45, 3.05), (1.75, 0.95, 0.14), (0.25, 0.0, 0.0), mat_index=2)

    # Windows (some lit warm & dim, most dark)
    _add_window(bm, (-3.1, 4.0, 2.35), "+Y", 1.15, 1.35, 3, 4, 7, shutters=True)   # lit
    _add_window(bm, (2.9, 4.0, 2.35), "+Y", 1.15, 1.35, 3, 4, 6, shutters=True)    # dark
    _add_window(bm, (-2.8, -4.0, 2.35), "-Y", 1.15, 1.35, 3, 4, 6, shutters=True)  # dark
    _add_window(bm, (0.2, -4.0, 2.35), "-Y", 1.15, 1.35, 3, 4, 7, shutters=True)   # lit
    _add_window(bm, (3.1, -4.0, 2.35), "-Y", 1.15, 1.35, 3, 4, 6, shutters=True)   # dark
    _add_window(bm, (-5.0, 0.0, 2.35), "-X", 1.15, 1.35, 3, 4, 6, shutters=True)   # dark
    _add_window(bm, (-5.0, 0.0, 5.10), "-X", 0.90, 1.05, 3, 4, 7, shutters=False)  # attic lit
    _add_window(bm, (5.0, 0.0, 2.35), "+X", 1.15, 1.35, 3, 4, 6, shutters=True)    # dark
    _add_window(bm, (5.0, 0.0, 5.10), "+X", 0.90, 1.05, 3, 4, 6, shutters=False)   # attic dark

    obj = pc.new_mesh_object("farmhouse_a", bm)
    pc.set_smooth_by_angle(obj, 32.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "farmhouse_a", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=True, samples=16
    )
    pc.export_glb(obj, out_dir / "farmhouse_a.glb", max_tris=1500)


def build_farmhouse_b(out_dir: Path, textures_dir: Path) -> None:
    """10 x 8 m brick European house with slate roof, roof dormer, side annex, chimney, shutters (<= 1,500 tris)."""
    pc.clear_scene()
    mats = _common_building_materials(textures_dir, variant_seed=2, plaster_tint=(0.64, 0.60, 0.54), roof_value=0.96)
    mat_list = [
        mats["stone"],        # 0
        mats["brick"],        # 1
        mats["slate"],        # 2
        mats["timber"],       # 3
        mats["shutter_blue"], # 4
        mats["plaster"],      # 5
        mats["glass_dark"],   # 6
        mats["glass_lit"],    # 7
    ]
    bm = bmesh.new()

    # Main 8.2 x 7.8 m brick block + 1.8 x 5.2 m side lean-to annex -> total footprint ~10 x 8 m
    pc.add_box(bm, (-0.8, 0.0, -0.15), (8.4, 8.0, 1.70), mat_index=0)
    pc.add_box(bm, (-0.8, 0.0, 2.65), (8.2, 7.8, 3.90), mat_index=1)
    _add_gable_prism(bm, -0.8, 0.0, 4.55, 8.2, 7.8, 3.10, mat_index=1, along_x=True)
    _add_pitched_roof(bm, -0.8, 0.0, 4.50, 8.2, 7.8, 3.15, 0.45, 0.50, 0.24, mat_roof=2, mat_trim=0, along_x=True)

    # Side lean-to annex on +X side (extends to x = +5.0)
    pc.add_box(bm, (4.15, -0.6, -0.25), (1.85, 5.4, 1.50), mat_index=0)
    pc.add_box(bm, (4.15, -0.6, 1.65), (1.75, 5.2, 2.40), mat_index=5)
    pc.add_box(bm, (4.25, -0.6, 3.15), (2.25, 5.65, 0.20), (0.0, 0.36, 0.0), mat_index=2)

    # Front roof dormer (+Y slope)
    pc.add_box(bm, (-0.8, 2.45, 5.55), (1.75, 1.85, 1.45), mat_index=5)
    _add_pitched_roof(bm, -0.8, 2.45, 6.25, 1.75, 1.95, 0.72, 0.20, 0.22, 0.14, mat_roof=2, mat_trim=3, along_x=False)
    _add_window(bm, (-0.8, 3.38, 5.55), "+Y", 0.90, 0.95, 3, 4, 7, shutters=False)  # lit dormer

    # End-wall chimney on -X gable
    _add_chimney(bm, -4.65, 0.0, 0.6, 8.35, mat_brick=1, mat_stone=0)

    # Door on +Y facade
    _add_door(bm, (-2.6, 3.9, 0.70), "+Y", 1.10, 2.15, mat_frame=0, mat_wood=3, mat_stone=0)

    # Windows
    _add_window(bm, (0.8, 3.9, 2.45), "+Y", 1.15, 1.40, 0, 4, 6, shutters=True)    # dark
    _add_window(bm, (-3.0, -3.9, 2.45), "-Y", 1.15, 1.40, 0, 4, 7, shutters=True)  # lit
    _add_window(bm, (0.8, -3.9, 2.45), "-Y", 1.15, 1.40, 0, 4, 6, shutters=True)   # dark
    _add_window(bm, (-4.9, 1.8, 2.45), "-X", 1.05, 1.35, 0, 4, 6, shutters=True)   # dark
    _add_window(bm, (-4.9, -1.8, 2.45), "-X", 1.05, 1.35, 0, 4, 6, shutters=True)  # dark
    _add_window(bm, (5.02, -0.6, 1.85), "+X", 0.95, 1.05, 3, 4, 7, shutters=False) # lit annex

    obj = pc.new_mesh_object("farmhouse_b", bm)
    pc.set_smooth_by_angle(obj, 32.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "farmhouse_b", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=True, samples=16
    )
    pc.export_glb(obj, out_dir / "farmhouse_b.glb", max_tris=1500)


def build_barn(out_dir: Path, textures_dir: Path) -> None:
    """16 x 10 m timber barn with stone base, double doors, hayloft, ventilator cupola (<= 1,500 tris)."""
    pc.clear_scene()
    mats = _common_building_materials(textures_dir, variant_seed=3, roof_value=0.90)
    mat_list = [
        mats["stone"],      # 0
        mats["timber"],     # 1
        mats["slate"],      # 2
        mats["terracotta"], # 3
        mats["glass_dark"], # 4
        mats["glass_lit"],  # 5
    ]
    bm = bmesh.new()

    # Heavy rubble-stone foundation (-1.0 to +1.10)
    pc.add_box(bm, (0.0, 0.0, 0.05), (16.25, 10.25, 2.10), mat_index=0)
    # Tall timber planked barn body (1.05 to 5.20)
    pc.add_box(bm, (0.0, 0.0, 3.125), (16.0, 10.0, 4.15), mat_index=1)
    # Tall gable ends (5.15 to 9.15)
    _add_gable_prism(bm, 0.0, 0.0, 5.15, 16.0, 10.0, 4.0, mat_index=1, along_x=True)
    # Steep overhanging pitched roof (weathered dark slate)
    _add_pitched_roof(bm, 0.0, 0.0, 5.10, 16.0, 10.0, 4.05, 0.60, 0.65, 0.28, mat_roof=2, mat_trim=1, along_x=True)

    # External vertical timber structural posts along both long sides
    for x in (-7.92, -4.0, 0.0, 4.0, 7.92):
        for sy in (-5.04, 5.04):
            pc.add_box(bm, (x, sy, 3.12), (0.28, 0.24, 4.20), mat_index=1)

    # Central ridge ventilator cupola
    pc.add_box(bm, (0.0, 0.0, 9.65), (2.2, 1.8, 1.25), mat_index=1)
    _add_pitched_roof(bm, 0.0, 0.0, 10.22, 2.2, 1.8, 0.72, 0.22, 0.22, 0.14, mat_roof=2, mat_trim=1, along_x=True)

    # Wide double barn doors on +Y facade with diagonal X-bracing & sliding track
    pc.add_box(bm, (0.0, 5.06, 2.15), (4.6, 0.18, 4.25), mat_index=0)  # surround
    pc.add_box(bm, (-1.12, 5.12, 2.10), (2.10, 0.14, 4.05), mat_index=1)  # left leaf
    pc.add_box(bm, (1.12, 5.12, 2.10), (2.10, 0.14, 4.05), mat_index=1)   # right leaf
    pc.add_box(bm, (0.0, 5.20, 4.30), (5.6, 0.16, 0.18), mat_index=2)     # iron door rail
    # Cross braces on doors
    for dx in (-1.12, 1.12):
        pc.add_box(bm, (dx, 5.21, 2.10), (0.16, 0.08, 3.60), (0.0, 0.45, 0.0), mat_index=1)
        pc.add_box(bm, (dx, 5.21, 2.10), (0.16, 0.08, 3.60), (0.0, -0.45, 0.0), mat_index=1)

    # Back double doors (-Y facade)
    pc.add_box(bm, (0.0, -5.08, 2.10), (4.2, 0.16, 4.05), mat_index=1)

    # Hayloft doors + protruding hoist beam on +X and -X gables (framed with muntin)
    _add_window(bm, (8.0, 0.0, 6.20), "+X", 1.55, 1.75, 1, 1, 5, shutters=True)
    pc.add_box(bm, (8.55, 0.0, 8.20), (1.35, 0.22, 0.22), mat_index=1)  # hoist beam
    _add_window(bm, (-8.0, 0.0, 6.20), "-X", 1.55, 1.75, 1, 1, 4, shutters=True)

    # Small side windows
    _add_window(bm, (-5.8, 5.0, 3.10), "+Y", 1.10, 1.00, 1, 1, 5, shutters=False)  # lit
    _add_window(bm, (5.8, 5.0, 3.10), "+Y", 1.10, 1.00, 1, 1, 4, shutters=False)   # dark
    _add_window(bm, (-5.8, -5.0, 3.10), "-Y", 1.10, 1.00, 1, 1, 4, shutters=False) # dark
    _add_window(bm, (5.8, -5.0, 3.10), "-Y", 1.10, 1.00, 1, 1, 4, shutters=False)  # dark

    obj = pc.new_mesh_object("barn", bm)
    pc.set_smooth_by_angle(obj, 32.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "barn", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=True, samples=16
    )
    pc.export_glb(obj, out_dir / "barn.glb", max_tris=1500)


def build_chapel(out_dir: Path, textures_dir: Path) -> None:
    """20 m tall European stone village chapel with nave, apse, buttresses, bell tower & spire (<= 3,000 tris)."""
    pc.clear_scene()
    mats = _common_building_materials(textures_dir, variant_seed=4, plaster_tint=(0.66, 0.64, 0.59), roof_value=0.92)
    mat_list = [
        mats["stone"],      # 0
        mats["slate"],      # 1
        mats["timber"],     # 2
        mats["glass_dark"], # 3
        mats["glass_lit"],  # 4
        mats["plaster"],    # 5 (lighter dressed limestone quoins/cornices)
    ]
    bm = bmesh.new()

    # Nave: x in [-4.5, +7.5] (12 m long), y in [-4.2, +4.2] (8.4 m wide)
    pc.add_box(bm, (1.5, 0.0, -0.10), (12.4, 8.8, 1.80), mat_index=0)  # plinth -1.0..0.8
    pc.add_box(bm, (1.5, 0.0, 3.65), (12.0, 8.4, 5.75), mat_index=0)   # nave walls 0.78..6.52
    _add_gable_prism(bm, 1.5, 0.0, 6.45, 12.0, 8.4, 4.10, mat_index=0, along_x=True)
    _add_pitched_roof(bm, 1.5, 0.0, 6.40, 12.0, 8.4, 4.15, 0.45, 0.50, 0.28, mat_roof=1, mat_trim=5, along_x=True)

    # Polygonal east apse (+X end around x = 7.5..10.2)
    apse_res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=6,
        radius1=3.2,
        radius2=3.15,
        depth=6.6,
        matrix=Matrix.Translation((7.8, 0.0, 2.30)),
    )
    for v in apse_res["verts"]:
        for f in v.link_faces:
            f.material_index = 0
    # Conical apse slate roof
    apse_roof = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=6,
        radius1=3.55,
        radius2=0.12,
        depth=2.8,
        matrix=Matrix.Translation((7.8, 0.0, 6.95)),
    )
    for v in apse_roof["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    # Stepped buttresses along both sides of nave
    for bx in (-1.5, 1.8, 5.1):
        for sy in (-4.45, 4.45):
            pc.add_box(bm, (bx, sy, 1.15), (0.75, 0.75, 4.30), mat_index=5)
            pc.add_box(bm, (bx, sy * 0.96, 4.10), (0.68, 0.52, 2.10), mat_index=5)

    # Lancet nave windows (tall narrow stained glass, alternating warm lit and dark)
    for idx, wx in enumerate((-3.0, 0.15, 3.45)):
        glass_p = 4 if idx == 1 else 3
        glass_n = 4 if idx != 1 else 3
        _add_window(bm, (wx, 4.2, 3.70), "+Y", 0.95, 2.65, 5, 5, glass_p, shutters=False)
        _add_window(bm, (wx, -4.2, 3.70), "-Y", 0.95, 2.65, 5, 5, glass_n, shutters=False)

    # West Bell Tower: centered at x = -5.8, y = 0.0 (4.6 x 4.6 m) rising to z = 13.6 m
    tx = -5.8
    pc.add_box(bm, (tx, 0.0, -0.05), (5.0, 5.0, 1.90), mat_index=0)    # tower plinth (-1.0..0.9)
    pc.add_box(bm, (tx, 0.0, 4.80), (4.6, 4.6, 8.20), mat_index=0)     # lower tower (0.7..8.9)
    pc.add_box(bm, (tx, 0.0, 8.95), (4.85, 4.85, 0.32), mat_index=5)   # stringcourse cornice
    pc.add_box(bm, (tx, 0.0, 11.30), (4.35, 4.35, 4.45), mat_index=0)  # belfry stage (9.08..13.52)
    pc.add_box(bm, (tx, 0.0, 13.60), (4.75, 4.75, 0.38), mat_index=5)  # top parapet cornice

    # Corner tower buttresses
    for dx in (-2.25, 2.25):
        for dy in (-2.25, 2.25):
            pc.add_box(bm, (tx + dx, dy, 3.80), (0.65, 0.65, 9.60), mat_index=5)

    # Recessed belfry louver openings on all 4 sides of tower
    _add_window(bm, (tx, 2.18, 11.45), "+Y", 1.25, 2.25, 5, 2, 2, shutters=False)
    _add_window(bm, (tx, -2.18, 11.45), "-Y", 1.25, 2.25, 5, 2, 2, shutters=False)
    _add_window(bm, (tx - 2.18, 0.0, 11.45), "-X", 1.25, 2.25, 5, 2, 2, shutters=False)
    _add_window(bm, (tx + 2.18, 0.0, 11.45), "+X", 1.25, 2.25, 5, 2, 2, shutters=False)

    # Steep octagonal slate spire (13.70 to 19.15 m)
    spire = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=8,
        radius1=2.25,
        radius2=0.08,
        depth=5.45,
        matrix=Matrix.Translation((tx, 0.0, 16.42)),
    )
    for v in spire["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    # Finial cross reaching 20.0 m
    pc.add_box(bm, (tx, 0.0, 19.55), (0.12, 0.12, 0.90), mat_index=1)
    pc.add_box(bm, (tx, 0.0, 19.70), (0.10, 0.56, 0.10), mat_index=1)

    # West entrance portal + rose/lancet window above
    _add_door(bm, (tx - 2.30, 0.0, 0.70), "-X", 1.65, 2.85, mat_frame=5, mat_wood=2, mat_stone=0)
    _add_window(bm, (tx - 2.30, 0.0, 5.50), "-X", 1.15, 2.00, 5, 5, 4, shutters=False)  # warm lit west window

    obj = pc.new_mesh_object("chapel", bm)
    pc.set_smooth_by_angle(obj, 34.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.010)
    pc.bake_to_single_pbr_material(
        obj, "chapel", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=True, samples=16
    )
    pc.export_glb(obj, out_dir / "chapel.glb", max_tris=3000)


def _add_jagged_wall(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    thickness: float,
    z_bottom: float,
    heights: list[float],
    mat_index: int,
) -> None:
    """Build a solid wall strip from p0 to p1 whose top edge steps jaggedly through `heights`."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4 or len(heights) < 2:
        return
    fwd = axis / length
    side = Vector((-fwd.y, fwd.x, 0.0)) * (thickness * 0.5)
    n = len(heights)
    # Create vertical columns of 4 verts: front-bot, back-bot, back-top, front-top
    cols: list[tuple[bmesh.types.BMVert, bmesh.types.BMVert, bmesh.types.BMVert, bmesh.types.BMVert]] = []
    for i, h in enumerate(heights):
        t = i / (n - 1)
        base = p0.lerp(p1, t)
        fb = bm.verts.new(Vector((base.x, base.y, z_bottom)) + side)
        bb = bm.verts.new(Vector((base.x, base.y, z_bottom)) - side)
        bt = bm.verts.new(Vector((base.x, base.y, h)) - side)
        ft = bm.verts.new(Vector((base.x, base.y, h)) + side)
        cols.append((fb, bb, bt, ft))

    for i in range(n - 1):
        fb0, bb0, bt0, ft0 = cols[i]
        fb1, bb1, bt1, ft1 = cols[i + 1]
        for verts in (
            (fb0, fb1, ft1, ft0),  # front
            (bb1, bb0, bt0, bt1),  # back
            (ft0, ft1, bt1, bt0),  # top jagged edge
            (bb0, bb1, fb1, fb0),  # bottom
        ):
            f = bm.faces.new(verts)
            f.material_index = mat_index
    # End caps
    f0 = bm.faces.new((cols[0][1], cols[0][0], cols[0][3], cols[0][2]))
    f0.material_index = mat_index
    f1 = bm.faces.new((cols[-1][0], cols[-1][1], cols[-1][2], cols[-1][3]))
    f1.material_index = mat_index


def _add_rubble_pile(
    bm: bmesh.types.BMesh,
    center: Vector,
    radius_x: float,
    radius_y: float,
    max_h: float,
    count: int,
    rng: random.Random,
    mat_rubble: int,
    mat_brick: int,
) -> None:
    """Build jagged overlapping rubble piles out of angular masonry chunks (no smooth boulder blobs)."""
    # Low layered rubble base slabs
    for k in range(5):
        ang = (math.tau * k) / 5.0 + rng.uniform(-0.3, 0.3)
        ox = math.cos(ang) * radius_x * 0.32
        oy = math.sin(ang) * radius_y * 0.32
        pc.add_box(
            bm,
            (center.x + ox, center.y + oy, center.z + max_h * 0.20),
            (radius_x * rng.uniform(0.55, 0.85), radius_y * rng.uniform(0.50, 0.80), max_h * rng.uniform(0.35, 0.55)),
            (rng.uniform(-0.22, 0.22), rng.uniform(-0.22, 0.22), rng.uniform(0.0, math.tau)),
            mat_index=mat_rubble,
        )
    # Angular broken masonry blocks & fallen wall slabs piled up and spilling outward
    for k in range(count):
        ang = rng.uniform(0.0, math.tau)
        dist = rng.uniform(0.05, 1.05)
        px = center.x + math.cos(ang) * radius_x * dist
        py = center.y + math.sin(ang) * radius_y * dist
        pz = center.z + max(0.10, (1.0 - dist * 0.72) * max_h * rng.uniform(0.45, 0.95))
        sx = rng.uniform(0.35, 0.95)
        sy = rng.uniform(0.30, 0.78)
        sz = rng.uniform(0.18, 0.48)
        rot = (rng.uniform(-0.65, 0.65), rng.uniform(-0.65, 0.65), rng.uniform(0.0, math.tau))
        pc.add_box(bm, (px, py, pz), (sx, sy, sz), rot, mat_index=mat_brick if k % 3 == 0 else mat_rubble)


def build_ruin_a(out_dir: Path, textures_dir: Path) -> None:
    """Shelled plaster/brick house: jagged broken walls, open roof with charred rafters, rubble (<= 2,000 tris)."""
    pc.clear_scene()
    rng = random.Random(601)
    mats = _common_building_materials(textures_dir, variant_seed=5, plaster_tint=(0.56, 0.52, 0.46), roof_value=0.88)
    mat_list = [
        mats["stone"],      # 0
        mats["plaster"],    # 1
        mats["terracotta"], # 2
        mats["charred"],    # 3
        mats["rubble"],     # 4
        mats["brick"],      # 5
    ]
    bm = bmesh.new()

    # Foundation plinth (-1.0 to +0.65) + dark scorched interior floor slab
    pc.add_box(bm, (0.0, 0.0, -0.175), (10.1, 8.1, 1.65), mat_index=0)
    pc.add_box(bm, (0.0, 0.0, 0.64), (9.4, 7.4, 0.08), mat_index=4)

    # 4 jagged exterior walls (shell-blasted low on +X / -Y corner, standing tall on -X / +Y)
    _add_jagged_wall(bm, Vector((-4.8, 3.8, 0)), Vector((4.8, 3.8, 0)), 0.42, 0.5, [4.2, 4.1, 4.2, 3.6, 2.8, 1.9, 1.5], 1)
    _add_jagged_wall(bm, Vector((-4.8, -3.8, 0)), Vector((4.8, -3.8, 0)), 0.42, 0.5, [4.1, 3.7, 2.5, 1.6, 1.2, 1.0, 0.9], 1)
    _add_jagged_wall(bm, Vector((-4.8, -3.8, 0)), Vector((-4.8, 3.8, 0)), 0.42, 0.5, [4.1, 5.1, 6.3, 6.7, 5.9, 4.9, 4.2], 1)
    _add_jagged_wall(bm, Vector((4.8, -3.8, 0)), Vector((4.8, 3.8, 0)), 0.42, 0.5, [0.9, 1.1, 1.4, 2.1, 1.7, 1.5], 5)

    # Surviving terracotta roof remnant on the west (-X) third
    _add_pitched_roof(bm, -3.4, 0.0, 4.15, 3.2, 8.0, 2.65, 0.35, 0.45, 0.22, mat_roof=2, mat_trim=3, along_x=True)

    # Exposed charred ridge beam & broken rafters sticking out over the blasted interior
    pc.add_box(bm, (-1.2, 0.0, 6.72), (6.2, 0.22, 0.26), (0.0, 0.04, 0.0), mat_index=3)
    for rx in (-1.4, -0.3, 0.8, 1.9):
        # Broken rafters angling down from ridge
        len_p = rng.uniform(2.8, 4.4)
        pc.add_box(bm, (rx, 1.9, 5.55), (0.16, len_p, 0.18), (-0.58, 0.0, rng.uniform(-0.08, 0.08)), mat_index=3)
        if rx < 1.2:
            len_n = rng.uniform(2.0, 3.5)
            pc.add_box(bm, (rx, -1.6, 5.75), (0.16, len_n, 0.18), (0.62, 0.0, rng.uniform(-0.08, 0.08)), mat_index=3)

    # Fallen charred roof beams inside the house
    pc.add_box(bm, (1.4, -0.8, 1.65), (4.4, 0.20, 0.20), (0.12, 0.42, 0.35), mat_index=3)
    pc.add_box(bm, (2.2, 1.2, 1.35), (3.8, 0.18, 0.18), (-0.18, -0.32, -0.45), mat_index=3)

    # Rubble piles inside & spilling through blown corner
    _add_rubble_pile(bm, Vector((2.1, -1.6, 0.55)), 2.9, 2.4, 1.65, 18, rng, mat_rubble=4, mat_brick=5)
    _add_rubble_pile(bm, Vector((-1.4, -1.2, 0.55)), 2.1, 1.8, 1.10, 10, rng, mat_rubble=4, mat_brick=2)

    obj = pc.new_mesh_object("ruin_a", bm)
    pc.set_smooth_by_angle(obj, 30.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "ruin_a", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=False, samples=16
    )
    pc.export_glb(obj, out_dir / "ruin_a.glb", max_tris=2000)


def build_ruin_b(out_dir: Path, textures_dir: Path) -> None:
    """Shelled brick house: surviving chimney stack + ragged gable, blown wall, tilted beams, rubble (<= 2,000 tris)."""
    pc.clear_scene()
    rng = random.Random(607)
    mats = _common_building_materials(textures_dir, variant_seed=6, plaster_tint=(0.54, 0.51, 0.46), roof_value=0.86)
    mat_list = [
        mats["stone"],   # 0
        mats["brick"],   # 1
        mats["slate"],   # 2
        mats["charred"], # 3
        mats["rubble"],  # 4
        mats["plaster"], # 5
    ]
    bm = bmesh.new()

    # Foundation plinth (-1.0 to +0.65) + dark scorched interior floor slab
    pc.add_box(bm, (0.0, 0.0, -0.175), (10.1, 8.1, 1.65), mat_index=0)
    pc.add_box(bm, (0.0, 0.0, 0.64), (9.4, 7.4, 0.08), mat_index=4)

    # Standing east gable + tall surviving brick chimney
    _add_jagged_wall(bm, Vector((4.8, -3.8, 0)), Vector((4.8, 3.8, 0)), 0.44, 0.5, [3.8, 4.9, 6.2, 6.5, 5.5, 4.4, 3.9], 1)
    pc.add_box(bm, (4.35, 0.2, 4.0), (0.95, 1.05, 6.90), mat_index=1)  # tall chimney breast
    pc.add_box(bm, (4.35, 0.2, 7.50), (1.10, 1.20, 0.22), mat_index=0) # chimney cap

    # North wall jaggedly broken down toward west
    _add_jagged_wall(bm, Vector((-4.8, 3.8, 0)), Vector((4.8, 3.8, 0)), 0.42, 0.5, [1.5, 2.2, 3.4, 2.6, 3.8, 4.0, 3.9], 1)
    # South wall shattered in the middle
    _add_jagged_wall(bm, Vector((-4.8, -3.8, 0)), Vector((4.8, -3.8, 0)), 0.42, 0.5, [2.4, 1.7, 1.1, 0.9, 1.8, 3.1, 3.8], 1)
    # West wall mostly gone
    _add_jagged_wall(bm, Vector((-4.8, -3.8, 0)), Vector((-4.8, 3.8, 0)), 0.42, 0.5, [2.4, 1.8, 1.2, 1.0, 1.5], 5)

    # Hanging collapsed slate roof slab tilted into the interior
    pc.add_box(bm, (2.4, 1.5, 4.45), (4.5, 4.6, 0.22), (-0.52, -0.22, 0.08), mat_index=2)
    # Exposed charred floor joists & collapsed beams
    for jx in (1.2, 2.4, 3.6):
        pc.add_box(bm, (jx, -0.8, 3.35), (0.18, 4.2, 0.20), (0.08, 0.14, rng.uniform(-0.1, 0.1)), mat_index=3)
    pc.add_box(bm, (-1.6, 0.5, 1.55), (4.8, 0.22, 0.22), (0.15, -0.38, 0.28), mat_index=3)

    # Broad rubble banks where south & west walls collapsed
    _add_rubble_pile(bm, Vector((-2.2, -1.2, 0.55)), 3.1, 2.6, 1.55, 18, rng, mat_rubble=4, mat_brick=1)
    _add_rubble_pile(bm, Vector((0.8, -2.5, 0.55)), 2.2, 1.9, 1.20, 12, rng, mat_rubble=4, mat_brick=2)

    obj = pc.new_mesh_object("ruin_b", bm)
    pc.set_smooth_by_angle(obj, 30.0)
    for m in mat_list:
        obj.data.materials.append(m)

    pc.smart_uv_unwrap(obj, angle_limit_deg=60.0, island_margin=0.012)
    pc.bake_to_single_pbr_material(
        obj, "ruin_b", albedo_size=1024, data_size=256, bake_normal=True, bake_mr=True, bake_emissive=False, samples=16
    )
    pc.export_glb(obj, out_dir / "ruin_b.glb", max_tris=2000)


def main() -> None:
    args = pc.parse_cli_args()
    out_dir = Path(args["out"]) if "out" in args else pc.OUT_DIR
    textures_dir = pc.resolve_textures_dir(args)
    build_farmhouse_a(out_dir, textures_dir)
    build_farmhouse_b(out_dir, textures_dir)
    build_barn(out_dir, textures_dir)
    build_chapel(out_dir, textures_dir)
    build_ruin_a(out_dir, textures_dir)
    build_ruin_b(out_dir, textures_dir)


if __name__ == "__main__":
    main()
