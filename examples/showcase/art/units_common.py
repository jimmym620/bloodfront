"""Shared Blender 5.2 procedural modeling, scanned CC0 PBR shading, Cycles ORM baking,
glTF export, and contact-sheet helpers for Bloodfront showcase unit assets.

Run via headless Blender only:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P <script> -- --textures-dir /tmp/bloodfront-pbr-scans --out-dir <raw_glb_dir>

Expected Poly Haven CC0 1K/2K folders inside --textures-dir:
  green_metal_rust/  (green_metal_rust_{diff,rough,nor_gl,ao}_1k.jpg)  — painted & chipped armor
  metal_plate/       (metal_plate_{diff,rough,nor_gl,ao,metal}_1k.jpg) — bare steel / gunmetal
  rubber_tiles/      (rubber_tiles_{diff,rough,nor_gl,ao}_1k.jpg)      — rubber tracks, tires, boots
  rough_linen/       (rough_linen_{diff,rough,nor_gl,ao}_1k.jpg)       — infantry uniform cloth
  brown_leather/     (brown_leather_{diff,rough,nor_gl,ao}_1k.jpg)     — tactical gear, straps, pouches
"""

from __future__ import annotations

import math
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Iterable, Sequence

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

DEFAULT_TEXTURES_DIR = Path(os.environ.get("BLOODFRONT_TEXTURES_DIR", "/tmp/bloodfront-pbr-scans"))
_ACTIVE_TEXTURES_DIR: Path = DEFAULT_TEXTURES_DIR


def set_textures_dir(path: str | Path | None) -> Path:
    """Set and validate the directory containing downloaded Poly Haven CC0 PBR texture sets."""
    global _ACTIVE_TEXTURES_DIR
    p = Path(path) if path else DEFAULT_TEXTURES_DIR
    if not p.is_dir():
        raise FileNotFoundError(
            f"Scanned PBR textures directory not found: {p}\n"
            "Pass --textures-dir <dir> pointing to downloaded Poly Haven CC0 1K/2K texture folders."
        )
    _ACTIVE_TEXTURES_DIR = p
    return p


def _find_scan_map(slug: str, map_suffix: str) -> Path | None:
    folder = _ACTIVE_TEXTURES_DIR / slug
    if not folder.is_dir():
        return None
    for res in ("1k", "2k"):
        for ext in ("jpg", "png", "jpeg"):
            cand = folder / f"{slug}_{map_suffix}_{res}.{ext}"
            if cand.is_file():
                return cand
    return None


def _load_scan_image(path: Path, colorspace: str) -> bpy.types.Image:
    key = str(path.resolve())
    for img in bpy.data.images:
        if img.filepath == key:
            img.colorspace_settings.name = colorspace
            return img
    img = bpy.data.images.load(key, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def _ensure_gltf_material_output_group() -> bpy.types.NodeTree:
    ng = bpy.data.node_groups.get("glTF Material Output")
    if ng is None:
        ng = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return ng


def add_world_pbr_uv(objs: Sequence[bpy.types.Object], uv_name: str = "UV_PBR") -> None:
    """Create a 1:1 meter slope-aligned world-space UV layer on each mesh for scanned PBR baking."""
    for obj in objs:
        if obj.type != "MESH":
            continue
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        uv_layer = bm.loops.layers.uv.get(uv_name) or bm.loops.layers.uv.new(uv_name)
        for f in bm.faces:
            n = f.normal
            if abs(n.x) < 1e-4 and abs(n.y) < 1e-4:
                u_axis = Vector((1.0, 0.0, 0.0))
                v_axis = Vector((0.0, 1.0, 0.0)) if n.z >= 0.0 else Vector((0.0, -1.0, 0.0))
            else:
                u_axis = Vector((-n.y, n.x, 0.0)).normalized()
                v_axis = n.cross(u_axis).normalized()
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.dot(u_axis), co.dot(v_axis))
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()


# ---------------------------------------------------------------------------
# Silence noisy Blender stdout during builds (scripts print only errors + 1 line/model)
# ---------------------------------------------------------------------------

@contextmanager
def quiet_blender():
    """Redirect C-level stdout to /dev/null during noisy Blender ops."""
    sys.stdout.flush()
    old_fd = os.dup(1)
    devnull = os.open(os.devnull, os.O_WRONLY)
    try:
        os.dup2(devnull, 1)
        yield
    finally:
        os.dup2(old_fd, 1)
        os.close(old_fd)
        os.close(devnull)


# ---------------------------------------------------------------------------
# Scene setup
# ---------------------------------------------------------------------------

def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    if not scene.world:
        world = bpy.data.worlds.new("World")
        scene.world = world


def ensure_collection(name: str) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


# ---------------------------------------------------------------------------
# Scanned CC0 PBR source materials (used before baking to a single atlas material)
# ---------------------------------------------------------------------------

