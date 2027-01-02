"""Builds the animated attack gunship for Bloodfront's showcase:
  - gunship (11.0 m long helicopter-like flyer, 2-bone skeleton with spinning `rotor` bone,
             looping `idle` and `walk` clips)

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/units_gunship.py -- --out-dir <raw_glb_dir> [--sheets-dir <sheets_dir>]
"""

from __future__ import annotations

import argparse
import math
import os
import sys

import bpy
from mathutils import Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from units_common import (
    PartBuilder,
    bake_to_single_material,
    clear_scene,
    count_triangles,
    export_unit_glb,
    get_palette,
    render_contact_sheet,
    unwrap_shared_atlas,
)


def _create_spin_action(arm_obj: bpy.types.Object, name: str, frames: int = 12) -> bpy.types.Action:
    """Create a seamless turn of the `rotor` bone about its own length, which points up."""
    action = bpy.data.actions.new(name=name)
    arm_obj.animation_data_create()
    arm_obj.animation_data.action = action
    pb = arm_obj.pose.bones["rotor"]
    pb.rotation_mode = "QUATERNION"

    # Keyframe every quarter turn for exact quaternion slerp direction (0, 90, 180, 270, 360)
    steps = 4
    for i in range(steps + 1):
        frame = 1 + int(round(i * frames / steps))
        angle = (2.0 * math.pi * i) / steps
        pb.rotation_quaternion = Euler((0.0, angle, 0.0), "XYZ").to_quaternion()
        pb.keyframe_insert(data_path="rotation_quaternion", frame=frame)

    # Set linear interpolation on all fcurves
    if hasattr(action, "layers") and action.layers:
        for layer in action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in bag.fcurves:
                        for kp in fc.keyframe_points:
                            kp.interpolation = "LINEAR"
    elif hasattr(action, "fcurves"):
        for fc in action.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR"

    return action


