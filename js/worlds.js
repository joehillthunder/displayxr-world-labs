// World catalogue and loading. A world is one Spark SplatMesh (plus, for Marble exports, an
// optional collider .glb that the walk controls use for floor height and walls).
//
// worlds.json entry:
//   { id, title, credit, creditLink?, kind: 'room' | 'object', url,
//     orient?: [x,y,z,w]   splat rotation (default [1,0,0,0]: most captures and Marble exports are
//                          Y-down, three is Y-up)
//     scale?: number       uniform scale to metres (default 1; Marble worlds are already metric)
//     position?: [x,y,z]   world offset (default [0,0,0])
//     start?: { pos:[x,y,z], quat?:[x,y,z,w] | yaw?, pitch? }   room start pose (world space)
//     collider?: url       Marble collider mesh (.glb)
//     colliderOrient?, colliderScale?   collider transform if it differs from the splat's
//     eyeHeight?: number   metres above the collider floor when walking (default 1.6)
//     lodSplatScale?: number   Spark LoD detail for streamed .rad worlds (default 1)
//     background?: css colour }

import * as THREE from 'three';
import { SplatMesh } from '@sparkjsdev/spark';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const DEFAULT_ORIENT = [1, 0, 0, 0];

export async function loadCatalogue(url = './worlds.json') {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`worlds.json: HTTP ${res.status}`);
  const json = await res.json();
  return json.worlds;
}

export function fileExt(name) {
  const clean = String(name).split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

export class WorldLoader {
  constructor(stage) {
    this.stage = stage;
    this.root = new THREE.Group(); // splat + collider share this transform
    stage.scene.add(this.root);
    this.mesh = null;
    this.collider = null;
    this.colliderHolder = null;
    this.world = null;
    this.loadId = 0;
  }

  /**
   * Load a world. `source` is a catalogue entry; a dropped local file comes as
   * { ...entry, fileBytes, fileName } instead of a url. onProgress(fraction | null).
   */
  async load(source, onProgress = () => {}) {
    const id = ++this.loadId;
    this.unload();
    this.world = source;
    const name = source.fileName || source.url || '';
    const ext = fileExt(name);
    const opts = {
      onProgress: (e) => onProgress(e && e.lengthComputable && e.total ? e.loaded / e.total : null),
    };
    if (source.fileBytes) {
      opts.fileBytes = source.fileBytes;
      opts.fileName = source.fileName;
    } else {
      opts.url = source.url;
    }
    // .rad is Spark 2's streamed level-of-detail format: pages are fetched by range requests as
    // the camera moves, so a 40M-splat, 1.3 GB world starts in a second or two.
    if (ext === 'rad') opts.paged = true;
    this.stage.spark.lodSplatScale = source.lodSplatScale ?? 1;

    const mesh = new SplatMesh(opts);
    applyTransform(mesh, source.orient, source.scale, source.position);
    await mesh.initialized;
    if (id !== this.loadId) {
      mesh.dispose?.();
      return null; // superseded by a newer load
    }
    this.mesh = mesh;
    this.root.add(mesh);
    this.stage.scene.background = new THREE.Color(source.background || '#000000');

    if (source.collider || source.colliderBytes) {
      try {
        await this.loadCollider(source);
      } catch (e) {
        console.warn('[worldlabs] collider failed to load:', e);
      }
    }
    return mesh;
  }

  async loadCollider(source) {
    const loader = new GLTFLoader();
    const gltf = source.colliderBytes
      ? await loader.parseAsync(source.colliderBytes, '')
      : await loader.loadAsync(source.collider);
    this.removeCollider();
    const holder = new THREE.Group();
    holder.add(gltf.scene);
    applyTransform(holder, source.colliderOrient ?? source.orient, source.colliderScale ?? source.scale, source.position);
    const wire = new THREE.MeshBasicMaterial({ color: 0x7cc4ff, wireframe: true, transparent: true, opacity: 0.35 });
    gltf.scene.traverse((o) => {
      if (o.isMesh) {
        o.material = wire;
        o.material.side = THREE.DoubleSide;
      }
    });
    holder.visible = false; // invisible by default; C shows it, to check the alignment
    this.root.add(holder);
    holder.updateMatrixWorld(true);
    this.colliderHolder = holder;
    this.collider = gltf.scene;
    return holder;
  }

  get colliderVisible() {
    return !!this.colliderHolder?.visible;
  }

  setColliderVisible(on) {
    if (this.colliderHolder) this.colliderHolder.visible = on;
  }

  removeCollider() {
    if (!this.colliderHolder) return;
    this.root.remove(this.colliderHolder);
    this.colliderHolder.traverse((o) => o.geometry?.dispose?.());
    this.colliderHolder = null;
    this.collider = null;
  }

  unload() {
    if (this.mesh) {
      this.root.remove(this.mesh);
      this.mesh.dispose?.();
      this.mesh = null;
    }
    this.removeCollider();
  }

  /** Flip the splat (and collider) upside down, for exports in the other convention. */
  flip() {
    if (!this.mesh) return;
    const q = new THREE.Quaternion(1, 0, 0, 0);
    this.mesh.quaternion.premultiply(q);
    this.colliderHolder?.quaternion.premultiply(q);
    this.colliderHolder?.updateMatrixWorld(true);
  }

  /**
   * World-space bounds of the splat: { center, radius }. The radius is a high percentile of the
   * splat centres' distances (not the max), so a capture's stray floaters do not inflate it.
   */
  bounds() {
    const m = this.mesh;
    if (!m) return null;
    m.updateMatrixWorld(true);
    const pts = [];
    const v = new THREE.Vector3();
    const n = m.numSplats || m.packedSplats?.numSplats || 0;
    const step = Math.max(1, Math.floor(n / 20000));
    let i = 0;
    try {
      m.forEachSplat((index, center) => {
        if (i++ % step === 0) pts.push(v.copy(center).applyMatrix4(m.matrixWorld).clone());
      });
    } catch {
      /* paged worlds may not support forEachSplat before pages arrive */
    }
    if (pts.length === 0) {
      const box = m.getBoundingBox?.();
      if (!box || box.isEmpty()) return { center: new THREE.Vector3(), radius: 1 };
      box.applyMatrix4(m.matrixWorld);
      const s = box.getBoundingSphere(new THREE.Sphere());
      return { center: s.center, radius: s.radius };
    }
    const c = new THREE.Vector3();
    for (const p of pts) c.add(p);
    c.divideScalar(pts.length);
    const d = pts.map((p) => p.distanceTo(c)).sort((a, b) => a - b);
    const radius = d[Math.min(d.length - 1, Math.floor(d.length * 0.95))] || 1;
    return { center: c, radius };
  }
}

function applyTransform(obj, orient = DEFAULT_ORIENT, scale = 1, position = null) {
  const q = orient ?? DEFAULT_ORIENT;
  obj.quaternion.set(q[0], q[1], q[2], q[3]).normalize();
  obj.scale.setScalar(scale ?? 1);
  obj.position.fromArray(position ?? [0, 0, 0]);
}
