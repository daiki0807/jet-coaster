"""
Blender 5.x headless asset generator for the Roller Coaster Web App.
Run with:
  blender --background --python scripts/build_assets.py

Coordinate convention:
  In Blender, Z is up and +Y is forward (which glTF exporter maps to Y-up, -Z forward,
  or we build directly in +Y forward and rotate/orient cleanly for Three.js).
  Specifically, Blender's glTF exporter with `export_yup=True` maps:
    Blender (X, Y, Z) -> glTF/Three.js (X, Z, -Y)
  Therefore:
    Blender +X -> Three.js +X (right)
    Blender +Z -> Three.js +Y (up)
    Blender -Y -> Three.js +Z (forward!)
  So in Blender, we build our coaster cars facing -Y (so in Three.js they face +Z,
  matching the coaster's `f` forward axis) with +Z up (matching `u` up axis) and +X right (`r`).
"""

import os
import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "assets"))
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, roughness=0.45, metallic=0.0, coat=0.0, emission=None, emission_strength=1.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if coat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        if "Coat Roughness" in bsdf.inputs:
            bsdf.inputs["Coat Roughness"].default_value = 0.08
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def set_smooth(obj, angle_deg=35.0):
    if obj.type != 'MESH':
        return
    mesh = obj.data
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()


def add_box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, bevel=0.0, parent=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel,
            segments=2,
            affect='EDGES',
            clamp_overlap=True,
        )
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = rot
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    if bevel > 0:
        set_smooth(obj)
    if parent:
        obj.parent = parent
    return obj


def add_cylinder(name, radius, depth, segments=16, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, parent=None, r2=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius,
        radius2=radius if r2 is None else r2,
        depth=depth,
    )
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = rot
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    set_smooth(obj)
    if parent:
        obj.parent = parent
    return obj


def add_sphere(name, radius, segments=16, rings=10, loc=(0, 0, 0), scale=(1, 1, 1), mat=None, parent=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=radius)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    bpy.context.collection.objects.link(obj)
    if mat:
        obj.data.materials.append(mat)
    set_smooth(obj)
    if parent:
        obj.parent = parent
    return obj


def add_empty(name, loc=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.location = loc
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def export_glb(filename):
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        export_yup=True,
        export_apply=True,
        export_materials='EXPORT',
        export_texcoords=False,
        export_normals=True,
    )
    size_kb = os.path.getsize(path) / 1024.0
    print(f"Exported {filename} ({size_kb:.1f} KB)")


