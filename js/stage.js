// The 3D stage: one persistent canvas, woven by the DisplayXR inline-3D SDK when the browser and
// display support it, and plain 2D everywhere else. Splats are drawn by World Labs' Spark.
//
// Rig: a CAMERA rig with the attach pattern (the eye cameras hang off the app camera, and the rig is
// sent identity-posed every frame), as in displayxr-aviation-coach, so a moving camera has no
// one-frame stereo lag.
//
// Two comfort modes:
//  - room   (a Marble world, the camera inside it): FIXED convergence 2 m in front of the camera at
//           real scale (metersToVirtual 1), eye separation never above the viewer's real IPD. These
//           are the numbers the DisplayXR auto-3D shim settled on for Marble worlds
//           (displayxr-web/tools/auto3d-shim/README.md, "An open scene"): dynamic convergence inside
//           a room locks onto the nearest wall and the rest of the room gets huge disparity.
//  - object (a bounded splat seen from outside): converge on the subject, and scale the eye
//           separation with distance so the subject reads like a model ~0.6 m from the viewer.
//
// Two Spark details matter for stereo (both found and fixed in the auto-3D shim):
//  1. Spark re-sorts once per renderer frame (`renderer.info.render.frame`). Two eye renders count
//     as two frames, so the sort ping-pongs between the eyes. Fix: the right eye draw is put back on
//     the left eye's frame number, so both eyes share one sort (what Spark does for its own WebXR).
//  2. Spark sizes splats from `renderer.getDrawingBufferSize()`. Woven, the store is double width,
//     so splats would be sized for the whole store. Fix: during an eye draw it answers the eye size.

import * as THREE from 'three';
import { SparkRenderer } from '@sparkjsdev/spark';
import { createInline3D, inline3dDisplayModesSupported } from '@displayxr/inline3d';
import { EyeCamera, cameraRigFromCamera } from '@displayxr/inline3d/three';