def build_gunship() -> tuple[bpy.types.Object, bpy.types.Object, dict]:
    """Attack Gunship: 11.0 m long, twin-engine tandem cockpit, stub wings with rocket pods,
    landing skids at z=0, spinning main rotor + subtle motion-blur disc.
    """
    pal = get_palette()
    body = PartBuilder("gunship_body", pal)
    rotor = PartBuilder("gunship_rotor", pal)

    # --- LANDING SKIDS (grounded at z = 0.0) ---
    for sx in (-0.98, 0.98):
        # Main skid tube
        body.add_cylinder((sx, -0.55, 0.07), 0.07, 0.07, 4.10, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))
        # Upturned front toe
        body.add_cylinder((sx, -2.74, 0.22), 0.065, 0.055, 0.48, segments=8, mat_key="gunmetal", rot_deg=(58, 0, 0))
        # Front & rear angled support struts up to belly
        for sy in (-1.75, 0.72):
            body.add_capsule((sx, sy, 0.08), (sx * 0.56, sy, 0.92), 0.055, 0.055, segments=8, mat_key="gunmetal")

    # --- MAIN FUSELAGE (angular near-future stealth/armored attack heli) ---
    # Lower armored belly hull
    body.add_prism((0.0, -0.90, 0.78), (1.36, 5.40), (1.76, 6.20), 0.68, top_offset_xy=(0.0, -0.15), mat_key="armor", bevel=0.04)
    # Upper fuselage spine & engine deck
    body.add_prism((0.0, -0.45, 1.44), (1.72, 5.50), (1.28, 4.60), 0.92, top_offset_xy=(0.0, 0.25), mat_key="armor", bevel=0.04)
    # Pointed faceted nose cone (reaches y = -5.40)
    body.add_prism((0.0, -4.45, 0.92), (1.24, 1.65), (0.58, 0.78), 0.68, top_offset_xy=(0.0, -0.25), mat_key="armor_dark", bevel=0.03)
    # Chin sensor turret (TADS/FLIR ball) at nose tip
    body.add_box((0.0, -5.22, 1.16), (0.46, 0.48, 0.44), "armor_dark", bevel=0.03)
    body.add_sphere((0.0, -5.44, 1.16), 0.14, scale=(1.0, 0.7, 1.0), segments=10, ring_count=6, mat_key="glass")
    # 30mm chin autocannon under nose
    body.add_box((0.0, -3.72, 0.68), (0.34, 0.76, 0.26), "gunmetal", bevel=0.02)
    body.add_cylinder((0.0, -4.68, 0.66), 0.055, 0.045, 1.28, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))

    # Stepped tandem cockpit canopy (tinted glass + armored frame)
    body.add_prism((0.0, -3.15, 1.56), (1.24, 2.30), (0.88, 1.65), 0.66, top_offset_xy=(0.0, 0.22), mat_key="glass", bevel=0.02)
    body.add_prism((0.0, -1.78, 1.72), (1.18, 1.55), (0.84, 1.15), 0.66, top_offset_xy=(0.0, 0.10), mat_key="glass", bevel=0.02)
    # Canopy armored center bow & side sills
    body.add_box((0.0, -2.50, 2.02), (1.16, 0.14, 0.56), "armor_dark", rot_deg=(12, 0, 0), bevel=0.015)
    for sx in (-0.84, 0.84):
        body.add_box((sx, -2.20, 1.46), (0.28, 2.45, 0.42), "armor_dark", bevel=0.025)
        # Side fuselage team stripe
        body.add_box((sx * 1.15, -1.95, 1.50), (0.06, 1.60, 0.26), "team", bevel=0.01)

    # Twin side turbine engine nacelles
    for sx in (-0.98, 0.98):
        body.add_prism((sx, 0.35, 1.62), (0.64, 2.75), (0.56, 2.45), 0.72, mat_key="armor_dark", bevel=0.03)
        # Intake scoop front
        body.add_box((sx, -1.04, 1.98), (0.50, 0.26, 0.46), "gunmetal", bevel=0.02)
        # Exhaust shroud rear
        body.add_cylinder((sx, 1.82, 1.96), 0.22, 0.18, 0.42, segments=10, mat_key="gunmetal", rot_deg=(90, 0, 0))
    # Team-colored upper spine panel ahead of tail
    body.add_box((0.0, 0.95, 2.38), (0.98, 1.45, 0.08), "team", bevel=0.015)

    # --- STUB WINGS & WEAPON PODS (span ~5.2 m) ---
    for sx in (-1.0, 1.0):
        # Swept anhedral stub wing
        body.add_box(
            (sx * 1.72, -0.58, 1.44), (1.76, 1.18, 0.18), "armor",
            rot_deg=(0, sx * 7, sx * -10), bevel=0.025,
        )
        # Team-colored wing top band (high visibility from 50 deg game camera!)
        body.add_box(
            (sx * 1.76, -0.58, 1.54), (1.35, 0.76, 0.05), "team",
            rot_deg=(0, sx * 7, sx * -10), bevel=0.01,
        )
        # Wingtip missile rail
        body.add_box((sx * 2.58, -0.64, 1.36), (0.14, 1.32, 0.16), "armor_dark", bevel=0.015)
        # Inner pylon + 19-tube rocket pod
        body.add_box((sx * 1.58, -0.65, 1.18), (0.12, 0.68, 0.34), "armor_dark")
        body.add_cylinder((sx * 1.58, -0.72, 0.96), 0.22, 0.22, 1.48, segments=12, mat_key="gunmetal", rot_deg=(90, 0, 0))
        # Outer pylon + twin ATGM missiles
        body.add_box((sx * 2.24, -0.65, 1.12), (0.12, 0.62, 0.32), "armor_dark")
        for dx in (-0.12, 0.12):
            body.add_cylinder((sx * 2.24 + dx, -0.76, 0.90), 0.07, 0.07, 1.46, segments=8, mat_key="armor_dark", rot_deg=(90, 0, 0))
            body.add_cylinder((sx * 2.24 + dx, -1.56, 0.90), 0.015, 0.07, 0.18, segments=8, mat_key="team", rot_deg=(90, 0, 0))

    # --- TAIL BOOM, FENESTRON SHROUD & STABILIZERS (reaches y = +5.50 -> 11.0 m total) ---
    # Tapered angular tail boom
    body.add_prism((0.0, 3.30, 1.48), (0.96, 3.30), (0.48, 3.15), 0.56, top_offset_xy=(0.0, 0.12), mat_key="armor", bevel=0.03)
    # Bold team-colored tail boom wrap band
    body.add_box((0.0, 3.35, 1.78), (0.80, 1.35, 0.52), "team", bevel=0.02)
    # Swept vertical tail fin (y = +4.45..+5.48, z = 1.45..3.25)
    body.add_prism((0.0, 4.92, 1.42), (0.34, 1.15), (0.20, 0.68), 1.82, top_offset_xy=(0.0, 0.28), mat_key="armor_dark", bevel=0.025)
    # Team stripe on tail fin tip
    body.add_box((0.0, 5.14, 2.95), (0.24, 0.72, 0.34), "team", bevel=0.01)
    # Shrouded fenestron tail rotor hub detail
    body.add_cylinder((0.0, 4.94, 2.15), 0.42, 0.42, 0.38, segments=12, mat_key="gunmetal", rot_deg=(0, 90, 0))
    # Horizontal tailplane stabilizers
    body.add_box((0.0, 4.78, 1.66), (2.35, 0.56, 0.10), "armor", bevel=0.02)

    # Rotor mast base on fuselage
    body.add_cylinder((0.0, -0.35, 2.55), 0.38, 0.24, 0.52, segments=12, mat_key="gunmetal", smooth=True)

    # --- MAIN ROTOR (separate mesh bound to `rotor` bone at (0, -0.35, 3.05)) ---
    hub_y = -0.35
    hub_z = 3.02
    # Rotor shaft + armored dome hub
    rotor.add_cylinder((0.0, hub_y, hub_z - 0.10), 0.16, 0.16, 0.42, segments=12, mat_key="gunmetal")
    rotor.add_cylinder((0.0, hub_y, hub_z + 0.14), 0.46, 0.30, 0.22, segments=12, mat_key="armor_dark")
    rotor.add_sphere((0.0, hub_y, hub_z + 0.24), 0.26, scale=(1.0, 1.0, 0.55), segments=12, ring_count=6, mat_key="gunmetal")

    # 4 main rotor blades (radius 4.4 m -> 8.8 m rotor diameter) + trailing blur streaks
    blade_len = 4.25
    for i in range(4):
        ang_deg = i * 90.0 + 22.0
        ang_rad = math.radians(ang_deg)
        cx = math.cos(ang_rad) * (blade_len * 0.5 + 0.28)
        cy = hub_y + math.sin(ang_rad) * (blade_len * 0.5 + 0.28)
        rotor.add_box((cx, cy, hub_z + 0.08), (blade_len, 0.34, 0.05), "armor_dark", rot_deg=(4, 0, ang_deg), bevel=0.01)
        # Subtle light tip stripe on each blade
        tx = math.cos(ang_rad) * (blade_len + 0.14)
        ty = hub_y + math.sin(ang_rad) * (blade_len + 0.14)
        rotor.add_box((tx, ty, hub_z + 0.085), (0.36, 0.345, 0.052), "team", rot_deg=(4, 0, ang_deg))
        # Trailing motion-blur wedge behind each blade (reads as spinning disc without a hoop)
        blur_deg = ang_deg - 16.0
        blur_rad = math.radians(blur_deg)
        bx = math.cos(blur_rad) * (blade_len * 0.52 + 0.45)
        by = hub_y + math.sin(blur_rad) * (blade_len * 0.52 + 0.45)
        rotor.add_box((bx, by, hub_z + 0.065), (blade_len * 0.86, 0.48, 0.018), "rotor_disc", rot_deg=(0, 0, blur_deg))

    body_obj = body.build_object()
    rotor_obj = rotor.build_object()

    # Unwrap both together into one shared atlas & bake to one material
    unwrap_shared_atlas([body_obj, rotor_obj], island_margin=0.015)
    final_mat = bake_to_single_material(
        [body_obj, rotor_obj], model_name="gunship", tex_size=1024, ao_samples=20, ao_strength=0.45,
    )

    # Join into one skinned mesh with vertex groups `root` and `rotor`
    vg_body = body_obj.vertex_groups.new(name="root")
    vg_body.add([v.index for v in body_obj.data.vertices], 1.0, "REPLACE")
    vg_rotor = rotor_obj.vertex_groups.new(name="rotor")
    vg_rotor.add([v.index for v in rotor_obj.data.vertices], 1.0, "REPLACE")

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    rotor_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.join()
    mesh_obj = body_obj
    mesh_obj.name = "gunship"

    # Build 2-bone armature (`root` -> `rotor`)
    arm_data = bpy.data.armatures.new("gunship_rig")
    arm_obj = bpy.data.objects.new("gunship_rig", arm_data)
    bpy.context.scene.collection.objects.link(arm_obj)

    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    b_root = arm_data.edit_bones.new("root")
    b_root.head = (0.0, 0.0, 0.0)
    b_root.tail = (0.0, 0.0, 1.0)

    b_rotor = arm_data.edit_bones.new("rotor")
    b_rotor.head = (0.0, hub_y, hub_z)
    b_rotor.tail = (0.0, hub_y, hub_z + 0.8)
    b_rotor.parent = b_root

    bpy.ops.object.mode_set(mode="OBJECT")

    # Parent mesh to armature with Armature modifier
    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = arm_obj

    # Create seamless spinning `idle` and `walk` clips and push onto NLA tracks
    scene = bpy.context.scene
    scene.render.fps = 24
    for clip_name, frames in (("idle", 12), ("walk", 8)):
        act = _create_spin_action(arm_obj, clip_name, frames=frames)
        track = arm_obj.animation_data.nla_tracks.new()
        track.name = clip_name
        strip = track.strips.new(clip_name, start=1, action=act)
        strip.name = clip_name
    arm_obj.animation_data.action = None

    return arm_obj, mesh_obj, {"final_mat": final_mat}


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Bloodfront showcase attack gunship")
    parser.add_argument("--out-dir", required=True, help="Directory for raw exported GLB")
    parser.add_argument("--sheets-dir", default="", help="Optional directory for JPEG contact sheet")
    args = parser.parse_args(argv)

    clear_scene()
    arm_obj, mesh_obj, info = build_gunship()

    glb_path = os.path.join(args.out_dir, "gunship.glb")
    export_unit_glb(glb_path, [arm_obj, mesh_obj], export_animations=True)
    tris = count_triangles([mesh_obj])
    kb = os.path.getsize(glb_path) / 1024.0

    if args.sheets_dir:
        sheet_path = os.path.join(args.sheets_dir, "gunship_sheet.jpg")
        render_contact_sheet([mesh_obj], info["final_mat"], sheet_path)

    print(f"gunship: {tris} tris, {kb:.1f} KB -> {glb_path}")


if __name__ == "__main__":
    main()
