"""Shared geometry, procedural shading, Cycles baking, and GLB export helpers
for Bloodfront showcase static props.

Run via headless Blender:
    blender -b --factory-startup -P examples/showcase/art/props_trees.py
"""

from __future__ import annotations

import math
import os
import random
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector


ART_DIR = Path(__file__).resolve().parent
SHOWCASE_DIR = ART_DIR.parent
OUT_DIR = SHOWCASE_DIR / "page" / "public" / "assets" / "props"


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

    # Multiply in Cycles Ambient Occlusion
    if ao_strength > 0.0:
        ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao.samples = 8
        ao.inputs["Distance"].default_value = ao_distance
        ao_mix = nt.nodes.new("ShaderNodeMix")
        ao_mix.data_type = "RGBA"
        ao_mix.blend_type = "MULTIPLY"
        ao_mix.inputs["Factor"].default_value = ao_strength
        nt.links.new(color_sock, ao_mix.inputs["A"])
        nt.links.new(ao.outputs["Color"], ao_mix.inputs["B"])
        color_sock = ao_mix.outputs["Result"]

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
    """Bake a multi-material procedural object into ONE clean Principled BSDF PBR material.

    Returns dict of baked images {'albedo', 'normal', 'mr', 'emissive'}.
    """
    images: dict[str, bpy.types.Image] = {}

    # 1. Albedo (with Cycles AO baked in via Emission pass)
    def wire_albedo(nt, out):
        rr = nt.nodes.get("BAKE_ALBEDO_OUT")
        if rr is None:
            return []
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(rr.outputs[0], em.inputs["Color"])
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return [em]

    images["albedo"] = _bake_pass_to_image(
        obj, f"{name}_albedo", albedo_size, "sRGB", "EMIT", wire_albedo, samples=samples
    )

    # 2. Normal map (tangent space from Principled BSDF bump)
    if bake_normal:
        images["normal"] = _bake_pass_to_image(
            obj, f"{name}_normal", data_size, "Non-Color", "NORMAL", lambda nt, out: [], samples=4
        )

    # 3. Metallic-Roughness (R=1, G=Roughness, B=Metallic)
    if bake_mr:
        def wire_mr(nt, out):
            rr_r = nt.nodes.get("BAKE_ROUGH_OUT")
            rr_m = nt.nodes.get("BAKE_METAL_OUT")
            if rr_r is None or rr_m is None:
                return []
            comb = nt.nodes.new("ShaderNodeCombineColor")
            comb.inputs["Red"].default_value = 1.0
            nt.links.new(rr_r.outputs[0], comb.inputs["Green"])
            nt.links.new(rr_m.outputs[0], comb.inputs["Blue"])
            em = nt.nodes.new("ShaderNodeEmission")
            nt.links.new(comb.outputs["Color"], em.inputs["Color"])
            nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
            return [comb, em]

        images["mr"] = _bake_pass_to_image(
            obj, f"{name}_mr", data_size, "Non-Color", "EMIT", wire_mr, samples=4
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

    apply_baked_pbr_material(obj, name, images)
    return images


def apply_baked_pbr_material(
    obj: bpy.types.Object,
    name: str,
    images: dict[str, bpy.types.Image],
    default_roughness: float = 0.82,
    default_metallic: float = 0.0,
) -> bpy.types.Material:
    """Replace all material slots on obj with one clean PBR material using baked images."""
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
    """Export a single mesh object to GLB (JPEG 85 textures, +Y up) and validate triangle cap."""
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
        export_image_format="JPEG",
        export_jpeg_quality=85,
        export_animations=False,
    )
    size_bytes = out_path.stat().st_size
    print(f"OK {out_path.name}: {tris}/{max_tris} tris, {size_bytes / 1024:.1f} KB")
    return tris, size_bytes
