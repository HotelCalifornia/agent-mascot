#!/usr/bin/env python3
"""
Automated VRM 1.0 Exporter for Blender 4.2+ / 5.x.
Converts .blend models into rigged, morph-targeted VRM 1.0 files for Agent Mascot.
"""

import sys
import os

try:
    import bpy
except ImportError:
    # If executed with regular python, re-execute using blender
    import subprocess
    script_path = os.path.abspath(__file__)
    cmd = ["blender", "-b", "--python", script_path, "--"] + sys.argv[1:]
    sys.exit(subprocess.call(cmd))

def setup_vrm_for_armature(arm_obj, title, author="bruce5800"):
    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.select_set(True)

    # 1. Map humanoid bones: use explicit MMD Japanese mapping if present, else auto-assign
    bone_names = {b.name for b in arm_obj.data.bones}
    if "頭" in bone_names and "腕.L" in bone_names and "腕.R" in bone_names:
        mmd_map = {
            "hips": "グルーブ" if "グルーブ" in bone_names else "センター",
            "spine": "上半身",
            "chest": "上半身2" if "上半身2" in bone_names else None,
            "neck": "首",
            "head": "頭",
            "left_shoulder": "肩.L" if "肩.L" in bone_names else None,
            "left_upper_arm": "腕.L",
            "left_lower_arm": "ひじ.L",
            "left_hand": "手首.L",
            "right_shoulder": "肩.R" if "肩.R" in bone_names else None,
            "right_upper_arm": "腕.R",
            "right_lower_arm": "ひじ.R",
            "right_hand": "手首.R",
            "left_upper_leg": "足.L",
            "left_lower_leg": "ひざ.L",
            "left_foot": "足首.L",
            "right_upper_leg": "足.R",
            "right_lower_leg": "ひざ.R",
            "right_foot": "足首.R",
        }
        hb = arm_obj.data.vrm_addon_extension.vrm1.humanoid.human_bones
        for slot, bname in mmd_map.items():
            if bname and bname in bone_names:
                prop = getattr(hb, slot, None)
                if prop is not None:
                    prop.node.bone_name = bname
    else:
        bpy.ops.vrm.assign_vrm1_humanoid_human_bones_automatically(
            armature_object_name=arm_obj.name
        )

    ext = arm_obj.data.vrm_addon_extension

    # 2. Metadata
    ext.vrm1.meta.vrm_name = title
    ext.vrm1.meta.version = "1.0"
    if not ext.vrm1.meta.authors:
        ext.vrm1.meta.authors.add().value = author
    else:
        ext.vrm1.meta.authors[0].value = author

    # 3. Shape Key / Morph Target Expression Binds
    expr_map = {
        "happy": ["expr_smile", "expr_laugh", "笑い"],
        "angry": ["expr_angry", "怒り"],
        "sad": ["expr_sad", "困る"],
        "surprised": ["expr_surprised", "びっくり"],
        "relaxed": ["expr_smile", "笑い"],
        "blink": ["expr_blink", "まばたき"],
        "blink_left": ["expr_wink", "ウィンク"],
        "blink_right": ["expr_wink_r", "ウィンク右"],
        "aa": ["viseme_a", "あ"],
        "ih": ["viseme_i", "い"],
        "ou": ["viseme_u", "う"],
        "ee": ["viseme_e", "え"],
        "oh": ["viseme_o", "お"],
    }

    preset = ext.vrm1.expressions.preset

    # Collect meshes with shape keys
    mesh_keys = {}
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data.shape_keys:
            mesh_keys[obj.name] = [k.name for k in obj.data.shape_keys.key_blocks]

    for vrm_preset_name, target_shapes in expr_map.items():
        prop = getattr(preset, vrm_preset_name, None)
        if not prop:
            continue
        # Clear existing binds
        while len(prop.morph_target_binds) > 0:
            prop.morph_target_binds.remove(0)

        # Bind every mesh that has this shape key
        for shape in target_shapes:
            found_any = False
            for mesh_name, keys in mesh_keys.items():
                if shape in keys:
                    bind = prop.morph_target_binds.add()
                    bind.node.mesh_object_name = mesh_name
                    bind.index = shape
                    bind.weight = 1.0
                    found_any = True
            if found_any:
                break


