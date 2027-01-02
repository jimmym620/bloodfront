"""Render contact sheets (low 3/4 view + 50-degree game camera view) for all
exported showcase static props, placed on a grass-matched ground plane.

Usage:
  blender -b --factory-startup -P examples/showcase/art/props_render_sheets.py -- --out <scratch_dir>
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import props_common as pc


GROUPS: dict[str, list[str]] = {
    "sheet_trees": ["pine_a", "pine_b", "oak_a", "oak_b", "birch_a", "bush_a", "dead_tree"],
    "sheet_broadleaf": ["oak_a", "oak_b", "birch_a", "bush_a"],
    "sheet_buildings": ["farmhouse_a", "farmhouse_b", "barn", "chapel", "ruin_a", "ruin_b"],
    "sheet_dressing": ["stone_wall", "sandbags", "lamp_post", "hay_bale", "cart", "crates", "tank_trap"],
}


def _setup_render_scene(night_hint: bool = False) -> tuple[bpy.types.Object, bpy.types.Object]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88
    scene.view_settings.view_transform = "AgX"

    # Natural daylight sky
    world = bpy.data.worlds.new("QAWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.36, 0.44, 0.56, 1.0)
        bg.inputs["Strength"].default_value = 0.75

    # Warm directional sun
    sun_data = bpy.data.lights.new("Sun", type="SUN")
    sun_data.energy = 3.2
    sun_data.color = (1.0, 0.94, 0.84)
    sun_data.angle = math.radians(1.5)
    sun = bpy.data.objects.new("Sun", sun_data)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(48.0), math.radians(12.0), math.radians(38.0))

    # Grass ground plane matching showcase grass sRGB (0.30, 0.36, 0.20)
    bpy.ops.mesh.primitive_plane_add(size=120.0, location=(0.0, 0.0, 0.0))
    ground = bpy.context.active_object
    ground.name = "Ground"
    gmat = bpy.data.materials.new("GrassGround")
    gmat.use_nodes = True
    gbsdf = gmat.node_tree.nodes.get("Principled BSDF")
    if gbsdf:
        gbsdf.inputs["Base Color"].default_value = pc._srgb_to_linear((0.30, 0.36, 0.20))
        gbsdf.inputs["Roughness"].default_value = 0.94
        gbsdf.inputs["Metallic"].default_value = 0.0
    ground.data.materials.append(gmat)

    # Camera
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = 42.0
    cam_data.clip_start = 0.1
    cam_data.clip_end = 500.0
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam, ground


def _aim_camera(cam: bpy.types.Object, target: Vector, dist: float, elev_deg: float, azim_deg: float) -> None:
    el = math.radians(elev_deg)
    az = math.radians(azim_deg)
    pos = target + Vector((
        dist * math.cos(el) * math.cos(az),
        dist * math.cos(el) * math.sin(az),
        dist * math.sin(el),
    ))
    cam.location = pos
    direction = (target - pos).normalized()
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def _bounds_above_ground(objs: list[bpy.types.Object]) -> tuple[Vector, float]:
    """Compute bounding box center and radius for vertices above z >= -0.05."""
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for obj in objs:
        if obj.type != "MESH":
            continue
        mw = obj.matrix_world
        for v in obj.data.vertices:
            p = mw @ v.co
            if p.z < -0.05:
                continue
            mins.x = min(mins.x, p.x)
            mins.y = min(mins.y, p.y)
            mins.z = min(mins.z, p.z)
            maxs.x = max(maxs.x, p.x)
            maxs.y = max(maxs.y, p.y)
            maxs.z = max(maxs.z, p.z)
    if mins.x > 1e8:
        return Vector((0.0, 0.0, 1.0)), 2.0
    center = (mins + maxs) * 0.5
    radius = max(0.8, (maxs - mins).length * 0.5)
    return center, radius


def render_contact_sheet(
    sheet_name: str,
    names: list[str],
    props_dir: Path,
    scratch_dir: Path,
    tile_w: int = 380,
    tile_h: int = 280,
) -> Path:
    """Render each prop from low 3/4 (top row) and 50-deg game view (bottom row) into a composite JPEG."""
    tmp_dir = scratch_dir / f"_tiles_{sheet_name}"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    # Render up to 4 columns per half-sheet so width <= 1600 px (2 rows per prop pair or 2 cols x N rows)
    # Layout: 2 columns per prop (left: low 3/4, right: 50 deg game view), 2 props per row -> 4 tiles wide = 1520 px!
    tiles: list[tuple[str, Path, Path]] = []
    for name in names:
        glb = props_dir / f"{name}.glb"
        if not glb.exists():
            continue
        cam, _ground = _setup_render_scene()
        scene = bpy.context.scene
        scene.render.resolution_x = tile_w
        scene.render.resolution_y = tile_h

        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(glb))
        imported = [o for o in bpy.data.objects if o not in before]
        center, radius = _bounds_above_ground(imported)

        # Low 3/4 view (18 deg elevation)
        dist_low = radius * 2.95
        _aim_camera(cam, center, dist_low, elev_deg=18.0, azim_deg=35.0)
        low_path = tmp_dir / f"{name}_low.jpg"
        scene.render.filepath = str(low_path)
        bpy.ops.render.render(write_still=True)

        # 50-degree game camera view (pulled back slightly more to show RTS silhouette)
        dist_game = radius * 3.10
        _aim_camera(cam, center, dist_game, elev_deg=50.0, azim_deg=42.0)
        game_path = tmp_dir / f"{name}_game.jpg"
        scene.render.filepath = str(game_path)
        bpy.ops.render.render(write_still=True)

        tiles.append((name, low_path, game_path))

    # Stitch into one JPEG contact sheet <= 1600 px wide using Blender's Image API
    cols_props = 2
    rows_props = math.ceil(len(tiles) / cols_props)
    sheet_w = cols_props * 2 * tile_w  # 4 * 380 = 1520 px <= 1600 px
    sheet_h = rows_props * tile_h
    sheet_img = bpy.data.images.new(sheet_name, width=sheet_w, height=sheet_h, alpha=False)
    buf = [0.12] * (sheet_w * sheet_h * 4)

    for idx, (_name, low_p, game_p) in enumerate(tiles):
        r = idx // cols_props
        c = idx % cols_props
        # Blender images are bottom-to-top, so row 0 goes at the top
        y_off = (rows_props - 1 - r) * tile_h
        for sub_idx, img_path in enumerate((low_p, game_p)):
            x_off = (c * 2 + sub_idx) * tile_w
            im = bpy.data.images.load(str(img_path))
            px = list(im.pixels)
            for y in range(tile_h):
                src_row = y * tile_w * 4
                dst_row = ((y_off + y) * sheet_w + x_off) * 4
                buf[dst_row : dst_row + tile_w * 4] = px[src_row : src_row + tile_w * 4]
            bpy.data.images.remove(im)

    sheet_img.pixels.foreach_set(buf)
    out_path = scratch_dir / f"{sheet_name}.jpg"
    sheet_img.filepath_raw = str(out_path)
    sheet_img.file_format = "JPEG"
    sheet_img.save()
    bpy.data.images.remove(sheet_img)

    # Clean up individual tile JPEGs
    for _name, low_p, game_p in tiles:
        low_p.unlink(missing_ok=True)
        game_p.unlink(missing_ok=True)
    tmp_dir.rmdir()
    print(f"OK {out_path.name}: {sheet_w}x{sheet_h}")
    return out_path


def main() -> None:
    args = pc.parse_cli_args()
    props_dir = Path(args["props"]) if "props" in args else pc.OUT_DIR
    scratch_dir = Path(args["out"]) if "out" in args else (pc.SHOWCASE_DIR / "art" / "_sheets")
    scratch_dir.mkdir(parents=True, exist_ok=True)

    only = args.get("group")
    for sheet_name, names in GROUPS.items():
        if only and only != sheet_name:
            continue
        render_contact_sheet(sheet_name, names, props_dir, scratch_dir)


if __name__ == "__main__":
    main()
