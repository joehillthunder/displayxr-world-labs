// World Labs Worlds: a gallery of Gaussian-splat worlds (World Labs Marble exports, Spark samples)
// in glasses-free 3D on DisplayXR displays, 2D everywhere else.
//
// URL options:
//   ?world=<id>                 open a catalogue world
//   ?url=<splat>&kind=room|object[&scale=1][&flip=0]   open any .spz/.ply/.sog/.splat/.rad
//   ?help=0                     start with the help panel hidden
// Console: window.worldlabs = { stage, loader, controls, worlds, open(id|entry), pose(), state() }

import { Stage } from './stage.js';
import { WorldLoader, loadCatalogue, fileExt } from './worlds.js';
import { Controls } from './controls.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const stage = new Stage($('stage'));
const loader = new WorldLoader(stage);
const controls = new Controls(stage, loader);
let worlds = [];
let current = null;
let currentIndex = -1;

const ui = {
  name: $('worldName'),
  credit: $('credit'),
  gallery: $('gallery'),
  loading: $('loading'),
  loadingText: $('loadingText'),
  fill: $('loadingFill'),
  error: $('error'),
  depth: $('depth'),
  stereo: $('stereo'),
  help: $('help'),
  drop: $('drop'),
};

// ── loading ──────────────────────────────────────────────────────────────────────────────────
function showProgress(text, frac) {
  ui.loading.hidden = false;
  ui.loadingText.textContent = text;
  ui.error.textContent = '';
  if (frac == null) ui.loading.classList.add('indeterminate');
  else {
    ui.loading.classList.remove('indeterminate');
    ui.fill.style.width = `${Math.round(frac * 100)}%`;
  }
}

async function open(entry) {
  if (typeof entry === 'string') entry = worlds.find((w) => w.id === entry);
  if (!entry) return;
  current = entry;
  currentIndex = worlds.indexOf(entry);
  markGallery();
  ui.name.textContent = entry.title;
  setCredit(entry);
  showProgress(`Loading ${entry.title}…`, null);
  const t0 = performance.now();
  try {
    const mesh = await loader.load(entry, (f) => showProgress(`Loading ${entry.title}…`, f));
    if (!mesh) return; // superseded
    if (params.get('flip') === '1' && entry.fromUrl) loader.flip();
    placeCamera(entry);
    ui.loading.hidden = true;
    const ms = Math.round(performance.now() - t0);
    const splats = mesh.paged ? 'streamed LoD (pages load as you move)' : `splats=${mesh.numSplats}`;
    console.log(`[worldlabs] loaded ${entry.id} (${entry.kind}) in ${ms} ms, ${splats}`);
    if (entry.id && !entry.fileBytes) {
      const u = new URL(location.href);
      if (!entry.fromUrl) {
        u.searchParams.set('world', entry.id);
        history.replaceState(null, '', u);
      }
    }
  } catch (e) {
    console.error('[worldlabs] load failed', e);
    ui.loading.classList.remove('indeterminate');
    ui.loadingText.textContent = `Could not load ${entry.title}`;
    ui.error.textContent = String(e?.message || e);
  }
}

function placeCamera(entry) {
  if (entry.kind === 'object') {
    controls.setObject(loader.bounds());
  } else if (entry.start) {
    controls.setRoom({ ...entry.start, eyeHeight: entry.eyeHeight });
  } else {
    // No start pose: stand at the origin looking down -Z. Marble generates a world around the
    // viewpoint of its source image, at the origin, and after the Y-down flip (orient [1,0,0,0])
    // that camera's +Z forward becomes three's -Z, i.e. yaw 0.
    controls.setRoom({ pos: [0, 0, 0], yaw: 0, pitch: 0, eyeHeight: entry.eyeHeight });
    controls.snapToFloor();
    controls.home.pos.copy(controls.pos);
  }
}

function setCredit(entry) {
  ui.credit.textContent = '';
  if (!entry.credit) return;
  if (entry.creditLink) {
    const a = document.createElement('a');
    a.href = entry.creditLink;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = entry.credit;
    ui.credit.append(a);
  } else ui.credit.textContent = entry.credit;
}

