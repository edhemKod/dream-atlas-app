// Dream Atlas map maker: state, interaction, sidebar and inspector.
import { Renderer, buildRegionCache } from './render.js';
import { glyphName, glyphPath, drawGlyph, GROUP_COLOR, GROUP_ORDER, GROUP_LABEL, PIN_COLOR, PIN_MARK, PATH_STYLES, AREA_STYLES,
         REGION_PALETTE, regionColors, forDepth } from './styles.js';
import { createJournal, whenLabel } from './journal.js';
import { createLane } from './lane.js';
import { createHome } from './home.js';
import { createStack } from './stack.js';
import { floorsHtml, bindFloors } from './floors.js';
import { buildRelief } from './relief.js';
import { MODES, RANGES, rangeDates, aggregate, buildLayer, legend, FEELING_COLOR } from './modes.js';

const api = (method, ...args) => window.atlas.call(method, args);
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DEPTH_LABEL = { surface: 'Surface', high: 'High elevation', underground: 'Underground' };
const MOOD_COLOR = { positive: '#BFE3C8', neutral: '#E4E5E9', negative: '#F4C7CF' };

const st = {
  depth: 'surface', map: null, regionCache: new Map(), kinds: [], kindByCode: {},
  cam: { x: 200, y: 200, s: 7 }, tool: 'select', view: 'map', libTab: 'stamps', libQuery: '',
  stampKind: 'house', pathStyle: 'street', areaStyle: 'water', brush: 1, activeRegion: null, erasing: false, regionErase: false,
  selection: null, hover: null, draft: [], drag: null, showGrid: true, showQuadrants: true,
  inbox: [], assigning: null, dreams: [], dreamDetail: null,
  showNames: true, showRelief: true, collapsed: new Set(), picking: null, showGhost: true, ghost: null,
  mode: 'terrain', range: 'all', modeAgg: null, modeLayer: null,
  regionDraft: { name: '', color: null }, carryPlaces: true, carryShapes: true,
  regionBrowse: { q: '', quad: 'all', mood: 'any', life: '', sort: 'name' }, regionStats: null,
};
// Light per-viewer UI preferences (names toggle, collapsed marker groups). Storage can be unavailable, so never rely on it.
const PREFS_KEY = 'dream-atlas.ui';
try {
  const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
  if (typeof p.showNames === 'boolean') st.showNames = p.showNames;
  if (Array.isArray(p.collapsed)) st.collapsed = new Set(p.collapsed);
  if (['3m', '1y', 'all'].includes(p.range)) st.range = p.range;
  if (typeof p.carryPlaces === 'boolean') st.carryPlaces = p.carryPlaces;
  if (typeof p.carryShapes === 'boolean') st.carryShapes = p.carryShapes;
  if (typeof p.showRelief === 'boolean') st.showRelief = p.showRelief;
} catch { /* ignore */ }
function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ showNames: st.showNames, collapsed: [...st.collapsed], range: st.range, carryPlaces: st.carryPlaces, carryShapes: st.carryShapes, showRelief: st.showRelief })); } catch { /* ignore */ }
}
const renderer = new Renderer($('#map'));
let dirty = true;
const redraw = () => { dirty = true; };
(function loop() { if (dirty) { if (st.stack) stack.draw(); else renderer.draw(st); dirty = false; } requestAnimationFrame(loop); })();

// ---- helpers ------------------------------------------------------------------

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 5000 : 2600);
}
async function safe(fn) { try { return await fn(); } catch (e) { toast(e.message, true); return undefined; } }

function quadrantOf(x, y) {
  const o = st.map.origin;
  if (Math.abs(x - o.x) <= 2 && Math.abs(y - o.y) <= 2) return 'C';
  return (y < o.y ? 'N' : 'S') + (x < o.x ? 'W' : 'E');
}

function glyphCanvas(kind, size = 18) {
  const k = st.kindByCode[kind];
  const group = k?.attrs.group ?? 'dream';
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = c.height = size * dpr; c.style.width = c.style.height = size + 'px';
  const g = c.getContext('2d');
  g.scale(dpr * size / 16, dpr * size / 16);
  if (group === 'annotation') {
    g.beginPath(); g.arc(8, 8, 5, 0, Math.PI * 2); g.fillStyle = PIN_COLOR[kind] ?? '#9AA0AA'; g.fill();
    if (PIN_MARK[kind]) { g.font = '700 7.5px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(PIN_MARK[kind], 8, 8.4); }
  } else {
    g.strokeStyle = kind === 'birth_house' ? '#6A64B8' : GROUP_COLOR[group]; g.lineWidth = 1.4; g.lineJoin = 'round'; g.lineCap = 'round';
    drawGlyph(g, kind, group, k?.label);
  }
  return c;
}

function lineSample(style, kind) {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = 40 * dpr; c.height = 14 * dpr; c.style.width = '40px'; c.style.height = '14px';
  const g = c.getContext('2d'); g.scale(dpr, dpr);
  if (kind === 'area') {
    const a = AREA_STYLES[style];
    g.beginPath(); g.roundRect(2, 1, 36, 12, 4);
    if (a.fill === 'fog') { g.fillStyle = '#F5F3EE'; g.fill(); g.fillStyle = '#D6D3CB'; for (let x = 5; x < 38; x += 4) for (let y = 4; y < 13; y += 4) g.fillRect(x, y, 1, 1); }
    else { g.fillStyle = a.fill; g.fill(); }
    g.strokeStyle = a.stroke; g.stroke();
  } else {
    for (const l of PATH_STYLES[style].layers) {
      g.beginPath(); g.moveTo(2, 9); g.bezierCurveTo(14, 2, 26, 12, 38, 5);
      g.strokeStyle = l.c; g.lineWidth = Math.max(1.2, l.w * 5); g.lineCap = 'round';
      g.setLineDash(l.dash ? l.dash.map(d => Math.max(2, d * 5)) : []); g.stroke();
    }
  }
  return c;
}

// ---- loading --------------------------------------------------------------------

async function loadMap(keepSelection = true) {
  const map = await safe(() => api('getMap', st.depth));
  if (!map) return;
  st.map = map;
  st.regionCache = new Map(map.regions.map(r => [r.id, buildRegionCache(r)]));
  if (keepSelection && st.selection && !findSelected()) st.selection = null;
  if (!keepSelection) { st.selection = null; st.multi = null; }
  if (st.multi) pruneMulti();
  if (st.activeRegion && !map.regions.some(r => r.id === st.activeRegion)) st.activeRegion = null;
  await Promise.all([loadGhost(), loadRelief()]); // side by side, not one after the other
  redraw();
  renderInspector();
  if (st.mode !== 'terrain') loadModes();
  if (st.stack) await stack.reload(); // an edit made in the 3D view shows there at once
}
// Terrain heights for the 2D relief: fetched and turned into a picture and contour lines only when they change.
let reliefKey = '';
async function loadRelief() {
  const cells = await safe(() => api('getTerrain', st.depth));
  const key = st.depth + JSON.stringify(cells ?? []);
  if (key === reliefKey) return;
  reliefKey = key;
  st.relief = buildRelief(cells ?? []);
}

// ---- doors between depths ------------------------------------------------------------------

const DEPTH_ORDER = ['high', 'surface', 'underground'];
// Step through a door: switch depth, stay over the same spot, and select the place on the other side
// (the nearest place within 4 cells that has a door back). If there is none, offer to make it.
async function goThroughDoor(p, depth) {
  const from = st.depth, x = p.x, y = p.y;
  await setDepth(depth);
  centerOn(x, y, Math.max(st.cam.s, 7));
  const other = st.map.places
    .filter(q => q.doors.includes(from) && Math.hypot(q.x - x, q.y - y) <= 4)
    .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
  if (other) { select({ type: 'place', id: other.id }); return; }
  if (!confirm(`Nothing leads back up from here yet.\n\nCreate "${p.name}" on the ${DEPTH_LABEL[depth].toLowerCase()} layer at this spot, with a door back to ${DEPTH_LABEL[from].toLowerCase()}?`)) return;
  const id = await safe(() => api('createPlace', { name: p.name, kind: p.kind, depth, x, y }));
  if (!id) return;
  await safe(() => api('setDoors', id, [from]));
  await loadMap();
  select({ type: 'place', id });
  toast(`Made the other end of ${p.name}. Ctrl Z undoes it.`);
}

// ---- the surface, seen faintly from underground or from above ------------------------------

async function loadGhost() {
  if (st.depth === 'surface' || !st.showGhost) { st.ghost = null; return; }
  st.ghost = (await safe(() => api('getMap', 'surface'))) ?? null;
}

// ---- undo -------------------------------------------------------------------------------

async function undoRedo(redo) {
  const r = await safe(() => api(redo ? 'redo' : 'undo'));
  if (r === undefined) return; // error already shown
  if (!r) { toast(redo ? 'Nothing to redo.' : 'Nothing to undo.'); return; }
  toast(`${redo ? 'Redid' : 'Undid'}: ${r.label}`);
  await loadMap(); // reloads the 3D view too
  if (st.selection && !findSelected()) select(null); else renderInspector();
}

// ---- map modes ---------------------------------------------------------------------------

const modeRange = () => (st.mode === 'terrain' || st.mode === 'change' ? { from: null, to: null } : rangeDates(st.range));
// The change mode compares "since this date" with everything before it.
const changeSplit = () => rangeDates(st.range === 'all' ? '3m' : st.range).from;
let modeToken = 0, lastModeJson = '';
async function loadModes(force = false) {
  const token = ++modeToken;
  if (st.mode === 'terrain') { st.modeAgg = null; st.modeLayer = null; lastModeJson = ''; renderModes(); if (st.stack) await stack.modesChanged(); redraw(); return; }
  const data = await safe(() => api('modeData', { depth: st.depth, ...modeRange() }));
  if (!data || token !== modeToken) return;
  const json = JSON.stringify(data) + st.mode + JSON.stringify(st.range);
  if (!force && json === lastModeJson && st.modeAgg) return;
  lastModeJson = json;
  if (st.mode === 'life' && !st.lifeAreas) st.lifeAreas = (await safe(() => api('journalVocab')))?.life_area ?? [];
  st.modeExtra = { lifeAreas: st.lifeAreas, split: changeSplit() };
  st.modeAgg = aggregate(data, st.modeExtra.split);
  st.modeLayer = st.mode === 'quadrants' ? null : buildLayer(st.mode, st.modeAgg, st.modeExtra);
  renderModes();
  if (st.stack) await stack.modesChanged(); // the three layers take the same colours
  redraw();
}
function setMode(mode) {
  if (st.mode === mode) return;
  st.mode = mode;
  if (mode === 'terrain' && st.selection?.type === 'cell') st.selection = null;
  loadModes(true);
  renderInspector();
}
function setRange(range) {
  st.range = range;
  if (typeof range === 'string') savePrefs();
  loadModes(true); renderInspector(); lane.render();
}
function renderModes() {
  const bar = $('#modes');
  bar.innerHTML = MODES.map(m => `<button data-mode="${m.id}" class="${st.mode === m.id ? 'on' : ''}" title="${m.label} (${m.key})" role="tab" aria-selected="${st.mode === m.id}">${m.label}</button>`).join('');
  bar.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelector('[data-lane]')?.classList.toggle('on', lane.open);
  lane.render();
  const lg = $('#legend');
  if (st.mode === 'terrain' || !st.modeAgg) { lg.hidden = true; return; }
  lg.hidden = false;
  const custom = typeof st.range === 'object';
  const ranges = st.mode === 'change' ? RANGES.filter(([k]) => k !== 'all') : RANGES;
  const isOn = k => !custom && (st.range === k || (st.mode === 'change' && st.range === 'all' && k === '3m'));
  const fmt = d => d ? new Date(d + 'T12:00:00').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' }) : '...';
  lg.innerHTML = `<div class="lg-top"><b>${MODES.find(m => m.id === st.mode).label}</b>${custom
    ? `<span class="chip on">${fmt(st.range.from)} - ${fmt(st.range.to)} <button class="chip-x" id="lg-clear" aria-label="Clear the time window">×</button></span>`
    : `<div class="seg small">${ranges.map(([k, l]) => `<button data-range="${k}" class="${isOn(k) ? 'on' : ''}">${st.mode === 'change' ? 'Last ' + l.toLowerCase() : l}</button>`).join('')}</div>`}</div>`
    + legend(st.mode, st.modeAgg, esc, st.modeExtra);
  lg.querySelector('#lg-clear')?.addEventListener('click', () => setRange('all'));
  lg.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => setRange(b.dataset.range)));
}

async function loadInbox() {
  const inbox = await safe(() => api('inbox'));
  if (!inbox) return;
  st.inbox = inbox;
  const c = $('#inbox-count');
  const changed = c.textContent !== String(inbox.length);
  c.hidden = !inbox.length; c.textContent = inbox.length;
  if (st.view === 'inbox') renderSide();
  if (changed && !st.selection && st.tool !== 'region') renderInspector();
}

async function loadDreams() {
  const d = await safe(() => api('recentDreams', { limit: 60 }));
  if (d) { st.dreams = d; if (st.view === 'journal') renderSide(); }
}

function findSelected() {
  const sel = st.selection;
  if (!sel || !st.map) return null;
  if (sel.type === 'place') return st.map.places.find(p => p.id === sel.id);
  if (sel.type === 'region') return st.map.regions.find(r => r.id === sel.id);
  if (sel.type === 'object') return st.map.objects.find(o => o.id === sel.id);
  if (sel.type === 'dream') return st.dreamDetail;
  if (sel.type === 'cell') return sel;
  return null;
}

