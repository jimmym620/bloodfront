"""Builds the three rigid ground vehicles for Bloodfront's showcase:
  - tank     (9.0 m long with barrel, 4.0 m wide)
  - carrier  (7.5 m long, 3.4 m wide, 8 wheels)
  - howitzer (9.0 m long, 3.8 m wide, big raised gun)

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/units_vehicles.py -- --textures-dir /tmp/bloodfront-pbr-scans --out-dir <raw_glb_dir> [--sheets-dir <sheets_dir>] [--only tank,carrier,howitzer]

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  green_metal_rust/  (green_metal_rust_{diff,rough,nor_gl,ao}_1k.jpg)
  metal_plate/       (metal_plate_{diff,rough,nor_gl,ao,metal}_1k.jpg)
  rubber_tiles/      (rubber_tiles_{diff,rough,nor_gl,ao}_1k.jpg)
"""

from __future__ import annotations

import argparse
import math
import os
import sys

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


def build_tank() -> tuple[list, dict]:
    """Main Battle Tank: 9.0 m long with barrel, 4.0 m wide."""
    pal = get_palette()
    hull = PartBuilder("part_hull", pal)
    turret = PartBuilder("part_turret", pal)
    weapon = PartBuilder("part_weapon", pal)

    # Tracks (left & right, outer edge at +-1.96 m -> ~3.96 m total width with skirts)
    for sx in (-1.58, 1.58):
        hull.add_track_unit(sx, y_front=-3.00, y_rear=3.05, z_bottom=0.0, height=1.02, width=0.68, num_wheels=6)
        # Armored side skirts (segmented panels)
        hull.add_box((sx + (0.36 if sx > 0 else -0.36), 0.05, 0.96), (0.10, 5.75, 0.64), "armor", bevel=0.025)
        # Team-colored side identification plate on front-mid skirt
        hull.add_box((sx + (0.415 if sx > 0 else -0.415), -1.15, 0.98), (0.04, 1.75, 0.42), "team", bevel=0.012)
        # Mudguards front & rear
        hull.add_box((sx, -2.96, 1.12), (0.76, 0.50, 0.14), "armor_dark", rot_deg=(18, 0, 0), bevel=0.02)
        hull.add_box((sx, 2.98, 1.08), (0.76, 0.46, 0.14), "armor_dark", rot_deg=(-15, 0, 0), bevel=0.02)

    # Main hull tub & upper deck
    hull.add_prism((0.0, 0.15, 0.42), (2.56, 5.75), (2.64, 5.55), 0.92, mat_key="armor", bevel=0.04)
    # Steeply sloped front glacis plate
    hull.add_prism((0.0, -2.72, 0.52), (2.50, 1.15), (2.42, 0.55), 0.78, top_offset_xy=(0.0, 0.45), mat_key="armor", bevel=0.03)
    # Lower front nose plate
    hull.add_box((0.0, -3.12, 0.52), (2.42, 0.48, 0.40), "armor_dark", rot_deg=(35, 0, 0), bevel=0.02)
    # Driver hatch & periscope hood
    hull.add_box((0.0, -2.05, 1.38), (0.68, 0.62, 0.12), "armor_dark", bevel=0.02)
    hull.add_box((0.0, -2.32, 1.44), (0.42, 0.14, 0.08), "glass")
    # Headlight pods & tow hooks
    for sx in (-1.05, 1.05):
        hull.add_box((sx, -3.02, 1.24), (0.26, 0.24, 0.18), "armor_dark", bevel=0.02)
        hull.add_box((sx, -3.14, 1.24), (0.14, 0.05, 0.10), "glass")
        hull.add_box((sx * 0.72, -3.26, 0.72), (0.14, 0.22, 0.16), "gunmetal", bevel=0.015)

    # Rear engine deck louvres, exhausts & stowage
    hull.add_box((0.0, 2.08, 1.42), (2.20, 1.75, 0.16), "armor_dark", bevel=0.03)
    for gx in (-0.65, 0.0, 0.65):
        hull.add_box((gx, 2.08, 1.51), (0.50, 1.40, 0.05), "gunmetal", bevel=0.01)
    # Rear exhaust grille & external fuel drums
    hull.add_box((0.0, 3.06, 1.04), (2.25, 0.22, 0.56), "gunmetal", bevel=0.02)
    for sx in (-0.75, 0.75):
        hull.add_cylinder((sx, 3.22, 1.22), 0.19, 0.19, 0.72, segments=10, mat_key="armor_dark", rot_deg=(0, 90, 0))
    # Turret ring collar centered at (0, 0)
    hull.add_cylinder((0.0, 0.0, 1.38), 1.22, 1.20, 0.16, segments=18, mat_key="armor_dark", smooth=True)

    # --- TURRET (centered at x=0, y=0 so rotation is dead-center) ---
    # Angular MBT turret main body
    turret.add_prism((0.0, 0.15, 1.44), (2.68, 3.30), (2.28, 2.85), 0.78, top_offset_xy=(0.0, 0.08), mat_key="armor", bevel=0.05)
    # Sloped arrowhead front turret cheeks
    for sx in (-1.0, 1.0):
        turret.add_prism(
            (sx * 0.72, -1.30, 1.46), (1.02, 1.05), (0.86, 0.72), 0.72,
            top_offset_xy=(-sx * 0.06, 0.18), mat_key="armor", rot_deg=(0, 0, sx * -16), bevel=0.04,
        )
        # Smoke grenade discharger bank on each cheek
        turret.add_box((sx * 1.26, -1.10, 1.88), (0.24, 0.42, 0.22), "gunmetal", rot_deg=(24, 0, sx * -18), bevel=0.015)
        # Side bustle stowage bins
        turret.add_box((sx * 1.32, 0.78, 1.82), (0.30, 1.48, 0.50), "armor_dark", bevel=0.025)

    # Rear bustle ammo rack
    turret.add_box((0.0, 2.02, 1.90), (2.24, 0.68, 0.54), "armor_dark", bevel=0.03)
    # Team-colored turret roof stripes & upper cheek panels (strong top-down read)
    turret.add_box((0.0, 0.25, 2.23), (1.88, 2.20, 0.06), "team", bevel=0.015)
    turret.add_box((0.0, 1.92, 2.19), (1.76, 0.52, 0.06), "team", bevel=0.015)
    # Commander cupola, loader hatch, optics pod & remote MG
    turret.add_cylinder((0.58, 0.35, 2.34), 0.42, 0.38, 0.20, segments=12, mat_key="armor_dark", smooth=True)
    turret.add_cylinder((0.58, 0.35, 2.46), 0.34, 0.32, 0.08, segments=12, mat_key="armor", smooth=True)
    # Commander pintle heavy MG on cupola
    turret.add_box((0.58, 0.05, 2.60), (0.12, 0.48, 0.14), "gunmetal", bevel=0.015)
    turret.add_cylinder((0.58, -0.42, 2.61), 0.032, 0.025, 0.62, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))
    turret.add_cylinder((-0.56, 0.42, 2.30), 0.36, 0.34, 0.14, segments=12, mat_key="armor_dark", smooth=True)
    # CITV panoramic optics pod
    turret.add_box((-0.68, -0.58, 2.40), (0.36, 0.42, 0.34), "armor_dark", bevel=0.02)
    turret.add_box((-0.68, -0.78, 2.42), (0.26, 0.08, 0.18), "glass")
    # Gunner primary sight box
    turret.add_box((0.68, -1.05, 2.32), (0.38, 0.46, 0.24), "armor_dark", bevel=0.02)
    turret.add_box((0.68, -1.28, 2.32), (0.26, 0.06, 0.16), "glass")

    # --- WEAPON (120mm cannon barrel reaching y = -5.75 -> 9.0 m total length) ---
    weapon.add_box((0.0, -1.52, 1.86), (0.64, 0.58, 0.46), "armor_dark", bevel=0.03)
    # Main barrel tube (rotated 90 deg around X so cylinder runs along Y)
    weapon.add_cylinder((0.0, -3.62, 1.88), 0.125, 0.105, 4.10, segments=12, mat_key="gunmetal", rot_deg=(90, 0, 0))
    # Thermal sleeve collar near mantlet
    weapon.add_cylinder((0.0, -2.05, 1.88), 0.165, 0.150, 0.85, segments=12, mat_key="armor", rot_deg=(90, 0, 0))
    # Bore evacuator (fume extractor)
    weapon.add_cylinder((0.0, -3.35, 1.88), 0.185, 0.185, 0.72, segments=12, mat_key="armor_dark", rot_deg=(90, 0, 0))
    # Muzzle brake / MRS tip
    weapon.add_cylinder((0.0, -5.66, 1.88), 0.140, 0.130, 0.22, segments=12, mat_key="gunmetal", rot_deg=(90, 0, 0))

    objs = [hull.build_object(), turret.build_object(), weapon.build_object()]
    objs[2]["recoil"] = 0.55
    return objs, {"tex_size": 1024}