export const ROOM_CONVERGENCE_M = 2;
const OBJECT_REF_M = 0.6; // an object reads as if it were this far from the viewer
const WOVEN_VIEW_SCALE = 0.5; // per-eye px per device px on a Leia panel (recommendedViewScale)
const MONO_MAX_DPR = 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const nextFrames = (n) => new Promise((res) => {
  const step = () => (--n <= 0 ? res() : requestAnimationFrame(step));
  requestAnimationFrame(step);
});

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.woven = false;
    this.stereo = true;
    this.depth = 1; // 0 flat .. 1 full (room: real IPD; object: the distance-scaled default)
    this.mode = 'room';
    this.objectDist = 1; // camera -> subject distance, set by the controls in object mode
    this.tickers = [];
    this.frameCount = 0;
    this.lastFps = 0;
    this.fpsLogs = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: false }));
    // pixelRatio MUST be 1: layer.getViewport() reports backing-store pixels, and three would
    // multiply them again. The backing store is sized in device pixels by hand (sizeToCanvas).
    r.setPixelRatio(1);
    r.autoClear = false;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setClearColor(0x000000, 1);

    // Spark fix 2: answer the eye size while an eye is being drawn.
    this.eyeSize = null;
    const origSize = r.getDrawingBufferSize.bind(r);
    r.getDrawingBufferSize = (target) => (this.eyeSize ? target.set(this.eyeSize[0], this.eyeSize[1]) : origSize(target));

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x000000);

    // The app camera is IN the scene: the eye cameras hang off it (attach pattern), and three only
    // updates a parented camera through a scene traversal.
    this.cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 1000);
    this.scene.add(this.cam);
    this.eyes = [new EyeCamera(THREE), new EyeCamera(THREE)];
    this.rigScratch = {};

    // One SparkRenderer for the page, a direct child of the scene.
    this.spark = new SparkRenderer({ renderer: r, minSortIntervalMs: 16 });
    this.scene.add(this.spark);

    window.addEventListener('resize', () => this.sizeToCanvas());
  }

  onTick(fn) {
    this.tickers.push(fn);
  }

  // ── session ──────────────────────────────────────────────────────────────────────────────────
  async start() {
    this.sizeToCanvas();
    let wall = null;
    try {
      wall = await createInline3D({ lazy: false });
    } catch (e) {
      console.warn('[worldlabs] inline-3D unavailable:', e);
    }
    if (!wall?.supported) {
      this.woven = false;
      this.monoLoop();
      console.log('[worldlabs] 2D (no DisplayXR inline-3D in this browser)');
      return { woven: false, firstWoven: Promise.resolve({ woven: false }) };
    }
    this.wall = wall;
    this.woven = true;
    // Woven-canvas rule 4: commit the canvas before registering it. The 2:1 store goes in first,
    // then two animation frames pass before addScene (will-change is in the stylesheet).
    this.sizeToCanvas();
    await nextFrames(2);
    for (const eye of this.eyes) this.cam.add(eye.camera);
    // The first rig goes in at construction so the very first located frame is already ours.
    this.handle = wall.addScene(this.canvas, (views, layer) => this.xrFrame(views, layer), {
      viewRig: this.currentRig(),
    });
    wall.on?.('renderingmodechange', (e) => {
      this.stereo = e.viewCount !== 1;
      this.onModeChange?.(this.stereo);
    });
    window.addEventListener('pagehide', () => wall.close?.());
    // The format displayxr-compat's run-demo.ps1 parses for its verdict.
    // Woven-canvas rule 5 without an overlay: until the browser has joined the canvas, both eyes
    // draw plain black, so the raw side-by-side pair it shows meanwhile is just black. (A cover
    // element congruent with a full-window canvas is itself a "full-bleed overlay sharing the canvas
    // rect" and kicks the canvas out of the weave: measured here as withheld 'no-quad'.)
    this.revealed = false;
    this.handle.firstWoven?.then((r) => {
      this.revealed = true;
      console.log(`[worldlabs] firstWoven woven=${r?.woven} confirmed=${r?.confirmed} reason=${r?.reason} ms=${r?.ms}`);
    });
    console.log('[worldlabs] inline-3D woven');
    return { woven: true, firstWoven: this.handle.firstWoven ?? Promise.resolve({ woven: true }) };
  }

  get displayModesSupported() {
    return this.woven && inline3dDisplayModesSupported();
  }

  async setStereo(on) {
    if (!this.displayModesSupported) return false;
    await this.wall.setStereoEnabled(on);
    this.stereo = on;
    this.onModeChange?.(on);
    return true;
  }

  setDepth(d) {
    this.depth = clamp(d, 0, 1);
  }

  /** The rig for the current comfort mode (see the header). */
  currentRig() {
    if (this.mode === 'room') {
      const k = this.depth; // never above the real IPD
      return cameraRigFromCamera(THREE, this.cam, {
        convergence: ROOM_CONVERGENCE_M,
        metersToVirtual: 1,
        ipdFactor: k,
        parallaxFactor: k,
        attach: true,
        out: this.rigScratch,
      });
    }
    const d = Math.max(0.05, this.objectDist);
    return cameraRigFromCamera(THREE, this.cam, {
      convergence: d * 1.05, // the subject sits just behind the glass, its near side out of it
      ipdFactor: this.depth * clamp(d / OBJECT_REF_M, 0.05, 40),
      attach: true,
      out: this.rigScratch,
    });
  }

  /**
   * Size the backing store. Woven, it is a DOUBLE-WIDTH side-by-side store (left eye | right eye)
   * in the same CSS box, and a naive `clientWidth × dpr × 2` breaks on big panels: on the 8K Leia
   * monitor (2560×1440 CSS at dpr 3) it asks for 15360×4320, past the GPU's drawing-buffer limit.
   * The browser then silently allocates a smaller buffer (10861×3054 measured) while getViewport()
   * keeps splitting canvas.width, so the eyes land off-centre and the weave reports woven=false.
   *
   * The rule is inline3d's sceneBufferSize (newer SDKs) and the native runtime's: per eye, window
   * device px × the panel's recommended view scale (0.5 on Leia: each view gets half the panel's
   * pixels after weaving, so more is fill rate spent on nothing — and splats are fill-rate bound).
   * Then shrink both axes by one factor until the store fits the buffer the browser really gives.
   */
  sizeToCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = this.canvas.clientWidth || 960;
    const cssH = this.canvas.clientHeight || 540;
    let w;
    let h;
    if (this.woven) {
      const scale = Math.max(WOVEN_VIEW_SCALE * dpr, Math.min(dpr, 1)); // never below 1 CSS px per eye px
      w = Math.round(cssW * scale);
      h = Math.round(cssH * scale);
    } else {
      const pr = Math.min(dpr, MONO_MAX_DPR);
      w = Math.round(cssW * pr);
      h = Math.round(cssH * pr);
    }
    const cols = this.woven ? 2 : 1;
    for (let tries = 0; tries < 6; tries++) {
      w = Math.max(1, w);
      h = Math.max(1, h);
      this.renderer.setSize(w * cols, h, false);
      const gl = this.renderer.getContext();
      const bw = gl.drawingBufferWidth;
      const bh = gl.drawingBufferHeight;
      if (bw >= w * cols && bh >= h) break;
      const s = Math.min(bw / (w * cols), bh / h) * 0.98;
      if (!this.warnedClamp) {
        this.warnedClamp = true;
        console.warn(`[worldlabs] drawing buffer clamped to ${bw}×${bh} for a ${w * cols}×${h} store; shrinking the eyes by ${s.toFixed(2)}`);
      }
      w = Math.floor(w * s);
      h = Math.floor(h * s);
    }
    this.eyePx = [w, h];
    this.cam.aspect = cssW / cssH;
    this.cam.updateProjectionMatrix();
  }

  tick(now) {
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    for (const fn of this.tickers) fn(dt, now);
    // fps, once a second
    this.frameCount++;
    if (!this.fpsT0) this.fpsT0 = now;
    if (now - this.fpsT0 >= 1000) {
      this.lastFps = (this.frameCount * 1000) / (now - this.fpsT0);
      this.frameCount = 0;
      this.fpsT0 = now;
      // every 5 s, for displayxr-compat (it reads the last "fps=" line)
      if (++this.fpsLogs % 5 === 0) console.log(`[worldlabs] fps=${this.lastFps.toFixed(1)} mode=${this.mode} woven=${this.woven}`);
    }
  }

  xrFrame(views, layer) {
    // Validate BEFORE clearing: a short view list or a missing viewport on a loaded frame must not
    // become a dark tile.
    if (!views || views.length < 2 || !layer) return;
    const vps = views.map((v) => layer.getViewport(v));
    if (vps.some((vp) => !vp || vp.width <= 0 || vp.height <= 0)) return;
    this.tick(performance.now());
    this.handle.setViewRig(this.currentRig());
    this.scene.updateMatrixWorld();
    const r = this.renderer;
    if (!this.revealed) {
      r.setViewport(0, 0, r.domElement.width, r.domElement.height);
      r.setClearColor(0x000000, 1);
      r.clear();
      return;
    }
    r.clear();
    r.setScissorTest(true);
    const frame0 = r.info.render.frame;
    for (let i = 0; i < 2; i++) {
      const vp = vps[i];
      r.setViewport(vp.x, vp.y, vp.width, vp.height);
      r.setScissor(vp.x, vp.y, vp.width, vp.height);
      this.eyes[i].setLocalFromView(views[i]);
      // Spark fix 1: the right eye is the same renderer frame as the left (one shared sort).
      if (i === 1) r.info.render.frame = frame0;
      this.eyeSize = [vp.width, vp.height];
      r.render(this.scene, this.eyes[i].camera);
    }
    this.eyeSize = null;
    r.setScissorTest(false);
  }

  monoLoop() {
    const size = new THREE.Vector2();
    const loop = (now) => {
      requestAnimationFrame(loop);
      this.tick(now);
      const r = this.renderer;
      r.getSize(size);
      r.clear();
      r.setViewport(0, 0, size.x, size.y);
      r.render(this.scene, this.cam);
    };
    requestAnimationFrame(loop);
  }
}
