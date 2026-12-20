"""Create two lower-detail copies of a static GLB in background Blender."""
import pathlib
import sys

import bpy


source, target = map(pathlib.Path, sys.argv[sys.argv.index("--") + 1:])
target.mkdir(parents=True, exist_ok=True)
for level, ratio in ((1, 0.28), (2, 0.09)):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source))
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        bpy.context.view_layer.objects.active = obj
        modifier = obj.modifiers.new("Storyboard LOD", "DECIMATE")
        modifier.ratio = ratio
        modifier.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.ops.export_scene.gltf(filepath=str(target / f"{source.stem}-lod{level}.glb"), export_format="GLB")