const journal = createJournal({ st, api, safe, toast, esc, $, loadMap, loadInbox, setView, startPicking, showLocation, placeLater, onNight: () => lane.refresh?.() });
$('#new-dream').addEventListener('click', () => journal.newDream());
$('#morning').addEventListener('click', () => journal.openCheckIn());
$('#evening').addEventListener('click', () => journal.openEvening());
const home = createHome({ st, api, safe, esc, $, setView,
  openDream: n => journal.openDream(n),
  openLifeEvent: async id => { await setView('life'); if (id) await journal.openEvent(id); else journal.newLifeEvent(); },
  showOnMap: async range => { await setView('map'); if (st.depth !== 'surface') await setDepth('surface'); setMode('mood'); setRange(range); if (!lane.open) lane.toggle(); },
  revealOnMap: (type, id, depth) => showLocation({ depth, [type === 'place' ? 'place_id' : 'region_id']: id }),
});
// If the graphics process drops the canvases (too much graphics memory, a driver hiccup), draw everything again
// when they come back: the map, the library icons, the map mode colours.
$('#map').addEventListener('contextrestored', () => { if (st.view === 'map') renderSide(); if (st.mode !== 'terrain') loadModes(true); redraw(); });
// ---- drawing in the 3D view: the same tools as on the 2D map, on whichever layer is under the pointer ---------------
// The 2D map's state (st.depth, st.map, the draft, the brush) follows the layer being drawn on, so placing, painting,
// drawing and moving go through exactly the same code as in 2D. The right-hand panel is the 2D one while a drawing
// tool is on or a region is selected; otherwise it is the 3D view's own.
const EDIT3D = new Set(['stamp', 'region', 'path', 'area', 'label']);
async function useDepth(depth) {
  if (st.depth === depth && st.map) return;
  const map = await safe(() => api('getMap', depth));
  if (!map) return;
  st.depth = depth; st.map = map; st.activeRegion = null; st.draft = []; st.selection = null; st.multi = null;
  st.regionCache = new Map(map.regions.map(r => [r.id, buildRegionCache(r)]));
  updateBanner();
}
const edit3d = {
  tool: () => st.tool,
  selection: () => st.stack && st.selection?.type === 'region' ? { type: 'region', id: st.selection.id, depth: st.depth } : null,
  panelTaken: () => st.stack && (EDIT3D.has(st.tool) || !!st.selection),
  renderPanel: () => renderInspector(),
  clearSelection: () => { st.selection = null; st.multi = null; },
  toolOff: () => { st.selection = null; if (st.tool !== 'select') setTool('select'); },
  overlay: () => ({ depth: st.depth, draft: st.draft, painted: painted ? [...painted.values()] : null, erase: st.erasing, brush: st.brush }),
  async paintStart(depth, x, y, alt) {
    await useDepth(depth);
    if (!st.activeRegion) { renderInspector(); toast(`Pick a region on ${DEPTH_LABEL[depth]} or create one in the panel on the right first.`); return false; }
    st.erasing = st.regionErase || alt; painted = new Map(); paintAt(x, y); return true;
  },
  paintAt: (x, y) => { if (painted) paintAt(x, y); },
  async paintEnd() {
    const cells = painted ? [...painted.values()] : [], erase = st.erasing;
    painted = null;
    if (cells.length) { await safe(() => api('paintCells', st.activeRegion, cells, erase)); await loadMap(); }
  },
  async draftClick(depth, x, y, sx, sy, toS) {
    await useDepth(depth);
    if (st.tool === 'area' && st.draft.length >= 3) { const [fx, fy] = toS(...st.draft[0]); if (Math.hypot(fx - sx, fy - sy) < 9) { await finishDraft(); return; } }
    const last = st.draft.at(-1);
    if (last) { const [lx, ly] = toS(last[0], last[1]); if (Math.hypot(lx - sx, ly - sy) < 6) return; } // double-click repeats
    st.draft.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    updateBanner();
  },
  finish: () => finishDraft(),
  async placeAt(tool, depth, x, y) {
    await useDepth(depth);
    if (tool === 'stamp') {
      const snap = v => Math.round(v * 4) / 4;
      const id = await safe(() => api('createPlace', { kind: st.stampKind, depth, x: snap(x), y: snap(y) }));
      if (id) { await loadMap(); select({ type: 'place', id }); setTimeout(() => $('#ins-name')?.select(), 30); }
    } else if (tool === 'label') {
      const id = await safe(() => api('createObject', { kind: 'label', depth, geometry: { point: [Math.round(x * 10) / 10, Math.round(y * 10) / 10] }, props: { text: 'Label', size: 1.2 } }));
      if (id) { await loadMap(); select({ type: 'object', id }); setTimeout(() => $('#ins-text')?.select(), 30); }
    }
  },
  cancel: () => backToSelect(),
  async selectRegion(depth, id) { await useDepth(depth); select({ type: 'region', id }); },
  async moveRegion(id, depth, dx, dy) {
    await useDepth(depth);
    movedToast(await safe(() => api('moveRegion', id, dx, dy, carryNow())));
    await loadMap();
  },
};
const stack = createStack({ st, api, safe, toast, esc, $, canvas: $('#map'), renderer, redraw, openDream: n => journal.openDream(n),
  isSpaceDown: () => spaceDown, kindLabel: code => st.kindByCode?.[code]?.label, edit: edit3d,
  onExit: () => { st.draft = []; painted = null; loadMap().then(redraw); $('#crumb-depth').textContent = DEPTH_LABEL[st.depth]; document.querySelectorAll('#depth-seg button').forEach(x => x.classList.toggle('on', x.dataset.depth === st.depth)); },
  openInMap: async ({ depth, place_id, x, y }) => {
    stack.exit();
    if (place_id) { await showLocation({ depth, place_id }); return; }
    await setDepth(depth); centerOn(x, y, Math.max(st.cam.s, 9));
  },
});
const lane = createLane({ st, api, safe, esc, $, setRange, setMode, openDream: n => journal.openDream(n) });
document.querySelector('[data-lane]').addEventListener('click', () => lane.toggle());

// ---- hit testing ---------------------------------------------------------------------

function hitPlace(sx, sy) {
  const t = Math.max(22, Math.min(32, st.cam.s * 1.6)) / 2 + 3;
  for (let i = st.map.places.length - 1; i >= 0; i--) {
    const p = st.map.places[i];
    const [px, py] = renderer.toS(st.cam, p.x, p.y);
    if (Math.abs(px - sx) <= t && Math.abs(py - sy) <= t) return p;
  }
  return null;
}
function distToSeg(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
function hitHandle(sx, sy) {
  if (st.selection?.type !== 'object') return null;
  const o = st.map.objects.find(x => x.id === st.selection.id);
  const pts = o?.geometry?.points ?? [];
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = renderer.toS(st.cam, pts[i][0], pts[i][1]);
    if (Math.abs(px - sx) <= 6 && Math.abs(py - sy) <= 6) return { object: o, index: i };
  }
  return null;
}
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Everything under the pointer, top first, in the order it is drawn: labels and paths, then regions, then areas.
// Clicking the same spot again selects the next one down, so a region inside an area (or an area under another)
// can always be reached.
function stackAt(sx, sy) {
  const out = [], objs = st.map.objects;
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (o.kind === 'label') {
      const [px, py] = renderer.toS(st.cam, ...(o.geometry?.point ?? [0, 0]));
      if (Math.abs(px - sx) < 50 && Math.abs(py - sy) < 12) out.push({ type: 'object', id: o.id, o });
    } else if (o.kind === 'path') {
      const pts = (o.geometry?.points ?? []).map(p => renderer.toS(st.cam, p[0], p[1]));
      const tol = Math.max(6, (PATH_STYLES[o.style]?.layers[0].w ?? 0.5) * st.cam.s / 2 + 3);
      for (let k = 0; k + 1 < pts.length; k++) if (distToSeg(sx, sy, pts[k], pts[k + 1]) < tol) { out.push({ type: 'object', id: o.id, o }); break; }
    }
  }
  const [wx, wy] = renderer.toW(st.cam, sx, sy);
  for (const reg of regionsAtCell(wx, wy)) out.push({ type: 'region', id: reg.id });
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (['water', 'terrain', 'fog', 'land'].includes(o.kind) && inPoly(wx, wy, o.geometry?.points ?? [])) out.push({ type: 'object', id: o.id, o });
  }
  return out;
}
let lastPick = null;

function hitObject(sx, sy) {
  const objs = st.map.objects;
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (o.kind === 'label') {
      const [px, py] = renderer.toS(st.cam, ...(o.geometry?.point ?? [0, 0]));
      if (Math.abs(px - sx) < 50 && Math.abs(py - sy) < 12) return o;
    } else if (o.kind === 'path') {
      const pts = (o.geometry?.points ?? []).map(p => renderer.toS(st.cam, p[0], p[1]));
      const tol = Math.max(6, (PATH_STYLES[o.style]?.layers[0].w ?? 0.5) * st.cam.s / 2 + 3);
      for (let k = 0; k + 1 < pts.length; k++) if (distToSeg(sx, sy, pts[k], pts[k + 1]) < tol) return o;
    }
  }
  const [wx, wy] = renderer.toW(st.cam, sx, sy);
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (['water', 'terrain', 'fog', 'land'].includes(o.kind) && inPoly(wx, wy, o.geometry?.points ?? [])) return o;
  }
  return null;
}
// Regions may overlap: all regions at a cell, smallest (most specific) first.
function regionsAtCell(x, y) {
  const key = Math.floor(x) * 1000 + Math.floor(y);
  return st.map.regions.filter(r => st.regionCache.get(r.id)?.set.has(key))
    .sort((a, b) => (st.regionCache.get(a.id)?.set.size ?? 0) - (st.regionCache.get(b.id)?.set.size ?? 0));
}
function regionAtCell(x, y) { return regionsAtCell(x, y)[0] ?? null; }

// ---- canvas interaction -------------------------------------------------------------------

const canvas = $('#map');
let spaceDown = false, painted = null, pointer = null;

function resize() { renderer.resize(); redraw(); }
new ResizeObserver(resize).observe($('#stage'));

function setZoom(s, sx = renderer.w / 2, sy = renderer.h / 2) {
  const [wx, wy] = renderer.toW(st.cam, sx, sy);
  st.cam.s = Math.max(1, Math.min(120, s));
  const [nx, ny] = renderer.toW(st.cam, sx, sy);
  st.cam.x += wx - nx; st.cam.y += wy - ny;
  $('#zoom-label').textContent = Math.round(st.cam.s / 7 * 100) + '%';
  redraw();
}
function centerOn(x, y, s) { st.cam.x = x; st.cam.y = y; if (s) setZoom(s); else redraw(); }

