# World Labs Worlds (DisplayXR)

World Labs Gaussian-splat worlds (Marble exports, Spark samples) rendered with Spark in glasses-free
3D on DisplayXR, and in 2D elsewhere.
- Plain ES modules, no build step, no package.json.
- Pinned import map in `index.html`: three 0.180.0, `@sparkjsdev/spark` 2.1.0 and
  `@displayxr/inline3d` 1.45.1. This differs from the other demos' three 0.161 because Spark needs
  three ≥ 0.178. Keep the pins exact.
- Deployed by GitHub Pages from the `main` root. There is no CI, so test before pushing.

## Files
- `js/stage.js`: renderer, the one `SparkRenderer`, the inline-3D session, the rig, the per-eye loop
  and the store sizing.
- `js/worlds.js`: the `worlds.json` catalogue and the SplatMesh / collider loading.
- `js/controls.js`: walk/fly controls for rooms, orbit controls for objects, double-click to go to
  a point.
- `js/main.js`: UI, URL options, drag and drop, and `window.worldlabs`.

## Rules that were learned on the panel (don't undo them)
- **Store size:**
  - Woven, per eye = CSS × dpr × 0.5 (`WOVEN_VIEW_SCALE`), then shrink until the size fits
    `gl.drawingBufferWidth/Height`.
  - On the 8K panel, a full `dpr × 2` store gets silently clamped by the browser, and the weave
    reports `woven=false`.
- **No cover element** congruent with the full-window canvas. That got the canvas withheld with
  reason `no-quad`. Until `firstWoven`, `xrFrame` just clears to black.
- **Spark in stereo:**
  - Put the right eye on the left eye's `renderer.info.render.frame`, so both eyes share one sort.
  - Answer `getDrawingBufferSize()` with the eye size during eye draws.
  - Keep the `SparkRenderer` a direct child of the scene.
- **Comfort, room mode:** fixed convergence 2 m, `metersToVirtual` 1, ipd/parallax factor = depth
  slider (≤ 1). Don't use dynamic convergence inside a world; it locks onto the nearest wall.
- **Woven-canvas rules:**
  - `will-change: transform` on `#stage` from the first paint.
  - Size the store 2:1, then wait two frames before `addScene`.
  - No `backdrop-filter`, `filter` or `opacity` on the canvas or its ancestors.
  - Overlay panels are near-solid tints, and partial.

## Testing (demo PC: no Python or Node)
- Serve with `pwsh -NoProfile -File tools/serve.ps1 -Root . -Port 8811`. Ports 8765 and 8790-8793 are
  often taken.
- 2D: run `pwsh -NoProfile -File tools/smoke.ps1 [-Worlds coit] [-Eval "<js>"]`. It uses headless
  Chrome + SwiftShader (~1-2 fps, which is fine for loading checks). It writes PNGs and `smoke.json`.
- Panel: run `displayxr-compat/scripts/run-demo.ps1 -Demo "http://localhost:8811/?world=coit&help=0"`.
  Pass means `firstWoven woven=true confirmed=true`. Screenshots of a woven panel come out blank,
  so trust the log.
- `window.worldlabs.state()` / `.pose()` / `.open(id)` are there for scripted checks.
