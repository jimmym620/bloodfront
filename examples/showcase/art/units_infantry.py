"""Builds the three animated skinned infantry units for Bloodfront's showcase:
  - soldier        (2.6 m tall, rifle held in both hands)
  - rocketeer      (2.6 m tall, shoulder-mounted AT launcher held in both hands)
  - drone_operator (2.6 m tall, FPV goggles, handheld controller in both hands, antenna backpack)

20-bone humanoid skeleton with smooth skinning and 5 clips:
  idle, walk (stride 2.34 m / 0.90 s = 2.60 m/s), run (stride 3.60 m / 0.60 s = 6.00 m/s), fire, die.

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/units_infantry.py -- --textures-dir /tmp/bloodfront-units/scans --out-dir <raw_glb_dir> [--sheets-dir <sheets_dir>] [--only soldier,rocketeer,drone_operator]

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  green_metal_rust/  (green_metal_rust_{diff,rough,nor_gl,ao}_1k.jpg)
  metal_plate/       (metal_plate_{diff,rough,nor_gl,ao,metal}_1k.jpg)
  rubber_tiles/      (rubber_tiles_{diff,rough,nor_gl,ao}_1k.jpg)
  rough_linen/       (rough_linen_{diff,rough,nor_gl,ao}_1k.jpg)
  brown_leather/     (brown_leather_{diff,rough,nor_gl,ao}_1k.jpg)
"""

from __future__ import annotations

import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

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
    set_textures_dir,
    unwrap_shared_atlas,
)

# ---------------------------------------------------------------------------
# Skeleton rest layout (Blender: +X left of facing, -Y forward, +Z up; height = 2.60 m)
# ---------------------------------------------------------------------------

BONE_DEFS: list[tuple[str, str | None, tuple[float, float, float], tuple[float, float, float]]] = [
    ("pelvis", None, (0.0, 0.0, 1.30), (0.0, 0.0, 1.50)),
    ("spine", "pelvis", (0.0, 0.0, 1.50), (0.0, 0.0, 1.76)),
    ("chest", "spine", (0.0, 0.0, 1.76), (0.0, 0.0, 2.08)),
    ("neck", "chest", (0.0, 0.0, 2.08), (0.0, 0.0, 2.22)),
    ("head", "neck", (0.0, 0.0, 2.22), (0.0, 0.0, 2.60)),

    # Arms (bind pose slightly forward & down so smooth weights separate cleanly from torso)
    ("shoulder_l", "chest", (0.12, 0.0, 1.98), (0.34, 0.0, 1.96)),
    ("upper_arm_l", "shoulder_l", (0.34, 0.0, 1.96), (0.42, -0.10, 1.56)),
    ("forearm_l", "upper_arm_l", (0.42, -0.10, 1.56), (0.36, -0.36, 1.44)),
    ("hand_l", "forearm_l", (0.36, -0.36, 1.44), (0.32, -0.48, 1.44)),

    ("shoulder_r", "chest", (-0.12, 0.0, 1.98), (-0.34, 0.0, 1.96)),
    ("upper_arm_r", "shoulder_r", (-0.34, 0.0, 1.96), (-0.42, -0.10, 1.56)),
    ("forearm_r", "upper_arm_r", (-0.42, -0.10, 1.56), (-0.36, -0.36, 1.44)),
    ("hand_r", "forearm_r", (-0.36, -0.36, 1.44), (-0.32, -0.48, 1.44)),

    # Weapon bone parented to chest (both hands IK-locked to weapon grip points)
    ("weapon", "chest", (-0.14, -0.30, 1.72), (-0.14, -0.95, 1.72)),

    # Legs (hip -> knee -> ankle -> toe)
    ("thigh_l", "pelvis", (0.18, 0.0, 1.26), (0.18, -0.02, 0.68)),
    ("shin_l", "thigh_l", (0.18, -0.02, 0.68), (0.18, 0.02, 0.14)),
    ("foot_l", "shin_l", (0.18, 0.02, 0.14), (0.18, -0.24, 0.04)),

    ("thigh_r", "pelvis", (-0.18, 0.0, 1.26), (-0.18, -0.02, 0.68)),
    ("shin_r", "thigh_r", (-0.18, -0.02, 0.68), (-0.18, 0.02, 0.14)),
    ("foot_r", "shin_r", (-0.18, 0.02, 0.14), (-0.18, -0.24, 0.04)),
]


def _build_armature(name: str, variant: str) -> bpy.types.Object:
    arm_data = bpy.data.armatures.new(f"{name}_rig")
    arm_obj = bpy.data.objects.new(f"{name}_rig", arm_data)
    bpy.context.scene.collection.objects.link(arm_obj)

    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    created: dict[str, bpy.types.EditBone] = {}
    for bname, parent, head, tail in BONE_DEFS:
        if bname == "weapon" and variant == "rocketeer":
            # Launcher rests high on right shoulder (-X is right side when facing -Y)
            head = (-0.28, -0.05, 2.12)
            tail = (-0.28, -0.85, 2.12)
        elif bname == "weapon" and variant == "drone_operator":
            # Handheld FPV controller centered in front of chest
            head = (0.0, -0.44, 1.62)
            tail = (0.0, -0.84, 1.62)
        eb = arm_data.edit_bones.new(bname)
        eb.head = Vector(head)
        eb.tail = Vector(tail)
        eb.roll = 0.0
        if parent:
            eb.parent = created[parent]
        created[bname] = eb

    bpy.ops.object.mode_set(mode="OBJECT")
    return arm_obj