def build_carrier() -> tuple[list, dict]:
    """8x8 Armored Personnel Carrier / IFV: 7.5 m long, 3.4 m wide, 8 wheels."""
    pal = get_palette()
    hull = PartBuilder("part_hull", pal)
    turret = PartBuilder("part_turret", pal)
    weapon = PartBuilder("part_weapon", pal)

    # 8 large off-road wheels (4 per side, radius 0.595 so polygon bottom touches z=0.0)
    wheel_ys = (-2.42, -0.82, 0.82, 2.42)
    for sx in (-1.40, 1.40):
        for wy in wheel_ys:
            hull.add_wheel((sx, wy, 0.58), radius=0.595, width=0.52, segments=14)
        # Side fenders & wheel arch skirt running above wheels
        hull.add_box((sx + (0.04 if sx > 0 else -0.04), 0.0, 1.32), (0.64, 6.70, 0.22), "armor_dark", bevel=0.03)
        # Upper sloped armor side plates with team-color panel
        hull.add_box((sx + (0.12 if sx > 0 else -0.12), 0.15, 1.66), (0.14, 5.85, 0.52), "armor", rot_deg=(0, sx * -10, 0), bevel=0.025)
        hull.add_box((sx + (0.17 if sx > 0 else -0.17), 0.35, 1.68), (0.05, 2.45, 0.34), "team", rot_deg=(0, sx * -10, 0), bevel=0.01)

    # Lower V-hull belly & chassis
    hull.add_prism((0.0, 0.0, 0.46), (1.76, 6.80), (2.56, 7.15), 0.88, mat_key="armor_dark", bevel=0.04)
    # Upper troop compartment hull
    hull.add_prism((0.0, 0.22, 1.30), (2.92, 6.60), (2.48, 6.05), 0.72, top_offset_xy=(0.0, 0.15), mat_key="armor", bevel=0.04)
    # Sharp sloped nose glacis (reaches y = -3.72)
    hull.add_prism((0.0, -3.15, 0.78), (2.42, 1.15), (2.30, 0.50), 1.10, top_offset_xy=(0.0, 0.48), mat_key="armor", bevel=0.04)
    # Front bumper, tow bar, headlights
    hull.add_box((0.0, -3.66, 0.92), (2.52, 0.22, 0.26), "armor_dark", bevel=0.02)
    for sx in (-1.04, 1.04):
        hull.add_box((sx, -3.55, 1.36), (0.28, 0.22, 0.16), "armor_dark", bevel=0.015)
        hull.add_box((sx, -3.66, 1.36), (0.16, 0.05, 0.10), "glass")
    # Driver cockpit vision blocks on front-left
    hull.add_box((-0.62, -2.28, 2.04), (0.72, 0.65, 0.18), "armor_dark", bevel=0.02)
    hull.add_box((-0.62, -2.60, 2.06), (0.56, 0.08, 0.11), "glass")
    # Engine deck grille on front-right
    hull.add_box((0.58, -2.25, 2.02), (0.76, 1.05, 0.08), "gunmetal", bevel=0.015)
    # Rear troop ramp, twin hatches & stowage racks
    hull.add_box((0.0, 3.60, 1.36), (2.15, 0.20, 1.16), "armor_dark", rot_deg=(-8, 0, 0), bevel=0.03)
    hull.add_box((0.0, 2.55, 2.04), (1.76, 1.25, 0.10), "armor_dark", bevel=0.02)
    # Rear roof team panel for top-down readability
    hull.add_box((0.0, 2.55, 2.10), (1.42, 0.92, 0.04), "team", bevel=0.01)
    # Turret ring at (0, 0)
    hull.add_cylinder((0.0, 0.0, 2.02), 0.96, 0.94, 0.14, segments=16, mat_key="armor_dark", smooth=True)

    # --- TURRET (compact IFV autocannon turret centered at x=0, y=0) ---
    turret.add_prism((0.0, 0.06, 2.08), (1.92, 2.35), (1.58, 1.95), 0.66, mat_key="armor", bevel=0.04)
    # Team-colored turret roof cap
    turret.add_box((0.0, 0.08, 2.75), (1.36, 1.62, 0.06), "team", bevel=0.015)
    # Side-mounted twin ATGM missile launcher pod on right side
    turret.add_box((1.14, 0.05, 2.52), (0.44, 1.42, 0.44), "armor_dark", rot_deg=(6, 0, 0), bevel=0.025)
    for sz in (2.40, 2.64):
        turret.add_cylinder((1.14, -0.68, sz), 0.10, 0.10, 0.12, segments=10, mat_key="gunmetal", rot_deg=(96, 0, 0))
    # Panoramic commander optics mast on roof
    turret.add_cylinder((-0.42, 0.15, 2.94), 0.22, 0.20, 0.34, segments=10, mat_key="armor_dark", smooth=True)
    turret.add_box((-0.42, -0.02, 3.00), (0.26, 0.12, 0.16), "glass")
    # Smoke dischargers on left cheek
    turret.add_box((-1.02, -0.58, 2.46), (0.22, 0.36, 0.20), "gunmetal", rot_deg=(20, 0, 14), bevel=0.015)

    # --- WEAPON (35mm autocannon) ---
    weapon.add_box((0.0, -1.02, 2.44), (0.48, 0.56, 0.36), "armor_dark", bevel=0.025)
    weapon.add_cylinder((0.0, -2.28, 2.45), 0.085, 0.065, 2.15, segments=10, mat_key="gunmetal", rot_deg=(90, 0, 0))
    # Perforated cooling jacket near breech
    weapon.add_cylinder((0.0, -1.58, 2.45), 0.125, 0.115, 0.72, segments=10, mat_key="armor_dark", rot_deg=(90, 0, 0))
    # Slotted muzzle brake
    weapon.add_box((0.0, -3.40, 2.45), (0.17, 0.28, 0.15), "gunmetal", bevel=0.015)

    objs = [hull.build_object(), turret.build_object(), weapon.build_object()]
    objs[2]["recoil"] = 0.26
    return objs, {"tex_size": 1024}