def rewire_custom_npr_materials():
    """Convert custom Blender NPR node groups (e.g. CL_Cel/CL_Hybrid) to standard Principled BSDF so VRM export preserves textures."""
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        has_custom_group = any(
            n.type == "GROUP"
            and n.node_tree
            and (n.node_tree.name.startswith("CL_") or "mmd" in n.node_tree.name.lower())
            for n in nt.nodes
        )
        mmd_tex = nt.nodes.get("mmd_base_tex")
        if not has_custom_group and not (mat.name.startswith("OL_MI_") and mmd_tex):
            continue

        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not out:
            out = nt.nodes.new("ShaderNodeOutputMaterial")

        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        if "Roughness" in bsdf.inputs:
            bsdf.inputs["Roughness"].default_value = 0.95
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.05

        if mat.name.startswith("OL_MI_"):
            mat.use_backface_culling = True
            bsdf.inputs["Base Color"].default_value = (0.10, 0.06, 0.06, 1.0)
        elif mmd_tex and mmd_tex.type == "TEX_IMAGE" and mmd_tex.image:
            nt.links.new(mmd_tex.outputs["Color"], bsdf.inputs["Base Color"])
            if mat.name in ("MI_Lash", "MI_Brow", "MI_FX", "MI_MouthLine"):
                nt.links.new(mmd_tex.outputs["Alpha"], bsdf.inputs["Alpha"])
                mat.blend_method = "CLIP"
        else:
            bsdf.inputs["Base Color"].default_value = (0.9, 0.9, 0.9, 1.0)

        for link in list(out.inputs["Surface"].links):
            nt.links.remove(link)
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


def convert_model(blend_path, out_vrm_path, title):
    print(f"\n==========================================")
    print(f"Converting: {blend_path}")
    print(f"Target:     {out_vrm_path}")
    print(f"==========================================")

    bpy.ops.wm.open_mainfile(filepath=blend_path)

    # Remove hidden physics/rigidbody helper meshes (e.g. MMD collider capsules)
    for obj in list(bpy.data.objects):
        if obj.type == "MESH" and obj.hide_render and len(obj.data.materials) == 0:
            bpy.data.objects.remove(obj, do_unlink=True)

    rewire_custom_npr_materials()

    arm_obj = None
    for obj in bpy.data.objects:
        if obj.type == "ARMATURE":
            arm_obj = obj
            break

    if not arm_obj:
        raise RuntimeError(f"No armature found in {blend_path}")

    print(f"Configuring armature: {arm_obj.name}...")
    setup_vrm_for_armature(arm_obj, title)

    os.makedirs(os.path.dirname(os.path.abspath(out_vrm_path)), exist_ok=True)
    res = bpy.ops.export_scene.vrm(filepath=out_vrm_path)
    size_mb = os.path.getsize(out_vrm_path) / (1024 * 1024)
    print(f"Successfully exported {out_vrm_path} ({size_mb:.2f} MB)")


def main():
    args = sys.argv
    if "--" in args:
        user_args = args[args.index("--") + 1:]
    else:
        user_args = []

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    models_dir = os.path.join(repo_root, "apps", "mascot", "public", "models")

    jobs = [
        {
            "blend": os.path.join(models_dir, "克妹与小柴", "克妹", "克妹_Q版_最终版.blend"),
            "vrm": os.path.join(models_dir, "kemei.vrm"),
            "title": "Kemei Q",
        },
        {
            "blend": os.path.join(models_dir, "克妹与小柴", "小柴", "小柴_Q版_最终版.blend"),
            "vrm": os.path.join(models_dir, "xiaochai.vrm"),
            "title": "Xiaochai Q",
        },
        {
            "blend": os.path.join(repo_root, "assets", "source-models", "claude-chunri", "Claude_Blender", "Claude.blend"),
            "vrm": os.path.join(models_dir, "claude-chunri.vrm"),
            "title": "Claude (Chunri)",
        },
    ]

    for job in jobs:
        if os.path.exists(job["blend"]):
            convert_model(job["blend"], job["vrm"], job["title"])
        else:
            print(f"Warning: {job['blend']} not found, skipping.")

if __name__ == "__main__":
    main()