canvas.addEventListener('wheel', e => {
  if (st.stack) return;
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  setZoom(st.cam.s * Math.pow(1.0015, -e.deltaY), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

canvas.addEventListener('contextmenu', e => e.preventDefault());

canvas.addEventListener('pointerdown', async e => {
  if (st.stack) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const [wx, wy] = renderer.toW(st.cam, sx, sy);
  try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  pointer = { sx, sy, moved: false };
  if (e.button === 1 || e.button === 2 || spaceDown || (e.button === 0 && st.tool === 'pan' && !st.picking && !st.linking && !st.assigning)) {
    st.drag = { type: 'pan', sx, sy, cx: st.cam.x, cy: st.cam.y, right: e.button === 2 && !spaceDown }; if (st.tool === 'pan' || spaceDown) canvas.style.cursor = 'grabbing'; return;
  }
  if (e.button !== 0) return;

  if (st.picking) { pickAt(sx, sy, wx, wy); return; }
  if (st.linking) { await linkAt(sx, sy); return; }
  if (st.assigning) { await assignAt(sx, sy, wx, wy); return; }

  if (st.tool === 'select') {
    // Shift: a click adds or takes off one thing, a drag draws a box around many
    if (e.shiftKey) { st.drag = { type: 'marquee', sx, sy, ex: sx, ey: sy, moved: false, hit: multiHit(sx, sy) }; return; }
    if (st.multi) {
      const hit = multiHit(sx, sy, true);
      if (hit) { st.drag = startBulk(wx, wy, hit); return; }
      st.multi = null; renderInspector();
    }
    const handle = hitHandle(sx, sy);
    if (handle) { st.drag = { type: 'handle', id: handle.object.id, index: handle.index }; return; }
    const p = hitPlace(sx, sy);
    if (p) { select({ type: 'place', id: p.id }); st.drag = { type: 'place', id: p.id, x: p.x, y: p.y, ox: wx - p.x, oy: wy - p.y }; return; }
    const stack = stackAt(sx, sy);
    const key = stack.map(x => x.type + x.id).join(',');
    let i = 0;
    if (lastPick && lastPick.key === key && Math.hypot(sx - lastPick.sx, sy - lastPick.sy) < 6) i = (lastPick.i + 1) % stack.length;
    lastPick = stack.length ? { sx, sy, key, i } : null;
    if (stack.length > 1 && !st.toldStack) { st.toldStack = true; toast('Things overlap here: click the same spot again to select the one below.', false); }
    const top = stack[i];
    // something already selected under the pointer: dragging moves it, a plain click still picks the next one down
    const sel = st.selection;
    const held = sel && (sel.type === 'region' || sel.type === 'object') && stack.find(x => x.type === sel.type && x.id === sel.id);
    if (held && !(held.type === 'object' && held.o.kind === 'label')) { st.drag = startMove(held, wx, wy, top); return; }
    if (top?.type === 'object') {
      const o = top.o;
      select({ type: 'object', id: o.id });
      if (o.kind === 'label') st.drag = { type: 'label', id: o.id, ox: wx - o.geometry.point[0], oy: wy - o.geometry.point[1] };
      else st.drag = { type: 'pan', sx, sy, cx: st.cam.x, cy: st.cam.y, keepSelection: true };
      return;
    }
    st.drag = { type: 'pan', sx, sy, cx: st.cam.x, cy: st.cam.y, clickRegion: top?.type === 'region' ? top.id : null,
      clickCell: wx >= 0 && wy >= 0 && wx < 400 && wy < 400 ? { x: Math.floor(wx), y: Math.floor(wy) } : null };
    return;
  }
  if (st.tool === 'stamp') {
    if (wx < 0 || wy < 0 || wx >= 400 || wy >= 400) return;
    const snap = v => Math.round(v * 4) / 4;
    const id = await safe(() => api('createPlace', { kind: st.stampKind, depth: st.depth, x: snap(wx), y: snap(wy) }));
    if (id) { await loadMap(); select({ type: 'place', id }); setTimeout(() => $('#ins-name')?.select(), 30); }
    return;
  }
  if (st.tool === 'region') {
    if (!st.activeRegion) { toast('Pick a region or create one in the panel on the right first.'); return; }
    st.erasing = st.regionErase || e.altKey; // the whole stroke paints or erases
    painted = new Map();
    paintAt(wx, wy);
    return;
  }
  if (st.tool === 'path' || st.tool === 'area') {
    if (st.tool === 'area' && st.draft.length >= 3) {
      const [fx, fy] = renderer.toS(st.cam, ...st.draft[0]);
      if (Math.hypot(fx - sx, fy - sy) < 9) { await finishDraft(); return; }
    }
    const last = st.draft[st.draft.length - 1];
    if (last) { const [lx, ly] = renderer.toS(st.cam, last[0], last[1]); if (Math.hypot(lx - sx, ly - sy) < 6) return; } // double-click repeats
    st.draft.push([Math.round(wx * 10) / 10, Math.round(wy * 10) / 10]);
    updateBanner(); redraw();
    return;
  }
  if (st.tool === 'label') {
    const id = await safe(() => api('createObject', { kind: 'label', depth: st.depth, geometry: { point: [wx, wy] }, props: { text: 'Label', size: 1.2 } }));
    if (id) { await loadMap(); select({ type: 'object', id }); setTimeout(() => $('#ins-text')?.select(), 30); }
  }
});

canvas.addEventListener('pointermove', e => {
  if (st.stack) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const [wx, wy] = renderer.toW(st.cam, sx, sy);
  st.hover = [wx, wy];
  if (pointer && Math.hypot(sx - pointer.sx, sy - pointer.sy) > 3) pointer.moved = true;
  if (st.map && wx >= 0 && wy >= 0 && wx < 400 && wy < 400) {
    const agg = st.modeAgg?.cells.get(Math.floor(wx) * 400 + Math.floor(wy));
    $('#coords').textContent = `${Math.floor(wx)}, ${Math.floor(wy)} · ${quadrantOf(wx, wy)}${agg ? ` · ${agg.n} dream${agg.n === 1 ? '' : 's'}` : ''}`;
  }
  const d = st.drag;
  if (d?.type === 'pan') { st.cam.x = d.cx - (sx - d.sx) / st.cam.s; st.cam.y = d.cy - (sy - d.sy) / st.cam.s; }
  else if (d?.type === 'move') dragMove(d, wx, wy);
  else if (d?.type === 'bulk') dragBulk(d, wx, wy);
  else if (d?.type === 'marquee') { d.ex = sx; d.ey = sy; if (pointer?.moved) d.moved = true; }
  else if (d?.type === 'place') { d.x = Math.max(0, Math.min(399.75, Math.round((wx - d.ox) * 4) / 4)); d.y = Math.max(0, Math.min(399.75, Math.round((wy - d.oy) * 4) / 4)); }
  else if (d?.type === 'handle') {
    const o = st.map.objects.find(x => x.id === d.id);
    if (o) o.geometry.points[d.index] = [Math.round(wx * 10) / 10, Math.round(wy * 10) / 10];
  } else if (d?.type === 'label') {
    const o = st.map.objects.find(x => x.id === d.id);
    if (o) o.geometry.point = [wx - d.ox, wy - d.oy];
  }
  if (painted) paintAt(wx, wy);
  redraw();
});

canvas.addEventListener('pointerup', async () => {
  if (st.stack) return;
  const d = st.drag; st.drag = null;
  const moved = pointer?.moved; pointer = null;
  if (moved) lastPick = null;
  if (d?.type === 'pan' && !moved && st.tool === 'select' && !d.keepSelection && !d.right) {
    select(d.clickRegion ? { type: 'region', id: d.clickRegion }
      : st.mode !== 'terrain' && d.clickCell ? { type: 'cell', ...d.clickCell } : null);
  }
  if (d?.type === 'pan') canvas.style.cursor = spaceDown || st.tool === 'pan' ? 'grab' : toolCursor();
  if (d?.right && !moved) { await backToSelect(); return; }
  if (d?.type === 'marquee') {
    if (d.moved) addBox(d);
    else if (d.hit) toggleMulti(d.hit);
    redraw(); return;
  }
  if (d?.type === 'bulk') {
    if (!moved || (!d.dx && !d.dy)) { endBulk(d, false); if (!moved) select(d.click); }
    else await endBulk(d, true);
    redraw(); return;
  }
  if (d?.type === 'move') {
    if (!moved || (!d.dx && !d.dy)) { endMove(d, false); if (!moved) select(d.click); }
    else await endMove(d, true);
  }
  if (d?.type === 'place' && moved) {
    const p = st.map.places.find(x => x.id === d.id);
    const isBirth = p?.kind === 'birth_house';
    await safe(() => api('updatePlace', d.id, { x: d.x, y: d.y, origin: isBirth }));
    await loadMap();
  }
  if (d?.type === 'handle' || d?.type === 'label') {
    const o = st.map.objects.find(x => x.id === d.id);
    if (o) await safe(() => api('updateObject', o.id, { geometry: o.geometry }));
    await loadMap();
  }
  if (painted) {
    const cells = [...painted.values()];
    const erase = st.erasing;
    painted = null;
    if (cells.length) { await safe(() => api('paintCells', st.activeRegion, cells, erase)); await loadMap(); }
  }
  redraw();
});

canvas.addEventListener('pointerleave', () => { if (st.stack) return; st.hover = null; redraw(); });
canvas.addEventListener('dblclick', async () => { if (st.stack) return; if (st.tool === 'path' || st.tool === 'area') await finishDraft(); });

// ---- box selection: many markers, paths, areas, labels and regions at once ------------------------------
// Shift+drag draws a box: things fully inside it join the selection (a path or area only with every one of its
// points, a region only with every cell). Shift+click adds or takes off one thing, Ctrl+A takes everything on
// this depth. Dragging anything selected moves all of it; one Ctrl+Z puts it back.

const emptyMulti = () => ({ places: new Set(), objects: new Set(), regions: new Set() });
const multiCount = m => m ? m.places.size + m.objects.size + m.regions.size : 0;
const setOf = (m, type) => type === 'place' ? m.places : type === 'region' ? m.regions : m.objects;

function pruneMulti() {
  const m = st.multi, has = (list, id) => list.some(x => x.id === id);
  for (const id of [...m.places]) if (!has(st.map.places, id)) m.places.delete(id);
  for (const id of [...m.objects]) if (!has(st.map.objects, id)) m.objects.delete(id);
  for (const id of [...m.regions]) if (!has(st.map.regions, id)) m.regions.delete(id);
  if (!multiCount(m)) st.multi = null;
}
// What a click lands on: a marker first, then the top of the stack. With onlySelected, the first thing under the
// pointer that is already in the selection (so a selected region under an unselected path can still be dragged).
function multiHit(sx, sy, onlySelected = false) {
  const p = hitPlace(sx, sy);
  if (p && (!onlySelected || st.multi?.places.has(p.id))) return { type: 'place', id: p.id };
  const stack = stackAt(sx, sy);
  if (onlySelected) return stack.find(x => setOf(st.multi, x.type).has(x.id)) ?? null;
  return stack[0] ? { type: stack[0].type, id: stack[0].id } : null;
}
// Turn a single selection into the start of a box selection.
function seedMulti() {
  if (st.multi) return st.multi;
  const m = emptyMulti(), sel = st.selection;
  if (sel && ['place', 'object', 'region'].includes(sel.type) && findSelected()) setOf(m, sel.type).add(sel.id);
  return m;
}
function settleMulti(m) {
  st.selection = null;
  st.multi = multiCount(m) ? m : null;
  renderInspector(); redraw();
}
function toggleMulti(hit) {
  const m = seedMulti(), set = setOf(m, hit.type);
  if (set.has(hit.id)) set.delete(hit.id); else set.add(hit.id);
  settleMulti(m);
}
function addBox(d) {
  const [ax, ay] = renderer.toW(st.cam, Math.min(d.sx, d.ex), Math.min(d.sy, d.ey));
  const [bx, by] = renderer.toW(st.cam, Math.max(d.sx, d.ex), Math.max(d.sy, d.ey));
  const inside = (x, y) => x >= ax && x <= bx && y >= ay && y <= by;
  const m = seedMulti();
  for (const p of st.map.places) if (inside(p.x, p.y)) m.places.add(p.id);
  for (const o of st.map.objects) {
    const pts = o.geometry?.points ?? (o.geometry?.point ? [o.geometry.point] : []);
    if (pts.length && pts.every(([x, y]) => inside(x, y))) m.objects.add(o.id);
  }
  for (const r of st.map.regions) if (r.cells.length && r.cells.every(([x, y]) => inside(x, y) && inside(x + 1, y + 1))) m.regions.add(r.id);
  settleMulti(m);
}
function selectAll() {
  const m = emptyMulti();
  for (const p of st.map.places) m.places.add(p.id);
  for (const o of st.map.objects) m.objects.add(o.id);
  for (const r of st.map.regions) m.regions.add(r.id);
  settleMulti(m);
}

function startBulk(wx, wy, hit) {
  const m = st.multi;
  const places = st.map.places.filter(p => m.places.has(p.id) && p.kind !== 'birth_house').map(p => ({ p, x: p.x, y: p.y }));
  const objects = st.map.objects.filter(o => m.objects.has(o.id)).map(o => ({ o, g: JSON.parse(JSON.stringify(o.geometry)) }));
  const regions = st.map.regions.filter(r => m.regions.has(r.id)).map(r => ({ r, cells: r.cells.map(c => [...c]) }));
  const xs = [], ys = [];
  for (const { x, y } of places) { xs.push(x); ys.push(y); }
  for (const { g } of objects) for (const [x, y] of g.points ?? [g.point]) { xs.push(x); ys.push(y); }
  for (const { cells } of regions) for (const [x, y] of cells) { xs.push(x, x + 1); ys.push(y, y + 1); }
  const lim = xs.length ? [-Math.min(...xs), 399.75 - Math.max(...xs), -Math.min(...ys), 399.75 - Math.max(...ys)] : [0, 0, 0, 0];
  return { type: 'bulk', wx, wy, dx: 0, dy: 0, places, objects, regions, lim, step: regions.length ? 1 : 0.25, click: hit };
}
function dragBulk(d, wx, wy) {
  const snap = v => Math.round(v / d.step) * d.step;
  const fit = (v, lo, hi) => d.step === 1 ? Math.max(Math.ceil(lo), Math.min(Math.floor(hi), v)) : Math.max(lo, Math.min(hi, v));
  const dx = fit(snap(wx - d.wx), d.lim[0], d.lim[1]), dy = fit(snap(wy - d.wy), d.lim[2], d.lim[3]);
  if (dx === d.dx && dy === d.dy) return;
  d.dx = dx; d.dy = dy;
  applyBulk(d, dx, dy);
}
function applyBulk(d, dx, dy) {
  const r2 = v => Math.round(v * 100) / 100;
  for (const c of d.places) { c.p.x = c.x + dx; c.p.y = c.y + dy; }
  for (const { o, g } of d.objects) {
    if (g.points) o.geometry.points = g.points.map(([x, y]) => [r2(x + dx), r2(y + dy)]);
    if (g.point) o.geometry.point = [r2(g.point[0] + dx), r2(g.point[1] + dy)];
  }
  for (const { r, cells } of d.regions) { r.cells = cells.map(([x, y]) => [x + dx, y + dy]); st.regionCache.set(r.id, buildRegionCache(r)); }
}
async function endBulk(d, commit) {
  if (!commit) { applyBulk(d, 0, 0); redraw(); return; }
  const ids = list => list.map(x => (x.p ?? x.o ?? x.r).id);
  await safe(() => api('bulkMove', { places: ids(d.places), objects: ids(d.objects), regions: ids(d.regions) }, d.dx, d.dy));
  if (st.multi?.places.size > d.places.length) toast("The birth house stayed where it was: it is the map's origin.", false);
  await loadMap();
}
const multiLists = () => ({ places: [...st.multi.places], objects: [...st.multi.objects], regions: [...st.multi.regions] });
async function orderMulti(order) {
  if (!st.multi?.objects.size) return;
  await safe(() => api('bulkOrder', [...st.multi.objects], order));
  await loadMap();
}
async function deleteMulti() {
  const m = st.multi; if (!m) return;
  const birth = st.map.places.find(p => p.kind === 'birth_house' && m.places.has(p.id));
  const n = multiCount(m) - (birth ? 1 : 0);
  if (!n) { toast("The birth house is the map's origin. Move it instead of deleting it."); return; }
  const dreams = st.map.places.filter(p => m.places.has(p.id)).reduce((a, p) => a + (p.dreams ?? 0), 0)
    + st.map.regions.filter(r => m.regions.has(r.id)).reduce((a, r) => a + (r.dreams ?? 0), 0);
  if (!confirm(`Delete ${n} selected thing${n === 1 ? '' : 's'}?${dreams ? ` Dreams placed in them go back to the To place inbox.` : ''}${birth ? ' The birth house stays.' : ''} Ctrl Z brings them back.`)) return;
  await safe(() => api('bulkDelete', multiLists()));
  st.multi = null;
  await Promise.all([loadMap(), loadInbox()]);
}
function renderMultiPanel(el) {
  const m = st.multi;
  const kinds = { path: 0, area: 0, label: 0 };
  for (const o of st.map.objects) if (m.objects.has(o.id)) kinds[o.kind === 'path' ? 'path' : o.kind === 'label' ? 'label' : 'area']++;
  const row = (n, one, many) => n ? `<li>${n} ${n === 1 ? one : many}</li>` : '';
  const n = multiCount(m), drawn = m.objects.size;
  el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6A64B8" stroke-width="1.4" stroke-dasharray="2 2"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/></svg></div><b style="font-size:15px">${n} selected</b></div>
      <div class="sub">${DEPTH_LABEL[st.depth]}</div></div>
    <div><ul class="multi-list" style="margin:0;padding-left:18px;line-height:1.7">${row(m.places.size, 'marker', 'markers')}${row(kinds.path, 'path', 'paths')}${row(kinds.area, 'area', 'areas')}${row(kinds.label, 'label', 'labels')}${row(m.regions.size, 'region', 'regions')}</ul></div>
    ${drawn ? `<div><span class="field-label">Order of paths, areas and labels</span><div class="row-btns"><button class="btn" id="multi-front">Bring to front</button><button class="btn" id="multi-back">Send to back</button></div></div>` : ''}
    <div class="row-btns"><button class="btn" id="multi-clear">Clear selection</button><button class="btn danger" id="multi-del">Delete</button></div>
    <div class="hint">Drag any selected thing to move them all${m.regions.size ? ' (whole cells, because a region is in it)' : ''}. <kbd>Shift</kbd> click adds or takes off one thing, <kbd>Shift</kbd> drag adds everything fully inside the box, <kbd>Ctrl</kbd> <kbd>A</kbd> takes all, <kbd>Esc</kbd> clears.</div>`;
  el.querySelector('#multi-front')?.addEventListener('click', () => orderMulti('front'));
  el.querySelector('#multi-back')?.addEventListener('click', () => orderMulti('back'));
  el.querySelector('#multi-clear').addEventListener('click', () => { st.multi = null; renderInspector(); redraw(); });
  el.querySelector('#multi-del').addEventListener('click', deleteMulti);
}

// ---- moving a whole region or drawing ------------------------------------------------------------
function startMove(held, wx, wy, top) {
  const click = top ? (top.type === 'region' ? { type: 'region', id: top.id } : { type: 'object', id: top.id }) : null;
  if (held.type === 'object') {
    const o = st.map.objects.find(x => x.id === held.id);
    return { type: 'move', what: 'object', id: o.id, wx, wy, dx: 0, dy: 0, click, orig: o.geometry.points.map(p => [...p]) };
  }
  const r = st.map.regions.find(x => x.id === held.id);
  const set = st.regionCache.get(r.id)?.set ?? new Set();
  const carried = st.carryPlaces
    ? st.map.places.filter(p => p.kind !== 'birth_house' && set.has(Math.floor(p.x) * 1000 + Math.floor(p.y))).map(p => ({ p, x: p.x, y: p.y }))
    : [];
  // paths, areas and labels lying wholly inside go along too (their hills follow on the server)
  const inside = ([x, y]) => set.has(Math.floor(x) * 1000 + Math.floor(y));
  const shapes = st.carryShapes
    ? st.map.objects.filter(o => { const pts = o.geometry?.points ?? (o.geometry?.point ? [o.geometry.point] : []); return pts.length && pts.every(inside); })
      .map(o => ({ o, g: JSON.parse(JSON.stringify(o.geometry)) }))
    : [];
  const xs = r.cells.map(c => c[0]), ys = r.cells.map(c => c[1]);
  return { type: 'move', what: 'region', id: r.id, wx, wy, dx: 0, dy: 0, click, orig: r.cells.map(c => [...c]), carried, shapes,
    lim: [-Math.min(...xs), 399 - Math.max(...xs), -Math.min(...ys), 399 - Math.max(...ys)] };
}
function dragMove(d, wx, wy) {
  if (d.what === 'object') {
    const o = st.map.objects.find(x => x.id === d.id);
    d.dx = Math.round((wx - d.wx) * 10) / 10; d.dy = Math.round((wy - d.wy) * 10) / 10;
    if (o) o.geometry.points = d.orig.map(([x, y]) => [Math.round((x + d.dx) * 10) / 10, Math.round((y + d.dy) * 10) / 10]);
    return;
  }
  const dx = Math.max(d.lim[0], Math.min(d.lim[1], Math.round(wx - d.wx))), dy = Math.max(d.lim[2], Math.min(d.lim[3], Math.round(wy - d.wy)));
  if (dx === d.dx && dy === d.dy) return;
  d.dx = dx; d.dy = dy;
  const r = st.map.regions.find(x => x.id === d.id);
  if (!r) return;
  r.cells = d.orig.map(([x, y]) => [x + dx, y + dy]);
  st.regionCache.set(r.id, buildRegionCache(r));
  for (const c of d.carried) { c.p.x = Math.max(0, Math.min(399.75, c.x + dx)); c.p.y = Math.max(0, Math.min(399.75, c.y + dy)); }
  moveShapes(d.shapes, dx, dy);
}
function moveShapes(shapes, dx, dy) {
  const r2 = v => Math.round(v * 100) / 100;
  for (const { o, g } of shapes ?? []) {
    if (g.points) o.geometry.points = g.points.map(([x, y]) => [r2(x + dx), r2(y + dy)]);
    if (g.point) o.geometry.point = [r2(g.point[0] + dx), r2(g.point[1] + dy)];
  }
}
const carryNow = () => ({ places: st.carryPlaces, objects: st.carryShapes, terrain: st.carryShapes });
function movedToast(res) {
  if (!res) return;
  const bits = [res.places && `${res.places} marker${res.places === 1 ? '' : 's'}`, res.objects && `${res.objects} path${res.objects === 1 ? '' : 's'} or area${res.objects === 1 ? '' : 's'}`,
    res.terrain && `${res.terrain} raised or sunk cell${res.terrain === 1 ? '' : 's'}`].filter(Boolean);
  if (bits.length) toast(`Moved the region with ${bits.join(', ')}. Ctrl Z undoes it.`, false);
}
async function endMove(d, commit) {
  if (!commit) {
    if (d.what === 'object') { const o = st.map.objects.find(x => x.id === d.id); if (o) o.geometry.points = d.orig; }
    else {
      const r = st.map.regions.find(x => x.id === d.id);
      if (r) { r.cells = d.orig; st.regionCache.set(r.id, buildRegionCache(r)); }
      for (const c of d.carried) { c.p.x = c.x; c.p.y = c.y; }
      moveShapes(d.shapes, 0, 0);
    }
    redraw(); return;
  }
  if (d.what === 'object') {
    const o = st.map.objects.find(x => x.id === d.id);
    if (o) await safe(() => api('updateObject', o.id, { geometry: o.geometry, moved: true }));
  } else {
    movedToast(await safe(() => api('moveRegion', d.id, d.dx, d.dy, carryNow())));
  }
  await loadMap();
}

function setRegionErase(on) {
  st.regionErase = on; st.erasing = on;
  updateBanner(); renderInspector(); redraw();
}

function paintAt(wx, wy) {
  const half = Math.floor(st.brush / 2);
  const region = st.map.regions.find(r => r.id === st.activeRegion);
  const cache = st.regionCache.get(st.activeRegion);
  for (let dx = -half; dx < st.brush - half; dx++) for (let dy = -half; dy < st.brush - half; dy++) {
    const x = Math.floor(wx) + dx, y = Math.floor(wy) + dy;
    if (x < 0 || y < 0 || x >= 400 || y >= 400) continue;
    const key = x * 1000 + y;
    if (painted.has(key)) continue;
    painted.set(key, [x, y]);
    // optimistic preview
    if (st.erasing) { region.cells = region.cells.filter(([cx, cy]) => cx !== x || cy !== y); }
    else if (!cache.set.has(key)) region.cells.push([x, y]);
  }
  st.regionCache.set(region.id, buildRegionCache(region));
}

// A right click (no drag) anywhere on the map, in any tool: back to the select tool. A path or area being drawn
// is finished first when it already has enough points, otherwise dropped; linking, placing and picking are cancelled.
async function backToSelect() {
  if (st.picking) { finishPicking(null); }
  st.linking = null; st.assigning = null;
  if (st.draft.length && st.draft.length >= (st.tool === 'path' ? 2 : 3) && (st.tool === 'path' || st.tool === 'area')) { await finishDraft(); }
  painted = null;
  if (st.tool !== 'select') setTool('select'); else { st.draft = []; updateBanner(); }
  canvas.style.cursor = spaceDown ? 'grab' : '';
  redraw();
}

async function finishDraft() {
  const need = st.tool === 'path' ? 2 : 3;
  if (st.draft.length < need) { toast(st.tool === 'path' ? 'A path needs at least 2 points.' : 'An area needs at least 3 points.'); return; }
  const isPath = st.tool === 'path';
  const style = isPath ? st.pathStyle : st.areaStyle;
  const kind = isPath ? 'path' : AREA_STYLES[style].kind;
  const id = await safe(() => api('createObject', { kind, depth: st.depth, style, geometry: { points: st.draft } }));
  st.draft = [];
  updateBanner();
  if (id) { await loadMap(); setTool('select'); select({ type: 'object', id }); }
}

// Linking two places: started from a place's inspector, finished by clicking the other place (any depth).
const LINK_LABEL = { same: 'Same place, elsewhere', tunnel: 'Dream tunnel' };
function startLinking(place, kind) {
  st.linking = { id: place.id, name: place.name, depth: place.depth, kind };
  setTool('select'); updateBanner(); redraw();
}
async function linkAt(sx, sy) {
  const L = st.linking, p = hitPlace(sx, sy);
  if (!p) { toast('Click a marker to link to, or press Esc.'); return; }
  if (p.id === L.id) { toast('Pick a different place.'); return; }
  const id = await safe(() => api('linkPlaces', { a: L.id, b: p.id, kind: L.kind }));
  st.linking = null; updateBanner();
  if (!id) return;
  toast(`${L.kind === 'tunnel' ? 'Dream tunnel' : 'Linked'}: ${L.name} and ${p.name}.`, false);
  await loadMap(); select({ type: 'place', id: p.id });
}
async function goToPlace(id, depth) {
  if (depth !== st.depth) await setDepth(depth);
  const p = st.map.places.find(x => x.id === id);
  if (p) { centerOn(p.x, p.y, Math.max(st.cam.s, 6)); select({ type: 'place', id }); }
}

async function assignAt(sx, sy, wx, wy) {
  const item = st.assigning;
  if (wx < 0 || wy < 0 || wx >= 400 || wy >= 400) return;
  const p = hitPlace(sx, sy);
  const reg = p ? null : regionAtCell(wx, wy);
  const target = p ? { place_id: p.id } : reg ? { region_id: reg.id } : { cell: { x: Math.floor(wx), y: Math.floor(wy) } };
  const q = await safe(() => api('assignLocation', item.location_id, { ...target, depth: st.depth }));
  if (!q) return;
  const where = p ? p.name : reg ? reg.name : `cell ${Math.floor(wx)}, ${Math.floor(wy)}`;
  const note = q.said_quadrant && q.placed_quadrant && q.said_quadrant !== q.placed_quadrant
    ? ` In the morning you said ${q.said_quadrant}; this is ${q.placed_quadrant}.` : '';
  toast(`#${item.number} placed at ${where}.${note}`, false);
  st.assigning = null; updateBanner();
  await Promise.all([loadMap(), loadInbox()]);
}

// ---- keyboard -----------------------------------------------------------------------

window.addEventListener('keydown', async e => {
  // a checkbox or a button that was clicked last keeps no keys; only fields you type into do
  const typing = typesText(document.activeElement) || document.activeElement?.tagName === 'SELECT';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); $('#search').select(); return; }
  if (typing) { if (e.key === 'Escape') document.activeElement.blur(); return; }
  if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
    e.preventDefault();
    if (journal.drawerOpen || PAGE_VIEWS.includes(st.view)) return;
    const redoKey = e.key.toLowerCase() === 'y' || e.shiftKey;
    if (!redoKey && st.draft.length) { st.draft.pop(); updateBanner(); redraw(); return; }
    await undoRedo(redoKey);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && st.view === 'map' && !st.stack && !journal.drawerOpen) {
    e.preventDefault(); if (st.tool !== 'select') setTool('select'); selectAll(); return;
  }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === 'Escape' && st.picking) { finishPicking(null); return; }
  if (e.key === 'Escape') {
    if (st.draft.length) { st.draft = []; }
    else if (st.assigning) { st.assigning = null; }
    else if (st.linking) { st.linking = null; }
    else if (st.multi) { st.multi = null; renderInspector(); }
    else select(null);
    updateBanner(); redraw(); return;
  }
  if (st.stack && st.view === 'map') { // the three-layer view has its own mouse controls; panning, names and the drawing tools here
    const sk = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const tools = { v: 'select', m: 'stamp', b: 'region', p: 'path', f: 'area', t: 'label' };
    if (e.key === 'Enter' && st.draft.length) { await finishDraft(); return; }
    if (e.key === 'Backspace' && st.draft.length) { st.draft.pop(); updateBanner(); redraw(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && st.selection) { await deleteSelection(); return; }
    if (PAN_KEYS[sk]) { e.preventDefault(); startKeyPan(sk, e.shiftKey); }
    else if (tools[sk] && !journal.drawerOpen) setTool(tools[sk]);
    else if (sk === 'n') { toggle('names'); stack.renderPanel(); }
    else if (MODES.some(m => m.key === sk)) setMode(MODES.find(m => m.key === sk).id);
    else if (sk === 'e' && st.tool === 'region') setRegionErase(!st.regionErase);
    else if (sk === '[' && st.tool === 'region') setBrush(Math.max(1, st.brush - 2));
    else if (sk === ']' && st.tool === 'region') setBrush(Math.min(9, st.brush + 2));
    return;
  }
  if (e.key === 'Enter' && st.draft.length) { await finishDraft(); return; }
  if (e.key === 'Backspace' && st.draft.length) { st.draft.pop(); updateBanner(); redraw(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { await deleteSelection(); return; }
  const k = e.key.toLowerCase();
  if (PAN_KEYS[k] || PAN_KEYS[e.key]) { if (st.view === 'map' && !journal.drawerOpen) { e.preventDefault(); startKeyPan(PAN_KEYS[k] ? k : e.key, e.shiftKey); } return; }
  if (e.key === 'Home' || k === '0') { goHome(); return; }
  const map = { v: 'select', h: 'pan', m: 'stamp', b: 'region', p: 'path', f: 'area', t: 'label' };
  if (map[k]) setTool(map[k]);
  else if (k === 'g') toggle('grid');
  else if (k === 'q') toggle('quadrants');
  else if (k === 'n') toggle('names');
  else if (k === 'r') toggle('relief');
  else if (k === 'l') lane.toggle();
  else if (MODES.some(m => m.key === k)) setMode(MODES.find(m => m.key === k).id);
  else if (k === 'e' && st.tool === 'region') setRegionErase(!st.regionErase);
  else if (k === '[' && st.tool === 'region') setBrush(Math.max(1, st.brush - 2));
  else if (k === ']' && st.tool === 'region') setBrush(Math.min(9, st.brush + 2));
});
// Holding Space always means "drag to move the map", whatever tool or mode is on and whatever button,
// dropdown or checkbox was clicked last. Only fields you type into keep their spaces.
const typesText = el => el && (el.isContentEditable || el.tagName === 'TEXTAREA'
  || (el.tagName === 'INPUT' && ['text', 'search', 'email', 'url', 'tel', 'password', 'number', ''].includes(el.type)));
const toolCursor = () => st.tool === 'pan' ? 'grab' : st.tool === 'select' ? '' : 'crosshair';
window.addEventListener('keydown', e => {
  if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || st.view !== 'map' || typesText(document.activeElement)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // no button or checkbox gets "clicked"
  if (!spaceDown) { spaceDown = true; canvas.style.cursor = st.drag?.type === 'pan' ? 'grabbing' : 'grab'; }
}, true);
window.addEventListener('keyup', e => {
  if (e.key !== ' ' || !spaceDown) return;
  e.preventDefault(); e.stopImmediatePropagation();
  spaceDown = false; canvas.style.cursor = toolCursor();
}, true);
window.addEventListener('blur', () => { if (spaceDown) { spaceDown = false; canvas.style.cursor = toolCursor(); } });
window.addEventListener('keyup', e => { stopKeyPan(e.key); if (e.key === 'Alt') { st.erasing = st.regionErase; redraw(); } });
window.addEventListener('keydown', e => { if (e.key === 'Alt' && st.tool === 'region') { st.erasing = true; redraw(); e.preventDefault(); } });

// ---- panning with WASD and the arrow keys (held keys glide; Shift goes faster) ----------------
const PAN_KEYS = { w: [0, -1], a: [-1, 0], s: [0, 1], d: [1, 0], ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowRight: [1, 0] };
const panHeld = new Set();
let panFast = false, panLast = 0;
function startKeyPan(key, fast) {
  panFast = fast;
  if (panHeld.has(key)) return;
  panHeld.add(key);
  if (panHeld.size === 1) { panLast = performance.now(); requestAnimationFrame(keyPanStep); }
}
function stopKeyPan(key) { panHeld.delete(key.length === 1 ? key.toLowerCase() : key); if (key === 'Shift') panFast = false; }
function keyPanStep(now) {
  if (!panHeld.size) return;
  const dt = Math.min(0.05, (now - panLast) / 1000); panLast = now;
  let vx = 0, vy = 0;
  for (const key of panHeld) { const v = PAN_KEYS[key]; if (v) { vx += v[0]; vy += v[1]; } }
  const len = Math.hypot(vx, vy);
  if (len) {
    const speed = (panFast ? 1500 : 600) * dt / st.cam.s; // screen pixels per second, whatever the zoom
    if (st.stack) stack.panBy(vx / len * speed * st.cam.s, vy / len * speed * st.cam.s);
    else { st.cam.x += vx / len * speed; st.cam.y += vy / len * speed; }
    redraw();
  }
  requestAnimationFrame(keyPanStep);
}
window.addEventListener('blur', () => panHeld.clear());

// ---- typing W, A, S or D into a field by mistake: the field flashes red --------------------------
// Anywhere in the text: the moment two W/A/S/D letters in a row are typed (dd, ww, as...), the field flashes.
const PAN_PAIR = /^[wasd]{2}$/i;
let toldWasd = false;
document.addEventListener('input', e => {
  const el = e.target;
  if (!(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type)))) return;
  if (e.inputType && !e.inputType.startsWith('insertText')) return;
  if (st.view !== 'map' || journal.drawerOpen) return;
  const end = el.selectionEnd ?? el.value.length;
  if (end < 2 || !PAN_PAIR.test(el.value.slice(end - 2, end))) return;
  el.classList.remove('wasd-flash'); void el.offsetWidth; el.classList.add('wasd-flash');
  if (!toldWasd) { toldWasd = true; toast('You are typing in a field. Press Esc to leave it and move the map with W A S D.', false); }
}, true);
document.addEventListener('animationend', e => { if (e.animationName === 'wasd-flash') e.target.classList.remove('wasd-flash'); }, true);