def _make_source_material(
    name: str,
    base_rgb: tuple[float, float, float],
    scan_slug: str | None = None,
    tile_meters: float = 1.0,
    scan_mix: float = 0.65,
    scan_desat: float = 0.75,
    roughness: float = 0.62,
    roughness_scan_weight: float = 0.45,
    metallic: float = 0.15,
    edge_wear: float = 0.18,
    edge_chip_metallic: float = 0.55,
    dirt_strength: float = 0.45,
    dirt_height: float = 0.9,
    normal_strength: float = 0.75,
    team_mask: float = 0.0,
) -> bpy.types.Material:
    """Create a Cycles source material driven by a real scanned CC0 PBR set (or clean smooth
    shader for glass/visor), with chipped edge wear, low-hull ground dust, scanned normal/rough/AO,
    and custom TeamMask / ScanAO nodes for ORM + team-alpha baking.
    """
    existing = bpy.data.materials.get(name)
    if existing is not None:
        return existing

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (900, 0)

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (600, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (-900, -260)

    base_col_rgba = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
    scan_rough_sock = None
    scan_ao_sock = None

    if scan_slug is not None:
        diff_path = _find_scan_map(scan_slug, "diff")
        if diff_path is None:
            raise FileNotFoundError(
                f"Missing scanned diffuse map for '{scan_slug}' in {_ACTIVE_TEXTURES_DIR / scan_slug}"
            )
        rough_path = _find_scan_map(scan_slug, "rough")
        nor_path = _find_scan_map(scan_slug, "nor_gl")
        ao_path = _find_scan_map(scan_slug, "ao")

        uv_node = nt.nodes.new("ShaderNodeUVMap")
        uv_node.uv_map = "UV_PBR"
        mapping = nt.nodes.new("ShaderNodeMapping")
        s = 1.0 / max(0.05, tile_meters)
        mapping.inputs["Scale"].default_value = (s, s, 1.0)
        nt.links.new(uv_node.outputs["UV"], mapping.inputs["Vector"])

        tex_diff = nt.nodes.new("ShaderNodeTexImage")
        tex_diff.image = _load_scan_image(diff_path, "sRGB")
        nt.links.new(mapping.outputs["Vector"], tex_diff.inputs["Vector"])

        # Preserve scanned paint/metal/cloth grain with punchy contrast so it reads at RTS distance
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = max(0.0, 1.0 - scan_desat)
        hsv.inputs["Value"].default_value = 1.05
        nt.links.new(tex_diff.outputs["Color"], hsv.inputs["Color"])

        bc = nt.nodes.new("ShaderNodeBrightContrast")
        bc.inputs["Bright"].default_value = 0.04
        bc.inputs["Contrast"].default_value = 0.28
        nt.links.new(hsv.outputs["Color"], bc.inputs["Color"])

        # Multiply scanned surface detail onto target military base_rgb
        mul_scan = nt.nodes.new("ShaderNodeMix")
        mul_scan.data_type = "RGBA"
        mul_scan.blend_type = "MULTIPLY"
        mul_scan.inputs["Factor"].default_value = scan_mix
        mul_scan.inputs["A"].default_value = base_col_rgba
        nt.links.new(bc.outputs["Color"], mul_scan.inputs["B"])
        # Compensate average multiply darkening while keeping dark pits/chips crisp
        lift = nt.nodes.new("ShaderNodeHueSaturation")
        lift.inputs["Value"].default_value = 1.0 + 0.42 * scan_mix
        nt.links.new(mul_scan.outputs["Result"], lift.inputs["Color"])
        col_sock = lift.outputs["Color"]

        if rough_path is not None:
            tex_r = nt.nodes.new("ShaderNodeTexImage")
            tex_r.image = _load_scan_image(rough_path, "Non-Color")
            nt.links.new(mapping.outputs["Vector"], tex_r.inputs["Vector"])
            scan_rough_sock = tex_r.outputs["Color"]

        if ao_path is not None:
            tex_ao = nt.nodes.new("ShaderNodeTexImage")
            tex_ao.image = _load_scan_image(ao_path, "Non-Color")
            nt.links.new(mapping.outputs["Vector"], tex_ao.inputs["Vector"])
            scan_ao_sock = tex_ao.outputs["Color"]

        if nor_path is not None and normal_strength > 0.0:
            tex_n = nt.nodes.new("ShaderNodeTexImage")
            tex_n.image = _load_scan_image(nor_path, "Non-Color")
            nt.links.new(mapping.outputs["Vector"], tex_n.inputs["Vector"])
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.space = "TANGENT"
            nmap.uv_map = "UV_PBR"
            nmap.inputs["Strength"].default_value = normal_strength
            nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
            nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    else:
        col_node = nt.nodes.new("ShaderNodeRGB")
        col_node.outputs[0].default_value = base_col_rgba
        col_sock = col_node.outputs[0]

    # Chipped edge wear via Pointiness (brighter bare-steel edge)
    ramp_edge = nt.nodes.new("ShaderNodeValToRGB")
    ramp_edge.color_ramp.elements[0].position = 0.515
    ramp_edge.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    ramp_edge.color_ramp.elements[1].position = 0.575
    ramp_edge.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    nt.links.new(geom.outputs["Pointiness"], ramp_edge.inputs["Fac"])

    edge_scale = nt.nodes.new("ShaderNodeMath")
    edge_scale.operation = "MULTIPLY"
    edge_scale.inputs[1].default_value = edge_wear
    nt.links.new(ramp_edge.outputs["Color"], edge_scale.inputs[0])

    mix_edge = nt.nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    wear_rgb = (
        min(1.0, base_rgb[0] * 1.45 + 0.16),
        min(1.0, base_rgb[1] * 1.45 + 0.16),
        min(1.0, base_rgb[2] * 1.45 + 0.16),
        1.0,
    )
    mix_edge.inputs["B"].default_value = wear_rgb
    nt.links.new(edge_scale.outputs["Value"], mix_edge.inputs["Factor"])
    nt.links.new(col_sock, mix_edge.inputs["A"])

    # Ground dust gradient (stronger low on hull near Z = 0, modulated by scan roughness/AO if present)
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep_xyz.inputs["Vector"])

    map_dirt = nt.nodes.new("ShaderNodeMapRange")
    map_dirt.clamp = True
    map_dirt.inputs["From Min"].default_value = 0.0
    map_dirt.inputs["From Max"].default_value = max(0.05, dirt_height)
    map_dirt.inputs["To Min"].default_value = dirt_strength
    map_dirt.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_xyz.outputs["Z"], map_dirt.inputs["Value"])

    if scan_rough_sock is not None:
        dirt_mod = nt.nodes.new("ShaderNodeMath")
        dirt_mod.operation = "MULTIPLY"
        nt.links.new(map_dirt.outputs["Result"], dirt_mod.inputs[0])
        nt.links.new(scan_rough_sock, dirt_mod.inputs[1])
        dirt_fac = dirt_mod.outputs["Value"]
    else:
        dirt_fac = map_dirt.outputs["Result"]

    mix_dirt = nt.nodes.new("ShaderNodeMix")
    mix_dirt.data_type = "RGBA"
    mix_dirt.inputs["B"].default_value = (0.14, 0.12, 0.08, 1.0)
    nt.links.new(dirt_fac, mix_dirt.inputs["Factor"])
    nt.links.new(mix_edge.outputs["Result"], mix_dirt.inputs["A"])
    nt.links.new(mix_dirt.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: blend target roughness with scanned roughness, + dust raises roughness, chipped edges lower it
    if scan_rough_sock is not None and roughness_scan_weight > 0.0:
        r_mix = nt.nodes.new("ShaderNodeMix")
        r_mix.data_type = "FLOAT"
        r_mix.inputs["Factor"].default_value = roughness_scan_weight
        r_mix.inputs["A"].default_value = roughness
        nt.links.new(scan_rough_sock, r_mix.inputs["B"])
        r_sock = r_mix.outputs["Result"]
    else:
        r_val = nt.nodes.new("ShaderNodeValue")
        r_val.outputs[0].default_value = roughness
        r_sock = r_val.outputs[0]

    r_add_dirt = nt.nodes.new("ShaderNodeMath")
    r_add_dirt.operation = "ADD"
    r_add_dirt.use_clamp = True
    nt.links.new(r_sock, r_add_dirt.inputs[0])
    nt.links.new(dirt_fac, r_add_dirt.inputs[1])

    r_edge_drop = nt.nodes.new("ShaderNodeMath")
    r_edge_drop.operation = "MULTIPLY"
    r_edge_drop.inputs[1].default_value = 0.35
    nt.links.new(edge_scale.outputs["Value"], r_edge_drop.inputs[0])

    r_sub_edge = nt.nodes.new("ShaderNodeMath")
    r_sub_edge.operation = "SUBTRACT"
    r_sub_edge.use_clamp = True
    nt.links.new(r_add_dirt.outputs["Value"], r_sub_edge.inputs[0])
    nt.links.new(r_edge_drop.outputs["Value"], r_sub_edge.inputs[1])
    nt.links.new(r_sub_edge.outputs["Value"], bsdf.inputs["Roughness"])

    # Metallic: base + bare steel exposed on chipped edges
    edge_metal = nt.nodes.new("ShaderNodeMath")
    edge_metal.operation = "MULTIPLY"
    edge_metal.inputs[1].default_value = edge_chip_metallic
    nt.links.new(edge_scale.outputs["Value"], edge_metal.inputs[0])

    metal_val = nt.nodes.new("ShaderNodeMath")
    metal_val.operation = "ADD"
    metal_val.use_clamp = True
    metal_val.inputs[0].default_value = metallic
    nt.links.new(edge_metal.outputs["Value"], metal_val.inputs[1])
    nt.links.new(metal_val.outputs["Value"], bsdf.inputs["Metallic"])

    # Store custom nodes for baking passes (TeamMask, Metallic, ScanAO)
    tm_node = nt.nodes.new("ShaderNodeValue")
    tm_node.name = "TeamMaskValue"
    tm_node.outputs[0].default_value = team_mask

    mt_node = nt.nodes.new("ShaderNodeValue")
    mt_node.name = "MetallicBakeSource"
    mt_node.outputs[0].default_value = metallic

    rr_scan_ao = nt.nodes.new("NodeReroute")
    rr_scan_ao.name = "ScanAOValue"
    if scan_ao_sock is not None:
        nt.links.new(scan_ao_sock, rr_scan_ao.inputs[0])
    else:
        ao_one = nt.nodes.new("ShaderNodeValue")
        ao_one.outputs[0].default_value = 1.0
        nt.links.new(ao_one.outputs[0], rr_scan_ao.inputs[0])

    mat["is_team_mask"] = float(team_mask)
    return mat


def get_palette() -> dict[str, bpy.types.Material]:
    """Return the shared worn military scanned CC0 PBR material palette."""
    return {
        # Painted & chipped olive-drab / field-grey military armor (vehicles & heavy gear)
        "armor": _make_source_material(
            "src_armor", (0.37, 0.40, 0.33),
            scan_slug="green_metal_rust", tile_meters=1.15, scan_mix=0.82, scan_desat=0.45,
            roughness=0.74, roughness_scan_weight=0.55, metallic=0.14,
            edge_wear=0.38, edge_chip_metallic=0.55, dirt_strength=0.52, dirt_height=1.15,
            normal_strength=1.15, team_mask=0.12,
        ),
        # Darker slate-olive painted armor plates / stowage / trim
        "armor_dark": _make_source_material(
            "src_armor_dark", (0.19, 0.20, 0.18),
            scan_slug="green_metal_rust", tile_meters=1.0, scan_mix=0.85, scan_desat=0.62,
            roughness=0.78, roughness_scan_weight=0.55, metallic=0.18,
            edge_wear=0.36, edge_chip_metallic=0.55, dirt_strength=0.55, dirt_height=1.05,
            normal_strength=1.15, team_mask=0.06,
        ),
        # Matte air-superiority tactical grey (fighter jet airframe & drone body)
        "air_grey": _make_source_material(
            "src_air_grey", (0.43, 0.46, 0.49),
            scan_slug="metal_plate", tile_meters=1.40, scan_mix=0.70, scan_desat=0.82,
            roughness=0.72, roughness_scan_weight=0.50, metallic=0.16,
            edge_wear=0.28, edge_chip_metallic=0.45, dirt_strength=0.16, dirt_height=0.50,
            normal_strength=0.90, team_mask=0.12,
        ),
        # Dark tactical composite / radome / ordnance / anti-glare coat
        "air_dark": _make_source_material(
            "src_air_dark", (0.15, 0.16, 0.17),
            scan_slug="metal_plate", tile_meters=0.95, scan_mix=0.72, scan_desat=0.88,
            roughness=0.76, roughness_scan_weight=0.50, metallic=0.16,
            edge_wear=0.24, edge_chip_metallic=0.40, dirt_strength=0.10, dirt_height=0.30,
            normal_strength=0.85, team_mask=0.0,
        ),
        # Heat-stained darkened titanium/steel for jet nozzles & rear exhaust fairing
        "exhaust_heat": _make_source_material(
            "src_exhaust_heat", (0.13, 0.11, 0.10),
            scan_slug="metal_plate", tile_meters=0.45, scan_mix=0.86, scan_desat=0.55,
            roughness=0.48, roughness_scan_weight=0.55, metallic=0.82,
            edge_wear=0.24, edge_chip_metallic=0.15, dirt_strength=0.0, dirt_height=0.10,
            normal_strength=1.05, team_mask=0.0,
        ),
        # Team-colored marking panels: light neutral matte painted metal + team_mask=1.0
        "team": _make_source_material(
            "src_team", (0.84, 0.84, 0.84),
            scan_slug="metal_plate", tile_meters=0.85, scan_mix=0.38, scan_desat=0.92,
            roughness=0.68, roughness_scan_weight=0.45, metallic=0.08,
            edge_wear=0.16, edge_chip_metallic=0.30, dirt_strength=0.18, dirt_height=0.65,
            normal_strength=0.65, team_mask=1.0,
        ),
        # Bare industrial steel: gun barrels, mounts, exhausts, drive sprockets
        "gunmetal": _make_source_material(
            "src_gunmetal", (0.21, 0.22, 0.24),
            scan_slug="metal_plate", tile_meters=0.60, scan_mix=0.80, scan_desat=0.88,
            roughness=0.50, roughness_scan_weight=0.50, metallic=0.80,
            edge_wear=0.30, edge_chip_metallic=0.20, dirt_strength=0.26, dirt_height=0.75,
            normal_strength=0.95, team_mask=0.0,
        ),
        # Scanned rubber: tracks, tires, mudflaps, boots
        "rubber": _make_source_material(
            "src_rubber", (0.09, 0.09, 0.09),
            scan_slug="rubber_tiles", tile_meters=0.85, scan_mix=0.75, scan_desat=0.95,
            roughness=0.88, roughness_scan_weight=0.45, metallic=0.0,
            edge_wear=0.10, edge_chip_metallic=0.0, dirt_strength=0.72, dirt_height=0.65,
            normal_strength=1.10, team_mask=0.0,
        ),
        # Dark tinted cockpit / optics / visor glass
        "glass": _make_source_material(
            "src_glass", (0.04, 0.07, 0.10),
            scan_slug=None, roughness=0.14, roughness_scan_weight=0.0, metallic=0.45,
            edge_wear=0.02, edge_chip_metallic=0.0, dirt_strength=0.05, dirt_height=0.3,
            normal_strength=0.0, team_mask=0.0,
        ),
        # Infantry combat fatigues (weathered olive-khaki scanned linen)
        "cloth": _make_source_material(
            "src_cloth", (0.25, 0.28, 0.19),
            scan_slug="rough_linen", tile_meters=0.55, scan_mix=0.82, scan_desat=0.45,
            roughness=0.88, roughness_scan_weight=0.50, metallic=0.0,
            edge_wear=0.08, edge_chip_metallic=0.0, dirt_strength=0.50, dirt_height=0.85,
            normal_strength=1.05, team_mask=0.20,
        ),
        # Infantry tactical vest / pouch / leather gear / webbing
        "gear": _make_source_material(
            "src_gear", (0.21, 0.18, 0.13),
            scan_slug="brown_leather", tile_meters=0.45, scan_mix=0.85, scan_desat=0.38,
            roughness=0.72, roughness_scan_weight=0.50, metallic=0.0,
            edge_wear=0.22, edge_chip_metallic=0.0, dirt_strength=0.38, dirt_height=0.80,
            normal_strength=1.00, team_mask=0.0,
        ),
        # Exposed skin (matte, zero team mask)
        "skin": _make_source_material(
            "src_skin", (0.46, 0.34, 0.26),
            scan_slug=None, roughness=0.78, roughness_scan_weight=0.0, metallic=0.0,
            edge_wear=0.0, edge_chip_metallic=0.0, dirt_strength=0.06, dirt_height=0.2,
            normal_strength=0.0, team_mask=0.0,
        ),
        # Infantry visor / warm metallic accent
        "visor": _make_source_material(
            "src_visor", (0.16, 0.12, 0.05),
            scan_slug=None, roughness=0.18, roughness_scan_weight=0.0, metallic=0.75,
            edge_wear=0.04, edge_chip_metallic=0.0, dirt_strength=0.0, dirt_height=0.2,
            normal_strength=0.0, team_mask=0.0,
        ),
        # Rotor blades (dark steel/composite)
        "rotor_blade": _make_source_material(
            "src_rotor_blade", (0.15, 0.16, 0.17),
            scan_slug="metal_plate", tile_meters=1.1, scan_mix=0.65, scan_desat=0.90,
            roughness=0.58, roughness_scan_weight=0.45, metallic=0.35,
            edge_wear=0.12, edge_chip_metallic=0.35, dirt_strength=0.0, dirt_height=0.1,
            normal_strength=0.55, team_mask=0.0,
        ),
    }


# ---------------------------------------------------------------------------
# BMesh geometry builder helpers (Blender coords: +X right/left, -Y forward, +Z up)
# ---------------------------------------------------------------------------

class PartBuilder:
    """Accumulates procedural geometry into a single mesh object with material indices."""

    def __init__(self, name: str, palette: dict[str, bpy.types.Material]):
        self.name = name
        self.palette = palette
        self.bm = bmesh.new()
        self.mat_order: list[str] = []
        self.mat_index: dict[str, int] = {}

    def _mat_idx(self, mat_key: str) -> int:
        if mat_key not in self.mat_index:
            self.mat_index[mat_key] = len(self.mat_order)
            self.mat_order.append(mat_key)
        return self.mat_index[mat_key]

    def _tag_faces(self, faces: Iterable[bmesh.types.BMFace], mat_key: str, smooth: bool = False) -> None:
        idx = self._mat_idx(mat_key)
        for f in faces:
            f.material_index = idx
            f.smooth = smooth

    def add_box(
        self,
        center: Sequence[float],
        size: Sequence[float],
        mat_key: str = "armor",
        rot_deg: Sequence[float] = (0.0, 0.0, 0.0),
        bevel: float = 0.0,
        bevel_segments: int = 1,
        smooth: bool = False,
    ) -> None:
        sx, sy, sz = size
        ret = bmesh.ops.create_cube(self.bm, size=1.0)
        verts = ret["verts"]
        bmesh.ops.scale(self.bm, vec=(sx, sy, sz), verts=verts)
        if bevel > 0.0:
            edges = list({e for v in verts for e in v.link_edges})
            bevel_ret = bmesh.ops.bevel(
                self.bm,
                geom=edges,
                offset=min(bevel, min(sx, sy, sz) * 0.42),
                offset_type="OFFSET",
                segments=bevel_segments,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            verts = [v for v in (set(verts) | set(bevel_ret.get("verts", []))) if v.is_valid]
        rot = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        xform = Matrix.Translation(center) @ rot
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        faces = {f for v in verts for f in v.link_faces}
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_prism(
        self,
        bottom_center: Sequence[float],
        bottom_xy: Sequence[float],
        top_xy: Sequence[float],
        height: float,
        top_offset_xy: Sequence[float] = (0.0, 0.0),
        mat_key: str = "armor",
        rot_deg: Sequence[float] = (0.0, 0.0, 0.0),
        bevel: float = 0.0,
        smooth: bool = False,
    ) -> None:
        """Tapered/sloped armored box (frustum) with flat bottom at bottom_center."""
        bx, by = bottom_xy[0] * 0.5, bottom_xy[1] * 0.5
        tx, ty = top_xy[0] * 0.5, top_xy[1] * 0.5
        ox, oy = top_offset_xy
        coords = [
            (-bx, -by, 0.0), (bx, -by, 0.0), (bx, by, 0.0), (-bx, by, 0.0),
            (-tx + ox, -ty + oy, height), (tx + ox, -ty + oy, height),
            (tx + ox, ty + oy, height), (-tx + ox, ty + oy, height),
        ]
        verts = [self.bm.verts.new(c) for c in coords]
        face_defs = [
            (0, 3, 2, 1), (4, 5, 6, 7),
            (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
        ]
        faces = [self.bm.faces.new([verts[i] for i in fd]) for fd in face_defs]
        if bevel > 0.0:
            edges = list({e for f in faces for e in f.edges})
            bevel_ret = bmesh.ops.bevel(
                self.bm,
                geom=edges,
                offset=bevel,
                offset_type="OFFSET",
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            verts = [v for v in (set(verts) | set(bevel_ret.get("verts", []))) if v.is_valid]
            faces = list({f for v in verts for f in v.link_faces})
        rot = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        xform = Matrix.Translation(bottom_center) @ rot
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_cylinder(
        self,
        center: Sequence[float],
        radius1: float,
        radius2: float,
        depth: float,
        segments: int = 12,
        mat_key: str = "gunmetal",
        rot_deg: Sequence[float] = (0.0, 0.0, 0.0),
        cap_ends: bool = True,
        smooth: bool = True,
    ) -> None:
        ret = bmesh.ops.create_cone(
            self.bm,
            cap_ends=cap_ends,
            cap_tris=False,
            segments=segments,
            radius1=radius1,
            radius2=radius2,
            depth=depth,
        )
        verts = ret["verts"]
        rot = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        xform = Matrix.Translation(center) @ rot
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        faces = {f for v in verts for f in v.link_faces}
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_sphere(
        self,
        center: Sequence[float],
        radius: float,
        scale: Sequence[float] = (1.0, 1.0, 1.0),
        segments: int = 12,
        ring_count: int = 8,
        mat_key: str = "armor",
        rot_deg: Sequence[float] = (0.0, 0.0, 0.0),
        smooth: bool = True,
    ) -> None:
        ret = bmesh.ops.create_uvsphere(
            self.bm, u_segments=segments, v_segments=ring_count, radius=radius
        )
        verts = ret["verts"]
        bmesh.ops.scale(self.bm, vec=scale, verts=verts)
        rot = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        xform = Matrix.Translation(center) @ rot
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        faces = {f for v in verts for f in v.link_faces}
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_capsule(
        self,
        p0: Sequence[float],
        p1: Sequence[float],
        r0: float,
        r1: float,
        segments: int = 10,
        mat_key: str = "cloth",
        smooth: bool = True,
    ) -> None:
        """Tapered limb segment from p0 to p1 with rounded ends."""
        v0 = Vector(p0)
        v1 = Vector(p1)
        delta = v1 - v0
        length = delta.length
        if length < 1e-5:
            return
        mid = (v0 + v1) * 0.5
        quat = Vector((0.0, 0.0, 1.0)).rotation_difference(delta.normalized())
        ret = bmesh.ops.create_cone(
            self.bm,
            cap_ends=True,
            cap_tris=False,
            segments=segments,
            radius1=r0,
            radius2=r1,
            depth=length,
        )
        verts = ret["verts"]
        xform = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        faces = {f for v in verts for f in v.link_faces}
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_extruded_poly(
        self,
        points_2d: Sequence[tuple[float, float]],
        thickness: float,
        axis: str = "Z",
        center: Sequence[float] = (0.0, 0.0, 0.0),
        mat_key: str = "armor",
        rot_deg: Sequence[float] = (0.0, 0.0, 0.0),
        bevel: float = 0.0,
        smooth: bool = False,
    ) -> None:
        """Extrude a 2D polygon along axis ('X', 'Y', or 'Z') centered at 0, then transform."""
        half = thickness * 0.5
        if axis == "Z":
            v0 = [self.bm.verts.new((u, v, -half)) for (u, v) in points_2d]
            v1 = [self.bm.verts.new((u, v, half)) for (u, v) in points_2d]
        elif axis == "X":
            v0 = [self.bm.verts.new((-half, u, v)) for (u, v) in points_2d]
            v1 = [self.bm.verts.new((half, u, v)) for (u, v) in points_2d]
        else:
            v0 = [self.bm.verts.new((u, -half, v)) for (u, v) in points_2d]
            v1 = [self.bm.verts.new((u, half, v)) for (u, v) in points_2d]
        n = len(points_2d)
        faces = [
            self.bm.faces.new(list(reversed(v0))),
            self.bm.faces.new(v1),
        ]
        for i in range(n):
            j = (i + 1) % n
            faces.append(self.bm.faces.new([v0[i], v0[j], v1[j], v1[i]]))
        verts = v0 + v1
        if bevel > 0.0:
            edges = list({e for f in faces for e in f.edges})
            bevel_ret = bmesh.ops.bevel(
                self.bm,
                geom=edges,
                offset=bevel,
                offset_type="OFFSET",
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            verts = [v for v in (set(verts) | set(bevel_ret.get("verts", []))) if v.is_valid]
            faces = list({f for v in verts for f in v.link_faces})
        rot = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix().to_4x4()
        xform = Matrix.Translation(center) @ rot
        bmesh.ops.transform(self.bm, matrix=xform, verts=verts)
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_loft(
        self,
        rings: Sequence[Sequence[tuple[float, float, float]]],
        mat_key: str = "armor",
        cap_start: bool = True,
        cap_end: bool = True,
        smooth: bool = True,
    ) -> None:
        """Loft a smooth or faceted tube through N cross-section rings of equal vertex count."""
        v_rings = [[self.bm.verts.new(pt) for pt in ring] for ring in rings]
        faces = []
        n = len(v_rings[0])
        for r in range(len(v_rings) - 1):
            a = v_rings[r]
            b = v_rings[r + 1]
            for i in range(n):
                j = (i + 1) % n
                faces.append(self.bm.faces.new([a[i], a[j], b[j], b[i]]))
        if cap_start and len(v_rings[0]) >= 3:
            faces.append(self.bm.faces.new(list(reversed(v_rings[0]))))
        if cap_end and len(v_rings[-1]) >= 3:
            faces.append(self.bm.faces.new(v_rings[-1]))
        self._tag_faces(faces, mat_key, smooth=smooth)

    def add_wheel(
        self,
        center: Sequence[float],
        radius: float,
        width: float,
        segments: int = 14,
        tire_mat: str = "rubber",
        hub_mat: str = "armor_dark",
    ) -> None:
        """Wheel aligned with axle along X."""
        self.add_cylinder(
            center, radius, radius, width, segments=segments,
            mat_key=tire_mat, rot_deg=(0.0, 90.0, 0.0), smooth=True,
        )
        # Hubcap rim protruding slightly on outer side
        sign = 1.0 if center[0] >= 0 else -1.0
        self.add_cylinder(
            (center[0] + sign * width * 0.14, center[1], center[2]),
            radius * 0.56, radius * 0.50, width * 0.85, segments=10,
            mat_key=hub_mat, rot_deg=(0.0, 90.0, 0.0), smooth=True,
        )

    def add_track_unit(
        self,
        x_center: float,
        y_front: float,
        y_rear: float,
        z_bottom: float,
        height: float,
        width: float,
        num_wheels: int = 6,
        add_links: bool = False,
    ) -> None:
        """Complete armored vehicle track assembly (tread loop + road wheels + sprockets + optional links)."""
        # Outer tread hull (chamfered front & rear)
        y_mid = (y_front + y_rear) * 0.5
        z_top = z_bottom + height
        z_mid = z_bottom + height * 0.5

        # Build 6-point side profile extruded by width along X
        x0 = x_center - width * 0.5
        x1 = x_center + width * 0.5
        chamfer = height * 0.42
        profile_yz = [
            (y_front + chamfer, z_bottom),
            (y_rear - chamfer, z_bottom),
            (y_rear, z_bottom + height * 0.55),
            (y_rear - chamfer * 0.4, z_top),
            (y_front + chamfer * 0.4, z_top),
            (y_front, z_bottom + height * 0.55),
        ]
        n = len(profile_yz)
        v_left = [self.bm.verts.new((x0, y, z)) for (y, z) in profile_yz]
        v_right = [self.bm.verts.new((x1, y, z)) for (y, z) in profile_yz]
        faces = [
            self.bm.faces.new(list(reversed(v_left))),
            self.bm.faces.new(v_right),
        ]
        for i in range(n):
            j = (i + 1) % n
            faces.append(self.bm.faces.new([v_left[i], v_left[j], v_right[j], v_right[i]]))
        self._tag_faces(faces, "rubber", smooth=False)

        # Optional sculpted track links / grouser pads along top, front, and rear slopes
        if add_links:
            link_thick = 0.045
            link_len = 0.14
            # Top run links (visible in front/rear/top gaps)
            y_top_s = y_front + chamfer * 0.45
            y_top_e = y_rear - chamfer * 0.45
            n_top = max(8, int(abs(y_top_e - y_top_s) / 0.34))
            for i in range(n_top):
                t = (i + 0.5) / n_top
                ly = y_top_s + (y_top_e - y_top_s) * t
                self.add_box((x_center, ly, z_top + link_thick * 0.4), (width * 1.04, link_len, link_thick), "gunmetal")
            # Front & rear sloped track links (highly visible from front/rear/3/4!)
            for (y0, z0), (y1, z1) in (
                ((y_front, z_bottom + height * 0.55), (y_front + chamfer, z_bottom)),
                ((y_front, z_bottom + height * 0.55), (y_front + chamfer * 0.4, z_top)),
                ((y_rear, z_bottom + height * 0.55), (y_rear - chamfer, z_bottom)),
                ((y_rear, z_bottom + height * 0.55), (y_rear - chamfer * 0.4, z_top)),
            ):
                ang = math.degrees(math.atan2(z1 - z0, y1 - y0))
                for t in (0.28, 0.72):
                    ly = y0 + (y1 - y0) * t
                    lz = z0 + (z1 - z0) * t
                    self.add_box((x_center, ly, lz), (width * 1.05, link_len, link_thick), "gunmetal", rot_deg=(ang, 0, 0))

        # Road wheels along bottom
        wheel_r = height * 0.36
        y_start = y_front + chamfer + wheel_r * 0.5
        y_end = y_rear - chamfer - wheel_r * 0.5
        for i in range(num_wheels):
            t = i / max(1, num_wheels - 1)
            wy = y_start + (y_end - y_start) * t
            self.add_wheel(
                (x_center, wy, z_bottom + wheel_r + 0.04),
                radius=wheel_r,
                width=width * 0.90,
                segments=10,
                tire_mat="rubber",
                hub_mat="gunmetal",
            )
        # Front idler & rear drive sprocket
        for sy in (y_front + chamfer * 0.55, y_rear - chamfer * 0.55):
            self.add_wheel(
                (x_center, sy, z_mid + height * 0.08),
                radius=height * 0.32,
                width=width * 0.92,
                segments=10,
                tire_mat="gunmetal",
                hub_mat="armor_dark",
            )

    def build_object(self, collection: bpy.types.Collection | None = None) -> bpy.types.Object:
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for key in self.mat_order:
            mesh.materials.append(self.palette[key])
        obj = bpy.data.objects.new(self.name, mesh)
        col = collection or bpy.context.scene.collection
        col.objects.link(obj)
        return obj


# ---------------------------------------------------------------------------
# UV unwrapping & Cycles baking to ONE shared PBR material with teamColor="alpha"
# ---------------------------------------------------------------------------

def _select_only(objs: Sequence[bpy.types.Object], active: bpy.types.Object | None = None) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active or (objs[0] if objs else None)


def unwrap_shared_atlas(objs: Sequence[bpy.types.Object], island_margin: float = 0.018) -> None:
    """Smart-UV-project all mesh objects together into a single non-overlapping 0..1 atlas."""
    _select_only(objs)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    with quiet_blender():
        bpy.ops.uv.smart_project(
            angle_limit=math.radians(60.0),
            island_margin=island_margin,
            area_weight=0.0,
            correct_aspect=True,
            scale_to_bounds=True,
        )
    bpy.ops.object.mode_set(mode="OBJECT")


def _create_image(name: str, size: int, colorspace: str = "sRGB", alpha: bool = True) -> bpy.types.Image:
    img = bpy.data.images.new(name=name, width=size, height=size, alpha=alpha, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.alpha_mode = "CHANNEL_PACKED"
    return img


def _set_bake_target_on_materials(mats: Iterable[bpy.types.Material], img: bpy.types.Image) -> None:
    for mat in mats:
        nt = mat.node_tree
        node = nt.nodes.get("_BakeTarget")
        if node is None:
            node = nt.nodes.new("ShaderNodeTexImage")
            node.name = "_BakeTarget"
        node.image = img
        for n in nt.nodes:
            n.select = False
        node.select = True
        nt.nodes.active = node


def _run_bake(objs: Sequence[bpy.types.Object], bake_type: str, margin: int = 6) -> None:
    _select_only(objs)
    scene = bpy.context.scene
    scene.render.bake.margin = margin
    scene.render.bake.margin_type = "EXTEND"
    scene.render.bake.use_clear = True
    scene.render.bake.use_pass_direct = False
    scene.render.bake.use_pass_indirect = False
    scene.render.bake.use_pass_color = True
    with quiet_blender():
        bpy.ops.object.bake(type=bake_type)


def _wire_emit_for_value(mats: Iterable[bpy.types.Material], mode: str) -> None:
    """Temporarily connect TeamMask, Metallic, or ScanAO to an Emission shader for exact baking."""
    for mat in mats:
        nt = mat.node_tree
        out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
        bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        emit = nt.nodes.get("_TempEmit")
        if emit is None:
            emit = nt.nodes.new("ShaderNodeEmission")
            emit.name = "_TempEmit"
        if mode == "restore":
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        elif mode == "team":
            val = nt.nodes["TeamMaskValue"].outputs[0]
            nt.links.new(val, emit.inputs["Color"])
            nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
        elif mode == "scan_ao":
            val = nt.nodes["ScanAOValue"].outputs[0]
            nt.links.new(val, emit.inputs["Color"])
            nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
        elif mode == "metallic":
            # Read whatever is linked to BSDF Metallic, or fallback to MetallicBakeSource
            m_in = bsdf.inputs["Metallic"]
            if m_in.is_linked:
                nt.links.new(m_in.links[0].from_socket, emit.inputs["Color"])
            else:
                nt.links.new(nt.nodes["MetallicBakeSource"].outputs[0], emit.inputs["Color"])
            nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])


def bake_to_single_material(
    objs: Sequence[bpy.types.Object],
    model_name: str,
    tex_size: int = 1024,
    ao_samples: int = 24,
    ao_strength: float = 0.58,
    scratch_dir: str | None = None,
) -> bpy.types.Material:
    """Bake Albedo+TeamAlpha (NO AO baked into base color), glTF ORM (R=AO, G=Roughness, B=Metallic),
    and Normal maps in Cycles for all objects, assign a single glTF-ready PBR material with
    teamColor="alpha" and occlusionTexture sharing the ORM image, and return it.
    """
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False

    # Add 1:1 meter UV_PBR layer for scanned PBR projection while keeping UVMap active for baking
    add_world_pbr_uv(objs, "UV_PBR")
    for o in objs:
        if o.type == "MESH":
            bake_uv = o.data.uv_layers.get("UVMap") or o.data.uv_layers[0]
            o.data.uv_layers.active = bake_uv
            bake_uv.active_render = True

    # Collect unique source materials
    src_mats = []
    for o in objs:
        for m in o.data.materials:
            if m and m not in src_mats:
                src_mats.append(m)

    # 1. Diffuse albedo (pure base color, NO AO)
    img_albedo = _create_image(f"{model_name}_albedo", tex_size, colorspace="sRGB", alpha=True)
    _set_bake_target_on_materials(src_mats, img_albedo)
    _run_bake(objs, "DIFFUSE", margin=8)

    # 2. Ambient Occlusion (Cycles geometry AO)
    scene.cycles.samples = ao_samples
    img_ao = _create_image(f"{model_name}_ao", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_ao)
    _run_bake(objs, "AO", margin=8)
    scene.cycles.samples = 8

    # 2b. Scanned micro-AO (via Emission)
    img_scan_ao = _create_image(f"{model_name}_scan_ao", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_scan_ao)
    _wire_emit_for_value(src_mats, "scan_ao")
    _run_bake(objs, "EMIT", margin=8)

    # 3. Team mask (via Emission)
    img_team = _create_image(f"{model_name}_team", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_team)
    _wire_emit_for_value(src_mats, "team")
    _run_bake(objs, "EMIT", margin=8)

    # 4. Metallic (via Emission)
    img_metal = _create_image(f"{model_name}_metal", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_metal)
    _wire_emit_for_value(src_mats, "metallic")
    _run_bake(objs, "EMIT", margin=8)
    _wire_emit_for_value(src_mats, "restore")

    # 5. Roughness
    img_rough = _create_image(f"{model_name}_rough", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_rough)
    _run_bake(objs, "ROUGHNESS", margin=8)

    # 6. Normal map (tangent space on UVMap, converting UV_PBR scanned normal maps cleanly)
    norm_size = max(256, tex_size // 2)
    img_normal = _create_image(f"{model_name}_normal", norm_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_normal)
    _run_bake(objs, "NORMAL", margin=8)

    # Remove temporary UV_PBR now that all passes are baked onto UVMap
    for o in objs:
        if o.type == "MESH" and "UV_PBR" in o.data.uv_layers:
            o.data.uv_layers.remove(o.data.uv_layers["UV_PBR"])

    # Pack TeamMask into Albedo Alpha (DO NOT multiply AO into RGB!)
    n_px = tex_size * tex_size
    alb_arr = np.empty(n_px * 4, dtype=np.float32)
    ao_arr = np.empty(n_px * 4, dtype=np.float32)
    scan_ao_arr = np.empty(n_px * 4, dtype=np.float32)
    team_arr = np.empty(n_px * 4, dtype=np.float32)
    rough_arr = np.empty(n_px * 4, dtype=np.float32)
    metal_arr = np.empty(n_px * 4, dtype=np.float32)

    img_albedo.pixels.foreach_get(alb_arr)
    img_ao.pixels.foreach_get(ao_arr)
    img_scan_ao.pixels.foreach_get(scan_ao_arr)
    img_team.pixels.foreach_get(team_arr)
    img_rough.pixels.foreach_get(rough_arr)
    img_metal.pixels.foreach_get(metal_arr)

    alb = alb_arr.reshape((n_px, 4))
    ao = ao_arr.reshape((n_px, 4))[:, 0]
    scan_ao = scan_ao_arr.reshape((n_px, 4))[:, 0]
    team = team_arr.reshape((n_px, 4))[:, 0]
    rough = rough_arr.reshape((n_px, 4))[:, 0]
    metal = metal_arr.reshape((n_px, 4))[:, 0]

    # How much of the team's colour each part takes: all on its panels, some on paint and cloth
    alb[:, 3] = np.clip(team, 0.0, 1.0)
    img_albedo.pixels.foreach_set(alb.ravel())

    # Pack glTF ORM: R=Occlusion (Cycles AO * scanned micro-AO), G=Roughness, B=Metallic
    combined_ao = np.clip(((1.0 - ao_strength) + ao_strength * np.clip(ao, 0.0, 1.0)) * np.clip(scan_ao, 0.0, 1.0), 0.0, 1.0)
    mr_size = norm_size
    img_mr = _create_image(f"{model_name}_orm", tex_size, colorspace="Non-Color", alpha=False)
    mr = np.zeros((n_px, 4), dtype=np.float32)
    mr[:, 0] = combined_ao
    mr[:, 1] = np.clip(rough, 0.04, 1.0)
    mr[:, 2] = np.clip(metal, 0.0, 1.0)
    mr[:, 3] = 1.0
    img_mr.pixels.foreach_set(mr.ravel())
    if mr_size != tex_size:
        img_mr.scale(mr_size, mr_size)

    # Pack images into .blend (or save to scratch if provided) so glTF exporter embeds PNGs cleanly
    if scratch_dir:
        os.makedirs(scratch_dir, exist_ok=True)
        for img, suffix in ((img_albedo, "albedo"), (img_mr, "orm"), (img_normal, "normal")):
            img.filepath_raw = os.path.join(scratch_dir, f"{model_name}_{suffix}.png")
            img.file_format = "PNG"
            img.save()
    else:
        for img in (img_albedo, img_mr, img_normal):
            img.pack()

    # Remove temporary bake images
    for tmp in (img_ao, img_scan_ao, img_team, img_metal, img_rough):
        bpy.data.images.remove(tmp)

    # Build final single glTF PBR material
    final_mat = bpy.data.materials.new(f"{model_name}_mat")
    final_mat.use_nodes = True
    # Custom property exported as glTF extras.teamColor = "alpha"
    final_mat["teamColor"] = "alpha"
    nt = final_mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (500, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (180, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_alb = nt.nodes.new("ShaderNodeTexImage")
    tex_alb.image = img_albedo
    tex_alb.location = (-260, 240)
    nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])
    # NOTE: Do NOT connect Alpha to BSDF Alpha; engine draws opaque and reads alpha for teamColor.

    tex_mr = nt.nodes.new("ShaderNodeTexImage")
    tex_mr.image = img_mr
    tex_mr.location = (-460, -40)
    sep_mr = nt.nodes.new("ShaderNodeSeparateColor")
    sep_mr.location = (-160, -40)
    nt.links.new(tex_mr.outputs["Color"], sep_mr.inputs["Color"])
    nt.links.new(sep_mr.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep_mr.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = _ensure_gltf_material_output_group()
    gltf_out.location = (180, -320)
    nt.links.new(sep_mr.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nrm = nt.nodes.new("ShaderNodeTexImage")
    tex_nrm.image = img_normal
    tex_nrm.location = (-460, -320)
    nrm_map = nt.nodes.new("ShaderNodeNormalMap")
    nrm_map.location = (-160, -320)
    nrm_map.inputs["Strength"].default_value = 0.85
    nt.links.new(tex_nrm.outputs["Color"], nrm_map.inputs["Color"])
    nt.links.new(nrm_map.outputs["Normal"], bsdf.inputs["Normal"])

    # Assign final material to all objects and purge source materials
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(final_mat)

    for m in src_mats:
        if m.users == 0:
            bpy.data.materials.remove(m)

    return final_mat


# ---------------------------------------------------------------------------
# Export GLB
# ---------------------------------------------------------------------------

def export_unit_glb(
    filepath: str,
    objs: Sequence[bpy.types.Object],
    export_animations: bool = False,
) -> None:
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    _select_only(objs)
    with quiet_blender():
        bpy.ops.export_scene.gltf(
            filepath=filepath,
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_extras=True,
            export_materials="EXPORT",
            export_image_format="AUTO",
            export_animations=export_animations,
            export_animation_mode="NLA_TRACKS" if export_animations else "ACTIONS",
            export_bake_animation=export_animations,
            export_anim_single_armature=True,
            export_optimize_animation_size=False,
        )


def count_triangles(objs: Sequence[bpy.types.Object]) -> int:
    total = 0
    for o in objs:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            total += len(o.data.loop_triangles)
    return total


# ---------------------------------------------------------------------------
# Contact sheet renderer (EEVEE, 4 views: low 3/4 front, low 3/4 rear, 50 deg game, 50 deg team tint)
# ---------------------------------------------------------------------------

def _scene_bounds(objs: Sequence[bpy.types.Object]) -> tuple[Vector, Vector]:
    bmin = Vector((1e9, 1e9, 1e9))
    bmax = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        if o.type != "MESH":
            continue
        for corner in o.bound_box:
            w = o.matrix_world @ Vector(corner)
            bmin.x = min(bmin.x, w.x)
            bmin.y = min(bmin.y, w.y)
            bmin.z = min(bmin.z, w.z)
            bmax.x = max(bmax.x, w.x)
            bmax.y = max(bmax.y, w.y)
            bmax.z = max(bmax.z, w.z)
    return bmin, bmax


def _setup_preview_lighting() -> list[bpy.types.Object]:
    created = []
    # Warm sun
    sun_data = bpy.data.lights.new("_PreviewSun", type="SUN")
    sun_data.energy = 3.8
    sun_data.color = (1.0, 0.96, 0.88)
    sun_obj = bpy.data.objects.new("_PreviewSun", sun_data)
    sun_obj.rotation_euler = (math.radians(48), math.radians(15), math.radians(38))
    bpy.context.scene.collection.objects.link(sun_obj)
    created.append(sun_obj)

    # Cool fill sun from opposite side
    fill_data = bpy.data.lights.new("_PreviewFill", type="SUN")
    fill_data.energy = 1.2
    fill_data.color = (0.72, 0.84, 1.0)
    fill_obj = bpy.data.objects.new("_PreviewFill", fill_data)
    fill_obj.rotation_euler = (math.radians(60), math.radians(-20), math.radians(-140))
    bpy.context.scene.collection.objects.link(fill_obj)
    created.append(fill_obj)

    # Neutral ground plane under model
    mesh = bpy.data.meshes.new("_PreviewGround")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40.0)
    bm.to_mesh(mesh)
    bm.free()
    gmat = bpy.data.materials.new("_PreviewGroundMat")
    gmat.use_nodes = True
    bsdf = gmat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.24, 0.27, 0.20, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.92
    mesh.materials.append(gmat)
    gobj = bpy.data.objects.new("_PreviewGround", mesh)
    gobj.location = (0.0, 0.0, -0.005)
    bpy.context.scene.collection.objects.link(gobj)
    created.append(gobj)

    world = bpy.context.scene.world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.38, 0.45, 0.54, 1.0)
        bg.inputs["Strength"].default_value = 0.75

    return created


TEAM_BLUE_SRGB = (0.16, 0.36, 0.72)
TEAM_ORANGE_SRGB = (1.0, 0.43, 0.05)


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _toggle_team_preview(
    mat: bpy.types.Material,
    enable: bool,
    team_srgb: tuple[float, float, float] = TEAM_BLUE_SRGB,
) -> None:
    """Apply exact in-engine team mix: final = mix(base, team * luminance(base), alpha)."""
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    tex_alb = next(n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image and "_albedo" in n.image.name)
    for node_name in ("_TeamPreviewMix", "_TeamPreviewMul", "_TeamPreviewLum"):
        old = nt.nodes.get(node_name)
        if old:
            nt.nodes.remove(old)
    if not enable:
        nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])
        return

    team_lin = tuple(_srgb_to_linear(c) for c in team_srgb)

    lum = nt.nodes.new("ShaderNodeRGBToBW")
    lum.name = "_TeamPreviewLum"
    nt.links.new(tex_alb.outputs["Color"], lum.inputs["Color"])

    mul = nt.nodes.new("ShaderNodeMix")
    mul.name = "_TeamPreviewMul"
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    mul.inputs["B"].default_value = (*team_lin, 1.0)
    nt.links.new(lum.outputs["Val"], mul.inputs["A"])

    mix = nt.nodes.new("ShaderNodeMix")
    mix.name = "_TeamPreviewMix"
    mix.data_type = "RGBA"
    nt.links.new(tex_alb.outputs["Alpha"], mix.inputs["Factor"])
    nt.links.new(tex_alb.outputs["Color"], mix.inputs["A"])
    nt.links.new(mul.outputs["Result"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])


def render_contact_sheet(
    objs: Sequence[bpy.types.Object],
    final_mat: bpy.types.Material,
    out_jpeg: str,
    tile_w: int = 800,
    tile_h: int = 450,
    ingame_jpeg: str | None = None,
) -> None:
    """Render 2x2 contact sheet (1600x900 JPEG) showing front, side, rear, and high 3/4
    in both real team colours (sRGB 0.16 0.36 0.72 and 1.0 0.43 0.05), plus optional
    in-game angle render (35 deg down, 40 m away) side-by-side in both team colours.
    """
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = tile_w
    scene.render.resolution_y = tile_h
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"

    bmin, bmax = _scene_bounds(objs)
    center = (bmin + bmax) * 0.5
    extents = bmax - bmin
    radius = max(extents.length * 0.5, 0.5)
    # Tall narrow silhouettes (infantry) need a bit more framing headroom in 16:9 tiles
    tall_pad = 1.38 if extents.z > max(extents.x, extents.y) * 1.25 else 1.0

    helpers = _setup_preview_lighting()
    cam_data = bpy.data.cameras.new("_PreviewCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("_PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    helpers.append(cam_obj)

    # Views: (azimuth_deg from -Y forward, elevation_deg, dist_mult, team_srgb)
    # TL: Front 3/4 (Blue), TR: Side profile (Blue), BL: Rear 3/4 (Orange), BR: High 3/4 (Orange)
    views = [
        (32.0, 16.0, 2.75, TEAM_BLUE_SRGB),
        (90.0, 10.0, 2.85, TEAM_BLUE_SRGB),
        (212.0, 18.0, 2.80, TEAM_ORANGE_SRGB),
        (35.0, 52.0, 3.05, TEAM_ORANGE_SRGB),
    ]

    tiles: list[np.ndarray] = []
    tmp_png = out_jpeg + ".tmp.png"
    os.makedirs(os.path.dirname(out_jpeg), exist_ok=True)

    def _render_view(az_deg: float, el_deg: float, dist: float, team_srgb: tuple[float, float, float]) -> np.ndarray:
        scene.render.image_settings.file_format = "PNG"
        _toggle_team_preview(final_mat, True, team_srgb)
        az = math.radians(az_deg)
        el = math.radians(el_deg)
        cam_pos = center + Vector((
            dist * math.cos(el) * math.sin(az),
            -dist * math.cos(el) * math.cos(az),
            dist * math.sin(el),
        ))
        cam_obj.location = cam_pos
        direction = (center - cam_pos).normalized()
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

        scene.render.filepath = tmp_png
        with quiet_blender():
            bpy.ops.render.render(write_still=True)

        img = bpy.data.images.load(tmp_png)
        buf = np.empty(tile_w * tile_h * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        bpy.data.images.remove(img)
        return buf.reshape((tile_h, tile_w, 4))

    for az_deg, el_deg, dist_mult, team_srgb in views:
        tiles.append(_render_view(az_deg, el_deg, radius * dist_mult * tall_pad, team_srgb))

    # Assemble 2x2 grid (Blender image Y=0 is bottom, so row 0 = bottom, row 1 = top)
    grid = np.zeros((tile_h * 2, tile_w * 2, 4), dtype=np.float32)
    grid[tile_h:, :tile_w, :] = tiles[0]  # Top-Left: Front 3/4 (Blue)
    grid[tile_h:, tile_w:, :] = tiles[1]  # Top-Right: Side (Blue)
    grid[:tile_h, :tile_w, :] = tiles[2]  # Bottom-Left: Rear 3/4 (Orange)
    grid[:tile_h, tile_w:, :] = tiles[3]  # Bottom-Right: High 3/4 (Orange)

    out_img = bpy.data.images.new("_ContactSheet", width=tile_w * 2, height=tile_h * 2, alpha=False)
    out_img.pixels.foreach_set(grid.ravel())
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88
    out_img.save_render(out_jpeg, scene=scene)
    bpy.data.images.remove(out_img)

    # Optional in-game angle render: 35 degrees down, 40 m away, side-by-side Blue | Orange
    if ingame_jpeg is None and out_jpeg.endswith("_sheet.jpg"):
        ingame_jpeg = out_jpeg[:-10] + "_ingame.jpg"
    if ingame_jpeg:
        t_blue = _render_view(35.0, 35.0, 40.0, TEAM_BLUE_SRGB)
        t_orange = _render_view(35.0, 35.0, 40.0, TEAM_ORANGE_SRGB)
        ig = np.zeros((tile_h, tile_w * 2, 4), dtype=np.float32)
        ig[:, :tile_w, :] = t_blue
        ig[:, tile_w:, :] = t_orange
        ig_img = bpy.data.images.new("_IngameView", width=tile_w * 2, height=tile_h, alpha=False)
        ig_img.pixels.foreach_set(ig.ravel())
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.quality = 88
        ig_img.save_render(ingame_jpeg, scene=scene)
        bpy.data.images.remove(ig_img)

    _toggle_team_preview(final_mat, False)
    if os.path.exists(tmp_png):
        os.remove(tmp_png)

    # Cleanup preview helpers
    for h in helpers:
        data = h.data
        bpy.data.objects.remove(h, do_unlink=True)
        if data and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Light):
                bpy.data.lights.remove(data)
            elif isinstance(data, bpy.types.Camera):
                bpy.data.cameras.remove(data)