# ---------------------------------------------------------------------------
# Mesh builders (body + weapon, smoothly skinned)
# ---------------------------------------------------------------------------

def _add_body_parts(pal: dict, variant: str) -> dict[str, bpy.types.Object]:
    """Build body as anatomically separated regions so smooth skinning never cross-bleeds
    between arms, torso, and legs, then join after weighting.
    """
    is_rocketeer = variant == "rocketeer"
    is_operator = variant == "drone_operator"
    torso = PartBuilder("region_torso", pal)
    arm_l = PartBuilder("region_arm_l", pal)
    arm_r = PartBuilder("region_arm_r", pal)
    leg_l = PartBuilder("region_leg_l", pal)
    leg_r = PartBuilder("region_leg_r", pal)

    # --- BOOTS & LEGS (grounded at z = 0.0) ---
    for sign, leg in ((1.0, leg_l), (-1.0, leg_r)):
        x = sign * 0.18
        # Boot sole + toe box (bottom exactly at z = 0.0)
        leg.add_box((x, -0.08, 0.07), (0.19, 0.36, 0.14), "rubber", bevel=0.025)
        leg.add_box((x, -0.22, 0.06), (0.17, 0.14, 0.11), "rubber", bevel=0.02)
        # Boot cuff & shin
        leg.add_capsule((x, 0.01, 0.12), (x, -0.01, 0.68), 0.095, 0.115, segments=10, mat_key="cloth")
        # Shin guard & knee pad
        leg.add_box((x, -0.10, 0.42), (0.14, 0.08, 0.36), "gear", bevel=0.018)
        leg.add_sphere((x, -0.11, 0.68), 0.095, scale=(0.95, 0.65, 1.05), segments=8, ring_count=6, mat_key="armor_dark")
        # Thigh
        leg.add_capsule((x, -0.01, 0.68), (x, 0.0, 1.28), 0.118, 0.148, segments=10, mat_key="cloth")
        # Thigh holster / utility pouch
        leg.add_box((x + sign * 0.13, 0.0, 1.02), (0.07, 0.16, 0.22), "gear", bevel=0.015)

    # --- PELVIS & TACTICAL BELT ---
    torso.add_prism((0.0, 0.0, 1.18), (0.48, 0.30), (0.50, 0.32), 0.30, mat_key="cloth", bevel=0.04)
    torso.add_box((0.0, 0.0, 1.38), (0.54, 0.36, 0.12), "gear", bevel=0.02)
    # Front ammo / battery pouches on belt
    for px in (-0.16, 0.0, 0.16):
        torso.add_box((px, -0.20, 1.38), (0.12, 0.09, 0.15), "armor_dark", bevel=0.015)

    # --- TORSO, PLATE CARRIER & BACKPACK ---
    torso.add_prism((0.0, 0.0, 1.46), (0.48, 0.32), (0.64, 0.38), 0.62, mat_key="cloth", bevel=0.04)
    # Armored chest plate carrier
    torso.add_prism((0.0, -0.02, 1.54), (0.46, 0.38), (0.54, 0.42), 0.48, mat_key="armor", bevel=0.035)
    # Team-colored chest & upper back identification plates
    torso.add_box((0.0, -0.22, 1.84), (0.38, 0.06, 0.22), "team", bevel=0.012)
    torso.add_box((0.0, 0.22, 1.86), (0.42, 0.08, 0.24), "team", bevel=0.015)

    # Backpack (variant-specific silhouette + bold team top cap for 150 m top-down read!)
    if is_operator:
        # Larger hard-shell drone-transport / ground-station comms pack with tall twin V-antennas
        torso.add_box((0.0, 0.34, 1.82), (0.52, 0.30, 0.62), "armor_dark", bevel=0.035)
        # Molded ribs & side battery pods on comms pack
        for sx in (-0.28, 0.28):
            torso.add_box((sx, 0.34, 1.78), (0.08, 0.22, 0.40), "gear", bevel=0.015)
        # Bold team-colored top cap on backpack
        torso.add_box((0.0, 0.34, 2.15), (0.48, 0.26, 0.08), "team", bevel=0.015)
        # Tall twin V-splayed comms/telemetry antennas + folded directional patch dish (unmistakable at 40 m!)
        torso.add_cylinder((0.18, 0.36, 2.58), 0.022, 0.012, 0.96, segments=6, mat_key="gunmetal", rot_deg=(0, 14, 0))
        torso.add_cylinder((-0.18, 0.36, 2.52), 0.022, 0.012, 0.84, segments=6, mat_key="gunmetal", rot_deg=(0, -16, 0))
        # Antenna mushroom/cloverleaf omnidirectional tip caps
        torso.add_sphere((0.30, 0.36, 3.04), 0.055, segments=8, ring_count=6, mat_key="team")
        torso.add_sphere((-0.30, 0.36, 2.92), 0.048, segments=8, ring_count=6, mat_key="air_dark")
        # Small telemetry relay box mounted on upper pack rear
        torso.add_box((0.0, 0.50, 1.94), (0.30, 0.08, 0.22), "air_grey", bevel=0.015)
    else:
        torso.add_box((0.0, 0.28, 1.78), (0.44, 0.24, 0.48), "armor_dark", bevel=0.03)
        # Bold team-colored backpack top cap (clear from straight above!)
        torso.add_box((0.0, 0.28, 2.04), (0.40, 0.20, 0.07), "team", bevel=0.015)
        if is_rocketeer:
            torso.add_cylinder((0.20, 0.34, 1.88), 0.095, 0.095, 0.78, segments=10, mat_key="gunmetal", rot_deg=(0, 8, 0))
            torso.add_cylinder((0.20, 0.34, 2.18), 0.10, 0.10, 0.16, segments=10, mat_key="team", rot_deg=(0, 8, 0))
        else:
            torso.add_cylinder((0.16, 0.32, 2.16), 0.018, 0.012, 0.36, segments=6, mat_key="gunmetal")

    # --- NECK, HEAD & COMBAT HELMET (top at z = 2.60) ---
    torso.add_cylinder((0.0, 0.0, 2.14), 0.105, 0.095, 0.18, segments=8, mat_key="cloth")
    torso.add_sphere((0.0, -0.01, 2.36), 0.185, scale=(0.95, 1.02, 1.08), segments=12, ring_count=8, mat_key="skin" if is_operator else "gear")
    torso.add_sphere((0.0, 0.0, 2.43), 0.215, scale=(1.02, 1.10, 0.84), segments=12, ring_count=7, mat_key="armor")
    # Prominent team-colored helmet band & crown stripe (readable from 150 m and straight above!)
    torso.add_cylinder((0.0, 0.0, 2.46), 0.228, 0.222, 0.09, segments=14, mat_key="team", smooth=True)
    torso.add_box((0.0, 0.0, 2.57), (0.28, 0.38, 0.08), "team", bevel=0.02)

    if is_operator:
        # Bulky FPV drone pilot goggles strapped over eyes + twin front stubby patch/omni antennas!
        torso.add_box((0.0, -0.20, 2.35), (0.36, 0.17, 0.15), "air_dark", bevel=0.025)
        torso.add_box((0.0, -0.28, 2.35), (0.30, 0.05, 0.11), "visor", bevel=0.012)
        # Elastic goggle head strap wrapping around helmet sides
        torso.add_box((0.0, 0.02, 2.35), (0.40, 0.38, 0.06), "rubber", bevel=0.01)
        # Twin stubby FPV goggle antennas sticking up from front brow
        for gx in (-0.13, 0.13):
            torso.add_cylinder((gx, -0.24, 2.47), 0.016, 0.014, 0.14, segments=6, mat_key="gunmetal", rot_deg=(18, 0, 0))
    else:
        torso.add_box((0.0, -0.17, 2.36), (0.28, 0.10, 0.12), "visor", bevel=0.02)

    # --- SHOULDERS & ARMS (bold team shoulder pauldrons!) ---
    for sign, arm in ((1.0, arm_l), (-1.0, arm_r)):
        arm.add_box((sign * 0.38, 0.0, 1.97), (0.24, 0.30, 0.27), "team", rot_deg=(0, sign * -14, 0), bevel=0.03)
        arm.add_capsule((sign * 0.34, 0.0, 1.95), (sign * 0.42, -0.10, 1.56), 0.105, 0.090, segments=8, mat_key="cloth")
        arm.add_sphere((sign * 0.42, -0.08, 1.56), 0.082, segments=8, ring_count=6, mat_key="gear")
        arm.add_capsule((sign * 0.42, -0.10, 1.56), (sign * 0.36, -0.36, 1.44), 0.088, 0.074, segments=8, mat_key="cloth")
        arm.add_box((sign * 0.34, -0.42, 1.44), (0.11, 0.15, 0.10), "rubber", bevel=0.02)

    return {
        "torso": torso.build_object(),
        "arm_l": arm_l.build_object(),
        "arm_r": arm_r.build_object(),
        "leg_l": leg_l.build_object(),
        "leg_r": leg_r.build_object(),
    }


