#!/usr/bin/env python3
"""Packs the F-22 that scripts/prepare-raptor.py makes (2026-11-19, Bogdan's call: make the model lighter), in place:
public/models/raptor.glb, as it is drawn, in fewer draws and fewer bytes.

- Its 23 still parts become one mesh for each of its 7 materials, their places baked into their points (a part drawn
  mirrored has its triangles turned back). The 8 control surfaces stay parts of their own under their hinges, as
  src/three/Raptor.tsx turns them: 31 draws become 15.
- Points that are the same are one point (some parts came with three of their own to a triangle).
- Points as 16-bit numbers instead of 32-bit floats (KHR_mesh_quantization): positions over each mesh's own box (one
  scale for its three axes, so its normals stand as they are), normals, and the skin's place in its pictures; 16-bit
  triangles.
- Its pictures stay as they are, byte for byte (as WebP the skin's foil map, which is fine noise, lost a fifth of its
  bytes and came out at 29 dB against the JPEG: not worth what it would do to the foil).

Run after prepare-raptor.py, once (it stops if the model is packed already), then bump ?v= in src/three/Raptor.tsx.
With a Python that has numpy (/usr/bin/python3).
"""
import json, os, struct, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, "..", "public", "models", "raptor.glb")
COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
SIZE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

data = open(PATH, "rb").read()
doc, blob, off = None, b"", 12
while off < len(data):
    length, kind = struct.unpack_from("<I4s", data, off)
    chunk = data[off + 8:off + 8 + length]
    doc, blob = (json.loads(chunk), blob) if kind == b"JSON" else (doc, chunk)
    off += 8 + length
if "KHR_mesh_quantization" in doc.get("extensionsUsed", []):
    sys.exit("raptor.glb is packed already: make it again with prepare-raptor.py first")
nodes, before = doc["nodes"], len(data)


def read(i):
    a = doc["accessors"][i]
    view = doc["bufferViews"][a["bufferView"]]
    kind, n = COMP[a["componentType"]], SIZE[a["type"]]
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = view.get("byteStride") or np.dtype(kind).itemsize * n
    raw = np.frombuffer(blob, np.uint8, stride * (a["count"] - 1) + np.dtype(kind).itemsize * n, start)
    if stride == np.dtype(kind).itemsize * n:
        return raw.view(kind).reshape(a["count"], n).copy()
    return np.stack([raw[k * stride:k * stride + np.dtype(kind).itemsize * n].view(kind) for k in range(a["count"])])


def triangles(prim, points):
    return read(prim["indices"]).reshape(-1, 3).astype(np.int64) if "indices" in prim else np.arange(points).reshape(-1, 3)


def local(node):
    if "matrix" in node:
        return np.array(node["matrix"], float).reshape(4, 4).T
    t, r, s = node.get("translation", [0, 0, 0]), node.get("rotation", [0, 0, 0, 1]), node.get("scale", [1, 1, 1])
    x, y, z, w = r
    rot = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m = np.eye(4)
    m[:3, :3] = rot * np.array(s)
    m[:3, 3] = t
    return m


# every part: where it stands, and whether it turns on a hinge (it, or what it hangs on)
still, moving = {}, []  # material → [(positions, normals, uvs, triangles)], and the nodes left as they are


def walk(i, world, hinged):
    node = nodes[i]
    world = world @ local(node)
    hinged = hinged or "hinge" in node.get("extras", {})
    if "mesh" in node:
        if hinged:
            moving.append(i)
        else:
            for prim in doc["meshes"][node["mesh"]]["primitives"]:
                p, n = read(prim["attributes"]["POSITION"]).astype(float), read(prim["attributes"]["NORMAL"]).astype(float)
                uv = read(prim["attributes"]["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in prim["attributes"] else np.zeros((len(p), 2))
                tri = triangles(prim, len(p))
                p = p @ world[:3, :3].T + world[:3, 3]
                n = n @ np.linalg.inv(world[:3, :3])  # (by the inverse transpose)
                n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
                if np.linalg.det(world[:3, :3]) < 0:
                    tri = tri[:, ::-1]
                still.setdefault(prim["material"], []).append((p, n, uv, tri))
            del node["mesh"]
    for child in node.get("children", []):
        walk(child, world, hinged)


for root in doc["scenes"][0]["nodes"]:
    walk(root, np.eye(4), False)

out = bytearray()
views, accessors, meshes = [], [], []


def view(raw, target=None):
    while len(out) % 4:
        out.append(0)
    views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(raw), **({"target": target} if target else {})})
    out.extend(raw)
    return len(views) - 1