// ---- a small x in name fields to clear the old name before typing a new one ----------------------
// Leaving the field empty puts the old name back (places and regions need a name); paths and areas may stay unnamed.
const CLEARABLE = '#ins-name, #ins-text, #new-region, #rb-q';
function addClearButtons(root) {
  for (const inp of root.querySelectorAll(CLEARABLE)) {
    if (inp.dataset.clearable) continue;
    inp.dataset.clearable = '1';
    const wrap = document.createElement('span');
    wrap.className = 'clear-wrap' + (inp.classList.contains('name-input') ? ' grow' : '');
    inp.replaceWith(wrap); wrap.append(inp);
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'clear-x'; x.title = 'Clear'; x.setAttribute('aria-label', 'Clear the name'); x.textContent = '×';
    wrap.append(x);
    const sync = () => { x.hidden = !inp.value; };
    sync(); inp.addEventListener('input', sync);
    const allowEmpty = inp.id === 'new-region' || inp.id === 'rb-q' || (inp.id === 'ins-name' && st.selection?.type === 'object');
    x.addEventListener('mousedown', e => e.preventDefault()); // keep focus where it is
    x.addEventListener('click', () => {
      if (!inp.dataset.before) inp.dataset.before = inp.defaultValue;
      inp.value = ''; sync(); inp.focus();
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (!allowEmpty) inp.addEventListener('blur', () => { if (!inp.value.trim()) { inp.value = inp.defaultValue; sync(); } });
    if (!allowEmpty) inp.addEventListener('change', e => {
      if (inp.value.trim()) return;
      e.stopImmediatePropagation();
      inp.value = inp.defaultValue; sync();
    }, true);
  }
}
new MutationObserver(() => addClearButtons($('#inspector'))).observe($('#inspector'), { childList: true, subtree: true });

async function deleteSelection() {
  if (st.multi) { await deleteMulti(); return; }
  const sel = st.selection, item = findSelected();
  if (!sel || !item || sel.type === 'dream' || sel.type === 'cell') return;
  if (sel.type === 'place') {
    if (item.kind === 'birth_house') { toast("The birth house is the map's origin. Move it instead of deleting it."); return; }
    if (item.dreams && !confirm(`Delete "${item.name}"? ${item.dreams} dream(s) are placed here; they go back to the To place inbox.`)) return;
    await safe(() => api('deletePlace', item.id));
  } else if (sel.type === 'region') {
    if (!confirm(`Delete the region "${item.name}"? Its cells become empty land. Dreams placed in it go back to the To place inbox.`)) return;
    await safe(() => api('deleteRegion', item.id));
  } else {
    await safe(() => api('deleteObject', item.id));
  }
  st.selection = null;
  await Promise.all([loadMap(), loadInbox()]);
}

// ---- tools, toggles, depth ----------------------------------------------------------------

function setTool(tool) {
  if (st.stack && tool !== 'select' && stack.tool.on) stack.setTool(false);
  st.tool = tool; st.draft = [];
  if (tool !== 'select' && tool !== 'pan') st.multi = null;
  document.querySelectorAll('#toolbar [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
  canvas.style.cursor = tool === 'select' ? '' : tool === 'pan' ? 'grab' : 'crosshair';
  if (tool === 'stamp') st.libTab = 'stamps';
  if (tool === 'path') st.libTab = 'paths';
  if (tool === 'area') st.libTab = 'areas';
  if (st.view === 'map') renderSide();
  updateBanner(); renderInspector(); redraw();
}
const TOGGLES = { grid: 'showGrid', quadrants: 'showQuadrants', names: 'showNames', ghost: 'showGhost', relief: 'showRelief' };
function toggle(name) {
  const key = TOGGLES[name];
  st[key] = !st[key];
  syncToggles();
  if (name === 'names' || name === 'relief') savePrefs();
  if (name === 'ghost') { loadGhost().then(redraw); return; }
  redraw();
}
function syncToggles() {
  for (const [name, key] of Object.entries(TOGGLES)) document.querySelector(`[data-toggle="${name}"]`)?.classList.toggle('on', st[key]);
}
syncToggles();
function setBrush(n) { st.brush = n; renderInspector(); redraw(); }
function goHome() { centerOn(st.map.origin.x, st.map.origin.y, 7); }

document.querySelectorAll('#toolbar [data-tool]').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('#toolbar [data-toggle]').forEach(b => b.addEventListener('click', () => toggle(b.dataset.toggle)));

// ---- export: the whole drawn part of this depth as one high-resolution PNG, place names included ----
function mapBounds() {
  const xs = [], ys = [];
  const add = (x, y) => { xs.push(x); ys.push(y); };
  for (const p of st.map.places) add(p.x, p.y);
  for (const r of st.map.regions) for (const [x, y] of r.cells) { add(x, y); add(x + 1, y + 1); }
  for (const o of st.map.objects) {
    for (const [x, y] of o.geometry?.points ?? []) add(x, y);
    if (o.geometry?.point) add(...o.geometry.point);
  }
  if (!xs.length) return { x0: 0, y0: 0, x1: 400, y1: 400 };
  const pad = 8;
  return { x0: Math.max(0, Math.min(...xs) - pad), y0: Math.max(0, Math.min(...ys) - pad),
           x1: Math.min(400, Math.max(...xs) + pad), y1: Math.min(400, Math.max(...ys) + pad) };
}

// Two sizes: Print (longest side up to ~8000 px, zoom in for detail) and Share (~3000 px, markers and names
// drawn larger relative to the map so they stay readable when a messenger shrinks the picture).
const EXPORT_SIZE = { print: 8000, share: 3000 };
async function exportPng(what = 'all', size = 'print') {
  let cam, W, H, scale;
  const target = EXPORT_SIZE[size];
  if (what === 'view') {
    // exactly what is on screen now, at the current zoom
    cam = { ...st.cam }; W = Math.round(renderer.w); H = Math.round(renderer.h) + 36;
    scale = Math.max(1, Math.min(4, target / Math.max(W, H)));
  } else {
    const b = mapBounds(), cells = Math.max(b.x1 - b.x0, b.y1 - b.y0);
    // print: ~16 px per cell keeps markers and names in proportion; share: the map shrinks to fit, names keep their size
    const s = size === 'share' ? Math.min(16, (target / 1.5) / cells) : 16;
    cam = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, s };
    W = Math.round((b.x1 - b.x0) * s); H = Math.round((b.y1 - b.y0) * s) + 36;
    scale = size === 'share' ? Math.max(1, Math.min(4, target / Math.max(W, H))) : Math.max(1, Math.min(4, target / Math.max(W, H)));
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  const r = new Renderer(canvas);
  r.w = W; r.h = H - 36; r.dpr = scale;
  r.draw({ ...st, cam, hover: null, selection: null, drag: null, draft: [], linking: null, picking: null, assigning: null, showNames: true });
  // footer
  const g = canvas.getContext('2d');
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.fillStyle = '#FAF8F4'; g.fillRect(0, H - 36, W, 36);
  g.fillStyle = '#6B6F76'; g.font = '500 13px Inter, system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  const modeLabel = st.mode && st.mode !== 'terrain' ? ` · ${MODES.find(m => m.id === st.mode)?.label ?? ''}` : '';
  g.fillText(`Dream Atlas · ${DEPTH_LABEL[st.depth]}${modeLabel} · ${new Date().toISOString().slice(0, 10)}`, 14, H - 18);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  if (!blob) { toast('The picture is too big to export. Zoom the map content down or split it.'); return; }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const name = `dream-atlas-${st.depth}${what === 'view' ? '-view' : ''}-${size}-${new Date().toISOString().slice(0, 10)}.png`;
  const path = await safe(() => window.atlas.savePng(bytes, name));
  if (path) toast(`Exported ${canvas.width} x ${canvas.height} px to ${path}`, false);
}
document.querySelector('#export-png')?.addEventListener('click', e => {
  e.stopPropagation();
  let m = document.querySelector('#export-menu');
  if (m) { m.remove(); return; }
  m = document.createElement('div');
  m.id = 'export-menu'; m.className = 'export-menu';
  m.innerHTML = [['all', 'Whole map', 'Everything drawn on this depth, with all place names'], ['view', 'This view', 'What is on screen now, at this zoom']]
    .map(([k, t, d]) => `<div class="xrow"><div><b>${t}</b><span>${d}</span></div><div class="xbtns"><button data-x="${k}" data-size="print" title="Up to ~8000 px: for printing and zooming in">Print</button><button data-x="${k}" data-size="share" title="~3000 px, larger names: for sending">Share</button></div></div>`).join('');
  const r = e.currentTarget.getBoundingClientRect();
  m.style.left = `${r.left}px`; m.style.top = `${r.bottom + 6}px`;
  document.body.appendChild(m);
  m.querySelectorAll('[data-x]').forEach(b => b.addEventListener('click', () => { m.remove(); toast('Exporting...', false); exportPng(b.dataset.x, b.dataset.size); }));
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }));
});
$('#zoom-in').addEventListener('click', () => setZoom(st.cam.s * 1.3));
$('#zoom-out').addEventListener('click', () => setZoom(st.cam.s / 1.3));
$('#zoom-home').addEventListener('click', goHome);
async function setDepth(depth) {
  if (st.stack) { stack.exit(); if (st.depth === depth && st.map) { document.querySelectorAll('#depth-seg button').forEach(x => x.classList.toggle('on', x.dataset.depth === depth)); renderSide(); renderInspector(); redraw(); return; } }
  if (st.depth === depth && st.map) return;
  st.depth = depth;
  document.querySelectorAll('#depth-seg button').forEach(x => x.classList.toggle('on', x.dataset.depth === depth));
  $('#crumb-depth').textContent = DEPTH_LABEL[st.depth];
  st.activeRegion = null; st.draft = [];
  await loadMap(false);
  renderSide();
}
document.querySelectorAll('#depth-seg button[data-depth]').forEach(b => b.addEventListener('click', () => setDepth(b.dataset.depth)));
$('#stack-btn').addEventListener('click', async () => {
  if (st.stack) return;
  if (st.view !== 'map') await setView('map');
  st.picking = null; st.linking = null; st.assigning = null; st.draft = []; painted = null; st.selection = null; st.multi = null;
  if (st.tool === 'pan') setTool('select');
  document.querySelectorAll('#depth-seg button').forEach(x => x.classList.toggle('on', x.id === 'stack-btn'));
  $('#crumb-depth').textContent = 'All layers';
  await stack.enter();
});