def _add_weapon_mesh(pal: dict, variant: str) -> bpy.types.Object:
    w = PartBuilder("infantry_weapon", pal)
    if variant == "soldier":
        # Futuristic assault rifle centered around weapon bone (-0.14, -0.30..-0.95, 1.72)
        wx, wy, wz = -0.14, -0.52, 1.72
        # Main receiver & handguard
        w.add_box((wx, wy, wz), (0.10, 0.88, 0.16), "gunmetal", bevel=0.015)
        w.add_box((wx, wy - 0.18, wz - 0.01), (0.11, 0.34, 0.14), "armor_dark", bevel=0.012)
        # Buttstock
        w.add_box((wx, wy + 0.46, wz - 0.03), (0.09, 0.28, 0.18), "armor_dark", bevel=0.015)
        # Top carry rail + optic scope
        w.add_cylinder((wx, wy - 0.02, wz + 0.13), 0.042, 0.042, 0.26, segments=8, mat_key="armor_dark", rot_deg=(90, 0, 0))
        # Curved magazine & pistol grip
        w.add_box((wx, wy - 0.12, wz - 0.18), (0.07, 0.12, 0.24), "armor_dark", rot_deg=(-12, 0, 0), bevel=0.01)
        w.add_box((wx, wy + 0.16, wz - 0.14), (0.07, 0.09, 0.18), "rubber", rot_deg=(18, 0, 0), bevel=0.01)
        # Barrel & muzzle brake
        w.add_cylinder((wx, wy - 0.62, wz + 0.02), 0.032, 0.028, 0.44, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))
        w.add_box((wx, wy - 0.84, wz + 0.02), (0.06, 0.10, 0.06), "gunmetal", bevel=0.008)
    elif variant == "rocketeer":
        # Heavy shoulder-mounted anti-tank rocket launcher centered around (-0.28, -0.05, 2.12)
        wx, wy, wz = -0.28, -0.15, 2.12
        # Main launch tube (long & unmistakable silhouette: 1.85 m long)
        w.add_cylinder((wx, wy, wz), 0.125, 0.125, 1.75, segments=12, mat_key="armor", rot_deg=(90, 0, 0))
        # Team-colored identification band around mid-tube
        w.add_cylinder((wx, wy - 0.18, wz), 0.134, 0.134, 0.36, segments=12, mat_key="team", rot_deg=(90, 0, 0))
        # Front flared warhead shroud / blast collar
        w.add_cylinder((wx, wy - 0.90, wz), 0.165, 0.140, 0.26, segments=12, mat_key="armor_dark", rot_deg=(90, 0, 0))
        # Rear venturi exhaust cone
        w.add_cylinder((wx, wy + 0.92, wz), 0.130, 0.175, 0.28, segments=12, mat_key="gunmetal", rot_deg=(90, 0, 0))
        # Side optical targeting unit
        w.add_box((wx + 0.16, wy - 0.32, wz + 0.04), (0.14, 0.32, 0.16), "armor_dark", bevel=0.015)
        w.add_box((wx + 0.16, wy - 0.49, wz + 0.04), (0.09, 0.04, 0.10), "glass")
        # Dual bottom handgrips (for right & left hands)
        w.add_box((wx, wy - 0.22, wz - 0.18), (0.08, 0.10, 0.20), "rubber", bevel=0.01)
        w.add_box((wx, wy - 0.56, wz - 0.18), (0.08, 0.10, 0.20), "rubber", bevel=0.01)
    else:
        # Ruggedized handheld FPV drone controller & tablet screen centered at (0.0, -0.44, 1.62)
        wx, wy, wz = 0.0, -0.46, 1.62
        # Main controller body tilted toward operator's face
        w.add_box((wx, wy, wz), (0.48, 0.28, 0.10), "air_dark", rot_deg=(28, 0, 0), bevel=0.018)
        # Left & right ergonomic rubber side grips
        for sx in (-0.25, 0.25):
            w.add_box((sx, wy + 0.02, wz - 0.02), (0.08, 0.24, 0.12), "rubber", rot_deg=(28, 0, 0), bevel=0.015)
        # Top mounted ruggedized telemetry display screen hinged directly onto front edge of controller
        w.add_box((wx, wy - 0.11, wz + 0.10), (0.36, 0.06, 0.20), "armor_dark", rot_deg=(-28, 0, 0), bevel=0.012)
        w.add_box((wx, wy - 0.08, wz + 0.11), (0.30, 0.02, 0.15), "glass", rot_deg=(-28, 0, 0))
        # Twin control thumbsticks
        for sx in (-0.11, 0.11):
            w.add_cylinder((sx, wy + 0.02, wz + 0.06), 0.018, 0.014, 0.06, segments=6, mat_key="gunmetal", rot_deg=(28, 0, 0))
        # Dual front folding controller antennas rooted directly in the top edge of the controller
        for sx in (-0.16, 0.16):
            w.add_cylinder((sx, wy - 0.13, wz + 0.18), 0.015, 0.010, 0.28, segments=6, mat_key="gunmetal", rot_deg=(-12, sx * 35, 0))

    return w.build_object()