def packed(p, n, uv, tri, material, textured):
    """A mesh of these points; and the scale and the place that put its 16-bit positions back."""
    lo, hi = p.min(0), p.max(0)
    centre, half = (lo + hi) / 2, float((hi - lo).max() / 2) or 1.0
    q = np.round((p - centre) / half * 32767).astype(np.int16)
    qn = np.round(n * 32767).astype(np.int16)
    quv = np.round(uv * 65535).astype(np.int64) if textured else np.zeros((len(p), 2), np.int64)
    # points that are the same once packed are one point (some parts came with three of their own to a triangle)
    _, first, same = np.unique(np.hstack([q, qn, quv]), axis=0, return_index=True, return_inverse=True)
    q, qn, quv, tri = q[first], qn[first], quv[first], same.reshape(-1)[tri]
    p = p[first]
    attributes = {}
    pad = np.zeros((len(p), 1), np.int16)  # (three 16-bit numbers padded to four: every point starts on 4 bytes)
    accessors.append({"bufferView": view(np.hstack([q, pad]).tobytes(), 34962), "componentType": 5122, "normalized": True, "count": len(p), "type": "VEC3",
                      "min": q.min(0).tolist(), "max": q.max(0).tolist()})  # (as stored, not as read: the loader scales them itself)
    views[-1]["byteStride"] = 8
    attributes["POSITION"] = len(accessors) - 1
    accessors.append({"bufferView": view(np.hstack([qn, pad]).tobytes(), 34962), "componentType": 5122, "normalized": True, "count": len(p), "type": "VEC3"})
    views[-1]["byteStride"] = 8
    attributes["NORMAL"] = len(accessors) - 1
    if textured:
        assert uv.min() >= 0 and uv.max() <= 1, "the skin's places in its pictures run outside them"
        accessors.append({"bufferView": view(quv.astype(np.uint16).tobytes(), 34962), "componentType": 5123, "normalized": True, "count": len(p), "type": "VEC2"})
        attributes["TEXCOORD_0"] = len(accessors) - 1
    assert len(p) < 65536
    accessors.append({"bufferView": view(tri.astype(np.uint16).tobytes(), 34963), "componentType": 5123, "count": tri.size, "type": "SCALAR"})
    meshes.append({"primitives": [{"attributes": attributes, "indices": len(accessors) - 1, "material": material}]})
    return len(meshes) - 1, [half] * 3, centre.tolist()


def textured(material):
    m = doc["materials"][material]
    return any("Texture" in key for key in list(m.get("pbrMetallicRoughness", {})) + list(m) + [k for e in m.get("extensions", {}).values() for k in e])


# the still parts: a mesh for each material, under one node
body = []
for material, parts in sorted(still.items()):
    base, ps, ns, uvs, tris = 0, [], [], [], []
    for p, n, uv, tri in parts:
        ps.append(p); ns.append(n); uvs.append(uv); tris.append(tri + base)
        base += len(p)
    mesh, scale, place = packed(np.vstack(ps), np.vstack(ns), np.vstack(uvs), np.vstack(tris), material, textured(material))
    nodes.append({"name": "Body_" + (doc["materials"][material].get("name") or str(material)), "mesh": mesh, "scale": scale, "translation": place})
    body.append(len(nodes) - 1)
nodes.append({"name": "Body", "children": body})
doc["scenes"][0]["nodes"].append(len(nodes) - 1)

# the control surfaces: each as it was, its points packed (their nodes have no place of their own to keep)
for i in moving:
    node = nodes[i]
    assert not any(key in node for key in ("matrix", "translation", "rotation", "scale")) and "hinge" not in node.get("extras", {}), node.get("name")
    (prim,) = doc["meshes"][node["mesh"]]["primitives"]
    p, n = read(prim["attributes"]["POSITION"]).astype(float), read(prim["attributes"]["NORMAL"]).astype(float)
    uv = read(prim["attributes"]["TEXCOORD_0"]).astype(float) if "TEXCOORD_0" in prim["attributes"] else np.zeros((len(p), 2))
    node["mesh"], node["scale"], node["translation"] = packed(p, n, uv, triangles(prim, len(p)), prim["material"], textured(prim["material"]))

# what is left of the tree: the nodes that lead to something drawn
keep = set()


def drawn(i):
    found = "mesh" in nodes[i]
    for child in nodes[i].get("children", []):
        found = drawn(child) or found
    if found:
        keep.add(i)
    return found


for root in doc["scenes"][0]["nodes"]:
    drawn(root)
order = sorted(keep)
renumber = {old: new for new, old in enumerate(order)}
for i in order:
    if "children" in nodes[i]:
        nodes[i]["children"] = [renumber[c] for c in nodes[i]["children"] if c in keep]
        if not nodes[i]["children"]:
            del nodes[i]["children"]
doc["nodes"] = [nodes[i] for i in order]
doc["scenes"][0]["nodes"] = [renumber[r] for r in doc["scenes"][0]["nodes"] if r in keep]

# the pictures, as they are
for image in doc.get("images", []):
    old = doc["bufferViews"][image["bufferView"]]
    image["bufferView"] = view(blob[old.get("byteOffset", 0):old.get("byteOffset", 0) + old["byteLength"]])
doc["meshes"], doc["accessors"], doc["bufferViews"] = meshes, accessors, views
doc["extensionsUsed"] = sorted(set(doc.get("extensionsUsed", [])) | {"KHR_mesh_quantization"})
doc["extensionsRequired"] = ["KHR_mesh_quantization"]
for key in ("animations", "skins", "cameras"):
    doc.pop(key, None)
while len(out) % 4:
    out.append(0)
doc["buffers"] = [{"byteLength": len(out)}]

text = json.dumps(doc, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
glb = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + 8 + len(out)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(out), b"BIN\0") + bytes(out)
open(PATH, "wb").write(glb)
print(f"raptor.glb: {before:,} → {len(glb):,} bytes; {len(meshes)} meshes ({len(body)} still, {len(moving)} on hinges), {len(doc['nodes'])} nodes, {sum(a['count'] for a in accessors if a['type'] == 'SCALAR') // 3:,} triangles")