function updateBanner() {
  const b = $('#banner');
  let html = '';
  if (st.picking) html = `Click where the dream happened: a place, a region or any cell <button data-act="cancel-pick">Cancel</button>`;
  else if (st.linking) html = `${LINK_LABEL[st.linking.kind]}: click the place to link <b>${esc(st.linking.name)}</b> with (switch depth if it's there) <button data-act="cancel-link">Cancel</button>`;
  else if (st.assigning) html = `Click a place, region or cell to place <b>#${st.assigning.number}</b> ${esc(st.assigning.title)}${st.assigning.quadrant ? ` (said ${st.assigning.quadrant})` : ''} <button data-act="cancel">Cancel</button>`;
  else if (st.tool === 'path') html = st.draft.length ? `${PATH_STYLES[st.pathStyle].label}: ${st.draft.length} point(s). Double-click or Enter to finish, Backspace to undo a point, Esc to cancel.` : `Click to start a ${PATH_STYLES[st.pathStyle].label.toLowerCase()}.`;
  else if (st.tool === 'area') html = st.draft.length ? `${AREA_STYLES[st.areaStyle].label}: ${st.draft.length} point(s). Click the first point, double-click or Enter to close.` : `Click to outline ${AREA_STYLES[st.areaStyle].label.toLowerCase()}.`;
  else if (st.tool === 'region') html = st.activeRegion ? `${st.regionErase ? 'Shrinking' : 'Extending'} ${esc(st.map?.regions.find(r => r.id === st.activeRegion)?.name)} · brush ${st.brush} · E to switch · [ ] to resize` : 'Pick or create a region on the right, then paint cells.';
  else if (st.tool === 'stamp') html = `Click the map to place: ${esc(st.kindByCode[st.stampKind]?.label)}`;
  b.innerHTML = html; b.hidden = !html;
  b.querySelector('[data-act="cancel"]')?.addEventListener('click', () => { st.assigning = null; updateBanner(); redraw(); });
  b.querySelector('[data-act="cancel-link"]')?.addEventListener('click', () => { st.linking = null; updateBanner(); redraw(); });
  b.querySelector('[data-act="cancel-pick"]')?.addEventListener('click', () => finishPicking(null));
}

// ---- search --------------------------------------------------------------------------------

const search = $('#search'), results = $('#search-results');
let found = [];
search.addEventListener('input', () => {
  const q = search.value.trim().toLowerCase();
  if (!q || !st.map) { results.hidden = true; return; }
  found = [
    ...st.map.places.filter(p => (p.display_name ?? p.name).toLowerCase().includes(q) || p.name.toLowerCase().includes(q) || p.regions?.some(r => r.name.toLowerCase().includes(q))).map(p => ({ type: 'place', id: p.id, name: p.display_name ?? p.name, k: p.kind_label, x: p.x, y: p.y })),
    ...st.map.regions.filter(r => r.name.toLowerCase().includes(q)).map(r => { const c = st.regionCache.get(r.id); return { type: 'region', id: r.id, name: r.name, k: 'Region', x: c?.cx ?? 200, y: c?.cy ?? 200 }; }),
  ].slice(0, 12);
  results.innerHTML = found.length ? found.map((f, i) => `<button data-i="${i}" class="${i ? '' : 'active'}">${esc(f.name)}<span class="k">${esc(f.k)}</span></button>`).join('')
    : `<div class="empty">Nothing called "${esc(search.value)}" at this depth.</div>`;
  results.hidden = false;
  results.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', ev => { ev.preventDefault(); jump(found[+b.dataset.i]); }));
});
search.addEventListener('keydown', e => { if (e.key === 'Enter' && found[0]) jump(found[0]); });
search.addEventListener('blur', () => setTimeout(() => { results.hidden = true; }, 100));
function jump(f) { results.hidden = true; search.value = ''; search.blur(); centerOn(f.x, f.y, Math.max(st.cam.s, 9)); select({ type: f.type, id: f.id }); }

// ---- sidebar --------------------------------------------------------------------------------