def _point_seg_dist(p: Vector, a: Vector, b: Vector) -> float:
    ab = b - a
    l2 = ab.length_squared
    if l2 < 1e-8:
        return (p - a).length
    t = max(0.0, min(1.0, (p - a).dot(ab) / l2))
    return (p - (a + ab * t)).length


REGION_BONES: dict[str, tuple[str, ...]] = {
    "torso": ("pelvis", "spine", "chest", "neck", "head"),
    "arm_l": ("shoulder_l", "upper_arm_l", "forearm_l", "hand_l"),
    "arm_r": ("shoulder_r", "upper_arm_r", "forearm_r", "hand_r"),
    "leg_l": ("pelvis", "thigh_l", "shin_l", "foot_l"),
    "leg_r": ("pelvis", "thigh_r", "shin_r", "foot_r"),
    "weapon": ("weapon",),
}


def _assign_smooth_weights(
    parts: dict[str, bpy.types.Object],
    arm_obj: bpy.types.Object,
) -> bpy.types.Object:
    """Assign clean, smooth distance-blended skin weights strictly within each anatomical region,
    preventing any cross-limb vertex stretching, then join into one skinned mesh.
    """
    bones = arm_obj.data.bones
    bone_segs = {bn.name: (bn.head_local.copy(), bn.tail_local.copy()) for bn in bones}

    for region_name, obj in parts.items():
        for bn in bones:
            obj.vertex_groups.new(name=bn.name)

        allowed = REGION_BONES[region_name]
        if len(allowed) == 1:
            obj.vertex_groups[allowed[0]].add([v.index for v in obj.data.vertices], 1.0, "REPLACE")
            continue

        for v in obj.data.vertices:
            p = v.co
            candidates: list[tuple[str, float]] = []
            for bname in allowed:
                h, t = bone_segs[bname]
                d = _point_seg_dist(p, h, t)
                sigma = 0.13 if bname in ("pelvis", "spine", "chest") else 0.085
                # Keep foot soles crisply bound to foot bone for gait.ts sole tracking
                if bname.startswith("foot_") and p.z < 0.15:
                    w = 10.0 * math.exp(-((d / 0.12) ** 2))
                else:
                    w = math.exp(-((d / sigma) ** 2))
                candidates.append((bname, w))

            candidates.sort(key=lambda item: item[1], reverse=True)
            top = candidates[:4]
            total = sum(w for _, w in top)
            if total < 1e-8:
                top = [(top[0][0], 1.0)]
                total = 1.0
            for bname, w in top:
                nw = w / total
                if nw > 0.01:
                    obj.vertex_groups[bname].add([v.index], nw, "REPLACE")

    # Join all regions into one single skinned mesh
    all_objs = list(parts.values())
    bpy.ops.object.select_all(action="DESELECT")
    for o in all_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = all_objs[0]
    bpy.ops.object.join()
    return all_objs[0]


