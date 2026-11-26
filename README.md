# World Labs Worlds — DisplayXR

World Labs Gaussian-splat worlds, rendered with World Labs' own three.js renderer
[Spark](https://sparkjs.dev/), in glasses-free 3D on DisplayXR displays (Leia SR panels via the
DisplayXR Browser). Any other browser shows the same page in 2D.

- **Coit Tower, San Francisco**: a 40-million-splat capture streamed with Spark 2.0 level of detail
  (`.rad`) from the World Labs CDN. You walk through it in first person.
- **Hobbiton** (24M splats) and **Cozy Spaceship** (6M splats): worlds made with World Labs Marble,
  streamed with level of detail.
- **Jastrzębia Góra, Poland**: a 100-million-splat scan (2.75 GB), streamed. It is the stress test.
- **Painted Bedroom**: a Marble world, as a single `.spz`.
- **Butterfly**: the Spark sample splat, shown as an object on a turntable.
- **Your Marble worlds**: export from [Marble](https://marble.worldlabs.ai/) and drop the file on
  the page, or add it to `worlds.json`. See below.

## Run it

Plain ES modules, no build step. Serve the folder and open it:

```powershell
pwsh -NoProfile -File tools/serve.ps1 -Root . -Port 8811
# then open http://localhost:8811/ in the DisplayXR Browser (3D) or any browser (2D)
```

| URL option | Effect |
|---|---|
| `?world=<id>` | Open a catalogue world: `coit`, `hobbiton`, `spaceship`, `poland`, `bedroom`, `butterfly` |
| `?url=<splat>&kind=room\|object&scale=1&collider=<glb>` | Open any `.spz` / `.ply` / `.sog` / `.splat` / `.rad` |
| `?help=0` | Start with the help panel hidden |

**Controls.** In room worlds: drag to look, WASD to move, Q/E to go down/up, Shift to go faster.
For objects: drag to orbit, wheel to zoom. Everywhere:
- Double-click to go to the point under the cursor.
- **R** resets the view, **F** flips the world upside down, **K** switches room/object.
- **C** shows the collider wireframe, **N**/**P** go to the next/previous world, **H** hides help.
- The **Depth** slider sets stereo strength, and **3D/2D** switches lens mode on displays that support it.

## Adding Marble worlds

1. In Marble, export the world as **`.spz`** (smaller) or `.ply`. Also export the
   **collider mesh (`.glb`)** if you want to walk on the floor instead of flying.
2. Quick look: drag the `.spz` (and the `.glb`) onto the page. The world opens in room mode at the
   origin, which is where Marble generated it from.
3. To keep it: copy the files to `assets/worlds/<id>/` and add an entry to `worlds.json`, starting
   from `template_marble_world`. Then:
   - If the world is upside down, press **F**, then set `"orient": [0, 0, 0, 1]` in the entry.
   - If the collider doesn't line up (press **C** to see it), set `colliderOrient` / `colliderScale`.
   - Walk to a good spot and run `worldlabs.pose()` in the console. Paste the result as `"start"`.
4. GitHub Pages serves files up to 100 MB. Most Marble `.spz` exports are smaller than that.
   Larger worlds can be hosted anywhere that sends `Access-Control-Allow-Origin`.

Check the Marble terms for the world before publishing it here.

## Compatibility notes: World Labs content on DisplayXR

Measured on DisplayXR Browser 1.7.3 / runtime 2.43.4 / Leia SR 1.39, 8K Dell UP3218KA panel,
RTX 5070 Ti (`displayxr-compat`, box `desktop-rag92dl`, 2026-11-25):

| World | Result | FPS |
|---|---|---|
| Coit Tower, 40M splats, streamed `.rad` LoD | **woven** (browser-confirmed, 1.7 s) | 60 |
| Hobbiton, Marble, 24M splats, streamed | **woven** (browser-confirmed, 1.4 s) | 60 (min 53) |
| Cozy Spaceship, Marble, 6M splats, streamed | **woven** (browser-confirmed, 1.6 s) | 60 (min 50) |
| Painted Bedroom, Marble `.spz`, 500k splats | **woven** (browser-confirmed, 1.9 s) | 60 |
| Poland, 100M splats, streamed | **woven** (browser-confirmed, 1.7 s) | 60 after a ~25 s stall on first load |
| Butterfly `.spz`, 177k splats | **woven** (browser-confirmed, 1.5 s) | 60 |

- **Formats:** everything Spark 2.1 reads works unchanged: `.spz`, `.ply`, `.sog`, `.splat`,
  `.ksplat`, and streamed `.rad` (`paged: true`). No conversion is needed.
- **Poland stalls on first load.** In the one run that did not overlap another compat session, the
  100M-splat world froze for about 25 s while the first pages arrived, then held 60 fps. It is listed last
  among the streamed worlds as the stress test. Re-measure it on a quiet panel before demoing it.
- **Asset hosts.** Coit and Poland stream from World Labs' CDN (`wlt-ai-cdn.art`). Hobbiton and Cozy
  Spaceship come from the original Spark bucket (`storage.googleapis.com/forge-dev-public`). The CDN copies
  of those two answer the root file but return an HTML page for some of their chunks, which shows up
  as `Invalid RAD magic: 0x6f64213c` (the bytes `<!do`).
- **Streaming LoD works in stereo.** Spark pages the `.rad` in by HTTP range requests as the camera
  moves. Both eyes share one LoD selection and one sort.
- **Two Spark fixes are needed for stereo** (in `js/stage.js`; the DisplayXR auto-3D shim does the
  same for unmodified pages):
  1. The right eye's draw is put on the left eye's renderer frame number. Without this, Spark
     re-sorts per eye and the order ping-pongs between the two viewpoints.
  2. During each eye draw, `getDrawingBufferSize()` returns the eye's size, not the double-width store.
- **Big panels.** On an 8K panel at dpr 3, a naive full-window side-by-side store is 15360×4320.
  That is past the drawing-buffer limit: the browser silently clamps it, the eyes go off-centre,
  and the weave reports `woven=false`. The store is sized per eye at device px × 0.5, which is the
  panel's view scale, and shrunk to whatever buffer the browser really allocates. This also took
  the 40M world from about 30 fps to 60.
- **No full-bleed cover element.** A cover congruent with the full-window canvas got the canvas
  withheld (`no-quad`). Instead, both eyes draw black until `handle.firstWoven`.
- **Comfort.** Room worlds use the auto-3D shim's numbers for Marble worlds: fixed convergence 2 m
  in front of the camera, real scale (`metersToVirtual` 1), and eye separation never above the
  viewer's IPD. Coit is shown at `scale: 10`, as on World Labs' own viewer. That is a ~1:6
  miniature of the real tower, which gives a city vista more depth than true scale would.
- **Known gaps.** Marble colliders are app-side (this demo uses three's raycaster). The native
  `displayxr-demo-gaussiansplat` viewer does not read SOG v3 (PlayCanvas splat-transform 3.x).

## Tests

- `tools/smoke.ps1`: headless Chrome over CDP, with no Node or Python. It loads every world in 2D
  and reports state, console errors and screenshots.
- On a DisplayXR box: `displayxr-compat/scripts/run-demo.ps1 -Demo world-labs` (or a URL). It reads
  the page's `[worldlabs] firstWoven woven=… confirmed=…` and `fps=` lines.

## Credits

- Butterfly splat © World Labs (from Spark, sparkjs.dev), used with permission.
- Coit Tower capture by [Vincent Woo](https://vincentwoo.com/), streamed by World Labs' Spark 2.0.
- [Spark](https://github.com/sparkjsdev/spark) (MIT), [three.js](https://threejs.org/) (MIT),
  [`@displayxr/inline3d`](https://github.com/DisplayXR/displayxr-web).