def build_howitzer() -> tuple[list, dict]:
    """Self-Propelled Howitzer: 9.0 m long with big raised gun, 3.8 m wide."""
    pal = get_palette()
    hull = PartBuilder("part_hull", pal)
    turret = PartBuilder("part_turret", pal)
    weapon = PartBuilder("part_weapon", pal)

    # Heavy tracked SPG chassis (tracks at +-1.50, total width 3.8 m)
    for sx in (-1.50, 1.50):
        hull.add_track_unit(sx, y_front=-3.18, y_rear=3.20, z_bottom=0.0, height=1.08, width=0.68, num_wheels=7)
        # Upper track fender & side stowage boxes
        hull.add_box((sx + (0.34 if sx > 0 else -0.34), 0.0, 1.04), (0.12, 6.20, 0.48), "armor", bevel=0.02)
        hull.add_box((sx + (0.39 if sx > 0 else -0.39), -0.60, 1.06), (0.05, 2.10, 0.32), "team", bevel=0.01)

    # Main armored hull body
    hull.add_prism((0.0, 0.0, 0.44), (2.44, 6.35), (2.56, 6.15), 1.08, mat_key="armor", bevel=0.04)
    # Front armored driver cab & engine louvres
    hull.add_prism((0.0, -2.55, 1.48), (2.48, 1.45), (2.30, 1.05), 0.42, top_offset_xy=(0.0, 0.12), mat_key="armor_dark", bevel=0.03)
    hull.add_box((-0.62, -3.22, 1.68), (0.64, 0.12, 0.18), "glass")
    hull.add_box((0.52, -2.50, 1.92), (0.95, 0.85, 0.08), "gunmetal", bevel=0.015)
    # Front travel lock folding A-frame stub
    hull.add_box((0.0, -3.18, 1.96), (0.48, 0.24, 0.28), "gunmetal", bevel=0.02)

    # Rear hydraulic recoil spades (classic SPG silhouette!)
    for sx in (-1.05, 1.05):
        hull.add_box((sx, 3.38, 0.62), (0.72, 0.38, 0.78), "armor_dark", rot_deg=(16, 0, 0), bevel=0.03)
        hull.add_cylinder((sx, 3.22, 1.10), 0.10, 0.10, 0.65, segments=8, mat_key="gunmetal", rot_deg=(40, 0, 0))
    # Rear hull ammo door
    hull.add_box((0.0, 3.22, 1.10), (1.15, 0.24, 0.90), "armor_dark", bevel=0.025)
    # Turret ring centered at (0, 0)
    hull.add_cylinder((0.0, 0.0, 1.52), 1.32, 1.30, 0.16, segments=18, mat_key="armor_dark", smooth=True)

    # --- TURRET (tall boxy artillery casemate centered at x=0, y=0) ---
    turret.add_prism((0.0, 0.42, 1.58), (2.96, 4.10), (2.68, 3.65), 1.38, top_offset_xy=(0.0, 0.06), mat_key="armor", bevel=0.05)
    # Side armor racks & rear ammo bustle stowage
    for sx in (-1.52, 1.52):
        turret.add_box((sx, 0.65, 2.26), (0.24, 2.40, 0.76), "armor_dark", bevel=0.025)
    turret.add_box((0.0, 2.52, 2.24), (2.42, 0.46, 0.92), "armor_dark", bevel=0.03)
    for sx in (-0.82, 0.82):
        turret.add_box((sx, 2.78, 2.22), (0.52, 0.20, 0.66), "gunmetal", bevel=0.02)
    # Bold team-colored roof panels & upper side identification stripes
    turret.add_box((0.0, 0.55, 2.98), (2.22, 2.95, 0.07), "team", bevel=0.015)
    for sx in (-1.42, 1.42):
        turret.add_box((sx, -0.78, 2.52), (0.08, 1.05, 0.42), "team", bevel=0.01)
    # Roof hatches, muzzle velocity radar & optics
    turret.add_cylinder((0.76, -0.35, 3.08), 0.40, 0.38, 0.16, segments=12, mat_key="armor_dark", smooth=True)
    turret.add_cylinder((-0.76, -0.35, 3.08), 0.36, 0.34, 0.14, segments=12, mat_key="armor_dark", smooth=True)
    turret.add_box((0.0, -1.28, 3.16), (0.58, 0.36, 0.28), "gunmetal", bevel=0.02)

    # --- WEAPON (big raised 155mm artillery gun at 28 deg elevation) ---
    elev_deg = 28.0
    elev_rad = math.radians(elev_deg)
    # Pivot at front of turret mantlet
    pivot_y = -1.28
    pivot_z = 2.38

    def along_barrel(dist: float, x_off: float = 0.0, z_perp: float = 0.0) -> tuple[float, float, float]:
        # Barrel points towards -Y and +Z at elev_rad
        y = pivot_y - dist * math.cos(elev_rad) - z_perp * math.sin(elev_rad)
        z = pivot_z + dist * math.sin(elev_rad) + z_perp * math.cos(elev_rad)
        return (x_off, y, z)

    # Armored gun mantlet & recoil cradle
    weapon.add_box(along_barrel(0.25), (0.96, 0.92, 0.84), "armor_dark", rot_deg=(-elev_deg, 0, 0), bevel=0.03)
    # Twin hydraulic recuperator cylinders flanking barrel
    for sx in (-0.32, 0.32):
        weapon.add_cylinder(
            along_barrel(1.15, x_off=sx, z_perp=-0.10), 0.11, 0.10, 1.45,
            segments=10, mat_key="gunmetal", rot_deg=(90 - elev_deg, 0, 0),
        )
    # Main stepped 155mm barrel (length ~4.85 m -> reaches y = -5.56, total length ~9.0 m)
    weapon.add_cylinder(
        along_barrel(2.45), 0.165, 0.130, 4.40,
        segments=14, mat_key="gunmetal", rot_deg=(90 - elev_deg, 0, 0),
    )
    # Heavy bore evacuator mid-barrel
    weapon.add_cylinder(
        along_barrel(2.55), 0.24, 0.24, 0.88,
        segments=14, mat_key="armor_dark", rot_deg=(90 - elev_deg, 0, 0),
    )
    # Massive double-baffle artillery muzzle brake (iconic silhouette!)
    weapon.add_box(along_barrel(4.65), (0.56, 0.56, 0.34), "gunmetal", rot_deg=(-elev_deg, 0, 0), bevel=0.025)
    weapon.add_box(along_barrel(4.92), (0.48, 0.24, 0.28), "armor_dark", rot_deg=(-elev_deg, 0, 0), bevel=0.02)

    objs = [hull.build_object(), turret.build_object(), weapon.build_object()]
    objs[2]["recoil"] = 0.72
    return objs, {"tex_size": 1024}