# =============================================================================
# 1. COASTER CAR (Lead & Mid)
# =============================================================================
def build_coaster_car(is_lead=True):
    clear_scene()

    m_body = make_mat("CarBody", (0.78, 0.08, 0.10), roughness=0.18, metallic=0.25, coat=0.9)
    m_stripe = make_mat("CarStripe", (0.98, 0.78, 0.12), roughness=0.22, metallic=0.35, coat=0.7)
    m_dark = make_mat("SteelDark", (0.14, 0.16, 0.20), roughness=0.40, metallic=0.85)
    m_chrome = make_mat("Chrome", (0.85, 0.88, 0.92), roughness=0.15, metallic=0.95)
    m_seat = make_mat("SeatPad", (0.12, 0.14, 0.18), roughness=0.75, metallic=0.0)
    m_restraint = make_mat("Restraint", (0.95, 0.42, 0.08), roughness=0.38, metallic=0.1)
    m_glass = make_mat("Windshield", (0.08, 0.14, 0.22), roughness=0.06, metallic=0.2, coat=1.0)
    m_headlight = make_mat("Headlight", (1.0, 0.96, 0.82), roughness=0.1, emission=(1.0, 0.95, 0.75), emission_strength=3.0)
    m_wheel = make_mat("WheelUrethane", (0.88, 0.52, 0.10), roughness=0.45, metallic=0.05)

    m_skin = make_mat("Skin", (0.95, 0.76, 0.62), roughness=0.58)
    m_hair_palette = [
        make_mat("Hair1", (0.12, 0.09, 0.07), roughness=0.65),
        make_mat("Hair2", (0.28, 0.16, 0.08), roughness=0.65),
        make_mat("Hair3", (0.08, 0.08, 0.10), roughness=0.60),
        make_mat("Hair4", (0.38, 0.24, 0.12), roughness=0.65),
    ]
    m_shirt_palette = [
        make_mat("Shirt1", (0.12, 0.44, 0.84), roughness=0.72),
        make_mat("Shirt2", (0.16, 0.66, 0.42), roughness=0.72),
        make_mat("Shirt3", (0.90, 0.46, 0.14), roughness=0.72),
        make_mat("Shirt4", (0.58, 0.26, 0.78), roughness=0.72),
    ]

    root = add_empty("CarRoot")

    # --- Chassis & Bogies (sitting on rails at Z=0, gauge=0.55m -> X=+-0.55) ---
    add_box("ChassisBase", (1.06, 2.20, 0.14), loc=(0, 0, 0.10), mat=m_dark, bevel=0.02, parent=root)
    for by in (-0.75, 0.75):
        # Cross axle beam
        add_box(f"Axle_{by}", (1.32, 0.14, 0.12), loc=(0, by, 0.04), mat=m_dark, bevel=0.015, parent=root)
        for sx in (-1, 1):
            wx = sx * 0.55
            # Main road wheel
            add_cylinder(
                f"RoadWheel_{by}_{sx}", 0.13, 0.09, segments=14,
                loc=(wx, by, 0.02), rot=(0, math.pi / 2, 0), mat=m_wheel, parent=root
            )
            add_cylinder(
                f"RoadHub_{by}_{sx}", 0.06, 0.11, segments=10,
                loc=(wx, by, 0.02), rot=(0, math.pi / 2, 0), mat=m_chrome, parent=root
            )
            # Up-stop wheel (under rail)
            add_cylinder(
                f"UpStopWheel_{by}_{sx}", 0.08, 0.07, segments=12,
                loc=(wx, by, -0.18), rot=(0, math.pi / 2, 0), mat=m_wheel, parent=root
            )
            # Wheel bracket
            add_box(f"Bracket_{by}_{sx}", (0.14, 0.18, 0.24), loc=(wx + sx * 0.08, by, -0.06), mat=m_dark, bevel=0.01, parent=root)

    # Rear coupling bar (links to next car)
    add_cylinder("Coupler", 0.055, 0.65, segments=10, loc=(0, 1.32, 0.10), rot=(math.pi / 2, 0, 0), mat=m_chrome, parent=root)

    # --- Main Fiberglass Car Shell ---
    # Floor pan & lower hull
    add_box("HullLower", (1.28, 2.26, 0.24), loc=(0, 0.02, 0.26), mat=m_body, bevel=0.06, parent=root)
    # Left and right sculpted side walls
    for sx in (-1, 1):
        add_box(f"SideWall_{sx}", (0.12, 2.20, 0.44), loc=(sx * 0.60, 0.02, 0.54), mat=m_body, bevel=0.04, parent=root)
        # Gold racing stripe along outer side
        add_box(f"SideStripe_{sx}", (0.03, 2.12, 0.09), loc=(sx * 0.66, 0.02, 0.56), mat=m_stripe, bevel=0.01, parent=root)
        # Chrome side grab rail
        add_cylinder(
            f"SideRail_{sx}", 0.022, 1.90, segments=10,
            loc=(sx * 0.60, 0.04, 0.79), rot=(math.pi / 2, 0, 0), mat=m_chrome, parent=root
        )
    # Rear bulkhead
    add_box("RearWall", (1.26, 0.16, 0.52), loc=(0, 1.08, 0.54), mat=m_body, bevel=0.05, parent=root)
    # Center divider between front and rear rows
    add_box("MidDivider", (1.14, 0.12, 0.36), loc=(0, 0.05, 0.46), mat=m_body, bevel=0.03, parent=root)

    if is_lead:
        # Sleek aerodynamic nose cone (facing -Y in Blender -> +Z in Three.js)
        add_sphere("NoseCone", 0.58, segments=18, rings=12, loc=(0, -1.16, 0.42), scale=(1.08, 1.12, 0.58), mat=m_body, parent=root)
        add_box("NoseStripe", (0.28, 0.85, 0.05), loc=(0, -1.35, 0.68), rot=(-0.22, 0, 0), mat=m_stripe, bevel=0.015, parent=root)
        # Front bumper
        add_box("FrontBumper", (1.10, 0.16, 0.14), loc=(0, -1.72, 0.26), mat=m_dark, bevel=0.04, parent=root)
        # Tinted aerodynamic windshield
        add_box("Windshield", (1.16, 0.42, 0.24), loc=(0, -1.04, 0.76), rot=(0.45, 0, 0), mat=m_glass, bevel=0.03, parent=root)
        # Twin glowing headlights
        for sx in (-1, 1):
            add_sphere(f"Headlight_{sx}", 0.085, segments=12, rings=8, loc=(sx * 0.40, -1.60, 0.46), scale=(1.0, 0.5, 0.8), mat=m_headlight, parent=root)
    else:
        # Compact front cowl for trailing cars
        add_box("FrontCowl", (1.24, 0.24, 0.46), loc=(0, -1.12, 0.50), mat=m_body, bevel=0.06, parent=root)
        add_box("FrontStripe", (1.18, 0.05, 0.09), loc=(0, -1.24, 0.56), mat=m_stripe, bevel=0.01, parent=root)

    # --- Seats, Safety Restraints, and Riders (2 rows x 2 seats = 4 riders) ---
    # Row Y positions in Blender (-Y is front, +Y is rear)
    rider_idx = 0
    for row_i, ry in enumerate((-0.52, 0.48)):
        # Lap bar / restraint crossbar
        add_cylinder(
            f"RestraintBar_{row_i}", 0.032, 1.04, segments=10,
            loc=(0, ry - 0.22, 0.74), rot=(0, math.pi / 2, 0), mat=m_restraint, parent=root
        )
        for sx in (-1, 1):
            rx = sx * 0.29
            # Seat cushion & backrest
            add_box(f"SeatBase_{rider_idx}", (0.44, 0.42, 0.10), loc=(rx, ry, 0.36), mat=m_seat, bevel=0.025, parent=root)
            add_box(f"SeatBack_{rider_idx}", (0.44, 0.11, 0.52), loc=(rx, ry + 0.20, 0.64), rot=(-0.15, 0, 0), mat=m_seat, bevel=0.03, parent=root)
            # Headrest
            add_box(f"Headrest_{rider_idx}", (0.28, 0.10, 0.18), loc=(rx, ry + 0.24, 0.94), mat=m_restraint, bevel=0.025, parent=root)

            # Rider torso
            shirt_mat = m_shirt_palette[rider_idx % len(m_shirt_palette)]
            hair_mat = m_hair_palette[rider_idx % len(m_hair_palette)]
            add_box(f"Torso_{rider_idx}", (0.30, 0.20, 0.36), loc=(rx, ry + 0.04, 0.62), mat=shirt_mat, bevel=0.05, parent=root)
            # Rider head
            add_sphere(f"Head_{rider_idx}", 0.135, segments=14, rings=10, loc=(rx, ry + 0.03, 0.95), scale=(0.95, 1.0, 1.08), mat=m_skin, parent=root)
            # Hair cap
            add_sphere(f"Hair_{rider_idx}", 0.142, segments=14, rings=8, loc=(rx, ry + 0.05, 0.99), scale=(0.98, 1.02, 0.85), mat=hair_mat, parent=root)

            # Articulated arms (pivots at shoulders so Three.js can animate Banzai!)
            for side_i, arm_sx in enumerate((-1, 1)):
                side_lbl = "L" if arm_sx < 0 else "R"
                pivot = add_empty(f"ArmPivot_{rider_idx}_{side_lbl}", loc=(rx + arm_sx * 0.17, ry + 0.02, 0.74), parent=root)
                # Default arm pose: reaching forward/down to hold the restraint bar
                # Cylinder pointing toward -Y (forward) and slightly down
                add_cylinder(
                    f"ArmMesh_{rider_idx}_{side_lbl}", 0.042, 0.34, segments=8,
                    loc=(0, -0.14, -0.05), rot=(1.25, 0, 0), mat=shirt_mat, parent=pivot
                )
                add_sphere(
                    f"Hand_{rider_idx}_{side_lbl}", 0.046, segments=8, rings=6,
                    loc=(0, -0.29, -0.10), mat=m_skin, parent=pivot
                )

            rider_idx += 1

    export_glb("coaster_car_lead.glb" if is_lead else "coaster_car_mid.glb")