# ---------------------------------------------------------------------------
# Analytical 2-bone IK solver & procedural locomotion/combat clips
# ---------------------------------------------------------------------------

def _solve_2bone_ik(
    root: Vector,
    target: Vector,
    l1: float,
    l2: float,
    pole_dir: Vector,
) -> tuple[Vector, Vector]:
    """Return (mid_joint_world, end_world) for a 2-bone chain bending towards pole_dir."""
    to_t = target - root
    d = to_t.length
    max_d = (l1 + l2) * 0.995
    min_d = abs(l1 - l2) + 0.02
    if d < 1e-6:
        d = min_d
        axis = Vector((0.0, 0.0, -1.0))
    else:
        axis = to_t / d
        d = max(min_d, min(max_d, d))

    # Law of cosines for angle at root
    cos_a = max(-1.0, min(1.0, (l1 * l1 + d * d - l2 * l2) / (2.0 * l1 * d)))
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))

    # Project pole_dir perpendicular to axis
    bend = pole_dir - axis * pole_dir.dot(axis)
    if bend.length < 1e-5:
        bend = Vector((0.0, -1.0, 0.0))
    else:
        bend.normalize()

    mid = root + axis * (l1 * cos_a) + bend * (l1 * sin_a)
    end = root + axis * d
    return mid, end


def _set_bone_world_dir(
    pb: bpy.types.PoseBone,
    parent_world_mat: Matrix,
    world_dir: Vector,
    hint_up: Vector | None = None,
) -> Matrix:
    """Orient pose bone so its local +Y (tail direction) points along world_dir.
    Returns the resulting bone world matrix (head at parent_world_mat * rest_rel).
    """
    bone = pb.bone
    rest_local = bone.matrix_local
    if bone.parent:
        parent_rest_inv = bone.parent.matrix_local.inverted()
        rest_rel = parent_rest_inv @ rest_local
    else:
        rest_rel = rest_local.copy()

    # Current world matrix of the bone BEFORE its own pose rotation
    base_world = parent_world_mat @ rest_rel
    base_rot = base_world.to_3x3().normalized()
    cur_y = (base_rot @ Vector((0.0, 1.0, 0.0))).normalized()
    want_y = world_dir.normalized()

    q_world = cur_y.rotation_difference(want_y)
    # Convert world delta rotation into bone's local space
    # world_rot = base_rot * local_rot => local_rot = base_rot^-1 * q_world * base_rot
    q_local = (base_rot.inverted() @ q_world.to_matrix() @ base_rot).to_quaternion()
    pb.rotation_mode = "QUATERNION"
    pb.rotation_quaternion = q_local

    return base_world @ q_local.to_matrix().to_4x4()


def _foot_cycle(phase: float, stride: float, lift: float, stance_frac: float) -> tuple[float, float, float]:
    """Return (y_offset, z_lift, foot_pitch_rad) for a foot at cycle phase in [0, 1).
    Blender -Y is forward, +Y is backward.
    During stance [0, stance_frac), foot moves linearly from -stride/2 (front) to +stride/2 (back) at z=0!
    """
    p = phase % 1.0
    if p < stance_frac:
        u = p / stance_frac  # 0 at heel-strike, 1 at toe-off
        y = (-0.5 + u) * stride
        z = 0.0
        # Slight heel-strike / toe-off roll
        pitch = 0.14 * (1.0 - min(1.0, u * 4.0)) - 0.18 * max(0.0, (u - 0.78) / 0.22)
        return y, z, pitch
    else:
        u = (p - stance_frac) / (1.0 - stance_frac)  # 0 at toe-off, 1 at heel-strike
        # Smooth cubic swing forward from +stride/2 back to -stride/2
        s = u * u * (3.0 - 2.0 * u)
        y = (0.5 - s) * stride
        z = lift * math.sin(math.pi * u)
        pitch = -0.20 * math.sin(math.pi * u)
        return y, z, pitch


