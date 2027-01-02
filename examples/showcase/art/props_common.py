"""Shared geometry, scanned CC0 PBR shading, Cycles baking (with glTF ORM), and GLB export helpers
for Bloodfront showcase static props.

Run via headless Blender:
    blender -b --factory-startup -P examples/showcase/art/props_buildings.py -- --textures-dir /tmp/bloodfront-pbr-scans

Expected layout inside --textures-dir (1K or 2K Poly Haven CC0 sets, JPG or PNG):
    <slug>/<slug>_diff_1k.{jpg,png}
    <slug>/<slug>_rough_1k.{jpg,png}
    <slug>/<slug>_nor_gl_1k.{jpg,png}
    <slug>/<slug>_ao_1k.{jpg,png}      (optional)
    <slug>/<slug>_metal_1k.{jpg,png}   (optional)
"""

from __future__ import annotations

import math
import os
import random
import sys
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Vector


ART_DIR = Path(__file__).resolve().parent
SHOWCASE_DIR = ART_DIR.parent
OUT_DIR = SHOWCASE_DIR / "page" / "public" / "assets" / "props"
DEFAULT_TEXTURES_DIR = Path(os.environ.get("BLOODFRONT_TEXTURES_DIR", "/tmp/bloodfront-pbr-scans"))

# Real-world tile dimensions (meters) for Poly Haven CC0 scans used by showcase props.
# Values match Poly Haven asset metadata (bricks ~22x7 cm, roof tiles ~30 cm).
SCAN_TILE_METERS: dict[str, float] = {
    "red_brick": 1.4,
    "painted_plaster_wall": 2.0,
    "clay_roof_tiles_02": 2.5,
    "roof_slates_02": 2.6,
    "weathered_brown_planks": 1.8,
    "bark_brown_02": 1.0,
    "pine_bark": 2.0,
    "rustic_stone_wall_02": 1.5,
    "hessian_230": 0.40,
    "green_metal_rust": 1.0,
    "rusty_metal_02": 1.0,
    "metal_plate": 0.5,
    "rubber_tiles": 2.0,
    "rough_linen": 0.35,
    "brown_leather": 0.4,
    "thatch_roof_angled": 0.65,
}


def resolve_textures_dir(args: dict[str, str]) -> Path:
    """Resolve the --textures-dir CLI argument (or BLOODFRONT_TEXTURES_DIR env var)."""
    raw = args.get("textures-dir") or args.get("textures_dir")
    path = Path(raw) if raw else DEFAULT_TEXTURES_DIR
    if not path.is_dir():
        raise FileNotFoundError(
            f"Scanned PBR textures directory not found: {path}\n"
            "Pass --textures-dir <dir> pointing to downloaded Poly Haven CC0 1K/2K texture folders."
        )
    return path


def _find_scan_map(textures_dir: Path, slug: str, map_suffix: str) -> Path | None:
    """Locate a Poly Haven map file inside <textures_dir>/<slug>/ (1k or 2k, jpg or png)."""
    folder = textures_dir / slug
    if not folder.is_dir():
        return None
    for res in ("1k", "2k"):
        for ext in ("jpg", "png", "jpeg"):
            cand = folder / f"{slug}_{map_suffix}_{res}.{ext}"
            if cand.is_file():
                return cand
    return None


def _load_scan_image(path: Path, colorspace: str) -> bpy.types.Image:
    """Load (or reuse) a scanned texture image with the requested colorspace."""
    key = str(path.resolve())
    for img in bpy.data.images:
        if img.filepath == key:
            img.colorspace_settings.name = colorspace
            return img
    img = bpy.data.images.load(key, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def add_world_pbr_uv(obj: bpy.types.Object, uv_name: str = "UV_PBR", rotate_90: bool = False) -> None:
    """Create a 1:1 meter slope-aligned world-space UV layer for artifact-free PBR & normal baking.

    On vertical walls +V points up (+Z) and +U runs horizontally.
    On pitched roofs +V runs up the slope and +U runs along the ridge (zero pitch stretch).
    """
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
            u = co.dot(u_axis)
            v = co.dot(v_axis)
            loop[uv_layer].uv = (v, -u) if rotate_90 else (u, v)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def parse_cli_args() -> dict[str, str]:
    """Parse key=value or --key value arguments after '--'."""
    argv = sys.argv
    if "--" not in argv:
        return {}
    raw = argv[argv.index("--") + 1 :]
    out: dict[str, str] = {}
    i = 0
    while i < len(raw):
        tok = raw[i]
        if tok.startswith("--"):
            key = tok[2:]
            if "=" in key:
                k, v = key.split("=", 1)
                out[k] = v
            elif i + 1 < len(raw) and not raw[i + 1].startswith("--"):
                out[key] = raw[i + 1]
                i += 1
            else:
                out[key] = "1"
        i += 1
    return out


def clear_scene() -> None:
    """Reset the Blender scene to a clean empty state."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.cycles.samples = 16
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 0
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 0
    scene.render.bake.use_clear = True
    scene.render.bake.margin = 4
    scene.render.bake.margin_type = "EXTEND"
    scene.view_settings.view_transform = "Standard"


def new_mesh_object(name: str, bm: bmesh.types.BMesh) -> bpy.types.Object:
    """Convert a BMesh into a scene object, fixing normals and removing degenerates."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def tri_count(obj: bpy.types.Object) -> int:
    """Return exact triangulated face count of a mesh object."""
    return sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)