# =============================================================================
# 2. BOARDING STATION BUILDING (centered around start platform: Z=0..9m in Three.js -> Y=0..-9m in Blender)
# =============================================================================
def build_station():
    clear_scene()

    m_wood = make_mat("StationWood", (0.52, 0.34, 0.20), roughness=0.72)
    m_deck = make_mat("StationDeck", (0.45, 0.43, 0.40), roughness=0.82)
    m_steel = make_mat("StationSteel", (0.20, 0.28, 0.38), roughness=0.35, metallic=0.82)
    m_roof = make_mat("StationRoof", (0.14, 0.48, 0.34), roughness=0.42, metallic=0.15, coat=0.3)
    m_trim = make_mat("StationTrim", (0.95, 0.92, 0.85), roughness=0.45)
    m_sign = make_mat("SignGlow", (0.18, 0.82, 0.45), roughness=0.25, emission=(0.15, 0.85, 0.45), emission_strength=1.4)
    m_lamp = make_mat("WarmLamp", (1.0, 0.90, 0.65), roughness=0.15, emission=(1.0, 0.88, 0.55), emission_strength=2.8)
    m_glass = make_mat("BoothGlass", (0.18, 0.32, 0.44), roughness=0.08, metallic=0.15, coat=0.9)

    root = add_empty("StationRoot")

    # Platform spans Blender Y = 0 to -9.0 (Three.js Z = 0 to +9.0), track center at X=0, Z=0
    cy = -4.5
    # Left & Right boarding platforms (leaving gap for track X=-0.95..+0.95)
    for sx in (-1, 1):
        add_box(f"Deck_{sx}", (1.90, 9.6, 0.32), loc=(sx * 1.92, cy, -0.18), mat=m_deck, bevel=0.02, parent=root)
        # Yellow/white safety strip along platform edge
        add_box(f"SafetyEdge_{sx}", (0.14, 9.5, 0.04), loc=(sx * 1.06, cy, 0.0), mat=m_trim, parent=root)
        # Platform railings
        add_box(f"OuterRailTop_{sx}", (0.08, 9.4, 0.08), loc=(sx * 2.80, cy, 0.95), mat=m_steel, parent=root)
        for py in (-0.2, -2.3, -4.5, -6.7, -8.8):
            add_cylinder(f"Post_{sx}_{py}", 0.04, 1.0, segments=8, loc=(sx * 2.80, py, 0.48), mat=m_steel, parent=root)
        # Main roof support columns
        for py in (-0.4, -4.5, -8.6):
            add_cylinder(f"Col_{sx}_{py}", 0.13, 3.6, segments=12, loc=(sx * 2.65, py, 1.72), mat=m_steel, parent=root)
            add_box(f"ColBase_{sx}_{py}", (0.36, 0.36, 0.22), loc=(sx * 2.65, py, 0.08), mat=m_deck, bevel=0.02, parent=root)

    # Pitched roof (two angled panels)
    for sx in (-1, 1):
        add_box(
            f"RoofSlope_{sx}", (3.45, 10.6, 0.16),
            loc=(sx * 1.56, cy, 3.92), rot=(0, sx * 0.28, 0), mat=m_roof, bevel=0.03, parent=root
        )
    # Roof ridge beam
    add_box("RoofRidge", (0.36, 10.8, 0.24), loc=(0, cy, 4.42), mat=m_trim, bevel=0.03, parent=root)
    # Cross roof trusses
    for py in (-0.4, -4.5, -8.6):
        add_box(f"Truss_{py}", (5.4, 0.16, 0.18), loc=(0, py, 3.45), mat=m_wood, bevel=0.02, parent=root)

    # Operator control booth on right side (+X)
    add_box("BoothBody", (1.25, 2.2, 2.2), loc=(2.15, -6.8, 1.08), mat=m_wood, bevel=0.03, parent=root)
    add_box("BoothWindow", (0.08, 1.7, 0.95), loc=(1.52, -6.8, 1.52), mat=m_glass, parent=root)

    # Glowing exit arch sign at Y = -9.1 (Three.js Z = +9.1)
    add_box("ExitSignFrame", (3.6, 0.22, 0.55), loc=(0, -9.2, 3.15), mat=m_trim, bevel=0.03, parent=root)
    add_box("ExitSignGlow", (3.3, 0.26, 0.38), loc=(0, -9.2, 3.15), mat=m_sign, parent=root)

    # Hanging warm station lamps
    for py in (-1.8, -4.5, -7.2):
        add_sphere(f"Lamp_{py}", 0.16, segments=10, rings=8, loc=(0, py, 3.22), mat=m_lamp, parent=root)

    export_glb("station_building.glb")