// ── gallery and controls ─────────────────────────────────────────────────────────────────────
function buildGallery() {
  ui.gallery.textContent = '';
  for (const w of worlds) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = w.short || w.title;
    b.title = w.title;
    b.dataset.id = w.id;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => open(w));
    ui.gallery.append(b);
  }
}

function markGallery() {
  for (const b of ui.gallery.children) b.setAttribute('aria-pressed', String(b.dataset.id === current?.id));
}

function step(n) {
  if (!worlds.length) return;
  const i = (Math.max(0, currentIndex) + n + worlds.length) % worlds.length;
  open(worlds[i]);
}

ui.depth.addEventListener('input', () => stage.setDepth(Number(ui.depth.value)));

ui.stereo.addEventListener('click', async () => {
  await stage.setStereo(!stage.stereo);
});
stage.onModeChange = (on) => {
  ui.stereo.setAttribute('aria-pressed', String(on));
  ui.stereo.textContent = on ? '3D' : '2D';
};

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.code) {
    case 'KeyR':
      controls.reset();
      break;
    case 'KeyF':
      loader.flip();
      break;
    case 'KeyK':
      if (current) {
        current.kind = current.kind === 'room' ? 'object' : 'room';
        placeCamera({ ...current, start: current.kind === 'room' ? current.start : undefined });
      }
      break;
    case 'KeyC':
      loader.setColliderVisible(!loader.colliderVisible);
      break;
    case 'KeyN':
    case 'PageDown':
      step(1);
      break;
    case 'KeyP':
    case 'PageUp':
      step(-1);
      break;
    case 'KeyH':
      ui.help.hidden = !ui.help.hidden;
      break;
    default:
      return;
  }
  e.preventDefault();
});

// ── drag and drop: try a Marble export without touching worlds.json ──────────────────────────
const SPLAT_EXT = new Set(['spz', 'ply', 'sog', 'splat', 'ksplat', 'zip', 'rad']);
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  ui.drop.hidden = false;
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) ui.drop.hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  ui.drop.hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  const splat = files.find((f) => SPLAT_EXT.has(fileExt(f.name)));
  const glb = files.find((f) => ['glb', 'gltf'].includes(fileExt(f.name)));
  if (splat) {
    const entry = {
      id: `drop:${splat.name}`,
      title: splat.name,
      credit: 'Local file',
      kind: 'room',
      fileName: splat.name,
      fileBytes: await splat.arrayBuffer(),
    };
    if (glb) entry.colliderBytes = await glb.arrayBuffer();
    await open(entry);
  } else if (glb && current) {
    current.colliderBytes = await glb.arrayBuffer();
    await loader.loadCollider(current);
    loader.setColliderVisible(true); // a dropped collider is shown, so its alignment can be checked
    controls.snapToFloor();
  }
});

// ── boot ─────────────────────────────────────────────────────────────────────────────────────
async function boot() {
  if (params.get('help') === '0') ui.help.hidden = true;
  const session = await stage.start();
  if (session.woven && stage.displayModesSupported) ui.stereo.hidden = false;

  try {
    worlds = await loadCatalogue();
  } catch (e) {
    console.error('[worldlabs] catalogue failed', e);
    worlds = [];
  }
  buildGallery();

  const url = params.get('url');
  if (url) {
    await open({
      id: 'url',
      title: decodeURIComponent(url.split('/').pop().split('?')[0]),
      credit: url,
      kind: params.get('kind') === 'object' ? 'object' : 'room',
      url,
      scale: Number(params.get('scale')) || 1,
      collider: params.get('collider') || undefined,
      fromUrl: true,
    });
  } else {
    await open(worlds.find((w) => w.id === params.get('world')) || worlds[0]);
  }
}

window.worldlabs = {
  stage,
  loader,
  controls,
  get worlds() {
    return worlds;
  },
  open,
  pose: () => controls.pose(),
  state: () => ({
    world: current?.id,
    kind: current?.kind,
    woven: stage.woven,
    stereo: stage.stereo,
    depth: stage.depth,
    fps: Math.round(stage.lastFps),
    loaded: !!loader.mesh,
    collider: !!loader.collider,
    pose: controls.pose(),
  }),
};

boot();