const PAGE_VIEWS = ['home', 'journal', 'life', 'people', 'habits'];
async function setView(view) {
  st.view = view;
  document.querySelectorAll('.nav button').forEach(x => x.classList.toggle('on', x.dataset.view === view));
  const page = PAGE_VIEWS.includes(view);
  document.body.classList.toggle('page-mode', page);
  $('#crumb-page').textContent = { home: 'Home', map: 'Map', inbox: 'To place', journal: 'Journal', life: 'Life', people: 'People', habits: 'Habits' }[view];
  $('#crumb-depth').hidden = page; $('#crumb-depth-sep').hidden = page;
  if (page) { $('#side-panel').classList.remove('lib-mode'); if (view === 'home') await home.show(); else await journal.show(view); return; }
  if (view === 'inbox') loadInbox();
  renderSide(); renderInspector(); resize();
}
document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));

// Picking a spot for a dream from the journal drawer: show the map, take one click, hand the answer back.
function startPicking(depth, cb) {
  st.picking = { cb, prevView: st.view };
  if (PAGE_VIEWS.includes(st.view)) document.body.classList.remove('page-mode');
  setTool('select');
  resize();
  setDepth(depth).then(() => { updateBanner(); redraw(); });
}
function pickAt(sx, sy, wx, wy) {
  if (wx < 0 || wy < 0 || wx >= 400 || wy >= 400) return;
  const p = hitPlace(sx, sy);
  const reg = p ? null : regionAtCell(wx, wy);
  const cell = { x: Math.floor(wx), y: Math.floor(wy) };
  finishPicking({ depth: st.depth, place_id: p?.id ?? null, region_id: reg?.id ?? null, cell: p || reg ? null : cell,
    quadrant: quadrantOf(p ? p.x : wx, p ? p.y : wy) });
}
function finishPicking(target) {
  const pick = st.picking;
  if (!pick) return;
  st.picking = null;
  if (PAGE_VIEWS.includes(pick.prevView)) document.body.classList.add('page-mode');
  updateBanner(); redraw();
  pick.cb(target);
}
async function showLocation(l) {
  if (!l) return;
  await setView('map');
  await setDepth(l.depth);
  if (l.place_id) { const p = st.map.places.find(x => x.id === l.place_id); if (p) { centerOn(p.x, p.y, Math.max(st.cam.s, 9)); select({ type: 'place', id: p.id }); } }
  else if (l.region_id) { const c = st.regionCache.get(l.region_id); if (c) centerOn(c.cx, c.cy); select({ type: 'region', id: l.region_id }); }
  else if (l.cell) centerOn(l.cell.x + 0.5, l.cell.y + 0.5, Math.max(st.cam.s, 9));
}
async function placeLater(locationId, dream) {
  await loadInbox();
  const item = st.inbox.find(i => i.location_id === locationId);
  if (!item) { toast('That location is already placed.'); return; }
  await setView('map');
  await setDepth(item.depth);
  st.assigning = item; updateBanner(); redraw();
}

let libScroll = 0;
function renderSide() {
  if (PAGE_VIEWS.includes(st.view)) return; // the journal module owns the sidebar there
  const el = $('#side-panel');
  const prevLib = el.querySelector('#lib');
  if (prevLib) libScroll = prevLib.scrollTop;
  el.innerHTML = '';
  el.classList.toggle('lib-mode', st.view === 'map');
  if (st.view === 'inbox') {
    el.innerHTML = `<div class="sec">TO PLACE</div>` + (st.inbox.length ? st.inbox.map((i, n) => `
      <button class="item ${st.assigning?.location_id === i.location_id ? 'on' : ''}" data-n="${n}">
        <div class="meta"><span>#${String(i.number).padStart(3, '0')}</span><span>${esc(whenLabel(i))}</span><span>${esc(i.quadrant ?? '')} · ${esc(i.depth)}</span></div>
        <div class="title">${esc(i.title)}</div>${i.note ? `<div class="note">${esc(i.note)}</div>` : ''}
      </button>`).join('') : `<div class="empty">Nothing waiting. Dreams logged with only a quadrant show up here, ready to place on the map.</div>`);
    el.querySelectorAll('.item').forEach(b => b.addEventListener('click', async () => {
      const i = st.inbox[+b.dataset.n];
      if (i.depth !== st.depth) document.querySelector(`#depth-seg [data-depth="${i.depth}"]`).click();
      st.assigning = i; updateBanner(); renderSide();
      if (i.quadrant && i.quadrant !== 'C') {
        const o = st.map.origin, d = 30;
        centerOn(o.x + (i.quadrant.includes('E') ? d : -d), o.y + (i.quadrant.includes('S') ? d : -d), Math.min(st.cam.s, 5));
      } else goHome();
    }));
    return;
  }
  if (st.view === 'journal') {
    el.innerHTML = `<div class="sec">JOURNAL</div>` + (st.dreams.length ? st.dreams.map(d => `
      <button class="item ${st.selection?.type === 'dream' && st.selection.id === d.number ? 'on' : ''}" data-n="${d.number}">
        <div class="meta"><span>#${String(d.number).padStart(3, '0')}</span><span>${esc(whenLabel(d))}</span>${d.mood ? `<span class="dot" style="background:${MOOD_COLOR[d.mood]}"></span>` : ''}</div>
        <div class="title">${esc(d.title)}</div><div class="note">${esc(d.where ?? '')}</div>
      </button>`).join('') : `<div class="empty">No dreams yet. Tell Claude your next dream (with the Dream Atlas extension on) and it shows up here.</div>`);
    el.querySelectorAll('.item').forEach(b => b.addEventListener('click', () => openDream(+b.dataset.n)));
    return;
  }
  // map view: library. The head (tabs, search) stays put; only the list below it scrolls.
  const isStamps = st.libTab === 'stamps';
  el.innerHTML = `<div class="lib-head">
      <div class="sec">LIBRARY${isStamps ? `<button class="sec-link" id="lib-fold">${st.collapsed.size ? 'Expand all' : 'Collapse all'}</button>` : ''}</div>
      <div class="tabs">${['stamps', 'paths', 'areas'].map(t => `<button data-tab="${t}" class="${st.libTab === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
      ${isStamps ? `<input class="lib-search" placeholder="Search markers..." value="${esc(st.libQuery)}" aria-label="Search markers">` : ''}
    </div>
    <div class="lib-list" id="lib"></div>`;
  el.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { st.libTab = b.dataset.tab; libScroll = 0; renderSide(); }));
  const lib = el.querySelector('#lib');
  if (isStamps) {
    const q = st.libQuery.toLowerCase();
    const groups = GROUP_ORDER.map(g => [g, st.kinds.filter(k => (k.attrs.group ?? 'dream') === g && (q ? k.label.toLowerCase().includes(q) : true))]);
    const groupKeys = [];
    const addGrid = (key, title, kinds) => {
      if (!kinds.length) return;
      groupKeys.push(key);
      const closed = !q && st.collapsed.has(key);
      const t = document.createElement('button');
      t.className = 'group-title' + (closed ? ' closed' : '');
      t.setAttribute('aria-expanded', String(!closed));
      t.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg><span>${esc(title)}</span><span class="n">${kinds.length}</span>`;
      t.addEventListener('click', () => { if (q) return; if (st.collapsed.has(key)) st.collapsed.delete(key); else st.collapsed.add(key); savePrefs(); renderSide(); });
      lib.appendChild(t);
      if (closed) return;
      const grid = document.createElement('div'); grid.className = 'stamps';
      for (const k of kinds) {
        const b = document.createElement('button');
        b.className = 'stamp' + (st.stampKind === k.code && st.tool === 'stamp' ? ' on' : '');
        b.title = k.description || k.label;
        b.append(glyphCanvas(k.code), document.createTextNode(k.label));
        b.addEventListener('click', () => { st.stampKind = k.code; setTool('stamp'); });
        grid.appendChild(b);
      }
      lib.appendChild(grid);
    };
    if (!q) addGrid('core', 'Core', st.kinds.filter(k => k.attrs.core && k.code !== 'birth_house'));
    for (const [g, kinds] of groups) addGrid(g, GROUP_LABEL[g], q ? kinds : kinds.filter(k => !k.attrs.core));
    if (!lib.children.length) lib.innerHTML = `<div class="empty">No markers match "${esc(st.libQuery)}".</div>`;
    const inp = el.querySelector('.lib-search');
    inp.addEventListener('input', () => { st.libQuery = inp.value; libScroll = 0; renderSide(); const n = $('#side-panel .lib-search'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); });
    el.querySelector('#lib-fold').addEventListener('click', () => {
      st.collapsed = st.collapsed.size ? new Set() : new Set(groupKeys); savePrefs(); renderSide();
    });
  } else {
    const isPath = st.libTab === 'paths';
    const styles = forDepth(isPath ? PATH_STYLES : AREA_STYLES, st.depth);
    for (const [code, s] of Object.entries(styles)) {
      const b = document.createElement('button');
      const on = isPath ? st.pathStyle === code && st.tool === 'path' : st.areaStyle === code && st.tool === 'area';
      b.className = 'list-btn' + (on ? ' on' : '');
      b.append(lineSample(code, isPath ? 'path' : 'area'), document.createTextNode(s.label));
      b.addEventListener('click', () => { if (isPath) st.pathStyle = code; else st.areaStyle = code; setTool(isPath ? 'path' : 'area'); });
      lib.appendChild(b);
    }
    const hint = document.createElement('div'); hint.className = 'empty';
    hint.textContent = isPath ? 'Click points on the map; double-click or Enter to finish. Select a path to drag its points or change its style.'
      : 'Outline the shape point by point; click the first point to close. Water areas get a soft shore line.';
    lib.appendChild(hint);
  }
  lib.scrollTop = libScroll;
}

// ---- region browser: find a region by quadrant, dreams, mood, life events, markers or size ----------------
const QUADS = ['NW', 'NE', 'SW', 'SE'];
const BROWSE_SORTS = [
  ['name', 'Name'], ['dreams', 'Most dreams'], ['fewest', 'Fewest dreams'], ['recent', 'Dreamed most recently'],
  ['positive', 'Most positive dreams'], ['negative', 'Most negative dreams'], ['events', 'Most life events'],
  ['markers', 'Most markers'], ['size', 'Largest'], ['newest', 'Newest region'],
];
const BROWSE_MOODS = [['any', 'Any mood'], ['has', 'Has dreams'], ['none', 'No dreams yet'], ['positive', 'Mostly positive'],
  ['neutral', 'Mostly neutral'], ['negative', 'Mostly negative'], ['mixed', 'Mixed']];