# =============================================================================
# 3. TREES (Pine & Deciduous)
# =============================================================================
def build_pine_tree():
    clear_scene()
    m_trunk = make_mat("PineTrunk", (0.32, 0.21, 0.13), roughness=0.88)
    m_leaf1 = make_mat("PineLeaf1", (0.12, 0.34, 0.16), roughness=0.78)
    m_leaf2 = make_mat("PineLeaf2", (0.16, 0.42, 0.20), roughness=0.75)

    root = add_empty("PineRoot")
    add_cylinder("Trunk", 0.24, 2.6, segments=10, loc=(0, 0, 1.3), mat=m_trunk, r2=0.12, parent=root)
    layers = [
        (2.1, 1.85, 2.4, m_leaf1),
        (3.5, 1.50, 2.2, m_leaf2),
        (4.8, 1.12, 2.0, m_leaf1),
        (6.0, 0.72, 1.7, m_leaf2),
    ]
    for i, (z, rad, h, mat) in enumerate(layers):
        add_cylinder(f"Foliage_{i}", rad, h, segments=9, loc=(0, 0, z + h * 0.5), rot=(0, 0, i * 0.4), mat=mat, r2=0.04, parent=root)
    export_glb("tree_pine.glb")


def build_deciduous_tree():
    clear_scene()
    m_trunk = make_mat("OakTrunk", (0.36, 0.25, 0.16), roughness=0.88)
    m_leaf1 = make_mat("OakLeaf1", (0.20, 0.48, 0.20), roughness=0.76)
    m_leaf2 = make_mat("OakLeaf2", (0.28, 0.56, 0.22), roughness=0.74)
    m_leaf3 = make_mat("OakLeaf3", (0.16, 0.42, 0.18), roughness=0.80)

    root = add_empty("OakRoot")
    add_cylinder("Trunk", 0.28, 3.0, segments=10, loc=(0, 0, 1.5), mat=m_trunk, r2=0.16, parent=root)
    # Main branches
    add_cylinder("Branch1", 0.12, 1.4, segments=8, loc=(0.4, 0.1, 3.0), rot=(0.1, 0.55, 0), mat=m_trunk, r2=0.07, parent=root)
    add_cylinder("Branch2", 0.11, 1.3, segments=8, loc=(-0.38, -0.15, 2.9), rot=(-0.15, -0.5, 0), mat=m_trunk, r2=0.06, parent=root)

    # Organic canopy clusters
    blobs = [
        ((0.0, 0.0, 4.3), 1.55, (1.1, 1.05, 0.92), m_leaf1),
        ((1.05, 0.35, 3.85), 1.12, (1.0, 1.0, 0.88), m_leaf2),
        ((-1.0, -0.30, 3.95), 1.18, (1.05, 0.95, 0.9), m_leaf3),
        ((0.25, -0.95, 3.8), 1.05, (1.0, 1.0, 0.86), m_leaf2),
        ((-0.30, 0.92, 4.05), 1.08, (0.95, 1.05, 0.9), m_leaf1),
        ((0.0, 0.0, 5.25), 1.02, (1.05, 1.0, 0.82), m_leaf2),
    ]
    for i, (loc, rad, sc, mat) in enumerate(blobs):
        add_sphere(f"Canopy_{i}", rad, segments=11, rings=8, loc=loc, scale=sc, mat=mat, parent=root)

    export_glb("tree_deciduous.glb")


