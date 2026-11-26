// Camera controls. Two modes, matching the stage's comfort modes:
//  - room:   first-person. Drag to look, WASD to move, Q/E down/up, Shift faster, wheel forward/back.
//            With a Marble collider the camera walks: it keeps eyeHeight above the floor under it and
//            stops at walls. Without one it flies freely.
//  - object: orbit a subject. Drag to orbit, wheel to zoom, a slow turntable when idle.
// Double-click goes to the point under the cursor (Spark's splat raycast).

import * as THREE from 'three';

const LOOK_SPEED = 0.0035; // rad per CSS pixel
const WALK_SPEED = 1.4; // m/s
const FAST = 3.5;
const WALL_GAP = 0.35; // m kept from a collider wall
const TURNTABLE = 0.12; // rad/s when idle in object mode
const IDLE_MS = 4000;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Controls {
  constructor(stage, loader) {
    this.stage = stage;
    this.loader = loader;
    this.cam = stage.cam;
    this.canvas = stage.canvas;
    this.keys = new Set();
    this.mode = 'room';
    // room
    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.eyeHeight = 1.6;
    // object
    this.target = new THREE.Vector3();
    this.oYaw = 0;
    this.oPitch = 0.15;
    this.dist = 2;
    this.minDist = 0.2;
    this.maxDist = 20;
    this.lastInput = 0;
    this.fly = null; // { from, to, t } eased move
    this.home = null;

    this.ray = new THREE.Raycaster();
    this.tmp = new THREE.Vector3();
    this.bind();
    stage.onTick((dt, now) => this.update(dt, now));
  }

  // ── setup per world ──────────────────────────────────────────────────────────────────────────
  setRoom({ pos = [0, 0, 0], quat, yaw, pitch, eyeHeight = 1.6 } = {}) {
    this.mode = 'room';
    this.stage.mode = 'room';
    this.eyeHeight = eyeHeight;
    this.pos.fromArray(pos);
    if (quat) {
      const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(quat).normalize(), 'YXZ');
      this.yaw = e.y;
      this.pitch = e.x;
    } else {
      this.yaw = yaw ?? 0;
      this.pitch = pitch ?? 0;
    }
    this.fly = null;
    this.home = { mode: 'room', pos: this.pos.clone(), yaw: this.yaw, pitch: this.pitch };
    this.cam.near = 0.05;
    this.cam.far = 1000;
    this.cam.fov = 60;
    this.cam.updateProjectionMatrix();
    this.apply();
  }

  setObject({ center, radius }) {
    this.mode = 'object';
    this.stage.mode = 'object';
    this.target.copy(center);
    const fov = THREE.MathUtils.degToRad(40);
    this.dist = (radius / Math.sin(fov / 2)) * 1.05;
    this.minDist = radius * 0.3;
    this.maxDist = radius * 12;
    this.oYaw = 0;
    this.oPitch = 0.15;
    this.fly = null;
    this.home = { mode: 'object', target: this.target.clone(), dist: this.dist, oYaw: 0, oPitch: 0.15 };
    this.cam.near = Math.max(0.005, radius * 0.01);
    this.cam.far = radius * 100;
    this.cam.fov = 40;
    this.cam.updateProjectionMatrix();
    this.apply();
  }

  reset() {
    const h = this.home;
    if (!h) return;
    this.fly = null;
    if (h.mode === 'room') {
      this.pos.copy(h.pos);
      this.yaw = h.yaw;
      this.pitch = h.pitch;
    } else {
      this.target.copy(h.target);
      this.dist = h.dist;
      this.oYaw = h.oYaw;
      this.oPitch = h.oPitch;
    }
    this.apply();
  }

  // ── input ────────────────────────────────────────────────────────────────────────────────────
  bind() {
    const c = this.canvas;
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      c.focus();
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      c.setPointerCapture(e.pointerId);
      this.touch();
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      this.fly = null;
      if (this.mode === 'room') {
        this.yaw -= dx * LOOK_SPEED;
        this.pitch = clamp(this.pitch - dy * LOOK_SPEED, -1.45, 1.45);
      } else {
        this.oYaw -= dx * LOOK_SPEED * 1.4;
        this.oPitch = clamp(this.oPitch + dy * LOOK_SPEED * 1.4, -1.4, 1.4);
      }
      this.touch();
    });
    const end = (e) => {
      if (drag?.id === e.pointerId) drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.fly = null;
        const s = Math.sign(e.deltaY) * Math.min(1, Math.abs(e.deltaY) / 100);
        if (this.mode === 'room') this.move(this.forward().multiplyScalar(-s * 0.5));
        else this.dist = clamp(this.dist * (1 + s * 0.12), this.minDist, this.maxDist);
        this.touch();
      },
      { passive: false }
    );
    c.addEventListener('dblclick', (e) => this.goTo(e.clientX, e.clientY));
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      this.keys.add(e.code);
      this.touch();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  touch() {
    this.lastInput = performance.now();
  }

  /** Double-click: fly to the splat point under the cursor. */
  goTo(clientX, clientY) {
    const mesh = this.loader.mesh;
    if (!mesh) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.cam.updateMatrixWorld();
    this.ray.setFromCamera(ndc, this.cam);
    const hits = [];
    try {
      mesh.raycast(this.ray, hits);
    } catch (e) {
      console.warn('[worldlabs] splat raycast failed:', e);
      return;
    }
    hits.sort((a, b) => a.distance - b.distance);
    const hit = hits[0];
    if (!hit) return;
    if (this.mode === 'room') {
      // stop 1.2 m short of the point (never behind the start), keep the walking height
      const dir = this.tmp.copy(hit.point).sub(this.pos);
      const len = dir.length();
      const to = this.pos.clone().addScaledVector(dir.normalize(), Math.max(0, len - 1.2));
      if (this.loader.collider) to.y = this.pos.y;
      this.fly = { kind: 'room', from: this.pos.clone(), to, t: 0 };
    } else {
      this.fly = { kind: 'object', from: this.target.clone(), to: hit.point.clone(), t: 0 };
    }
    this.touch();
  }

  forward() {
    return new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
  }

  /** Move by `delta` (world space), respecting the collider if there is one. */
  move(delta) {
    const col = this.loader.collider;
    if (!col) {
      this.pos.add(delta);
      return;
    }
    // walking: horizontal motion only, blocked by walls, then snapped to the floor
    const flat = this.tmp.set(delta.x, 0, delta.z);
    const len = flat.length();
    if (len > 1e-6) {
      this.ray.set(this.pos, flat.clone().normalize());
      this.ray.far = len + WALL_GAP;
      const wall = this.ray.intersectObject(col, true)[0];
      if (!wall) this.pos.add(flat);
    }
    this.pos.y += delta.y; // Q/E still work, so an odd collider cannot trap you
    this.snapToFloor();
  }

  snapToFloor() {
    const col = this.loader.collider;
    if (!col) return;
    this.ray.set(this.tmp.copy(this.pos).setY(this.pos.y + 0.5), new THREE.Vector3(0, -1, 0));
    this.ray.far = 50;
    const floor = this.ray.intersectObject(col, true)[0];
    this.ray.far = Infinity;
    if (floor) this.pos.y = floor.point.y + this.eyeHeight;
  }

  update(dt, now) {
    const k = this.keys;
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / 0.9);
      const e = f.t < 0.5 ? 2 * f.t * f.t : 1 - (-2 * f.t + 2) ** 2 / 2;
      (f.kind === 'room' ? this.pos : this.target).lerpVectors(f.from, f.to, e);
      if (f.t >= 1) this.fly = null;
    }
    if (this.mode === 'room') {
      const speed = (k.has('ShiftLeft') || k.has('ShiftRight') ? FAST : WALK_SPEED) * dt;
      const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const d = new THREE.Vector3();
      if (k.has('KeyW') || k.has('ArrowUp')) d.add(fwd);
      if (k.has('KeyS') || k.has('ArrowDown')) d.sub(fwd);
      if (k.has('KeyD') || k.has('ArrowRight')) d.add(right);
      if (k.has('KeyA') || k.has('ArrowLeft')) d.sub(right);
      if (k.has('KeyE') || k.has('Space')) d.y += 1;
      if (k.has('KeyQ')) d.y -= 1;
      if (d.lengthSq() > 0) {
        this.fly = null;
        this.move(d.normalize().multiplyScalar(speed));
      }
    } else {
      const speed = 1.2 * dt;
      if (k.has('KeyA') || k.has('ArrowLeft')) this.oYaw += speed;
      if (k.has('KeyD') || k.has('ArrowRight')) this.oYaw -= speed;
      if (k.has('KeyW') || k.has('ArrowUp')) this.dist = clamp(this.dist * (1 - speed * 0.6), this.minDist, this.maxDist);
      if (k.has('KeyS') || k.has('ArrowDown')) this.dist = clamp(this.dist * (1 + speed * 0.6), this.minDist, this.maxDist);
      if (now - this.lastInput > IDLE_MS && !this.fly) this.oYaw += TURNTABLE * dt;
    }
    this.apply();
  }

  apply() {
    if (this.mode === 'room') {
      this.cam.position.copy(this.pos);
      this.cam.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    } else {
      const cp = Math.cos(this.oPitch);
      this.cam.position.set(
        this.target.x + this.dist * cp * Math.sin(this.oYaw),
        this.target.y + this.dist * Math.sin(this.oPitch),
        this.target.z + this.dist * cp * Math.cos(this.oYaw)
      );
      this.cam.lookAt(this.target);
      this.stage.objectDist = this.dist;
    }
  }

  /** Current pose, for the console API / a worlds.json `start` entry. */
  pose() {
    const q = this.cam.quaternion;
    const r = (v) => Math.round(v * 1000) / 1000;
    return { pos: this.cam.position.toArray().map(r), quat: [q.x, q.y, q.z, q.w].map(r) };
  }
}