def set_smooth_by_angle(obj: bpy.types.Object, angle_deg: float = 38.0) -> None:
    """Mark sharp edges by angle and shade faces smooth where below threshold."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    thresh = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            ang = e.calc_face_angle(0.0)
            e.smooth = ang < thresh
        else:
            e.smooth = False
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def set_flat_shading(obj: bpy.types.Object) -> None:
    for p in obj.data.polygons:
        p.use_smooth = False


def triangulate_object(obj: bpy.types.Object) -> None:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="BEAUTY")
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def smart_uv_unwrap(obj: bpy.types.Object, angle_limit_deg: float = 60.0, island_margin: float = 0.015) -> None:
    """Unwrap an object with margin-safe Smart UV Project."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(angle_limit_deg),
        island_margin=island_margin,
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    bpy.ops.object.mode_set(mode="OBJECT")


def ensure_material_slot(obj: bpy.types.Object, mat: bpy.types.Material) -> int:
    for idx, m in enumerate(obj.data.materials):
        if m == mat:
            return idx
    obj.data.materials.append(mat)
    return len(obj.data.materials) - 1


def add_box(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_index: int = 0,
    bevel: float = 0.0,
) -> list[bmesh.types.BMFace]:
    """Append an oriented box to bm and return its faces."""
    sx, sy, sz = size
    mat = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    mat = mat @ Matrix.Diagonal((sx, sy, sz, 1.0))
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = res["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_index
    if bevel > 0.0:
        edges = list({e for f in faces for e in f.edges})
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel,
            offset_type="OFFSET",
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        faces = list({f for v in bm.verts if v.is_valid for f in v.link_faces if f.material_index == mat_index})
    return faces


def add_tapered_cylinder(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    r0: float,
    r1: float,
    segments: int = 7,
    mat_index: int = 0,
    cap_ends: bool = True,
) -> list[bmesh.types.BMFace]:
    """Create a tapered tube between p0 and p1."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-5:
        return []
    mid = (p0 + p1) * 0.5
    z_dir = axis.normalized()
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(z_dir)
    mat = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=r0,
        radius2=r1,
        depth=length,
        matrix=mat,
    )
    verts = res["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_index
    return faces


def add_segmented_limb(
    bm: bmesh.types.BMesh,
    points: list[Vector],
    radii: list[float],
    segments: int = 6,
    mat_index: int = 0,
    cap_bottom: bool = True,
    cap_top: bool = True,
) -> list[bmesh.types.BMFace]:
    """Sweep a continuous closed ring along a 3D polyline (trunk or branch)."""
    if len(points) < 2:
        return []
    rings: list[list[bmesh.types.BMVert]] = []
    prev_up = Vector((1.0, 0.0, 0.0))
    for i, pt in enumerate(points):
        if i == 0:
            tangent = (points[1] - points[0]).normalized()
        elif i == len(points) - 1:
            tangent = (points[-1] - points[-2]).normalized()
        else:
            tangent = (points[i + 1] - points[i - 1]).normalized()
        if abs(tangent.dot(prev_up)) > 0.92:
            prev_up = Vector((0.0, 1.0, 0.0))
        side = tangent.cross(prev_up).normalized()
        up = side.cross(tangent).normalized()
        prev_up = up
        r = radii[i]
        ring: list[bmesh.types.BMVert] = []
        for s in range(segments):
            ang = (2.0 * math.pi * s) / segments
            vpos = pt + (side * math.cos(ang) + up * math.sin(ang)) * r
            ring.append(bm.verts.new(vpos))
        rings.append(ring)

    faces: list[bmesh.types.BMFace] = []
    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = mat_index
            faces.append(f)
    if cap_bottom and len(rings[0]) >= 3:
        f = bm.faces.new(tuple(reversed(rings[0])))
        f.material_index = mat_index
        faces.append(f)
    if cap_top and len(rings[-1]) >= 3:
        f = bm.faces.new(tuple(rings[-1]))
        f.material_index = mat_index
        faces.append(f)
    return faces


def add_displaced_clump(
    bm: bmesh.types.BMesh,
    center: Vector,
    radii: tuple[float, float, float],
    rng: random.Random,
    subdivisions: int = 1,
    jitter: float = 0.28,
    flatten_bottom: float = 0.45,
    mat_index: int = 1,
    rot_euler: tuple[float, float, float] | None = None,
) -> list[bmesh.types.BMFace]:
    """Create an organic sculpted 3D foliage clump (closed, solid, outward normals)."""
    res = bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0)
    verts = res["verts"]
    rot = Euler(
        rot_euler if rot_euler is not None else (rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), rng.uniform(0.0, math.tau)),
        "XYZ",
    ).to_matrix()
    rx, ry, rz = radii
    for v in verts:
        p = v.co.copy()
        # Directional lumpy displacement so clump is ragged and asymmetric, never a ball
        n = 1.0 + rng.uniform(-jitter, jitter)
        p.x *= rx * n
        p.y *= ry * n
        if p.z < 0.0:
            p.z *= rz * flatten_bottom * n
        else:
            p.z *= rz * n
        v.co = center + (rot @ p)
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_index
    return faces


# ---------------------------------------------------------------------------
# Procedural Cycles shader builders (for rich multi-material baking)
# ---------------------------------------------------------------------------

def _srgb_to_linear(c: tuple[float, float, float]) -> tuple[float, float, float, float]:
    def conv(v: float) -> float:
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (conv(c[0]), conv(c[1]), conv(c[2]), 1.0)


def _ensure_gltf_material_output_group() -> bpy.types.NodeTree:
    """Create or return the 'glTF Material Output' node group recognized by Blender's glTF exporter
    so the Red channel of our ORM texture is exported as material.occlusionTexture."""
    ng = bpy.data.node_groups.get("glTF Material Output")
    if ng is None:
        ng = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return ng


def make_scanned_material(
    name: str,
    textures_dir: Path,
    slug: str,
    tile_meters: float | None = None,
    uv_layer_name: str = "UV_PBR",
    uv_offset: tuple[float, float] = (0.0, 0.0),
    uv_rotation_deg: float = 0.0,
    tint_srgb: tuple[float, float, float] | None = None,
    tint_strength: float = 0.0,
    color_value: float = 1.0,
    color_saturation: float = 1.0,
    roughness_scale: float = 1.0,
    roughness_bias: float = 0.0,
    roughness_clamp: tuple[float, float] = (0.12, 0.98),
    metallic: float = 0.0,
    use_scan_metal: bool = True,
    normal_strength: float = 0.9,
    ground_dirt: float = 0.35,
    dirt_height: float = 1.4,
    dirt_srgb: tuple[float, float, float] = (0.18, 0.16, 0.12),
    ao_strength: float = 0.55,
    ao_distance: float = 1.2,
    edge_wear: float = 0.15,
    edge_srgb: tuple[float, float, float] | None = None,
    emissive_srgb: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> bpy.types.Material:
    """Create a Cycles material driven by a real scanned CC0 PBR set (Poly Haven 1K/2K).

    Projects at real-world scale via `uv_layer_name` (default 1:1 meter UV_PBR), layers
    edge wear, ground dirt, and per-building tinting, and keeps AO separate in BAKE_AO_OUT
    for glTF ORM packing (R=AO, G=Roughness, B=Metallic).
    """
    diff_path = _find_scan_map(textures_dir, slug, "diff")
    if diff_path is None:
        raise FileNotFoundError(
            f"Missing scanned diffuse map for '{slug}' in {textures_dir / slug} "
            f"(expected {slug}_diff_1k.jpg or _2k.jpg)"
        )
    rough_path = _find_scan_map(textures_dir, slug, "rough")
    nor_path = _find_scan_map(textures_dir, slug, "nor_gl")
    ao_path = _find_scan_map(textures_dir, slug, "ao")
    metal_path = _find_scan_map(textures_dir, slug, "metal") if use_scan_metal else None

    tile_m = tile_meters if tile_meters is not None else SCAN_TILE_METERS.get(slug, 1.0)
    scale = 1.0 / max(0.05, tile_m)

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    uv_node = nt.nodes.new("ShaderNodeUVMap")
    uv_node.uv_map = uv_layer_name

    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (uv_offset[0], uv_offset[1], 0.0)
    mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(uv_rotation_deg))
    mapping.inputs["Scale"].default_value = (scale, scale, 1.0)
    nt.links.new(uv_node.outputs["UV"], mapping.inputs["Vector"])

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    geom = nt.nodes.new("ShaderNodeNewGeometry")

    # 1. Scanned Base Color
    tex_diff = nt.nodes.new("ShaderNodeTexImage")
    tex_diff.image = _load_scan_image(diff_path, "sRGB")
    nt.links.new(mapping.outputs["Vector"], tex_diff.inputs["Vector"])
    color_sock = tex_diff.outputs["Color"]

    if abs(color_value - 1.0) > 1e-3 or abs(color_saturation - 1.0) > 1e-3:
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = color_saturation
        hsv.inputs["Value"].default_value = color_value
        nt.links.new(color_sock, hsv.inputs["Color"])
        color_sock = hsv.outputs["Color"]

    if tint_srgb is not None and tint_strength > 0.0:
        mix_tint = nt.nodes.new("ShaderNodeMix")
        mix_tint.data_type = "RGBA"
        mix_tint.blend_type = "MIX"
        mix_tint.inputs["Factor"].default_value = tint_strength
        nt.links.new(color_sock, mix_tint.inputs["A"])
        mix_tint.inputs["B"].default_value = _srgb_to_linear(tint_srgb)
        color_sock = mix_tint.outputs["Result"]

    # Edge wear via Geometry Pointiness
    if edge_wear > 0.0:
        prange = nt.nodes.new("ShaderNodeMapRange")
        prange.inputs["From Min"].default_value = 0.51
        prange.inputs["From Max"].default_value = 0.62
        prange.inputs["To Min"].default_value = 0.0
        prange.inputs["To Max"].default_value = edge_wear
        nt.links.new(geom.outputs["Pointiness"], prange.inputs["Value"])
        mix_edge = nt.nodes.new("ShaderNodeMix")
        mix_edge.data_type = "RGBA"
        nt.links.new(prange.outputs["Result"], mix_edge.inputs["Factor"])
        nt.links.new(color_sock, mix_edge.inputs["A"])
        ec = edge_srgb if edge_srgb is not None else (0.62, 0.59, 0.54)
        mix_edge.inputs["B"].default_value = _srgb_to_linear(ec)
        color_sock = mix_edge.outputs["Result"]

    # Ground dirt gradient along object Z
    dirt_fac_sock = None
    if ground_dirt > 0.0:
        sep_z = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tex_coord.outputs["Object"], sep_z.inputs["Vector"])
        z_map = nt.nodes.new("ShaderNodeMapRange")
        z_map.inputs["From Min"].default_value = 0.0
        z_map.inputs["From Max"].default_value = max(0.2, dirt_height)
        z_map.inputs["To Min"].default_value = ground_dirt
        z_map.inputs["To Max"].default_value = 0.0
        nt.links.new(sep_z.outputs["Z"], z_map.inputs["Value"])
        dirt_fac_sock = z_map.outputs["Result"]
        mix_dirt = nt.nodes.new("ShaderNodeMix")
        mix_dirt.data_type = "RGBA"
        nt.links.new(dirt_fac_sock, mix_dirt.inputs["Factor"])
        nt.links.new(color_sock, mix_dirt.inputs["A"])
        mix_dirt.inputs["B"].default_value = _srgb_to_linear(dirt_srgb)
        color_sock = mix_dirt.outputs["Result"]

    # 2. Scanned Roughness (+ subtle dirt lift)
    if rough_path is not None:
        tex_rough = nt.nodes.new("ShaderNodeTexImage")
        tex_rough.image = _load_scan_image(rough_path, "Non-Color")
        nt.links.new(mapping.outputs["Vector"], tex_rough.inputs["Vector"])
        r_ma = nt.nodes.new("ShaderNodeMath")
        r_ma.operation = "MULTIPLY_ADD"
        r_ma.inputs[1].default_value = roughness_scale
        r_ma.inputs[2].default_value = roughness_bias
        nt.links.new(tex_rough.outputs["Color"], r_ma.inputs[0])
        r_sock = r_ma.outputs["Value"]
    else:
        r_val = nt.nodes.new("ShaderNodeValue")
        r_val.outputs[0].default_value = max(0.1, min(0.98, 0.80 * roughness_scale + roughness_bias))
        r_sock = r_val.outputs[0]

    if dirt_fac_sock is not None:
        r_dirt = nt.nodes.new("ShaderNodeMath")
        r_dirt.operation = "MULTIPLY_ADD"
        r_dirt.inputs[1].default_value = 0.25
        nt.links.new(dirt_fac_sock, r_dirt.inputs[0])
        nt.links.new(r_sock, r_dirt.inputs[2])
        r_sock = r_dirt.outputs["Value"]

    r_clamp = nt.nodes.new("ShaderNodeClamp")
    r_clamp.inputs["Min"].default_value = roughness_clamp[0]
    r_clamp.inputs["Max"].default_value = roughness_clamp[1]
    nt.links.new(r_sock, r_clamp.inputs["Value"])
    rough_sock = r_clamp.outputs["Result"]

    # 3. Scanned Metallic (or scalar)
    if metal_path is not None and metallic > 0.0:
        tex_metal = nt.nodes.new("ShaderNodeTexImage")
        tex_metal.image = _load_scan_image(metal_path, "Non-Color")
        nt.links.new(mapping.outputs["Vector"], tex_metal.inputs["Vector"])
        m_mul = nt.nodes.new("ShaderNodeMath")
        m_mul.operation = "MULTIPLY"
        m_mul.use_clamp = True
        m_mul.inputs[1].default_value = metallic
        nt.links.new(tex_metal.outputs["Color"], m_mul.inputs[0])
        metal_sock = m_mul.outputs["Value"]
    else:
        m_val = nt.nodes.new("ShaderNodeValue")
        m_val.outputs[0].default_value = metallic
        metal_sock = m_val.outputs[0]

    # 4. Separate AO (Cycles geometry AO * scanned micro-AO, NEVER multiplied into Base Color)
    if ao_strength > 0.0:
        ao_node = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao_node.samples = 8
        ao_node.inputs["Distance"].default_value = ao_distance
        ao_range = nt.nodes.new("ShaderNodeMapRange")
        ao_range.inputs["From Min"].default_value = 0.0
        ao_range.inputs["From Max"].default_value = 1.0
        ao_range.inputs["To Min"].default_value = max(0.0, 1.0 - ao_strength)
        ao_range.inputs["To Max"].default_value = 1.0
        nt.links.new(ao_node.outputs["AO"], ao_range.inputs["Value"])
        ao_sock = ao_range.outputs["Result"]
    else:
        ao_const = nt.nodes.new("ShaderNodeValue")
        ao_const.outputs[0].default_value = 1.0
        ao_sock = ao_const.outputs[0]

    if ao_path is not None:
        tex_ao = nt.nodes.new("ShaderNodeTexImage")
        tex_ao.image = _load_scan_image(ao_path, "Non-Color")
        nt.links.new(mapping.outputs["Vector"], tex_ao.inputs["Vector"])
        ao_mul = nt.nodes.new("ShaderNodeMath")
        ao_mul.operation = "MULTIPLY"
        ao_mul.use_clamp = True
        nt.links.new(ao_sock, ao_mul.inputs[0])
        nt.links.new(tex_ao.outputs["Color"], ao_mul.inputs[1])
        ao_sock = ao_mul.outputs["Value"]

    # 5. Scanned Tangent-Space Normal Map (aligned with UV_PBR)
    if nor_path is not None and normal_strength > 0.0:
        tex_nor = nt.nodes.new("ShaderNodeTexImage")
        tex_nor.image = _load_scan_image(nor_path, "Non-Color")
        nt.links.new(mapping.outputs["Vector"], tex_nor.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.space = "TANGENT"
        nmap.uv_map = uv_layer_name
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # Reroutes for multi-pass ORM baker
    rr_albedo = nt.nodes.new("NodeReroute")
    rr_albedo.name = "BAKE_ALBEDO_OUT"
    nt.links.new(color_sock, rr_albedo.inputs[0])

    rr_ao = nt.nodes.new("NodeReroute")
    rr_ao.name = "BAKE_AO_OUT"
    nt.links.new(ao_sock, rr_ao.inputs[0])

    rr_rough = nt.nodes.new("NodeReroute")
    rr_rough.name = "BAKE_ROUGH_OUT"
    nt.links.new(rough_sock, rr_rough.inputs[0])

    rr_metal = nt.nodes.new("NodeReroute")
    rr_metal.name = "BAKE_METAL_OUT"
    nt.links.new(metal_sock, rr_metal.inputs[0])

    emit_col = nt.nodes.new("ShaderNodeRGB")
    emit_col.name = "BAKE_EMIT_OUT"
    emit_col.outputs[0].default_value = _srgb_to_linear(emissive_srgb)

    nt.links.new(rr_albedo.outputs[0], bsdf.inputs["Base Color"])
    nt.links.new(rr_rough.outputs[0], bsdf.inputs["Roughness"])
    nt.links.new(rr_metal.outputs[0], bsdf.inputs["Metallic"])
    nt.links.new(emit_col.outputs[0], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 1.0 if any(c > 0.001 for c in emissive_srgb) else 0.0
    return mat


def make_procedural_material(
    name: str,
    base_srgb: tuple[float, float, float],
    alt_srgb: tuple[float, float, float],
    roughness: float = 0.78,
    roughness_var: float = 0.14,
    metallic: float = 0.0,
    noise_scale: float = 6.0,
    detail: float = 6.0,
    bump_strength: float = 0.25,
    bump_distance: float = 0.04,
    ground_dirt: float = 0.35,
    dirt_height: float = 1.4,
    dirt_srgb: tuple[float, float, float] = (0.18, 0.16, 0.12),
    ao_strength: float = 0.45,
    ao_distance: float = 1.2,
    edge_wear: float = 0.15,
    edge_srgb: tuple[float, float, float] | None = None,
    pattern: str = "noise",
    brick_scale: float = 3.5,
    brick_mortar_srgb: tuple[float, float, float] = (0.36, 0.34, 0.30),
    wave_scale: float = 8.0,
    wave_axis: str = "Z",
    emissive_srgb: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> bpy.types.Material:
    """Create a rich procedural Cycles material with AO, edge wear, ground dirt, and bump.

    Stores custom node names 'BAKE_ALBEDO_OUT', 'BAKE_ROUGH_OUT', 'BAKE_METAL_OUT',
    'BAKE_EMIT_OUT' via reroutes so our multi-pass baker can bake a whole multi-material
    object into a single clean PBR texture atlas!
    """
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    geom = nt.nodes.new("ShaderNodeNewGeometry")

    # Primary color variation pattern
    mix_pat = nt.nodes.new("ShaderNodeMix")
    mix_pat.data_type = "RGBA"
    mix_pat.inputs["A"].default_value = _srgb_to_linear(base_srgb)
    mix_pat.inputs["B"].default_value = _srgb_to_linear(alt_srgb)

    if pattern == "brick":
        brick = nt.nodes.new("ShaderNodeTexBrick")
        brick.offset = 0.5
        brick.inputs["Color1"].default_value = _srgb_to_linear(base_srgb)
        brick.inputs["Color2"].default_value = _srgb_to_linear(alt_srgb)
        brick.inputs["Mortar"].default_value = _srgb_to_linear(brick_mortar_srgb)
        brick.inputs["Scale"].default_value = brick_scale
        brick.inputs["Mortar Size"].default_value = 0.025
        brick.inputs["Mortar Smooth"].default_value = 0.2
        brick.inputs["Brick Width"].default_value = 0.48
        brick.inputs["Row Height"].default_value = 0.22
        # Project using XY + Z so vertical walls show horizontal courses
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        add_xy = nt.nodes.new("ShaderNodeMath")
        add_xy.operation = "ADD"
        nt.links.new(tex_coord.outputs["Object"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["X"], add_xy.inputs[0])
        nt.links.new(sep.outputs["Y"], add_xy.inputs[1])
        nt.links.new(add_xy.outputs["Value"], comb.inputs["X"])
        nt.links.new(sep.outputs["Z"], comb.inputs["Y"])
        nt.links.new(comb.outputs["Vector"], brick.inputs["Vector"])

        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = noise_scale
        noise.inputs["Detail"].default_value = detail
        nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

        mix_b = nt.nodes.new("ShaderNodeMix")
        mix_b.data_type = "RGBA"
        mix_b.blend_type = "MULTIPLY"
        mix_b.inputs["Factor"].default_value = 0.28
        nt.links.new(brick.outputs["Color"], mix_b.inputs["A"])
        nt.links.new(noise.outputs["Color"], mix_b.inputs["B"])
        color_sock = mix_b.outputs["Result"]
        bump_sock = brick.outputs["Fac"]
        rough_noise_sock = noise.outputs["Fac"]
    elif pattern == "tiles":
        brick = nt.nodes.new("ShaderNodeTexBrick")
        brick.offset = 0.5
        brick.inputs["Color1"].default_value = _srgb_to_linear(base_srgb)
        brick.inputs["Color2"].default_value = _srgb_to_linear(alt_srgb)
        brick.inputs["Mortar"].default_value = _srgb_to_linear(brick_mortar_srgb)
        brick.inputs["Scale"].default_value = brick_scale
        brick.inputs["Mortar Size"].default_value = 0.03
        brick.inputs["Mortar Smooth"].default_value = 0.15
        brick.inputs["Brick Width"].default_value = 0.32
        brick.inputs["Row Height"].default_value = 0.28
        nt.links.new(tex_coord.outputs["Object"], brick.inputs["Vector"])

        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = noise_scale * 0.6
        noise.inputs["Detail"].default_value = detail
        nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

        mix_t = nt.nodes.new("ShaderNodeMix")
        mix_t.data_type = "RGBA"
        mix_t.blend_type = "MULTIPLY"
        mix_t.inputs["Factor"].default_value = 0.24
        nt.links.new(brick.outputs["Color"], mix_t.inputs["A"])
        nt.links.new(noise.outputs["Color"], mix_t.inputs["B"])
        color_sock = mix_t.outputs["Result"]
        bump_sock = brick.outputs["Fac"]
        rough_noise_sock = noise.outputs["Fac"]
    elif pattern == "wood":
        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.wave_type = "BANDS"
        wave.bands_direction = wave_axis
        wave.inputs["Scale"].default_value = wave_scale
        wave.inputs["Distortion"].default_value = 4.5
        wave.inputs["Detail"].default_value = detail
        nt.links.new(tex_coord.outputs["Object"], wave.inputs["Vector"])
        nt.links.new(wave.outputs["Fac"], mix_pat.inputs["Factor"])
        color_sock = mix_pat.outputs["Result"]
        bump_sock = wave.outputs["Fac"]
        rough_noise_sock = wave.outputs["Fac"]
    elif pattern == "birch":
        # Horizontal dark lenticels on pale bark
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = (1.2, 1.2, 9.0)
        nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 4.0
        noise.inputs["Detail"].default_value = 5.0
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])
        ramp = nt.nodes.new("ShaderNodeMapRange")
        ramp.inputs["From Min"].default_value = 0.44
        ramp.inputs["From Max"].default_value = 0.62
        nt.links.new(noise.outputs["Fac"], ramp.inputs["Value"])
        nt.links.new(ramp.outputs["Result"], mix_pat.inputs["Factor"])
        color_sock = mix_pat.outputs["Result"]
        bump_sock = noise.outputs["Fac"]
        rough_noise_sock = noise.outputs["Fac"]
    elif pattern == "foliage":
        vor = nt.nodes.new("ShaderNodeTexVoronoi")
        vor.inputs["Scale"].default_value = noise_scale
        nt.links.new(tex_coord.outputs["Object"], vor.inputs["Vector"])
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = noise_scale * 0.45
        noise.inputs["Detail"].default_value = detail
        nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
        m_fac = nt.nodes.new("ShaderNodeMath")
        m_fac.operation = "MULTIPLY_ADD"
        m_fac.inputs[1].default_value = 0.65
        nt.links.new(vor.outputs["Distance"], m_fac.inputs[0])
        nt.links.new(noise.outputs["Fac"], m_fac.inputs[2])
        clamp = nt.nodes.new("ShaderNodeMapRange")
        clamp.inputs["From Min"].default_value = 0.25
        clamp.inputs["From Max"].default_value = 1.15
        nt.links.new(m_fac.outputs["Value"], clamp.inputs["Value"])
        nt.links.new(clamp.outputs["Result"], mix_pat.inputs["Factor"])
        color_sock = mix_pat.outputs["Result"]
        bump_sock = vor.outputs["Distance"]
        rough_noise_sock = noise.outputs["Fac"]
    else:
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = noise_scale
        noise.inputs["Detail"].default_value = detail
        noise.inputs["Roughness"].default_value = 0.65
        nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
        nt.links.new(noise.outputs["Fac"], mix_pat.inputs["Factor"])
        color_sock = mix_pat.outputs["Result"]
        bump_sock = noise.outputs["Fac"]
        rough_noise_sock = noise.outputs["Fac"]

    # Edge wear via Geometry Pointiness
    if edge_wear > 0.0:
        prange = nt.nodes.new("ShaderNodeMapRange")
        prange.inputs["From Min"].default_value = 0.51
        prange.inputs["From Max"].default_value = 0.62
        prange.inputs["To Min"].default_value = 0.0
        prange.inputs["To Max"].default_value = edge_wear
        nt.links.new(geom.outputs["Pointiness"], prange.inputs["Value"])
        mix_edge = nt.nodes.new("ShaderNodeMix")
        mix_edge.data_type = "RGBA"
        nt.links.new(prange.outputs["Result"], mix_edge.inputs["Factor"])
        nt.links.new(color_sock, mix_edge.inputs["A"])
        ec = edge_srgb if edge_srgb is not None else tuple(min(1.0, c * 1.25 + 0.05) for c in base_srgb)
        mix_edge.inputs["B"].default_value = _srgb_to_linear(ec)
        color_sock = mix_edge.outputs["Result"]

    # Ground dirt gradient along Z (object space Z = height above ground)
    if ground_dirt > 0.0:
        sep_z = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(tex_coord.outputs["Object"], sep_z.inputs["Vector"])
        z_map = nt.nodes.new("ShaderNodeMapRange")
        z_map.inputs["From Min"].default_value = 0.0
        z_map.inputs["From Max"].default_value = max(0.2, dirt_height)
        z_map.inputs["To Min"].default_value = ground_dirt
        z_map.inputs["To Max"].default_value = 0.0
        nt.links.new(sep_z.outputs["Z"], z_map.inputs["Value"])
        mix_dirt = nt.nodes.new("ShaderNodeMix")
        mix_dirt.data_type = "RGBA"
        nt.links.new(z_map.outputs["Result"], mix_dirt.inputs["Factor"])
        nt.links.new(color_sock, mix_dirt.inputs["A"])
        mix_dirt.inputs["B"].default_value = _srgb_to_linear(dirt_srgb)
        color_sock = mix_dirt.outputs["Result"]

    # Separate Cycles Ambient Occlusion for glTF ORM (R channel); do NOT multiply into Base Color
    if ao_strength > 0.0:
        ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao.samples = 8
        ao.inputs["Distance"].default_value = ao_distance
        ao_range = nt.nodes.new("ShaderNodeMapRange")
        ao_range.inputs["From Min"].default_value = 0.0
        ao_range.inputs["From Max"].default_value = 1.0
        ao_range.inputs["To Min"].default_value = max(0.0, 1.0 - ao_strength)
        ao_range.inputs["To Max"].default_value = 1.0
        nt.links.new(ao.outputs["AO"], ao_range.inputs["Value"])
        ao_sock = ao_range.outputs["Result"]
    else:
        ao_const = nt.nodes.new("ShaderNodeValue")
        ao_const.outputs[0].default_value = 1.0
        ao_sock = ao_const.outputs[0]

    # Roughness variation
    r_map = nt.nodes.new("ShaderNodeMapRange")
    r_map.inputs["From Min"].default_value = 0.0
    r_map.inputs["From Max"].default_value = 1.0
    r_map.inputs["To Min"].default_value = max(0.08, roughness - roughness_var)
    r_map.inputs["To Max"].default_value = min(0.98, roughness + roughness_var)
    nt.links.new(rough_noise_sock, r_map.inputs["Value"])

    # Bump -> Normal
    if bump_strength > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = bump_distance
        nt.links.new(bump_sock, bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    # Reroutes for multi-pass baker
    rr_albedo = nt.nodes.new("NodeReroute")
    rr_albedo.name = "BAKE_ALBEDO_OUT"
    nt.links.new(color_sock, rr_albedo.inputs[0])

    rr_ao = nt.nodes.new("NodeReroute")
    rr_ao.name = "BAKE_AO_OUT"
    nt.links.new(ao_sock, rr_ao.inputs[0])

    rr_rough = nt.nodes.new("NodeReroute")
    rr_rough.name = "BAKE_ROUGH_OUT"
    nt.links.new(r_map.outputs["Result"], rr_rough.inputs[0])

    metal_val = nt.nodes.new("ShaderNodeValue")
    metal_val.name = "BAKE_METAL_OUT"
    metal_val.outputs[0].default_value = metallic

    emit_col = nt.nodes.new("ShaderNodeRGB")
    emit_col.name = "BAKE_EMIT_OUT"
    emit_col.outputs[0].default_value = _srgb_to_linear(emissive_srgb)

    nt.links.new(rr_albedo.outputs[0], bsdf.inputs["Base Color"])
    nt.links.new(rr_rough.outputs[0], bsdf.inputs["Roughness"])
    nt.links.new(metal_val.outputs[0], bsdf.inputs["Metallic"])
    nt.links.new(emit_col.outputs[0], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 1.0 if any(c > 0.001 for c in emissive_srgb) else 0.0
    return mat


def _bake_pass_to_image(
    obj: bpy.types.Object,
    img_name: str,
    size: int,
    colorspace: str,
    bake_type: str,
    wire_fn,
    samples: int = 16,
) -> bpy.types.Image:
    """Wire each material on obj using wire_fn(nt, out_node), bake, and return the image."""
    img = bpy.data.images.new(img_name, width=size, height=size, alpha=False, float_buffer=False)
    img.colorspace_settings.name = colorspace
    if colorspace == "Non-Color":
        if bake_type == "NORMAL":
            img.generated_color = (0.5, 0.5, 1.0, 1.0)
        else:
            img.generated_color = (1.0, 0.8, 0.0, 1.0)
    else:
        img.generated_color = (0.0, 0.0, 0.0, 1.0)

    temp_nodes: list[tuple[bpy.types.NodeTree, list[bpy.types.Node]]] = []
    for mat in obj.data.materials:
        if mat is None or not mat.use_nodes:
            continue
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if out is None:
            continue
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = img
        for n in nt.nodes:
            n.select = False
        tex_node.select = True
        nt.nodes.active = tex_node
        created = [tex_node]
        extra = wire_fn(nt, out)
        if extra:
            created.extend(extra)
        temp_nodes.append((nt, created))

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.context.scene.cycles.samples = samples
    bpy.ops.object.bake(type=bake_type)

    # Restore original Principled BSDF surface links and clean temp nodes
    for nt, created in temp_nodes:
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if out is not None and bsdf is not None:
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        for n in created:
            if n.name in nt.nodes:
                nt.nodes.remove(n)

    img.pack()
    return img


def bake_to_single_pbr_material(
    obj: bpy.types.Object,
    name: str,
    albedo_size: int = 512,
    data_size: int = 512,
    bake_normal: bool = True,
    bake_mr: bool = True,
    bake_emissive: bool = False,
    samples: int = 16,
) -> dict[str, bpy.types.Image]:
    """Bake a multi-material object into ONE clean Principled BSDF PBR material with glTF ORM.

    Returns dict of baked images {'albedo', 'normal', 'mr', 'emissive'}.
    AO is NOT multiplied into albedo; it is baked into the Red channel of 'mr' (ORM).
    """
    # Ensure a 1:1 meter UV_PBR layer exists for scanned materials while keeping UVMap active for baking
    created_pbr_uv = False
    if "UV_PBR" not in obj.data.uv_layers:
        add_world_pbr_uv(obj, "UV_PBR")
        created_pbr_uv = True
    bake_uv = obj.data.uv_layers.get("UVMap") or obj.data.uv_layers[0]
    obj.data.uv_layers.active = bake_uv
    bake_uv.active_render = True

    images: dict[str, bpy.types.Image] = {}

    # 1. Albedo (pure base color, NO AO baked in)
    def wire_albedo(nt, out):
        rr = nt.nodes.get("BAKE_ALBEDO_OUT")
        if rr is None:
            return []
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(rr.outputs[0], em.inputs["Color"])
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return [em]

    images["albedo"] = _bake_pass_to_image(
        obj, f"{name}_albedo", albedo_size, "sRGB", "EMIT", wire_albedo, samples=4
    )

    # 2. Normal map (tangent space on UVMap, converting UV_PBR scanned normal maps cleanly)
    if bake_normal:
        images["normal"] = _bake_pass_to_image(
            obj, f"{name}_normal", data_size, "Non-Color", "NORMAL", lambda nt, out: [], samples=4
        )

    # 3. ORM: R=Occlusion (Cycles AO * scan AO), G=Roughness, B=Metallic
    if bake_mr:
        def wire_orm(nt, out):
            rr_ao = nt.nodes.get("BAKE_AO_OUT")
            rr_r = nt.nodes.get("BAKE_ROUGH_OUT")
            rr_m = nt.nodes.get("BAKE_METAL_OUT")
            if rr_r is None or rr_m is None:
                return []
            comb = nt.nodes.new("ShaderNodeCombineColor")
            if rr_ao is not None:
                nt.links.new(rr_ao.outputs[0], comb.inputs["Red"])
            else:
                comb.inputs["Red"].default_value = 1.0
            nt.links.new(rr_r.outputs[0], comb.inputs["Green"])
            nt.links.new(rr_m.outputs[0], comb.inputs["Blue"])
            em = nt.nodes.new("ShaderNodeEmission")
            nt.links.new(comb.outputs["Color"], em.inputs["Color"])
            nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
            return [comb, em]

        images["mr"] = _bake_pass_to_image(
            obj, f"{name}_orm", data_size, "Non-Color", "EMIT", wire_orm, samples=samples
        )

    # 4. Emissive map (optional, for windows / lamps)
    if bake_emissive:
        def wire_emit(nt, out):
            rr_e = nt.nodes.get("BAKE_EMIT_OUT")
            if rr_e is None:
                return []
            em = nt.nodes.new("ShaderNodeEmission")
            nt.links.new(rr_e.outputs[0], em.inputs["Color"])
            nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
            return [em]

        images["emissive"] = _bake_pass_to_image(
            obj, f"{name}_emissive", data_size, "sRGB", "EMIT", wire_emit, samples=4
        )

    # Remove temporary UV_PBR so exported GLB has only the single clean UVMap
    if created_pbr_uv and "UV_PBR" in obj.data.uv_layers:
        obj.data.uv_layers.remove(obj.data.uv_layers["UV_PBR"])

    apply_baked_pbr_material(obj, name, images)
    return images


def apply_baked_pbr_material(
    obj: bpy.types.Object,
    name: str,
    images: dict[str, bpy.types.Image],
    default_roughness: float = 0.82,
    default_metallic: float = 0.0,
) -> bpy.types.Material:
    """Replace all material slots on obj with one clean PBR material using baked images.

    When 'mr' is present, wires R -> glTF Material Output.Occlusion, G -> Roughness, B -> Metallic
    so glTF exports one shared ORM image for both metallicRoughnessTexture and occlusionTexture.
    """
    mat = bpy.data.materials.new(name=f"{name}_mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = default_roughness
    bsdf.inputs["Metallic"].default_value = default_metallic
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if "albedo" in images:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = images["albedo"]
        nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])

    if "mr" in images:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = images["mr"]
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(t.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

        gltf_out = nt.nodes.new("ShaderNodeGroup")
        gltf_out.node_tree = _ensure_gltf_material_output_group()
        nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    if "normal" in images:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = images["normal"]
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(t.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if "emissive" in images:
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = images["emissive"]
        nt.links.new(t.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0

    obj.data.materials.clear()
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.material_index = 0
    return mat


def export_glb(
    obj: bpy.types.Object,
    out_path: Path,
    max_tris: int,
    already_triangulated: bool = False,
) -> tuple[int, int]:
    """Export a single mesh object to GLB (AUTO/PNG for lossless ORM & normal before KTX2, +Y up)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not already_triangulated:
        triangulate_object(obj)
    tris = tri_count(obj)
    if tris > max_tris:
        raise RuntimeError(f"{obj.name}: {tris} triangles exceeds budget {max_tris}")

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_animations=False,
    )
    size_bytes = out_path.stat().st_size
    print(f"OK {out_path.name}: {tris}/{max_tris} tris, {size_bytes / 1024:.1f} KB")
    return tris, size_bytes