# =============================================================================
# 4. AMUSEMENT PARK FERRIS WHEEL (Scenic background landmark with rotating rotor)
# =============================================================================
def build_ferris_wheel():
    clear_scene()
    m_white = make_mat("WheelWhite", (0.94, 0.95, 0.97), roughness=0.32, metallic=0.35)
    m_blue = make_mat("WheelBlue", (0.14, 0.42, 0.78), roughness=0.30, metallic=0.40)
    m_hub = make_mat("WheelHub", (0.96, 0.76, 0.14), roughness=0.25, metallic=0.55)
    m_light = make_mat("WheelLight", (1.0, 0.94, 0.72), roughness=0.15, emission=(1.0, 0.92, 0.65), emission_strength=2.0)
    gondola_mats = [
        make_mat("GondolaR", (0.88, 0.20, 0.22), roughness=0.28, coat=0.5),
        make_mat("GondolaB", (0.16, 0.52, 0.88), roughness=0.28, coat=0.5),
        make_mat("GondolaY", (0.96, 0.76, 0.14), roughness=0.28, coat=0.5),
        make_mat("GondolaG", (0.18, 0.72, 0.42), roughness=0.28, coat=0.5),
    ]

    root = add_empty("FerrisRoot")
    hub_z = 21.0
    R = 17.5

    # A-frame support legs on both sides of the wheel (Y = +-2.8)
    for sy in (-1, 1):
        for sx in (-1, 1):
            leg_top = Vector((0, sy * 2.2, hub_z))
            leg_bot = Vector((sx * 9.5, sy * 4.4, 0))
            mid = (leg_top + leg_bot) * 0.5
            vec = leg_top - leg_bot
            length = vec.length
            quat = vec.normalized().to_track_quat('Z', 'Y')
            add_cylinder(
                f"Leg_{sy}_{sx}", 0.42, length, segments=10,
                loc=mid, rot=quat.to_euler(), mat=m_blue, parent=root
            )
    # Concrete base pads
    add_box("BasePad", (22.0, 11.0, 0.8), loc=(0, 0, 0.4), mat=m_white, bevel=0.08, parent=root)

    # Rotating rotor centered at hub_z
    rotor = add_empty("Wheel_Rotor", loc=(0, 0, hub_z), parent=root)
    add_cylinder("HubAxle", 1.35, 5.2, segments=16, loc=(0, 0, 0), rot=(math.pi / 2, 0, 0), mat=m_hub, parent=rotor)

    # Rim segments (16-gon twin rims) + spokes + gondolas
    N = 16
    for i in range(N):
        a0 = (i / N) * math.pi * 2
        a1 = ((i + 1) / N) * math.pi * 2
        p0 = Vector((math.cos(a0) * R, 0, math.sin(a0) * R))
        p1 = Vector((math.cos(a1) * R, 0, math.sin(a1) * R))
        seg_vec = p1 - p0
        seg_len = seg_vec.length
        seg_mid = (p0 + p1) * 0.5
        seg_rot = seg_vec.normalized().to_track_quat('Z', 'Y').to_euler()
        for sy in (-1, 1):
            add_cylinder(
                f"Rim_{i}_{sy}", 0.24, seg_len + 0.1, segments=8,
                loc=(seg_mid.x, sy * 1.4, seg_mid.z), rot=seg_rot, mat=m_white, parent=rotor
            )
            # Spoke
            sp_mid = p0 * 0.5
            sp_rot = p0.normalized().to_track_quat('Z', 'Y').to_euler()
            add_cylinder(
                f"Spoke_{i}_{sy}", 0.11, R, segments=6,
                loc=(sp_mid.x, sy * 1.4, sp_mid.z), rot=sp_rot, mat=m_white, parent=rotor
            )
        # Crossbar & gondola cabin
        add_cylinder(
            f"Bar_{i}", 0.12, 3.0, segments=8,
            loc=(p0.x, 0, p0.z), rot=(math.pi / 2, 0, 0), mat=m_white, parent=rotor
        )
        add_sphere(
            f"Gondola_{i}", 1.15, segments=10, rings=8,
            loc=(p0.x, 0, p0.z), scale=(1.0, 1.15, 1.15),
            mat=gondola_mats[i % len(gondola_mats)], parent=rotor
        )
        # Rim light bulb
        add_sphere(f"RimLight_{i}", 0.28, segments=6, rings=5, loc=(p0.x, 1.7, p0.z), mat=m_light, parent=rotor)

    export_glb("ferris_wheel.glb")