def _pose_frame(
    arm_obj: bpy.types.Object,
    variant: str,
    pelvis_offset: Vector,
    pelvis_euler: tuple[float, float, float],
    spine_euler: tuple[float, float, float],
    chest_euler: tuple[float, float, float],
    head_euler: tuple[float, float, float],
    weapon_offset: Vector,
    weapon_euler: tuple[float, float, float],
    foot_l_world: Vector,
    foot_r_world: Vector,
    foot_l_pitch: float,
    foot_r_pitch: float,
    frame: int,
) -> None:
    """Apply full-body pose with exact 2-bone IK for both legs and both arms, then keyframe."""
    pbs = arm_obj.pose.bones
    bones = arm_obj.data.bones

    def set_fk(name: str, loc: Vector | None, euler_xyz: tuple[float, float, float], parent_mat: Matrix) -> Matrix:
        pb = pbs[name]
        bone = bones[name]
        rest_rel = (bone.parent.matrix_local.inverted() @ bone.matrix_local) if bone.parent else bone.matrix_local.copy()
        pb.rotation_mode = "QUATERNION"
        q = Euler(euler_xyz, "XYZ").to_quaternion()
        pb.rotation_quaternion = q
        if loc is not None:
            # Convert world-space translation delta into bone's local rest frame
            rot_inv = (parent_mat @ rest_rel).to_3x3().inverted()
            pb.location = rot_inv @ loc
        else:
            pb.location = Vector((0.0, 0.0, 0.0))
        local_m = Matrix.Translation(pb.location) @ q.to_matrix().to_4x4()
        return parent_mat @ rest_rel @ local_m

    ident = Matrix.Identity(4)
    m_pelvis = set_fk("pelvis", pelvis_offset, pelvis_euler, ident)
    m_spine = set_fk("spine", None, spine_euler, m_pelvis)
    m_chest = set_fk("chest", None, chest_euler, m_spine)
    m_neck = set_fk("neck", None, (head_euler[0] * 0.4, head_euler[1] * 0.4, head_euler[2] * 0.4), m_chest)
    set_fk("head", None, (head_euler[0] * 0.6, head_euler[1] * 0.6, head_euler[2] * 0.6), m_neck)
    m_weapon = set_fk("weapon", weapon_offset, weapon_euler, m_chest)

    # --- BOTH ARMS IK-LOCKED TO WEAPON / CONTROLLER GRIPS ---
    if variant == "soldier":
        # Rifle grips in weapon-bone local space (bone head at (-0.14, -0.30, 1.72), +Y points along -Y world)
        grip_r_world = m_weapon @ Vector((0.0, 0.06, -0.10))
        grip_l_world = m_weapon @ Vector((0.04, 0.36, -0.06))
    elif variant == "rocketeer":
        # Rocket launcher twin grips under tube (bone head at (-0.28, -0.05, 2.12), +Y points along -Y world)
        grip_r_world = m_weapon @ Vector((0.0, 0.32, -0.18))
        grip_l_world = m_weapon @ Vector((0.04, 0.66, -0.18))
    else:
        # FPV controller left & right side grips (bone head at (0.0, -0.44, 1.62), +Y along -Y world)
        grip_l_world = m_weapon @ Vector((0.24, 0.02, -0.02))
        grip_r_world = m_weapon @ Vector((-0.24, 0.02, -0.02))

    for side, grip_w, pole_x in (("l", grip_l_world, 1.0), ("r", grip_r_world, -1.0)):
        m_sh = set_fk(f"shoulder_{side}", None, (0.0, 0.0, 0.0), m_chest)
        b_ua = bones[f"upper_arm_{side}"]
        b_fa = bones[f"forearm_{side}"]
        l1 = b_ua.length
        l2 = b_fa.length
        sh_world = (m_sh @ (b_ua.parent.matrix_local.inverted() @ b_ua.matrix_local)).translation
        # Elbow pole points outward and slightly back/down
        pole_dir = m_chest.to_3x3() @ Vector((pole_x * 0.75, 0.55, -0.50))
        elbow_w, hand_w = _solve_2bone_ik(sh_world, grip_w, l1, l2, pole_dir)
        m_ua = _set_bone_world_dir(pbs[f"upper_arm_{side}"], m_sh, elbow_w - sh_world)
        m_fa = _set_bone_world_dir(pbs[f"forearm_{side}"], m_ua, hand_w - elbow_w)
        set_fk(f"hand_{side}", None, (0.0, 0.0, 0.0), m_fa)

    # --- BOTH LEGS IK-LOCKED TO FOOT TARGETS ---
    for side, foot_w, pitch in (("l", foot_l_world, foot_l_pitch), ("r", foot_r_world, foot_r_pitch)):
        b_th = bones[f"thigh_{side}"]
        b_sh = bones[f"shin_{side}"]
        l1 = b_th.length
        l2 = b_sh.length
        hip_w = (m_pelvis @ (b_th.parent.matrix_local.inverted() @ b_th.matrix_local)).translation
        # Knee bends forward (-Y in Blender)
        pole_dir = m_pelvis.to_3x3() @ Vector((0.0, -1.0, 0.15))
        knee_w, ankle_w = _solve_2bone_ik(hip_w, foot_w, l1, l2, pole_dir)
        m_th = _set_bone_world_dir(pbs[f"thigh_{side}"], m_pelvis, knee_w - hip_w)
        m_sh = _set_bone_world_dir(pbs[f"shin_{side}"], m_th, ankle_w - knee_w)
        # Keep foot horizontal on ground + subtle heel/toe pitch
        foot_fwd = Vector((0.0, -math.cos(pitch), math.sin(pitch)))
        _set_bone_world_dir(pbs[f"foot_{side}"], m_sh, foot_fwd)

    # Keyframe all pose bones
    for pb in pbs:
        pb.keyframe_insert(data_path="rotation_quaternion", frame=frame)
        if pb.name in ("pelvis", "weapon"):
            pb.keyframe_insert(data_path="location", frame=frame)


