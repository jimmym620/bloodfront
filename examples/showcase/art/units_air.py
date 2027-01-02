"""Builds the modern fixed-wing strike jet and quad-rotor attack drone for Bloodfront's showcase:
  - jet   (15.0 m long, 10.8 m wingspan, twin-tail multirole fighter-bomber, level flight, gear up)
  - drone (1.6 m across quad-rotor attack drone with slung warhead)

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P examples/showcase/art/units_air.py -- \
    --textures-dir /tmp/bloodfront-units/scans --out-dir /tmp/bloodfront-units/raw [--sheets-dir /tmp/bloodfront-units] [--only jet,drone]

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


def _fuselage_ring(y: float, z_center: float, rx: float, rz_top: float, rz_bot: float, chine_z: float = 0.0) -> list[tuple[float, float, float]]:
    """8-point contoured fighter fuselage cross-section at station y (CCW looking from +Y)."""
    return [
        (0.0, y, z_center + rz_top),                      # top spine
        (rx * 0.62, y, z_center + rz_top * 0.72),         # upper right shoulder
        (rx, y, z_center + chine_z),                      # right chine
        (rx * 0.74, y, z_center - rz_bot * 0.78),         # lower right belly
        (0.0, y, z_center - rz_bot),                      # bottom keel
        (-rx * 0.74, y, z_center - rz_bot * 0.78),        # lower left belly
        (-rx, y, z_center + chine_z),                     # left chine
        (-rx * 0.62, y, z_center + rz_top * 0.72),        # upper left shoulder
    ]


def _canopy_ring(y: float, z_base: float, rx: float, rz: float) -> list[tuple[float, float, float]]:
    """6-point teardrop bubble canopy cross-section."""
    return [
        (0.0, y, z_base + rz),
        (rx * 0.76, y, z_base + rz * 0.68),
        (rx, y, z_base + rz * 0.12),
        (rx * 0.85, y, z_base - 0.04),
        (-rx * 0.85, y, z_base - 0.04),
        (-rx, y, z_base + rz * 0.12),
        (-rx * 0.76, y, z_base + rz * 0.68),
    ]


def build_jet() -> tuple[list, dict]:
    """Modern twin-tail multirole strike jet: 15.0 m long, 10.8 m wingspan, nose along -Y."""
    pal = get_palette()
    air = PartBuilder("jet_airframe", pal)

    zc = 1.18  # Fuselage centerline Z (keeps ventral stores well above z=0)

    # --- 1. LOFTED RADOME NOSE CONE (-7.50 to -5.10) ---
    radome_rings = [
        _fuselage_ring(-7.48, zc - 0.06, 0.05, 0.05, 0.05, 0.0),
        _fuselage_ring(-6.95, zc - 0.04, 0.24, 0.22, 0.20, -0.02),
        _fuselage_ring(-6.10, zc - 0.02, 0.48, 0.44, 0.36, -0.04),
        _fuselage_ring(-5.15, zc, 0.66, 0.56, 0.46, -0.05),
    ]
    air.add_loft(radome_rings, mat_key="air_dark", cap_start=True, cap_end=False, smooth=True)
    # Pitot nose probe
    air.add_cylinder((0.0, -7.68, zc - 0.06), 0.018, 0.008, 0.42, segments=6, mat_key="gunmetal", rot_deg=(90, 0, 0))

    # --- 2. MAIN BLENDED FUSELAGE (-5.15 to +4.85) ---
    body_rings = [
        _fuselage_ring(-5.15, zc, 0.66, 0.56, 0.46, -0.05),
        _fuselage_ring(-3.60, zc + 0.02, 0.86, 0.64, 0.54, -0.05),
        _fuselage_ring(-1.80, zc + 0.04, 1.18, 0.72, 0.58, -0.02),
        _fuselage_ring(0.20, zc + 0.04, 1.34, 0.74, 0.58, 0.0),
        _fuselage_ring(2.40, zc + 0.02, 1.30, 0.68, 0.54, 0.0),
        _fuselage_ring(4.85, zc, 1.16, 0.56, 0.46, 0.0),
    ]
    air.add_loft(body_rings, mat_key="air_grey", cap_start=False, cap_end=False, smooth=False)

    # --- 3. HEAT-STAINED DARKENED REAR ENGINE SECTION (+4.85 to +6.55) ---
    rear_rings = [
        _fuselage_ring(4.85, zc, 1.16, 0.56, 0.46, 0.0),
        _fuselage_ring(5.85, zc, 1.08, 0.48, 0.40, 0.0),
        _fuselage_ring(6.55, zc, 0.98, 0.38, 0.34, 0.0),
    ]
    air.add_loft(rear_rings, mat_key="exhaust_heat", cap_start=False, cap_end=True, smooth=False)
    # Tail stinger fairing between the two nozzles
    air.add_prism((0.0, 6.75, zc - 0.14), (0.34, 0.80), (0.16, 0.55), 0.30, mat_key="exhaust_heat", bevel=0.02)

    # --- 4. TWIN AFTERBURNER NOZZLES (+6.45 to +7.50) ---
    for sx in (-0.54, 0.54):
        # Outer turkey-feather shroud (darkened heat-stained titanium)
        air.add_cylinder((sx, 6.72, zc), 0.44, 0.39, 0.62, segments=14, mat_key="exhaust_heat", rot_deg=(90, 0, 0), smooth=True)
        # Convergent-divergent exhaust nozzle petals
        air.add_cylinder((sx, 7.18, zc), 0.38, 0.31, 0.56, segments=14, mat_key="exhaust_heat", rot_deg=(90, 0, 0), smooth=True)
        # Inner scorched nozzle lip & deep cavity plug
        air.add_cylinder((sx, 7.42, zc), 0.28, 0.25, 0.12, segments=12, mat_key="gunmetal", rot_deg=(90, 0, 0), smooth=True)
        air.add_cylinder((sx, 7.22, zc), 0.24, 0.24, 0.24, segments=10, mat_key="air_dark", rot_deg=(90, 0, 0), smooth=True)

    # --- 5. BUBBLE CANOPY & DORSAL SPINE ---
    # Anti-glare matte dark panel ahead of windshield
    air.add_box((0.0, -4.65, zc + 0.56), (0.64, 0.95, 0.08), "air_dark", rot_deg=(7, 0, 0), bevel=0.02)
    # Lofted bubble canopy glass (-4.15 to -0.85)
    canopy_rings = [
        _canopy_ring(-4.15, zc + 0.56, 0.26, 0.18),
        _canopy_ring(-3.40, zc + 0.60, 0.48, 0.52),
        _canopy_ring(-2.45, zc + 0.62, 0.52, 0.60),
        _canopy_ring(-1.55, zc + 0.60, 0.44, 0.44),
        _canopy_ring(-0.85, zc + 0.58, 0.24, 0.16),
    ]
    air.add_loft(canopy_rings, mat_key="glass", cap_start=True, cap_end=True, smooth=True)
    # Canopy framing bow & sill rails
    air.add_box((0.0, -3.15, zc + 0.92), (0.94, 0.10, 0.58), "air_dark", rot_deg=(-22, 0, 0), bevel=0.015)
    for sx in (-0.48, 0.48):
        air.add_box((sx, -2.50, zc + 0.62), (0.08, 3.10, 0.10), "air_dark", bevel=0.015)
    # Dorsal avionics spine fairing behind canopy (-0.85 to +5.10), tapering smoothly into rear deck
    air.add_prism((0.0, 1.95, zc + 0.62), (0.94, 5.65), (0.50, 4.90), 0.34, top_offset_xy=(0.0, -0.15), mat_key="air_grey", bevel=0.03)
    # Twin engine nacelle humps feeding into the darkened rear nozzles
    for sx in (-0.54, 0.54):
        air.add_cylinder((sx, 4.65, zc + 0.22), 0.42, 0.40, 3.60, segments=10, mat_key="air_grey", rot_deg=(90, 0, 0), smooth=True)
    # Dorsal speedbrake panel, refueling hatch & access panels (break up flat top!)
    air.add_box((0.0, 1.35, zc + 0.96), (0.54, 1.45, 0.04), "air_dark", bevel=0.01)
    air.add_box((0.0, 3.35, zc + 0.90), (0.44, 0.92, 0.04), "gunmetal", bevel=0.01)
    # Team-colored dorsal spine stripe (high visibility from above!)
    air.add_box((0.0, -0.05, zc + 0.97), (0.62, 1.15, 0.04), "team", bevel=0.01)
    # UHF blade antennas on spine and belly
    air.add_box((0.0, -0.55, zc + 1.12), (0.04, 0.28, 0.24), "air_dark", rot_deg=(-24, 0, 0), bevel=0.008)
    air.add_box((0.0, -3.90, zc - 0.56), (0.04, 0.26, 0.22), "air_dark", rot_deg=(24, 0, 0), bevel=0.008)

    # --- 6. TWIN SIDE AIR INTAKES & LERX STRAKES ---
    for sx in (-1.0, 1.0):
        # Swept LERX (Leading-Edge Root Extension) blending forward beside cockpit
        lerx_pts = [
            (sx * 0.72, -3.85),
            (sx * 1.42, -1.85),
            (sx * 1.55, -0.45),
            (sx * 0.95, -0.45),
        ]
        air.add_extruded_poly(
            lerx_pts if sx > 0 else list(reversed(lerx_pts)),
            thickness=0.14, axis="Z", center=(0.0, 0.0, zc + 0.24),
            mat_key="air_grey", bevel=0.02,
        )
        # Beveled rectangular side air intake duct (F-15/F-18 style) under LERX
        air.add_prism(
            (sx * 1.16, 0.15, zc - 0.42), (0.76, 4.45), (0.68, 4.15), 0.74,
            mat_key="air_grey", bevel=0.035,
        )
        # Sloped splitter lip & dark recessed intake throat
        air.add_box((sx * 1.20, -2.02, zc - 0.04), (0.64, 0.36, 0.62), "air_dark", rot_deg=(-18, 0, sx * 6), bevel=0.02)
        air.add_box((sx * 1.20, -2.18, zc - 0.05), (0.52, 0.08, 0.48), "rubber", rot_deg=(-18, 0, sx * 6))
        # Side intake inspection panels & vents
        air.add_box((sx * 1.54, 0.45, zc - 0.05), (0.06, 1.35, 0.36), "air_dark", bevel=0.01)
        air.add_box((sx * 1.54, 2.25, zc - 0.04), (0.06, 0.85, 0.28), "gunmetal", bevel=0.01)

    # --- 7. SWEPT MAIN WINGS (wingspan 10.8 m -> x = +-5.40) ---
    for sx in (-1.0, 1.0):
        wing_pts = [
            (sx * 1.20, -1.15),   # root leading edge
            (sx * 5.28, 1.35),    # tip leading edge (swept ~31 deg)
            (sx * 5.28, 2.42),    # tip trailing edge
            (sx * 1.25, 2.85),    # root trailing edge
        ]
        air.add_extruded_poly(
            wing_pts if sx > 0 else list(reversed(wing_pts)),
            thickness=0.18, axis="Z", center=(0.0, 0.0, zc + 0.10),
            mat_key="air_grey", bevel=0.03,
        )
        # Flaperon & aileron trailing-edge seam strips + actuator fairings
        flap_pts = [
            (sx * 1.45, 2.38),
            (sx * 4.85, 2.02),
            (sx * 4.85, 2.40),
            (sx * 1.45, 2.80),
        ]
        air.add_extruded_poly(
            flap_pts if sx > 0 else list(reversed(flap_pts)),
            thickness=0.05, axis="Z", center=(0.0, 0.0, zc + 0.19),
            mat_key="air_dark", bevel=0.008,
        )
        for ax in (2.30, 3.65):
            air.add_box((sx * ax, 2.35, zc - 0.04), (0.12, 0.65, 0.12), "air_dark", bevel=0.015)

        # Bold team-colored wing identification bands (flush chordwise stripes, clear from 150 m)
        band_pts = [
            (sx * 2.50, -0.18),
            (sx * 4.05, 0.72),
            (sx * 4.05, 2.04),
            (sx * 2.50, 2.26),
        ]
        air.add_extruded_poly(
            band_pts if sx > 0 else list(reversed(band_pts)),
            thickness=0.025, axis="Z", center=(0.0, 0.0, zc + 0.19),
            mat_key="team", bevel=0.005,
        )
        # Wing panel break-up: leading-edge slat strip & inspection hatch
        slat_pts = [
            (sx * 1.35, -1.02),
            (sx * 5.05, 1.24),
            (sx * 4.95, 1.48),
            (sx * 1.35, -0.68),
        ]
        air.add_extruded_poly(
            slat_pts if sx > 0 else list(reversed(slat_pts)),
            thickness=0.022, axis="Z", center=(0.0, 0.0, zc + 0.19),
            mat_key="air_dark", bevel=0.004,
        )

        # Wingtip launcher rail + AIM-9 air-to-air missile
        air.add_box((sx * 5.34, 1.88, zc + 0.10), (0.12, 1.75, 0.14), "air_dark", bevel=0.015)
        air.add_cylinder((sx * 5.44, 1.70, zc + 0.10), 0.075, 0.075, 2.65, segments=10, mat_key="air_dark", rot_deg=(90, 0, 0))
        air.add_cylinder((sx * 5.44, 0.28, zc + 0.10), 0.015, 0.075, 0.22, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))
        # Missile tail fins
        air.add_box((sx * 5.44, 2.75, zc + 0.10), (0.36, 0.28, 0.03), "gunmetal")
        air.add_box((sx * 5.44, 2.75, zc + 0.10), (0.03, 0.28, 0.36), "gunmetal")

    # --- 8. CANTED TWIN VERTICAL TAIL FINS ---
    for sx in (-1.0, 1.0):
        # Extruded along X (u=Y, v=Z), canted outward by 16 deg
        fin_pts = [
            (3.15, 0.0),      # root leading edge
            (5.15, 2.15),     # tip leading edge
            (6.05, 2.15),     # tip trailing edge
            (5.75, 0.0),      # root trailing edge
        ]
        air.add_extruded_poly(
            fin_pts, thickness=0.14, axis="X",
            center=(sx * 1.18, 0.0, zc + 0.42),
            mat_key="air_grey", rot_deg=(0.0, sx * 16.0, 0.0), bevel=0.025,
        )
        # ECM pod fairing on fin tip
        air.add_cylinder((sx * 1.76, 5.52, zc + 2.48), 0.075, 0.065, 1.05, segments=8, mat_key="air_dark", rot_deg=(90, 0, 0))
        # Bold team-colored tail fin band (visible from side, rear, and top-down!)
        tband_pts = [
            (4.55, 1.48),
            (5.00, 1.96),
            (5.96, 1.96),
            (5.85, 1.48),
        ]
        air.add_extruded_poly(
            tband_pts, thickness=0.17, axis="X",
            center=(sx * 1.18, 0.0, zc + 0.42),
            mat_key="team", rot_deg=(0.0, sx * 16.0, 0.0), bevel=0.01,
        )

    # --- 9. SWEPT HORIZONTAL STABILATORS ---
    for sx in (-1.0, 1.0):
        stab_pts = [
            (sx * 1.02, 4.35),
            (sx * 3.25, 5.75),
            (sx * 3.25, 6.45),
            (sx * 1.05, 6.35),
        ]
        air.add_extruded_poly(
            stab_pts if sx > 0 else list(reversed(stab_pts)),
            thickness=0.10, axis="Z", center=(0.0, 0.0, zc - 0.02),
            mat_key="air_grey", bevel=0.02,
        )

    # --- 10. UNDERWING PYLONS, BOMBS, MISSILES & CENTERLINE POD ---
    for sx in (-1.0, 1.0):
        # Inner pylon + heavy guided bomb (JDAM / GBU)
        px_in = sx * 2.15
        air.add_box((px_in, 1.10, zc - 0.16), (0.14, 1.55, 0.44), "air_dark", bevel=0.015)
        air.add_cylinder((px_in, 1.05, zc - 0.56), 0.20, 0.19, 2.25, segments=10, mat_key="armor", rot_deg=(90, 0, 0))
        air.add_cylinder((px_in, -0.22, zc - 0.56), 0.05, 0.19, 0.34, segments=10, mat_key="air_dark", rot_deg=(90, 0, 0))
        air.add_box((px_in, 2.02, zc - 0.56), (0.52, 0.36, 0.04), "air_dark")
        air.add_box((px_in, 2.02, zc - 0.56), (0.04, 0.36, 0.52), "air_dark")

        # Outer pylon + air-to-ground missile
        px_out = sx * 3.45
        air.add_box((px_out, 1.55, zc - 0.14), (0.12, 1.30, 0.38), "air_dark", bevel=0.015)
        air.add_cylinder((px_out, 1.48, zc - 0.48), 0.13, 0.13, 2.35, segments=10, mat_key="air_dark", rot_deg=(90, 0, 0))
        air.add_cylinder((px_out, 0.18, zc - 0.48), 0.03, 0.13, 0.28, segments=10, mat_key="gunmetal", rot_deg=(90, 0, 0))
        air.add_box((px_out, 2.48, zc - 0.48), (0.42, 0.30, 0.035), "gunmetal")
        air.add_box((px_out, 2.48, zc - 0.48), (0.035, 0.30, 0.42), "gunmetal")

    # Centerline ventral pylon + conformal fuel/targeting pod (bottom near z = 0.08)
    air.add_box((0.0, 0.25, zc - 0.68), (0.18, 2.20, 0.34), "air_dark", bevel=0.015)
    air.add_cylinder((0.0, 0.15, zc - 0.94), 0.24, 0.24, 3.20, segments=12, mat_key="air_grey", rot_deg=(90, 0, 0))
    air.add_cylinder((0.0, -1.68, zc - 0.94), 0.04, 0.24, 0.48, segments=12, mat_key="air_dark", rot_deg=(90, 0, 0))
    air.add_cylinder((0.0, 1.98, zc - 0.94), 0.24, 0.06, 0.48, segments=12, mat_key="air_dark", rot_deg=(90, 0, 0))

    # Ventral arresting hook & small fuselage strakes
    air.add_cylinder((0.0, 5.15, zc - 0.46), 0.045, 0.045, 1.85, segments=6, mat_key="gunmetal", rot_deg=(82, 0, 0))

    objs = [air.build_object()]
    return objs, {"tex_size": 1024}


def build_drone() -> tuple[list, dict]:
    """Four-rotor FPV attack drone with slung warhead: 2.0 m rotor-tip span (~2x life size
    for RTS legibility at 40-100 m), <= 900 tris LOD0.
    """
    pal = get_palette()
    dr = PartBuilder("drone_body", pal)

    zc = 0.44  # Center of X-frame (keeps slung warhead & skids grounded at z=0.0)

    # --- CENTRAL CHASSIS & BATTERY PACK ---
    # Lower carbon frame plate & upper armored avionics deck
    dr.add_prism((0.0, 0.0, zc - 0.08), (0.42, 0.68), (0.34, 0.58), 0.16, mat_key="air_dark", bevel=0.015)
    # Bold team-colored top shell / battery fairing (high visibility from above!)
    dr.add_prism((0.0, 0.02, zc + 0.08), (0.34, 0.54), (0.26, 0.42), 0.12, mat_key="team", bevel=0.015)
    # Front FPV camera housing & tilted lens
    dr.add_box((0.0, -0.37, zc + 0.01), (0.16, 0.14, 0.13), "gunmetal", rot_deg=(15, 0, 0))
    dr.add_cylinder((0.0, -0.44, zc + 0.02), 0.048, 0.042, 0.05, segments=8, mat_key="glass", rot_deg=(105, 0, 0))
    # Rear VTX antenna mast + receiver dipole
    dr.add_cylinder((0.0, 0.34, zc + 0.24), 0.016, 0.012, 0.28, segments=6, mat_key="gunmetal", rot_deg=(-22, 0, 0))

    # --- FOUR X-FRAME ARMS, MOTORS & ROTORS (tip-to-tip span ~2.0 m) ---
    arm_angles = (45.0, 135.0, 225.0, 315.0)
    arm_len = 0.78
    blade_len = 0.68
    for idx, ang_deg in enumerate(arm_angles):
        rad = math.radians(ang_deg)
        dx = math.sin(rad)
        dy = -math.cos(rad)
        tip_x, tip_y = dx * arm_len, dy * arm_len
        # Diagonal carbon boom arm from hub out to motor (R_z(+ang) maps -Y to (sin, -cos))
        mid_x, mid_y = dx * (arm_len * 0.50), dy * (arm_len * 0.50)
        dr.add_box((mid_x, mid_y, zc), (0.08, arm_len, 0.05), "air_dark", rot_deg=(0, 0, ang_deg))
        # Team accent stripe on front two arms for clear facing & team read
        if idx in (0, 3):
            dr.add_box(
                (dx * (arm_len * 0.64), dy * (arm_len * 0.64), zc + 0.03),
                (0.09, 0.22, 0.022), "team", rot_deg=(0, 0, ang_deg),
            )
        # Motor mount plate + brushless motor bell
        dr.add_cylinder((tip_x, tip_y, zc + 0.05), 0.075, 0.068, 0.10, segments=8, mat_key="gunmetal")
        dr.add_cylinder((tip_x, tip_y, zc + 0.12), 0.032, 0.018, 0.05, segments=6, mat_key="air_dark")
        # Twin crossed rotor blades (readable X-prop blur silhouette)
        prop_yaw = ang_deg + (20.0 if idx % 2 == 0 else -20.0)
        dr.add_box((tip_x, tip_y, zc + 0.12), (blade_len, 0.07, 0.014), "rotor_blade", rot_deg=(4, 0, prop_yaw))
        dr.add_box((tip_x, tip_y, zc + 0.12), (blade_len * 0.92, 0.055, 0.012), "rotor_blade", rot_deg=(-4, 0, prop_yaw + 90.0))

    # --- SLUNG UNDERBELLY WARHEAD (RPG/HEAT shaped charge) ---
    wz = zc - 0.24
    # Mounting cradle & straps
    dr.add_box((0.0, -0.02, zc - 0.11), (0.16, 0.30, 0.09), "gear")
    # Main warhead cylinder body (olive drab ordnance)
    dr.add_cylinder((0.0, -0.02, wz), 0.10, 0.10, 0.50, segments=8, mat_key="armor", rot_deg=(90, 0, 0))
    # Conical nose fuse & contact probe pointing forward (-Y; rot +90 X maps +Z to -Y -> radius2 is tip)
    dr.add_cylinder((0.0, -0.37, wz), 0.10, 0.022, 0.22, segments=8, mat_key="gunmetal", rot_deg=(90, 0, 0))
    dr.add_cylinder((0.0, -0.53, wz), 0.014, 0.012, 0.12, segments=6, mat_key="gunmetal", rot_deg=(90, 0, 0))
    # Rear booster tail & cruciform stabilizing fins
    dr.add_cylinder((0.0, 0.32, wz), 0.055, 0.10, 0.20, segments=8, mat_key="air_dark", rot_deg=(90, 0, 0))
    dr.add_box((0.0, 0.37, wz), (0.26, 0.13, 0.016), "gunmetal")
    dr.add_box((0.0, 0.37, wz), (0.016, 0.13, 0.26), "gunmetal")

    # Landing skids (bottom at z = 0.0)
    for sx in (-0.25, 0.25):
        dr.add_box((sx, 0.0, 0.02), (0.032, 0.60, 0.04), "rubber")
        for sy in (-0.18, 0.18):
            dr.add_box((sx * 0.84, sy, 0.19), (0.028, 0.030, 0.34), "air_dark", rot_deg=(0, sx * -24, 0))

    objs = [dr.build_object()]
    return objs, {"tex_size": 512}


BUILDERS = {
    "jet": build_jet,
    "drone": build_drone,
}


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Bloodfront showcase aircraft units")
    parser.add_argument("--out-dir", required=True, help="Directory for raw exported GLBs")
    parser.add_argument("--textures-dir", default="", help="Directory of downloaded Poly Haven CC0 PBR scans")
    parser.add_argument("--sheets-dir", default="", help="Optional directory for JPEG contact sheets")
    parser.add_argument("--only", default="jet,drone", help="Comma-separated list of models")
    args = parser.parse_args(argv)
    set_textures_dir(args.textures_dir or None)

    names = [n.strip() for n in args.only.split(",") if n.strip()]
    for name in names:
        if name not in BUILDERS:
            print(f"ERROR: unknown air unit '{name}'", file=sys.stderr)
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
