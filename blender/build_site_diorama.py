"""
build_site_diorama.py — the site chapter as a Blender scene.

    blender -b -P blender/build_site_diorama.py -- djenne

Rebuilds, inside a running Blender, exactly what the browser builds from the same
data: DEM terrain, the Sentinel-2 pass draped over it, monument massing as simple
volumes, and a water surface at the elevation the pipeline estimated. Exports a
GLB to data/exports/ for offline rendering, and leaves the scene open so it can be
tweaked by hand.

Blender is optional. The web page renders the same scene from JSON with three.js,
so nothing in this repository depends on Blender being installed.

Axis convention: Blender is Z-up and metres are metres here. The terrain mesh is
built in map orientation (X east, Y north), so a camera looking down -Y reads the
site the same way the satellite image does.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[1]
TERRAIN = ROOT / "web" / "data" / "terrain"
IMAGERY = ROOT / "web" / "data" / "imagery"
STRUCTURES = ROOT / "web" / "data" / "structures.json"
EXPORTS = ROOT / "data" / "exports"

EXAGGERATION = 6.0          # vertical scale, same idea as the web viewer
EPOCH = "during"


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def build_terrain(site: dict):
    grid = site["grid"]
    h = site["h"]
    size_km = site["size_km"]
    width = size_km[0] * 1000.0
    depth = size_km[1] * 1000.0
    zmin = site["zmin"]

    verts, faces, uvs = [], [], []
    for iy in range(grid):
        for ix in range(grid):
            x = (ix / (grid - 1) - 0.5) * width
            y = (0.5 - iy / (grid - 1)) * depth
            z = (h[iy][ix] - zmin) * EXAGGERATION
            verts.append((x, y, z))
    for iy in range(grid - 1):
        for ix in range(grid - 1):
            a = iy * grid + ix
            faces.append((a, a + 1, a + 1 + grid, a + grid))

    mesh = bpy.data.meshes.new("terrain")
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    uv = mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            ix = vi % grid
            iy = vi // grid
            uv.data[li].uv = (ix / (grid - 1), 1.0 - iy / (grid - 1))

    obj = bpy.data.objects.new("Terrain", mesh)
    bpy.context.collection.objects.link(obj)

    tex_path = IMAGERY / f"{site['id']}_{EPOCH}.jpg"
    if tex_path.exists():
        mat = bpy.data.materials.new("satellite")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(tex_path))
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 1.0
        obj.data.materials.append(mat)
    return obj, width, depth


def build_water(site: dict, obj_terrain, width: float, depth: float):
    level = site["water_level_m"].get(EPOCH)
    if level is None:
        return None
    z = (level - site["zmin"]) * EXAGGERATION
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0, z))
    water = bpy.context.object
    water.name = "WaterSurface"
    water.scale = (width, depth, 1)

    mat = bpy.data.materials.new("water")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.31, 0.62, 0.80, 1.0)
    bsdf.inputs["Transmission Weight"].default_value = 0.35
    bsdf.inputs["Roughness"].default_value = 0.12
    water.data.materials.append(mat)
    return water


def build_massing(site_id: str, site: dict, width: float, depth: float):
    if not STRUCTURES.exists():
        return
    spec = json.loads(STRUCTURES.read_text()).get(site_id, [])
    size_km = site["size_km"]
    mx = width / (size_km[0] * 1000.0)
    mz = depth / (size_km[1] * 1000.0)

    for b in spec:
        bpy.ops.mesh.primitive_cube_add(size=1)
        o = bpy.context.object
        o.name = b.get("label", "mass")
        o.scale = (b["w"] * mx, b["d"] * mz, b["h"] * EXAGGERATION)
        o.location = (b["x"] * mx, b["z"] * mz, b["h"] * EXAGGERATION / 2)
        o.rotation_euler = (0, 0, math.radians(b.get("r", 0)))
        mat = bpy.data.materials.get("sandstone")
        if mat is None:
            mat = bpy.data.materials.new("sandstone")
            mat.use_nodes = True
            mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (
                0.85, 0.72, 0.54, 1.0)
        o.data.materials.append(mat)


def build_lighting_and_camera(width: float, depth: float):
    bpy.ops.object.light_add(type="SUN", location=(width, -depth, width))
    sun = bpy.context.object
    sun.data.energy = 4.0
    sun.rotation_euler = (math.radians(55), 0, math.radians(35))

    bpy.ops.object.camera_add(location=(width * 0.55, -depth * 0.75, width * 0.55))
    cam = bpy.context.object
    cam.data.lens = 50
    bpy.context.scene.camera = cam

    target = bpy.data.objects.new("target", None)
    bpy.context.collection.objects.link(target)
    c = cam.constraints.new("TRACK_TO")
    c.target = target
    c.track_axis = "TRACK_NEGATIVE_Z"
    c.up_axis = "UP_Y"


def main() -> None:
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    site_id = args[0] if args else "djenne"

    payload = TERRAIN / f"{site_id}.json"
    if not payload.exists():
        raise SystemExit(f"no terrain payload for {site_id}: run pipeline/04_build_scene.py first")
    site = json.loads(payload.read_text())

    clear_scene()
    terrain, width, depth = build_terrain(site)
    build_water(site, terrain, width, depth)
    build_massing(site_id, site, width, depth)
    build_lighting_and_camera(width, depth)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "EEVEE" in [
        e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items
    ] else "CYCLES"
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1200

    EXPORTS.mkdir(parents=True, exist_ok=True)
    out = EXPORTS / f"heritage_{site_id}.glb"
    bpy.ops.export_scene.gltf(filepath=str(out), export_format="GLB")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()