def _create_clips(arm_obj: bpy.types.Object, variant: str) -> None:
    """Author all 5 canonical clips (`idle`, `walk`, `run`, `fire`, `die`) onto NLA tracks."""
    scene = bpy.context.scene
    scene.render.fps = 30
    arm_obj.animation_data_create()

    ankle_z = 0.14
    stance_x = 0.19

    def start_action(name: str) -> bpy.types.Action:
        act = bpy.data.actions.new(name=name)
        arm_obj.animation_data.action = act
        return act

    def finish_action(name: str, act: bpy.types.Action) -> None:
        track = arm_obj.animation_data.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, start=1, action=act)
        strip.name = name
        arm_obj.animation_data.action = None

    # 1. IDLE (2.0 s = 60 frames, subtle combat breathing & alert readiness)
    act = start_action("idle")
    for i in range(9):
        t = i / 8.0
        frame = 1 + int(round(t * 60))
        breath = math.sin(2.0 * math.pi * t)
        head_pitch = 0.16 if variant == "drone_operator" else -0.05
        _pose_frame(
            arm_obj, variant,
            pelvis_offset=Vector((0.0, 0.0, -0.04 + 0.012 * breath)),
            pelvis_euler=(0.0, 0.0, 0.0 if variant == "drone_operator" else -0.10),
            spine_euler=(0.04 + 0.015 * breath, 0.0, 0.0 if variant == "drone_operator" else 0.05),
            chest_euler=(0.03 + 0.015 * breath, 0.0, 0.0 if variant == "drone_operator" else 0.05),
            head_euler=(head_pitch, 0.0, 0.02 * math.sin(2.0 * math.pi * t)),
            weapon_offset=Vector((0.0, 0.0, 0.008 * breath)),
            weapon_euler=(0.0, 0.0, 0.0),
            foot_l_world=Vector((stance_x, -0.10, ankle_z)),
            foot_r_world=Vector((-stance_x, 0.12, ankle_z)),
            foot_l_pitch=0.0,
            foot_r_pitch=0.0,
            frame=frame,
        )
    finish_action("idle", act)

    # 2. WALK (0.90 s = 27 frames, stride = 2.34 m -> 2.60 m/s ground speed)
    walk_stride = 2.34
    act = start_action("walk")
    walk_frames = 27
    steps = 16
    for i in range(steps + 1):
        p = i / steps
        frame = 1 + int(round(p * walk_frames))
        yl, zl, pl = _foot_cycle(p, walk_stride, lift=0.22, stance_frac=0.56)
        yr, zr, pr = _foot_cycle(p + 0.5, walk_stride, lift=0.22, stance_frac=0.56)
        # Double-frequency vertical bob (lowest at contact, highest at passing)
        bob = -0.075 + 0.045 * math.sin(4.0 * math.pi * p - 0.5)
        sway = 0.045 * math.sin(2.0 * math.pi * p)
        hip_yaw = 0.11 * math.cos(2.0 * math.pi * p)
        _pose_frame(
            arm_obj, variant,
            pelvis_offset=Vector((sway, 0.0, bob)),
            pelvis_euler=(0.05, -0.03 * math.sin(2.0 * math.pi * p), hip_yaw),
            spine_euler=(0.06, 0.0, -hip_yaw * 0.6),
            chest_euler=(0.04, 0.0, -hip_yaw * 0.6),
            head_euler=(-0.08, 0.0, 0.0),
            weapon_offset=Vector((0.0, 0.0, 0.012 * math.sin(4.0 * math.pi * p))),
            weapon_euler=(0.0, 0.0, 0.0),
            foot_l_world=Vector((stance_x, yl, ankle_z + zl)),
            foot_r_world=Vector((-stance_x, yr, ankle_z + zr)),
            foot_l_pitch=pl,
            foot_r_pitch=pr,
            frame=frame,
        )
    finish_action("walk", act)

    # 3. RUN (0.60 s = 18 frames, stride = 3.60 m -> 6.00 m/s ground speed)
    run_stride = 3.60
    act = start_action("run")
    run_frames = 18
    for i in range(steps + 1):
        p = i / steps
        frame = 1 + int(round(p * run_frames))
        yl, zl, pl = _foot_cycle(p, run_stride, lift=0.38, stance_frac=0.44)
        yr, zr, pr = _foot_cycle(p + 0.5, run_stride, lift=0.38, stance_frac=0.44)
        bob = -0.14 + 0.075 * math.sin(4.0 * math.pi * p - 0.6)
        sway = 0.055 * math.sin(2.0 * math.pi * p)
        hip_yaw = 0.16 * math.cos(2.0 * math.pi * p)
        _pose_frame(
            arm_obj, variant,
            pelvis_offset=Vector((sway, 0.0, bob)),
            pelvis_euler=(0.14, -0.05 * math.sin(2.0 * math.pi * p), hip_yaw),
            spine_euler=(0.14, 0.0, -hip_yaw * 0.65),
            chest_euler=(0.10, 0.0, -hip_yaw * 0.55),
            head_euler=(-0.22, 0.0, 0.0),
            weapon_offset=Vector((0.0, 0.0, 0.02 * math.sin(4.0 * math.pi * p))),
            weapon_euler=(-0.12 if variant == "soldier" else -0.06, 0.0, 0.0),
            foot_l_world=Vector((stance_x, yl, ankle_z + zl)),
            foot_r_world=Vector((-stance_x, yr, ankle_z + zr)),
            foot_l_pitch=pl,
            foot_r_pitch=pr,
            frame=frame,
        )
    finish_action("run", act)

    # 4. FIRE (0.50 s = 15 frames, braced firing stance / drone-launch control input)
    act = start_action("fire")
    fire_keys = [
        (1, 0.0),
        (3, 1.0),    # Sharp recoil kick back (or controller tilt for drone operator)
        (7, 0.35),   # Recovery
        (11, 0.08),
        (16, 0.0),
    ]
    recoil_scale = 1.45 if variant == "rocketeer" else (0.25 if variant == "drone_operator" else 1.0)
    for frame, k in fire_keys:
        _pose_frame(
            arm_obj, variant,
            pelvis_offset=Vector((0.0, 0.04 * k * recoil_scale, -0.10 - 0.02 * k)),
            pelvis_euler=(0.06 - 0.04 * k, 0.0, 0.0 if variant == "drone_operator" else -0.16),
            spine_euler=(0.06 - 0.08 * k * recoil_scale, 0.0, 0.0 if variant == "drone_operator" else 0.08),
            chest_euler=(0.02 - 0.09 * k * recoil_scale, 0.0, 0.0 if variant == "drone_operator" else 0.08),
            head_euler=((0.20 if variant == "drone_operator" else -0.05) + 0.06 * k, 0.0, 0.0),
            weapon_offset=Vector((0.0, 0.14 * k * recoil_scale, 0.04 * k * recoil_scale)),
            weapon_euler=(0.14 * k * recoil_scale, 0.0, 0.0),
            foot_l_world=Vector((stance_x + 0.04, -0.22, ankle_z)),
            foot_r_world=Vector((-stance_x - 0.04, 0.24, ankle_z)),
            foot_l_pitch=0.0,
            foot_r_pitch=0.0,
            frame=frame,
        )
    finish_action("fire", act)

    # 5. DIE (0.90 s = 27 frames, dramatic backward/side collapse onto ground)
    act = start_action("die")
    die_keys = [
        (1,  Vector((0.0, 0.0, -0.04)),  (0.0, 0.0, 0.0),    (0.0, 0.0, 0.0),   (-0.10, 0.12), ankle_z),
        (6,  Vector((0.0, 0.18, -0.22)), (-0.35, 0.10, 0.12), (-0.18, 0.0, 0.0), (-0.06, 0.16), ankle_z),
        (13, Vector((0.08, 0.55, -0.68)), (-0.95, 0.22, 0.25), (-0.20, 0.0, 0.0), (0.04, 0.18), ankle_z + 0.06),
        (21, Vector((0.12, 0.95, -1.06)), (-1.42, 0.26, 0.30), (-0.10, 0.0, 0.0), (0.12, 0.20), ankle_z + 0.04),
        (28, Vector((0.14, 1.05, -1.12)), (-1.52, 0.28, 0.32), (-0.05, 0.0, 0.0), (0.14, 0.22), ankle_z + 0.02),
    ]
    for frame, poff, peul, seul, (fl_y, fr_y), fz in die_keys:
        _pose_frame(
            arm_obj, variant,
            pelvis_offset=poff,
            pelvis_euler=peul,
            spine_euler=seul,
            chest_euler=(seul[0] * 0.5, 0.0, 0.0),
            head_euler=(-0.15, 0.0, 0.1),
            weapon_offset=Vector((0.0, 0.0, 0.0)),
            weapon_euler=(0.0, 0.0, 0.0),
            foot_l_world=Vector((stance_x, fl_y, fz)),
            foot_r_world=Vector((-stance_x, fr_y, fz)),
            foot_l_pitch=0.0,
            foot_r_pitch=0.0,
            frame=frame,
        )
    finish_action("die", act)


