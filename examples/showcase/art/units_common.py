"""Shared Blender 5.2 procedural modeling, Cycles baking, glTF export, and contact-sheet helpers
for Bloodfront showcase unit assets.

Run via headless Blender only:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P <script>
"""

from __future__ import annotations

import math
import os
import sys
from contextlib import contextmanager
from typing import Iterable, Sequence

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector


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
# Procedural source materials (used before baking to a single atlas material)
# ---------------------------------------------------------------------------

def _make_source_material(
    name: str,
    base_rgb: tuple[float, float, float],
    roughness: float = 0.62,
    metallic: float = 0.15,
    edge_wear: float = 0.18,
    dirt_strength: float = 0.45,
    dirt_height: float = 0.9,
    panel_scale: float = 4.5,
    panel_bump: float = 0.12,
    noise_scale: float = 14.0,
    noise_variation: float = 0.08,
    team_mask: float = 0.0,
) -> bpy.types.Material:
    """Create a rich procedural Cycles material with edge wear, ground dirt, panel micro-detail,
    and a custom 'TeamMask' value node (0 to 1) for baking the team-color alpha channel.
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

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-900, 0)

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (-900, -260)

    # Micro surface variation (noise)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.location = (-600, 220)
    noise.inputs["Scale"].default_value = noise_scale
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    # Panel / brick-like subtle seam lines in object space
    brick = nt.nodes.new("ShaderNodeTexBrick")
    brick.location = (-600, -40)
    brick.offset = 0.5
    brick.inputs["Scale"].default_value = panel_scale
    brick.inputs["Mortar Size"].default_value = 0.014
    brick.inputs["Mortar Smooth"].default_value = 0.25
    brick.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
    brick.inputs["Color2"].default_value = (0.93, 0.93, 0.93, 1.0)
    brick.inputs["Mortar"].default_value = (0.35, 0.35, 0.35, 1.0)
    nt.links.new(tex_coord.outputs["Object"], brick.inputs["Vector"])

    # Base color + subtle noise modulation
    col_a = (
        max(0.0, base_rgb[0] * (1.0 - noise_variation)),
        max(0.0, base_rgb[1] * (1.0 - noise_variation)),
        max(0.0, base_rgb[2] * (1.0 - noise_variation)),
        1.0,
    )
    col_b = (
        min(1.0, base_rgb[0] * (1.0 + noise_variation)),
        min(1.0, base_rgb[1] * (1.0 + noise_variation)),
        min(1.0, base_rgb[2] * (1.0 + noise_variation)),
        1.0,
    )
    mix_noise = nt.nodes.new("ShaderNodeMix")
    mix_noise.data_type = "RGBA"
    mix_noise.location = (-320, 220)
    mix_noise.inputs["A"].default_value = col_a
    mix_noise.inputs["B"].default_value = col_b
    nt.links.new(noise.outputs["Fac"], mix_noise.inputs["Factor"])

    # Multiply subtle panel seam darkening
    mix_panel = nt.nodes.new("ShaderNodeMix")
    mix_panel.data_type = "RGBA"
    mix_panel.blend_type = "MULTIPLY"
    mix_panel.location = (-100, 220)
    mix_panel.inputs["Factor"].default_value = 0.22 if panel_bump > 0.0 else 0.0
    nt.links.new(mix_noise.outputs["Result"], mix_panel.inputs["A"])
    nt.links.new(brick.outputs["Color"], mix_panel.inputs["B"])

    # Edge wear via Pointiness (brighter desaturated metallic edge)
    ramp_edge = nt.nodes.new("ShaderNodeValToRGB")
    ramp_edge.location = (-320, -260)
    ramp_edge.color_ramp.elements[0].position = 0.515
    ramp_edge.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    ramp_edge.color_ramp.elements[1].position = 0.58
    ramp_edge.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    nt.links.new(geom.outputs["Pointiness"], ramp_edge.inputs["Fac"])

    edge_scale = nt.nodes.new("ShaderNodeMath")
    edge_scale.operation = "MULTIPLY"
    edge_scale.location = (-60, -260)
    edge_scale.inputs[1].default_value = edge_wear
    nt.links.new(ramp_edge.outputs["Color"], edge_scale.inputs[0])

    mix_edge = nt.nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    mix_edge.location = (120, 220)
    wear_rgb = (
        min(1.0, base_rgb[0] * 1.45 + 0.14),
        min(1.0, base_rgb[1] * 1.45 + 0.14),
        min(1.0, base_rgb[2] * 1.45 + 0.14),
        1.0,
    )
    mix_edge.inputs["B"].default_value = wear_rgb
    nt.links.new(edge_scale.outputs["Value"], mix_edge.inputs["Factor"])
    nt.links.new(mix_panel.outputs["Result"], mix_edge.inputs["A"])

    # Ground dirt gradient (stronger near Z = 0)
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep_xyz.location = (-600, -440)
    nt.links.new(geom.outputs["Position"], sep_xyz.inputs["Vector"])

    map_dirt = nt.nodes.new("ShaderNodeMapRange")
    map_dirt.location = (-360, -440)
    map_dirt.clamp = True
    map_dirt.inputs["From Min"].default_value = 0.0
    map_dirt.inputs["From Max"].default_value = max(0.05, dirt_height)
    map_dirt.inputs["To Min"].default_value = dirt_strength
    map_dirt.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_xyz.outputs["Z"], map_dirt.inputs["Value"])

    dirt_mod = nt.nodes.new("ShaderNodeMath")
    dirt_mod.operation = "MULTIPLY"
    dirt_mod.location = (-120, -440)
    nt.links.new(map_dirt.outputs["Result"], dirt_mod.inputs[0])
    nt.links.new(noise.outputs["Fac"], dirt_mod.inputs[1])

    mix_dirt = nt.nodes.new("ShaderNodeMix")
    mix_dirt.data_type = "RGBA"
    mix_dirt.location = (340, 220)
    mix_dirt.inputs["B"].default_value = (0.12, 0.10, 0.07, 1.0)
    nt.links.new(dirt_mod.outputs["Value"], mix_dirt.inputs["Factor"])
    nt.links.new(mix_edge.outputs["Result"], mix_dirt.inputs["A"])
    nt.links.new(mix_dirt.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: base + dirt raises roughness, edge wear lowers roughness
    rough_base = nt.nodes.new("ShaderNodeMath")
    rough_base.operation = "ADD"
    rough_base.use_clamp = True
    rough_base.location = (120, -40)
    rough_base.inputs[0].default_value = roughness
    nt.links.new(dirt_mod.outputs["Value"], rough_base.inputs[1])

    rough_noise = nt.nodes.new("ShaderNodeMapRange")
    rough_noise.location = (-120, 40)
    rough_noise.inputs["From Min"].default_value = 0.0
    rough_noise.inputs["From Max"].default_value = 1.0
    rough_noise.inputs["To Min"].default_value = -0.07
    rough_noise.inputs["To Max"].default_value = 0.07
    nt.links.new(noise.outputs["Fac"], rough_noise.inputs["Value"])

    rough_final = nt.nodes.new("ShaderNodeMath")
    rough_final.operation = "ADD"
    rough_final.use_clamp = True
    rough_final.location = (340, -40)
    nt.links.new(rough_base.outputs["Value"], rough_final.inputs[0])
    nt.links.new(rough_noise.outputs["Result"], rough_final.inputs[1])
    nt.links.new(rough_final.outputs["Value"], bsdf.inputs["Roughness"])

    # Metallic: base + slight increase on worn edges
    metal_val = nt.nodes.new("ShaderNodeMath")
    metal_val.operation = "ADD"
    metal_val.use_clamp = True
    metal_val.location = (340, -220)
    metal_val.inputs[0].default_value = metallic
    nt.links.new(edge_scale.outputs["Value"], metal_val.inputs[1])
    nt.links.new(metal_val.outputs["Value"], bsdf.inputs["Metallic"])

    # Bump: subtle panel mortar + fine surface grain
    if panel_bump > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.location = (340, -380)
        bump.inputs["Strength"].default_value = panel_bump
        bump.inputs["Distance"].default_value = 0.015
        nt.links.new(brick.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    # Store custom nodes for baking passes
    tm_node = nt.nodes.new("ShaderNodeValue")
    tm_node.name = "TeamMaskValue"
    tm_node.outputs[0].default_value = team_mask
    tm_node.location = (340, -540)

    mt_node = nt.nodes.new("ShaderNodeValue")
    mt_node.name = "MetallicBakeSource"
    mt_node.outputs[0].default_value = metallic
    mt_node.location = (340, -640)

    mat["is_team_mask"] = float(team_mask)
    return mat


def get_palette() -> dict[str, bpy.types.Material]:
    """Return the shared near-future worn military source material palette."""
    return {
        # Muted olive-grey military armor (vehicles & heavy gear)
        "armor": _make_source_material(
            "src_armor", (0.46, 0.48, 0.42), roughness=0.58, metallic=0.14,
            edge_wear=0.22, dirt_strength=0.40, dirt_height=1.0, panel_scale=3.8, panel_bump=0.14,
            team_mask=0.6,
        ),
        # Secondary darker slate armor plates / stowage / trim
        "armor_dark": _make_source_material(
            "src_armor_dark", (0.20, 0.21, 0.20), roughness=0.64, metallic=0.20,
            edge_wear=0.20, dirt_strength=0.45, dirt_height=0.9, panel_scale=5.0, panel_bump=0.12,
            team_mask=0.35,
        ),
        # Team-colored marking panels: light grey/white + team_mask=1.0 so engine tints cleanly
        "team": _make_source_material(
            "src_team", (0.82, 0.82, 0.82), roughness=0.52, metallic=0.10,
            edge_wear=0.10, dirt_strength=0.18, dirt_height=0.6, panel_scale=4.0, panel_bump=0.08,
            noise_variation=0.05, team_mask=1.0,
        ),
        # Gunmetal barrels, mounts, exhausts, machinery
        "gunmetal": _make_source_material(
            "src_gunmetal", (0.16, 0.17, 0.19), roughness=0.42, metallic=0.68,
            edge_wear=0.26, dirt_strength=0.22, dirt_height=0.7, panel_scale=6.0, panel_bump=0.06,
        ),
        # Rubber tracks, tires, mudflaps, boots
        "rubber": _make_source_material(
            "src_rubber", (0.06, 0.06, 0.06), roughness=0.86, metallic=0.02,
            edge_wear=0.08, dirt_strength=0.65, dirt_height=0.55, panel_scale=8.0, panel_bump=0.16,
        ),
        # Dark tinted cockpit / optics / visor glass
        "glass": _make_source_material(
            "src_glass", (0.04, 0.07, 0.10), roughness=0.14, metallic=0.45,
            edge_wear=0.02, dirt_strength=0.05, dirt_height=0.3, panel_scale=2.0, panel_bump=0.0,
            noise_variation=0.02,
        ),
        # Infantry combat fatigues (muted olive-grey cloth)
        "cloth": _make_source_material(
            "src_cloth", (0.48, 0.49, 0.45), roughness=0.84, metallic=0.0,
            edge_wear=0.06, dirt_strength=0.40, dirt_height=0.8, panel_scale=12.0, panel_bump=0.06,
            team_mask=0.75,
        ),
        # Infantry tactical vest / pouch / helmet shell
        "gear": _make_source_material(
            "src_gear", (0.14, 0.15, 0.13), roughness=0.72, metallic=0.08,
            edge_wear=0.14, dirt_strength=0.35, dirt_height=0.8, panel_scale=8.0, panel_bump=0.08,
        ),
        # Infantry visor / brass / warm accent
        "visor": _make_source_material(
            "src_visor", (0.18, 0.13, 0.05), roughness=0.18, metallic=0.75,
            edge_wear=0.04, dirt_strength=0.0, dirt_height=0.2, panel_scale=2.0, panel_bump=0.0,
            noise_variation=0.02,
        ),
        # Rotor blades
        "rotor_blade": _make_source_material(
            "src_rotor_blade", (0.14, 0.15, 0.16), roughness=0.48, metallic=0.35,
            edge_wear=0.04, dirt_strength=0.0, dirt_height=0.1, panel_scale=1.0, panel_bump=0.0,
            noise_variation=0.06,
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
    ) -> None:
        """Complete armored vehicle track assembly (tread loop + road wheels + sprockets)."""
        # Outer tread hull (chamfered front & rear)
        length = abs(y_rear - y_front)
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
    """Temporarily connect TeamMask or Metallic to an Emission shader for exact baking."""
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
    """Bake Albedo+AO+TeamAlpha, MetallicRoughness, and Normal maps in Cycles for all objects,
    assign a single glTF-ready PBR material with teamColor="alpha", and return it.
    """
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False

    # Collect unique source materials
    src_mats = []
    for o in objs:
        for m in o.data.materials:
            if m and m not in src_mats:
                src_mats.append(m)

    # 1. Diffuse albedo
    img_albedo = _create_image(f"{model_name}_albedo", tex_size, colorspace="sRGB", alpha=True)
    _set_bake_target_on_materials(src_mats, img_albedo)
    _run_bake(objs, "DIFFUSE", margin=8)

    # 2. Ambient Occlusion
    scene.cycles.samples = ao_samples
    img_ao = _create_image(f"{model_name}_ao", tex_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_ao)
    _run_bake(objs, "AO", margin=8)
    scene.cycles.samples = 8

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

    # 6. Normal map (tangent space)
    norm_size = max(256, tex_size // 2)
    img_normal = _create_image(f"{model_name}_normal", norm_size, colorspace="Non-Color", alpha=False)
    _set_bake_target_on_materials(src_mats, img_normal)
    _run_bake(objs, "NORMAL", margin=8)

    # Combine Albedo * (1 - ao_strength + ao_strength * AO) and pack TeamMask into Alpha
    n_px = tex_size * tex_size
    alb_arr = np.empty(n_px * 4, dtype=np.float32)
    ao_arr = np.empty(n_px * 4, dtype=np.float32)
    team_arr = np.empty(n_px * 4, dtype=np.float32)
    rough_arr = np.empty(n_px * 4, dtype=np.float32)
    metal_arr = np.empty(n_px * 4, dtype=np.float32)

    img_albedo.pixels.foreach_get(alb_arr)
    img_ao.pixels.foreach_get(ao_arr)
    img_team.pixels.foreach_get(team_arr)
    img_rough.pixels.foreach_get(rough_arr)
    img_metal.pixels.foreach_get(metal_arr)

    alb = alb_arr.reshape((n_px, 4))
    ao = ao_arr.reshape((n_px, 4))[:, 0]
    team = team_arr.reshape((n_px, 4))[:, 0]
    rough = rough_arr.reshape((n_px, 4))[:, 0]
    metal = metal_arr.reshape((n_px, 4))[:, 0]

    # Multiply AO into RGB (slightly softer on team areas so team color stays readable)
    ao_factor = (1.0 - ao_strength) + ao_strength * np.clip(ao, 0.0, 1.0)
    alb[:, 0] = np.clip(alb[:, 0] * ao_factor, 0.0, 1.0)
    alb[:, 1] = np.clip(alb[:, 1] * ao_factor, 0.0, 1.0)
    alb[:, 2] = np.clip(alb[:, 2] * ao_factor, 0.0, 1.0)
    # How much of the team's colour each part takes: all on its panels, some on paint and cloth
    alb[:, 3] = np.clip(team, 0.0, 1.0)
    img_albedo.pixels.foreach_set(alb.ravel())

    # Pack Metallic-Roughness: glTF reads G=Roughness, B=Metallic
    mr_size = norm_size
    img_mr = _create_image(f"{model_name}_mr", tex_size, colorspace="Non-Color", alpha=False)
    mr = np.zeros((n_px, 4), dtype=np.float32)
    mr[:, 0] = np.clip(ao, 0.0, 1.0)
    mr[:, 1] = np.clip(rough, 0.04, 1.0)
    mr[:, 2] = np.clip(metal, 0.0, 1.0)
    mr[:, 3] = 1.0
    img_mr.pixels.foreach_set(mr.ravel())
    if mr_size != tex_size:
        img_mr.scale(mr_size, mr_size)

    # Pack images into .blend (or save to scratch if provided) so glTF exporter embeds PNGs cleanly
    if scratch_dir:
        os.makedirs(scratch_dir, exist_ok=True)
        for img, suffix in ((img_albedo, "albedo"), (img_mr, "mr"), (img_normal, "normal")):
            img.filepath_raw = os.path.join(scratch_dir, f"{model_name}_{suffix}.png")
            img.file_format = "PNG"
            img.save()
    else:
        for img in (img_albedo, img_mr, img_normal):
            img.pack()

    # Remove temporary bake images
    for tmp in (img_ao, img_team, img_metal, img_rough):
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


def _toggle_team_preview(mat: bpy.types.Material, enable: bool, team_rgb=(0.14, 0.38, 0.82)) -> None:
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    tex_alb = next(n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image and "_albedo" in n.image.name)
    if not enable:
        mix = nt.nodes.get("_TeamPreviewMix")
        if mix:
            nt.nodes.remove(mix)
        mul = nt.nodes.get("_TeamPreviewMul")
        if mul:
            nt.nodes.remove(mul)
        nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])
        return

    mul = nt.nodes.new("ShaderNodeMix")
    mul.name = "_TeamPreviewMul"
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    mul.inputs["B"].default_value = (*team_rgb, 1.0)
    nt.links.new(tex_alb.outputs["Color"], mul.inputs["A"])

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
) -> None:
    """Render 2x2 contact sheet (1600x900 JPEG):
      TL: Low 3/4 front-right (hero view)
      TR: Low 3/4 rear-left
      BL: 50 deg game view (un-tinted)
      BR: 50 deg game view (Azure team tint preview)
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
    radius = max((bmax - bmin).length * 0.5, 0.5)

    helpers = _setup_preview_lighting()
    cam_data = bpy.data.cameras.new("_PreviewCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("_PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    helpers.append(cam_obj)

    # Views: (azimuth_deg from -Y forward, elevation_deg, dist_mult, team_preview)
    views = [
        (38.0, 18.0, 2.75, False),
        (215.0, 20.0, 2.85, False),
        (35.0, 50.0, 3.25, False),
        (35.0, 50.0, 3.25, True),
    ]

    tiles: list[np.ndarray] = []
    tmp_png = out_jpeg + ".tmp.png"
    os.makedirs(os.path.dirname(out_jpeg), exist_ok=True)

    for az_deg, el_deg, dist_mult, team_on in views:
        _toggle_team_preview(final_mat, team_on)
        az = math.radians(az_deg)
        el = math.radians(el_deg)
        dist = radius * dist_mult
        # Forward is -Y; az=0 looks from -Y towards +Y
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
        tiles.append(buf.reshape((tile_h, tile_w, 4)))

    _toggle_team_preview(final_mat, False)
    if os.path.exists(tmp_png):
        os.remove(tmp_png)

    # Assemble 2x2 grid (Blender image Y=0 is bottom, so row 0 = bottom, row 1 = top)
    grid = np.zeros((tile_h * 2, tile_w * 2, 4), dtype=np.float32)
    grid[tile_h:, :tile_w, :] = tiles[0]  # Top-Left
    grid[tile_h:, tile_w:, :] = tiles[1]  # Top-Right
    grid[:tile_h, :tile_w, :] = tiles[2]  # Bottom-Left
    grid[:tile_h, tile_w:, :] = tiles[3]  # Bottom-Right

    out_img = bpy.data.images.new("_ContactSheet", width=tile_w * 2, height=tile_h * 2, alpha=False)
    out_img.pixels.foreach_set(grid.ravel())
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88
    out_img.save_render(out_jpeg, scene=scene)
    bpy.data.images.remove(out_img)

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