async function loadRegionStats() {
  const r = await safe(() => api('regionStats', st.depth));
  if (r) st.regionStats = { depth: st.depth, mapVersion: st.map, ...r };
  return st.regionStats;
}
async function mountRegionBrowser(box, token) {
  const f = st.regionBrowse;
  const evSel = () => (st.regionStats?.events ?? []).map(e => `<option value="${e.id}" ${String(f.life) === String(e.id) ? 'selected' : ''}>${esc(e.title)} (${esc(e.starts_on.slice(0, 4))}${e.ends_on && e.ends_on.slice(0, 4) !== e.starts_on.slice(0, 4) ? '-' + esc(e.ends_on.slice(0, 4)) : ''})</option>`).join('');
  box.innerHTML = `<div class="rb">
    <input class="txt sm" id="rb-q" placeholder="Search regions..." value="${esc(f.q)}">
    <div class="seg small rb-quads">${['all', ...QUADS].map(q => `<button data-q="${q}" class="${f.quad === q ? 'on' : ''}">${q === 'all' ? 'All' : q}</button>`).join('')}</div>
    <div class="rb-row"><select class="sel sm" id="rb-mood" aria-label="Dreams and mood">${BROWSE_MOODS.map(([v, l]) => `<option value="${v}" ${f.mood === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select class="sel sm" id="rb-life" aria-label="Life event"><option value="">Any time of life</option></select></div>
    <div class="rb-row"><select class="sel sm" id="rb-sort" aria-label="Sort">${BROWSE_SORTS.map(([v, l]) => `<option value="${v}" ${f.sort === v ? 'selected' : ''}>Sort: ${l}</option>`).join('')}</select>
      <button class="sec-link" id="rb-reset" ${f.q || f.quad !== 'all' || f.mood !== 'any' || f.life || f.sort !== 'name' ? '' : 'hidden'}>Reset</button></div>
    <div class="rb-count hint"></div>
    <div class="rb-list"><div class="hint">Loading...</div></div></div>`;
  const q = box.querySelector('#rb-q');
  q.addEventListener('input', () => { f.q = q.value; draw(); });
  box.querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => { f.quad = b.dataset.q; box.querySelectorAll('[data-q]').forEach(x => x.classList.toggle('on', x === b)); draw(); }));
  box.querySelector('#rb-mood').addEventListener('change', e => { f.mood = e.target.value; draw(); });
  box.querySelector('#rb-life').addEventListener('change', e => { f.life = e.target.value; draw(); });
  box.querySelector('#rb-sort').addEventListener('change', e => { f.sort = e.target.value; draw(); });
  box.querySelector('#rb-reset').addEventListener('click', () => { st.regionBrowse = { q: '', quad: 'all', mood: 'any', life: '', sort: 'name' }; mountRegionBrowser(box, token); });
  const stats = st.regionStats?.depth === st.depth && st.regionStats.mapVersion === st.map ? st.regionStats : await loadRegionStats();
  if (token !== inspectorToken || !box.isConnected) return;
  box.querySelector('#rb-life').insertAdjacentHTML('beforeend', evSel());
  draw();

  function draw() {
    box.querySelector('#rb-reset').hidden = !(f.q || f.quad !== 'all' || f.mood !== 'any' || f.life || f.sort !== 'name');
    const byId = new Map((stats?.regions ?? []).map(r => [r.id, r]));
    const needle = f.q.trim().toLowerCase();
    let list = st.map.regions.map(r => ({ r, x: byId.get(r.id) ?? { dreams: 0, mood: { positive: 0, neutral: 0, negative: 0 }, events: [], markers: 0, quadrants: [], cells: r.cells.length } }));
    list = list.filter(({ r, x }) =>
      (!needle || r.name.toLowerCase().includes(needle))
      && (f.quad === 'all' || x.quadrants.includes(f.quad))
      && (f.mood === 'any' || (f.mood === 'has' ? x.dreams > 0 : f.mood === 'none' ? !x.dreams : x.main_mood === f.mood))
      && (!f.life || x.events.includes(+f.life)));
    const key = {
      dreams: x => -x.dreams, fewest: x => x.dreams, recent: x => -(x.last_dream ? Date.parse(x.last_dream) : -Infinity),
      positive: x => -x.mood.positive, negative: x => -x.mood.negative, events: x => -x.events.length,
      markers: x => -x.markers, size: x => -x.cells, newest: x => -(x.created_at ? Date.parse(x.created_at.replace(' ', 'T')) : 0),
    }[f.sort];
    list.sort((a, b) => (key ? key(a.x) - key(b.x) : 0) || a.r.name.localeCompare(b.r.name));
    box.querySelector('.rb-count').textContent = list.length === st.map.regions.length ? `${list.length} region${list.length === 1 ? '' : 's'}` : `${list.length} of ${st.map.regions.length} regions`;
    const moodBar = m => { const t = m.positive + m.neutral + m.negative; return t ? `<span class="rb-mood">${['positive', 'neutral', 'negative'].map(k => m[k] ? `<i style="flex:${m[k]};background:${MOOD_COLOR[k]}"></i>` : '').join('')}</span>` : ''; };
    const listBox = box.querySelector('.rb-list');
    listBox.innerHTML = list.length ? list.map(({ r, x }) => {
      const full = [x.quadrants.length > 1 ? x.quadrants.join('/') : x.quadrant ?? '', `${x.dreams} dream${x.dreams === 1 ? '' : 's'}`,
        `${x.events.length} life event${x.events.length === 1 ? '' : 's'}`, `${x.markers} marker${x.markers === 1 ? '' : 's'}`, `${r.cells.length} cells`,
        x.dreams ? `${x.mood.positive} positive, ${x.mood.neutral} neutral, ${x.mood.negative} negative` : '', x.last_dream ? `last dreamed ${x.last_dream}` : ''].filter(Boolean).join(' · ');
      const bits = [x.quadrant ?? '', `${x.dreams} dream${x.dreams === 1 ? '' : 's'}`];
      if (f.sort === 'events' || f.life || (x.events.length && f.sort !== 'markers' && f.sort !== 'size')) bits.push(`${x.events.length} event${x.events.length === 1 ? '' : 's'}`);
      if (f.sort === 'markers' || (x.markers && !x.dreams)) bits.push(`${x.markers} marker${x.markers === 1 ? '' : 's'}`);
      if (f.sort === 'size' || !r.cells.length) bits.push(`${r.cells.length} cells`);
      if (f.sort === 'recent' && x.last_dream) bits.push(x.last_dream);
      return `<div class="rb-item ${st.activeRegion === r.id ? 'on' : ''}"><button class="rb-pick" data-r="${r.id}" title="${esc(full)}">
          <span class="swatch" style="background:${regionColors(r.color)[0]};border:1px solid ${regionColors(r.color)[1]}"></span>
          <span class="rb-text"><span class="rb-name">${esc(r.name)}</span><span class="rb-meta">${bits.filter(Boolean).map(esc).join(' · ')}</span></span>${moodBar(x.mood)}</button>
        <button class="icon-btn rb-go" data-go="${r.id}" title="Show it on the map" aria-label="Show ${esc(r.name)} on the map"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="4.5"/><path d="M8 1.5v2.5M8 12v2.5M1.5 8H4M12 8h2.5"/></svg></button></div>`;
    }).join('') : '<div class="hint">No region matches these filters.</div>';
    listBox.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => {
      st.activeRegion = +b.dataset.r; updateBanner();
      listBox.querySelectorAll('.rb-item').forEach(it => it.classList.toggle('on', it.querySelector('[data-r]') === b));
      if (!$('#reg-details')) renderInspector(); // first pick: show the region's own buttons
    }));
    listBox.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {
      const c = st.regionCache.get(+b.dataset.go); if (c) centerOn(c.cx, c.cy);
    }));
  }
}

// ---- inspector -------------------------------------------------------------------------------

function select(sel) {
  st.selection = sel; st.multi = null;
  if (st.stack && sel) stack.clearSel();
  if (sel?.type === 'region' && st.tool === 'region') st.activeRegion = sel.id;
  renderInspector(); redraw();
}

async function openDream(number) {
  const d = await safe(() => api('getDream', number));
  if (!d) return;
  st.dreamDetail = d; st.selection = { type: 'dream', id: number };
  renderSide(); renderInspector(); redraw();
  const placed = d.locations.find(l => !l.waiting_to_place);
  if (placed) {
    if (placed.place) { const p = st.map.places.find(x => x.name === placed.place); if (p) centerOn(p.x, p.y); }
    else if (placed.region) { const r = st.map.regions.find(x => x.name === placed.region); const c = r && st.regionCache.get(r.id); if (c) centerOn(c.cx, c.cy); }
    else if (placed.cell_x != null) centerOn(placed.cell_x + 0.5, placed.cell_y + 0.5);
  }
}

function moodBlock(mood) {
  const total = mood.positive + mood.neutral + mood.negative;
  if (!total) return '';
  const w = k => (mood[k] / total * 100).toFixed(1) + '%';
  return `<div><span class="field-label">Mood</span><div class="moodbar"><div style="width:${w('positive')};background:${MOOD_COLOR.positive}"></div><div style="width:${w('neutral')};background:${MOOD_COLOR.neutral}"></div><div style="width:${w('negative')};background:${MOOD_COLOR.negative}"></div></div>
    <div class="moodlegend"><span>${mood.positive} positive</span><span>${mood.neutral} neutral</span><span>${mood.negative} negative</span></div></div>`;
}
function rangeNote() {
  return st.mode === 'terrain' || st.range === 'all' ? '' : `<div class="hint">Showing the last ${st.range === '3m' ? '3 months' : 'year'} (map mode range).</div>`;
}
function dreamsBlock(at) {
  if (!at.dreams.length) return rangeNote() + `<div class="hint">No dreams ${st.mode !== 'terrain' && st.range !== 'all' ? 'here in this time range' : 'placed here yet'}.</div>`;
  return rangeNote() + moodBlock(at.mood)
    + (at.feelings?.length ? `<div><span class="field-label">Feelings</span><div class="chips">${at.feelings.map(f => `<span class="chip"><span class="dot" style="background:${FEELING_COLOR[f.code] ?? '#ccc'}"></span>${esc(f.label)} ${f.n}</span>`).join('')}</div></div>` : '')
    + (at.lucid ? `<div class="hint">${at.lucid} of ${at.dreams.length} dream${at.dreams.length === 1 ? '' : 's'} here had lucid moments.</div>` : '')
    + (at.themes.length ? `<div><span class="field-label">Themes</span><div class="chips">${at.themes.map(t => `<span class="chip">${esc(t.label)} ${t.n}</span>`).join('')}</div></div>` : '')
    + `<div><span class="field-label">Dreams here${at.dreams.length > 12 ? ` (latest 12 of ${at.dreams.length})` : ''}</span>${at.dreams.slice(0, 12).map(d => `<button class="dream-row" data-dream="${d.number}"><span class="n">#${String(d.number).padStart(3, '0')}</span><span>${esc(d.title)}</span></button>`).join('')}</div>`;
}
function bindDreamRows(el) { el.querySelectorAll('[data-dream]').forEach(b => b.addEventListener('click', () => journal.openDream(+b.dataset.dream))); }
const onCommit = (el, fn) => { el.addEventListener('change', fn); el.addEventListener('keydown', e => { if (e.key === 'Enter' && el.tagName === 'INPUT') el.blur(); }); };

let inspectorToken = 0;
async function renderInspector() {
  const el = $('#inspector');
  if (st.stack && !edit3d.panelTaken()) { stack.renderPanel(); return; }
  const token = ++inspectorToken;
  const sel = st.selection, item = findSelected();
  if (!st.map) { el.innerHTML = ''; return; }

  if (st.multi && st.tool !== 'region') { renderMultiPanel(el); return; }

  if (st.tool === 'region') { // the brush panel stays while the region tool is on, whatever is selected
    const regs = st.map.regions;
    const draftWasFocused = document.activeElement?.id === 'new-region';
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6A64B8" stroke-width="1.4"><path d="M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4z"/></svg></div><b style="font-size:15px">Region brush</b></div>
      <div class="sub">${DEPTH_LABEL[st.depth]} · one region per cell</div></div>
      <div><span class="field-label">Paint into</span>${regs.length ? '<div id="reg-browser"></div>' : '<div class="hint">No regions at this depth yet.</div>'}</div>
      <div><span class="field-label">New region</span><input class="txt" id="new-region" placeholder="e.g. The City, Nightmare land" value="${esc(st.regionDraft.name)}"><div class="swatches" style="margin-top:8px">${REGION_PALETTE.map((p, i) => `<button data-c="${p[0]}" class="${(st.regionDraft.color ?? REGION_PALETTE[0][0]) === p[0] ? 'on' : ''}" style="background:${p[0]}" aria-label="Colour ${i + 1}"></button>`).join('')}</div><div class="row-btns" style="margin-top:10px"><button class="btn primary" id="create-region">Create and paint</button></div></div>
      <div><span class="field-label">Brush size</span><div class="row-btns">${[1, 3, 5, 9].map(n => `<button class="btn ${st.brush === n ? 'primary' : ''}" data-b="${n}">${n} x ${n}</button>`).join('')}</div></div>
      <div><span class="field-label">Brush does</span><div class="seg" id="reg-mode"><button data-m="paint" class="${st.regionErase ? '' : 'on'}">Extend</button><button data-m="erase" class="${st.regionErase ? 'on' : ''}">Shrink</button></div></div>
      ${st.activeRegion ? '<div class="row-btns"><button class="btn" id="reg-details">Name, colour and notes</button></div>' : ''}
      <div class="hint">Drag over cells to extend the region, or switch to Shrink and drag to take cells off. <kbd>E</kbd> switches, <kbd>[</kbd> <kbd>]</kbd> change the brush.</div>`;
    el.querySelectorAll('#reg-mode button').forEach(b => b.addEventListener('click', () => setRegionErase(b.dataset.m === 'erase')));
    el.querySelector('#reg-details')?.addEventListener('click', () => { const id = st.activeRegion; setTool('select'); select({ type: 'region', id }); });
    // the new region's name and colour survive the panel redrawing (brush size, mode, picking a region...)
    const draftInput = el.querySelector('#new-region');
    draftInput.addEventListener('input', () => { st.regionDraft.name = draftInput.value; });
    if (draftWasFocused) { draftInput.focus(); draftInput.setSelectionRange(draftInput.value.length, draftInput.value.length); }
    let color = st.regionDraft.color ?? REGION_PALETTE[0][0];
    if (regs.length) mountRegionBrowser(el.querySelector('#reg-browser'), token);
    el.querySelectorAll('[data-b]').forEach(b => b.addEventListener('click', () => setBrush(+b.dataset.b)));
    el.querySelectorAll('[data-c]').forEach(b => b.addEventListener('click', () => { color = b.dataset.c; st.regionDraft.color = color; el.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b)); }));
    el.querySelector('#create-region').addEventListener('click', async () => {
      const name = el.querySelector('#new-region').value.trim();
      if (!name) { toast('Give the region a name first.'); return; }
      const id = await safe(() => api('createRegion', { name, depth: st.depth, color }));
      if (id) { st.regionDraft = { name: '', color: null }; st.activeRegion = id; st.selection = null; await loadMap(); updateBanner(); renderInspector(); }
    });
    return;
  }

  if (!sel || !item) {
    const m = st.map;
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon" style="background:#ECE9FB"></div><b style="font-size:15px">${DEPTH_LABEL[st.depth]}</b></div><div class="sub">400 x 400 cells · origin at the birth house</div></div>
      <div><div class="stat"><span>Places</span><b>${m.places.length}</b></div><div class="stat"><span>Regions</span><b>${m.regions.length}</b></div>
      <div class="stat"><span>Paths and areas</span><b>${m.objects.filter(o => o.kind !== 'label').length}</b></div><div class="stat"><span>Dreams waiting to be placed</span><b>${st.inbox.length}</b></div></div>
      <div><span class="field-label">Keys</span><div class="keys">
        <kbd>V</kbd><span>Select; drag a selected region or area to move it</span><kbd>H</kbd><span>Hand: drag to move the map</span>
        <kbd>W A S D</kbd><span>Move the map (arrows too, Shift faster)</span><kbd>M</kbd><span>Place a marker</span><kbd>B</kbd><span>Paint a region</span>
        <kbd>P</kbd><span>Draw a path</span><kbd>F</kbd><span>Draw an area</span><kbd>T</kbd><span>Label</span>
        <kbd>Right click</kbd><span>Back to Select from any tool (right drag pans)</span><kbd>Space</kbd><span>Hold and drag to pan</span><kbd>0</kbd><span>Back to the birth house (Home too)</span><kbd>G</kbd><span>Grid</span><kbd>R</kbd><span>Terrain relief</span><kbd>Q</kbd><span>Quadrants</span><kbd>N</kbd><span>Marker names</span><kbd>1-8</kbd><span>Map modes</span><kbd>L</kbd><span>Life lane</span>
        <kbd>Del</kbd><span>Delete the selection</span><kbd>Ctrl Z</kbd><span>Undo (Ctrl Y redo)</span><kbd>Ctrl K</kbd><span>Search</span></div></div>
      <div class="hint">Everything saves as you go, into the same database the Claude extension writes to.</div>`;
    return;
  }

  if (sel.type === 'place') {
    const p = item, group = p.kind_attrs.group ?? 'dream';
    const doorCapable = p.kind_attrs.door_capable || p.doors.length;
    const others = ['surface', 'high', 'underground'].filter(d => d !== p.depth);
    const regionName = p.region_id ? st.map.regions.find(r => r.id === p.region_id)?.name : null;
    const links = (st.map.links ?? []).filter(l => l.a_id === p.id || l.b_id === p.id)
      .map(l => ({ id: l.id, kind: l.kind, other: l.a_id === p.id ? { id: l.b_id, name: l.b_name, depth: l.b_depth } : { id: l.a_id, name: l.a_name, depth: l.a_depth } }));
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon" id="ins-glyph"></div><input class="name-input" id="ins-name" value="${esc(p.name)}" aria-label="Name"></div>
      <div class="sub">${p.display_name && p.display_name !== p.name ? `Shown as <b>${esc(p.display_name)}</b> · ` : ''}${esc(p.kind_label)} · ${DEPTH_LABEL[p.depth]}</div></div>
      <div class="props"><span>Marker</span><select class="sel" id="ins-kind">${GROUP_ORDER.map(g => `<optgroup label="${GROUP_LABEL[g]}">${st.kinds.filter(k => (k.attrs.group ?? 'dream') === g).map(k => `<option value="${k.code}" ${k.code === p.kind ? 'selected' : ''}>${esc(k.label)}</option>`).join('')}</optgroup>`).join('')}</select>
        <span>Quadrant</span><span><span class="chip">${quadrantOf(p.x, p.y)}</span></span>
        <span>Region${(p.regions?.length ?? 0) > 1 ? 's' : ''}</span><span>${p.regions?.length ? p.regions.map(r => esc(r.name)).join(', ') : esc(regionName ?? 'None')}</span>
        <span>Position</span><span style="font-variant-numeric:tabular-nums">${p.x}, ${p.y}</span></div>
      ${doorCapable ? `<div><span class="field-label">Doors to other depths</span><div class="checks">${others.map(d => `<label><input type="checkbox" data-door="${d}" ${p.doors.includes(d) ? 'checked' : ''}> ${DEPTH_LABEL[d]}</label>`).join('')}</div>
        ${p.doors.length ? `<div class="row-btns" style="margin-top:8px">${p.doors.map(d => `<button class="btn sm" data-go="${d}">${DEPTH_ORDER.indexOf(d) > DEPTH_ORDER.indexOf(st.depth) ? '↓' : '↑'} Go to ${DEPTH_LABEL[d].toLowerCase()}</button>`).join('')}</div>` : ''}</div>` : ''}
      ${p.kind_attrs?.group === 'annotation' ? '' : floorsHtml(p, esc)}
      <div><span class="field-label">Linked places</span>${links.length ? links.map(l => `<div class="link-row"><button class="list-btn" data-go-link="${l.id}" data-other="${l.other.id}" data-depth="${l.other.depth}"><span class="link-kind ${l.kind}"></span>${esc(l.other.name)}${l.other.depth !== p.depth ? ` <span class="muted">${DEPTH_LABEL[l.other.depth]}</span>` : ''}<span style="margin-left:auto;color:var(--faint);font-size:12px">${l.kind === 'tunnel' ? 'tunnel' : 'same place'}</span></button><button class="icon-btn" data-unlink="${l.id}" aria-label="Remove link">×</button></div>`).join('') : '<div class="hint">Shows up in another spot in some dreams, or a dream passage leads somewhere? Link it.</div>'}
        <div class="row-btns" style="margin-top:8px"><button class="btn sm" data-link="same" title="The same place, appearing in another spot in some dreams">Same place, elsewhere</button><button class="btn sm" data-link="tunnel" title="Going in here leads straight out there">Dream tunnel to...</button></div></div>
      <div id="ins-dreams"><div class="hint">Loading dreams...</div></div>
      <div><label class="field-label" for="ins-desc">Description</label><textarea class="txt" id="ins-desc" placeholder="What it looks like, how it changes">${esc(p.description)}</textarea></div>
      <div><label class="field-label" for="ins-int">What part of me is this?</label><textarea class="txt" id="ins-int" placeholder="Your own reading of this place">${esc(p.interpretation)}</textarea></div>
      <div class="row-btns"><button class="btn" id="ins-center">Center</button>${p.kind === 'birth_house' ? '' : '<button class="btn danger" id="ins-del">Delete</button>'}</div>
      ${p.kind === 'birth_house' ? '<div class="hint">The birth house is the origin of the map. Drag it to move the origin; the quadrants follow.</div>' : ''}`;
    el.querySelector('#ins-glyph').appendChild(glyphCanvas(p.kind, 16));
    const save = async f => { await safe(() => api('updatePlace', p.id, f)); await loadMap(); };
    onCommit(el.querySelector('#ins-name'), e => save({ name: e.target.value }));
    el.querySelector('#ins-kind').addEventListener('change', e => save({ kind: e.target.value }));
    onCommit(el.querySelector('#ins-desc'), e => save({ description: e.target.value }));
    onCommit(el.querySelector('#ins-int'), e => save({ interpretation: e.target.value }));
    el.querySelectorAll('[data-door]').forEach(c => c.addEventListener('change', async () => {
      const depths = [...el.querySelectorAll('[data-door]:checked')].map(x => x.dataset.door);
      await safe(() => api('setDoors', p.id, depths)); await loadMap();
    }));
    bindFloors(el, p, { api, safe, toast, after: loadMap });
    el.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => goThroughDoor(p, b.dataset.go)));
    el.querySelectorAll('[data-link]').forEach(b => b.addEventListener('click', () => startLinking(p, b.dataset.link)));
    el.querySelectorAll('[data-go-link]').forEach(b => b.addEventListener('click', () => goToPlace(+b.dataset.other, b.dataset.depth)));
    el.querySelectorAll('[data-unlink]').forEach(b => b.addEventListener('click', async () => { if (await safe(() => api('unlinkPlaces', +b.dataset.unlink))) await loadMap(); }));
    el.querySelector('#ins-center').addEventListener('click', () => centerOn(p.x, p.y, Math.max(st.cam.s, 9)));
    el.querySelector('#ins-del')?.addEventListener('click', deleteSelection);
    const at = await safe(() => api('areaSummary', { place_id: p.id, ...modeRange() }));
    if (at && token === inspectorToken) { const box = el.querySelector('#ins-dreams'); box.innerHTML = dreamsBlock(at); bindDreamRows(box); }
    return;
  }

  if (sel.type === 'region') {
    const r = item;
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon" style="background:${regionColors(r.color)[0]};border:1px solid ${regionColors(r.color)[1]}"></div><input class="name-input" id="ins-name" value="${esc(r.name)}" aria-label="Name"></div>
      <div class="sub">Region · ${DEPTH_LABEL[r.depth]} · ${r.cells.length} cells</div></div>
      <div><span class="field-label">Colour</span><div class="swatches">${REGION_PALETTE.map((p, i) => `<button data-c="${p[0]}" class="${p[0] === r.color ? 'on' : ''}" style="background:${p[0]}" aria-label="Colour ${i + 1}"></button>`).join('')}</div></div>
      <div id="ins-dreams"><div class="hint">Loading dreams...</div></div>
      <div><label class="field-label" for="ins-desc">Description</label><textarea class="txt" id="ins-desc">${esc(r.description)}</textarea></div>
      <div><label class="field-label" for="ins-int">What part of me is this?</label><textarea class="txt" id="ins-int" placeholder="Your own reading of this region">${esc(r.interpretation)}</textarea></div>
      <div><span class="field-label">Moving</span><div class="checks"><label><input type="checkbox" id="ins-carry" ${st.carryPlaces ? 'checked' : ''}> Markers inside move with the region</label>
        <label><input type="checkbox" id="ins-carry-shapes" ${st.carryShapes ? 'checked' : ''}> Paths, areas, labels and hills inside move with it</label></div>
        <div class="hint">Drag the selected region to move it, here or in the 3D view. A path or area goes along only when it lies wholly inside. The birth house always stays put.</div></div>
      <div class="row-btns"><button class="btn primary" id="ins-paint">Paint this region</button><button class="btn danger" id="ins-del">Delete</button></div>`;
    el.querySelector('#ins-carry').addEventListener('change', e => { st.carryPlaces = e.target.checked; savePrefs(); });
    el.querySelector('#ins-carry-shapes').addEventListener('change', e => { st.carryShapes = e.target.checked; savePrefs(); });
    const save = async f => { await safe(() => api('updateRegion', r.id, f)); await loadMap(); };
    onCommit(el.querySelector('#ins-name'), e => save({ name: e.target.value }));
    el.querySelectorAll('[data-c]').forEach(b => b.addEventListener('click', () => save({ color: b.dataset.c })));
    onCommit(el.querySelector('#ins-desc'), e => save({ description: e.target.value }));
    onCommit(el.querySelector('#ins-int'), e => save({ interpretation: e.target.value }));
    el.querySelector('#ins-paint').addEventListener('click', () => { st.activeRegion = r.id; st.selection = null; setTool('region'); });
    el.querySelector('#ins-del').addEventListener('click', deleteSelection);
    const at = await safe(() => api('areaSummary', { region_id: r.id, ...modeRange() }));
    if (at && token === inspectorToken) { const box = el.querySelector('#ins-dreams'); box.innerHTML = dreamsBlock(at); bindDreamRows(box); }
    return;
  }

  if (sel.type === 'cell') {
    const reg = regionAtCell(sel.x + 0.5, sel.y + 0.5);
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6A64B8" stroke-width="1.4"><path d="M3 3h10v10H3z"/></svg></div><b style="font-size:15px">Cell ${sel.x}, ${sel.y}</b></div>
      <div class="sub">${DEPTH_LABEL[st.depth]} · ${quadrantOf(sel.x + 0.5, sel.y + 0.5)}${reg ? ` · in ${esc(reg.name)}` : ''}</div></div>
      <div id="ins-dreams"><div class="hint">Loading dreams...</div></div>
      ${reg ? `<div class="row-btns"><button class="btn" id="ins-region">Open ${esc(reg.name)}</button></div>` : '<div class="hint">Paint a region over cells like this one to name the area and write what it means to you.</div>'}`;
    el.querySelector('#ins-region')?.addEventListener('click', () => select({ type: 'region', id: reg.id }));
    const at = await safe(() => api('areaSummary', { depth: st.depth, cell: { x: sel.x, y: sel.y }, ...modeRange() }));
    if (at && token === inspectorToken) { const box = el.querySelector('#ins-dreams'); box.innerHTML = dreamsBlock(at); bindDreamRows(box); }
    return;
  }

  if (sel.type === 'object') {
    const o = item;
    if (o.kind === 'label') {
      el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6B6F76" stroke-width="1.4"><path d="M3.5 4h9M8 4v9"/></svg></div><b style="font-size:15px">Label</b></div></div>
        <div><label class="field-label" for="ins-text">Text</label><input class="txt" id="ins-text" value="${esc(o.props.text)}"></div>
        <div><span class="field-label">Size</span><div class="row-btns">${[[0.8, 'Small'], [1.2, 'Medium'], [2, 'Large'], [3.5, 'Huge']].map(([v, l]) => `<button class="btn ${o.props.size === v ? 'primary' : ''}" data-size="${v}">${l}</button>`).join('')}</div></div>
        <div class="row-btns"><button class="btn danger" id="ins-del">Delete</button></div><div class="hint">Drag the label with the select tool to move it.</div>`;
      onCommit(el.querySelector('#ins-text'), async e => { await safe(() => api('updateObject', o.id, { props: { ...o.props, text: e.target.value } })); await loadMap(); });
      el.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', async () => { await safe(() => api('updateObject', o.id, { props: { ...o.props, size: +b.dataset.size } })); await loadMap(); }));
    } else {
      const isPath = o.kind === 'path', styles = isPath ? PATH_STYLES : AREA_STYLES;
      el.innerHTML = `<div><div class="ins-head"><div class="ins-icon" id="ins-sample" style="width:auto;padding:0 6px"></div><input class="name-input" id="ins-name" value="${esc(o.props.name ?? '')}" placeholder="${isPath ? 'Unnamed path' : 'Unnamed area'}" aria-label="Name"></div>
        <div class="sub">${isPath ? 'Path' : 'Area'} · ${o.geometry.points.length} points</div></div>
        <div><label class="field-label" for="ins-style">Style</label><select class="sel" id="ins-style">${Object.entries(styles).filter(([, s]) => isPath || s.kind === o.kind || true).map(([c, s]) => `<option value="${c}" ${c === o.style ? 'selected' : ''}>${s.label}</option>`).join('')}</select></div>
        <div><span class="field-label">Layer</span><div class="row-btns"><button class="btn sm" id="ins-front" title="Draw it above the other paths and areas">Bring to front</button><button class="btn sm" id="ins-back" title="Draw it below the other paths and areas">Send to back</button></div>
          <div class="hint">From bottom to top: areas, regions, paths, labels, markers. Regions always sit above areas.</div></div>
        <div class="row-btns"><button class="btn danger" id="ins-del">Delete</button></div>
        <div class="hint">Drag the square handles to reshape, or drag the ${isPath ? 'line' : 'area'} itself to move it. The same line can become a river, street or railway at any time.</div>`;
      for (const [id, order] of [['#ins-front', 'front'], ['#ins-back', 'back']]) el.querySelector(id).addEventListener('click', async () => { await safe(() => api('updateObject', o.id, { order })); await loadMap(); });
      el.querySelector('#ins-sample').appendChild(lineSample(o.style in styles ? o.style : Object.keys(styles)[0], isPath ? 'path' : 'area'));
      onCommit(el.querySelector('#ins-name'), async e => { await safe(() => api('updateObject', o.id, { props: { ...o.props, name: e.target.value } })); await loadMap(); });
      el.querySelector('#ins-style').addEventListener('change', async e => { await safe(() => api('updateObject', o.id, { style: e.target.value })); await loadMap(); });
    }
    el.querySelector('#ins-del').addEventListener('click', deleteSelection);
    return;
  }

  if (sel.type === 'dream') {
    const d = item, dr = d.dream;
    const tags = list => d.tags.filter(t => t.list === list).map(t => `<span class="chip">${esc(t.label)}</span>`).join('');
    el.innerHTML = `<div><div class="sub" style="margin:0 0 4px">#${String(dr.number).padStart(3, '0')} · ${esc(whenLabel(dr))}</div><b style="font-size:15px">${esc(dr.title)}</b></div>
      <div class="props"><span>Mood</span><span>${esc(dr.mood ?? 'Not set')}</span><span>Type</span><span>${esc(dr.dream_type ?? 'Not set')}</span><span>Lucidity</span><span>${esc(dr.lucidity)}</span></div>
      ${tags('theme') ? `<div><span class="field-label">Themes</span><div class="chips">${tags('theme')}</div></div>` : ''}
      ${tags('feeling') ? `<div><span class="field-label">Feelings</span><div class="chips">${tags('feeling')}</div></div>` : ''}
      ${tags('motif') ? `<div><span class="field-label">Motifs</span><div class="chips">${tags('motif')}</div></div>` : ''}
      ${d.triplets.length ? `<div><span class="field-label">Triplets</span>${d.triplets.map(t => `<div class="hint">${esc(t.triplet)}</div>`).join('')}</div>` : ''}
      <div><span class="field-label">Where</span>${d.locations.map(l => `<div class="hint">${esc(l.place ?? l.region ?? (l.cell_x != null ? `cell ${l.cell_x}, ${l.cell_y}` : `${l.said_quadrant ?? '?'}, not placed yet`))} · ${esc(l.depth)}${l.waiting_to_place ? ` <button class="btn" data-place-loc="${l.location_id}" style="height:24px;margin-left:6px">Place on map</button>` : ''}</div>`).join('') || '<div class="hint">No location</div>'}</div>
      <div><span class="field-label">In your words</span><div class="raw">${esc(dr.raw_text)}</div></div>
      ${d.life_events.length ? `<div><span class="field-label">Going on in life</span>${d.life_events.map(l => `<div class="hint">${esc(l.title)} (${esc(l.starts_on)}${l.ends_on ? ' to ' + esc(l.ends_on) : ''})</div>`).join('')}</div>` : ''}`;
    el.querySelectorAll('[data-place-loc]').forEach(b => b.addEventListener('click', async () => {
      await loadInbox();
      const i = st.inbox.find(x => x.location_id === +b.dataset.placeLoc);
      if (i) { st.assigning = i; updateBanner(); redraw(); }
    }));
  }
}

// ---- start -------------------------------------------------------------------------------

(async function init() {
  resize();
  st.kinds = (await safe(() => api('vocab', 'place_kind'))) ?? [];
  st.kindByCode = Object.fromEntries(st.kinds.map(k => [k.code, k]));
  await loadMap(false);
  await loadInbox();
  if (st.map) goHome();
  renderSide();
  updateBanner();
  renderModes();
  await setView('home');
  setInterval(() => { loadInbox(); journal.refresh(); lane.refresh(); if (st.view === 'home') home.refresh(); if (st.mode !== 'terrain' && !PAGE_VIEWS.includes(st.view)) loadModes(); }, 5000);
})();

window.__atlas = { st, api, exportPng, loadMap, setTool, select, centerOn, redraw, renderer, loadInbox, setView, journal, setMode, setRange, home, stack };