def build_infantry(name: str) -> tuple[bpy.types.Object, bpy.types.Object, dict]:
    pal = get_palette()
    parts = _add_body_parts(pal, variant=name)
    parts["weapon"] = _add_weapon_mesh(pal, variant=name)
    part_objs = list(parts.values())

    # Unwrap & bake all regions into ONE 512x512 atlas material
    unwrap_shared_atlas(part_objs, island_margin=0.02)
    final_mat = bake_to_single_material(
        part_objs, model_name=name, tex_size=512, ao_samples=20, ao_strength=0.42,
    )

    arm_obj = _build_armature(name, variant=name)
    mesh_obj = _assign_smooth_weights(parts, arm_obj)
    mesh_obj.name = name

    # Bind mesh to armature
    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = arm_obj

    _create_clips(arm_obj, variant=name)
    return arm_obj, mesh_obj, {"final_mat": final_mat}


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Bloodfront showcase infantry units")
    parser.add_argument("--out-dir", required=True, help="Directory for raw exported GLBs")
    parser.add_argument("--textures-dir", default="", help="Directory of downloaded Poly Haven CC0 PBR scans")
    parser.add_argument("--sheets-dir", default="", help="Optional directory for JPEG contact sheets")
    parser.add_argument("--only", default="soldier,rocketeer,drone_operator", help="Comma-separated list of models")
    args = parser.parse_args(argv)
    set_textures_dir(args.textures_dir or None)

    names = [n.strip() for n in args.only.split(",") if n.strip()]
    for name in names:
        if name not in ("soldier", "rocketeer", "drone_operator"):
            print(f"ERROR: unknown infantry '{name}'", file=sys.stderr)
            sys.exit(1)

        clear_scene()
        arm_obj, mesh_obj, info = build_infantry(name)

        glb_path = os.path.join(args.out_dir, f"{name}.glb")
        export_unit_glb(glb_path, [arm_obj, mesh_obj], export_animations=True)
        tris = count_triangles([mesh_obj])
        kb = os.path.getsize(glb_path) / 1024.0

        # Pose into idle frame 1 for contact sheet preview (so arms grip the weapon naturally!)
        if args.sheets_dir:
            idle_act = bpy.data.actions.get("idle")
            if idle_act:
                arm_obj.animation_data.action = idle_act
                bpy.context.scene.frame_set(1)
            sheet_path = os.path.join(args.sheets_dir, f"{name}_sheet.jpg")
            render_contact_sheet([mesh_obj], info["final_mat"], sheet_path)

        print(f"{name}: {tris} tris, {kb:.1f} KB -> {glb_path}")


if __name__ == "__main__":
    main()