# =============================================================================
# 5. PARK PAVILION / CAROUSEL TENT (Colorful background landmark)
# =============================================================================
def build_park_pavilion():
    clear_scene()
    m_base = make_mat("PavBase", (0.86, 0.84, 0.80), roughness=0.75)
    m_red = make_mat("PavRed", (0.86, 0.20, 0.22), roughness=0.50)
    m_cream = make_mat("PavCream", (0.98, 0.95, 0.88), roughness=0.52)
    m_gold = make_mat("PavGold", (0.95, 0.74, 0.15), roughness=0.25, metallic=0.65)

    root = add_empty("PavilionRoot")
    add_cylinder("Platform", 6.2, 0.6, segments=16, loc=(0, 0, 0.3), mat=m_base, parent=root)
    add_cylinder("CenterCore", 1.4, 4.6, segments=12, loc=(0, 0, 2.6), mat=m_cream, parent=root)
    # Perimeter columns
    for i in range(8):
        a = (i / 8) * math.pi * 2
        add_cylinder(
            f"Pillar_{i}", 0.16, 4.2, segments=8,
            loc=(math.cos(a) * 5.2, math.sin(a) * 5.2, 2.5), mat=m_gold, parent=root
        )
    # Tent roof cone
    add_cylinder("RoofCone", 6.6, 3.6, segments=16, loc=(0, 0, 6.2), mat=m_red, r2=0.15, parent=root)
    add_cylinder("RoofBand", 6.55, 0.55, segments=16, loc=(0, 0, 4.55), mat=m_cream, parent=root)
    add_sphere("Finial", 0.45, segments=10, rings=8, loc=(0, 0, 8.2), mat=m_gold, parent=root)

    export_glb("park_pavilion.glb")


if __name__ == "__main__":
    build_coaster_car(is_lead=True)
    build_coaster_car(is_lead=False)
    build_station()
    build_pine_tree()
    build_deciduous_tree()
    build_ferris_wheel()
    build_park_pavilion()
    print("All Blender GLB assets generated successfully.")