BUILDERS = {
    "tank": build_tank,
    "carrier": build_carrier,
    "howitzer": build_howitzer,
}


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Bloodfront showcase ground vehicles")
    parser.add_argument("--out-dir", required=True, help="Directory for raw exported GLBs")
    parser.add_argument("--textures-dir", default="", help="Directory of downloaded Poly Haven CC0 PBR scans")
    parser.add_argument("--sheets-dir", default="", help="Optional directory for JPEG contact sheets")
    parser.add_argument("--only", default="tank,carrier,howitzer", help="Comma-separated list of models")
    args = parser.parse_args(argv)
    set_textures_dir(args.textures_dir or None)

    names = [n.strip() for n in args.only.split(",") if n.strip()]
    for name in names:
        if name not in BUILDERS:
            print(f"ERROR: unknown vehicle '{name}'", file=sys.stderr)
            sys.exit(1)

        clear_scene()
        objs, cfg = BUILDERS[name]()
        unwrap_shared_atlas(objs, island_margin=0.015)
        final_mat = bake_to_single_material(
            objs, model_name=name, tex_size=cfg["tex_size"], ao_samples=20, ao_strength=0.45,
        )

        glb_path = os.path.join(args.out_dir, f"{name}.glb")
        export_unit_glb(glb_path, objs, export_animations=False)
        tris = count_triangles(objs)
        kb = os.path.getsize(glb_path) / 1024.0

        if args.sheets_dir:
            sheet_path = os.path.join(args.sheets_dir, f"{name}_sheet.jpg")
            render_contact_sheet(objs, final_mat, sheet_path)

        print(f"{name}: {tris} tris, {kb:.1f} KB -> {glb_path}")


if __name__ == "__main__":
    main()
