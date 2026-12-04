// All three depths at once: High, Surface and Underground drawn as flat sheets stacked in space, seen from an
// angle you can turn and tilt. Each sheet is the normal 2D map, painted once into a picture and then laid at an
// angle (an affine transform, no 3D engine). Markers stand upright on their sheet; links and doors between places
// are drawn as arcs through the space between the sheets. Drag one marker onto another to make a dream tunnel.
//
// Buildings can have floors: storeys above the sheet (1..10) and levels below it (-1..-10), drawn as a stack of
// thin slabs. Clicking a building with floors focuses it: everything else fades, its floors spread out with their
// names, and a tunnel can start or end on one floor.
import { Renderer, buildRegionCache } from './render.js';
import { drawGlyph, GROUP_COLOR, PIN_COLOR, PIN_MARK } from './styles.js';
import { floorTag, floorText, floorOptions, floorsHtml, bindFloors } from './floors.js';
import { buildDecor, decorSprite, resetDecorAtlas } from './decor.js';
import { shapeFor, turnsWithPath } from './shapes.js';
import { buildWater, FLAT } from './water.js';
import { aggregate, buildLayer, rangeDates } from './modes.js';

const DEPTHS = ['underground', 'surface', 'high']; // bottom to top
const LEVEL = { underground: -1, surface: 0, high: 1 };
const LABEL = { underground: 'Underground', surface: 'Surface', high: 'High elevation' };
const EDGE = { underground: '#8F86B5', surface: '#B8B2A4', high: '#7FB2C4' };
const FONT = 'Inter, "Segoe UI", system-ui, sans-serif';
// A link's colour says which layers it joins: to or from Underground it takes the Underground colour, to or from
// High the High colour, and straight from Underground to High it is red. Half see-through until pointed at.
// Links on one layer keep the app's violet. Solid = dream tunnel, dotted = the same place seen twice.
const PAIR = {
  'surface|underground': { color: EDGE.underground, label: 'Surface and Underground' },
  'high|surface': { color: EDGE.high, label: 'Surface and High' },
  'high|underground': { color: '#E0484A', label: 'Underground and High' },
};
const SAME_LAYER = { color: '#6A64B8', label: 'On one layer' };
const pairOf = (a, b) => a === b ? SAME_LAYER : PAIR[[a, b].sort().join('|')];
const DEFAULT_VIEW = { yaw: -0.55, pitch: 0.78, gap: 70 };
const FADE = 0.15;            // everything outside a focused building
const FLOOR_UP = '#7FB2C4', FLOOR_DOWN = '#8F86B5', FLOOR_GROUND = '#C9C2B2';

export function createStack({ st, api, safe, toast, esc, $, canvas, renderer, redraw, isSpaceDown, onExit, openInMap, kindLabel, openDream, edit }) {
  const S = {
    on: false, maps: null, tex: {}, B: null, ts: 4,
    view: { ...DEFAULT_VIEW, s: 2.2, px: 0, py: 0 },
    show: { high: true, surface: true, underground: true, decor: true, water: true, haze: true, night: false, dreams: true },
    spots: [], orbs: [], hoverOrb: null,
    modeLayers: {},
    hover: null, hoverFloor: null, hoverLayer: null, hoverLink: null, sel: null, focus: null, drag: null,
    boxes: [], slabs: [], curves: [], mouse: null, pop: null, moving: false, idleTimer: 0,
    // terrain: block heights per depth (key x*1000+y), the tool, and the shapes worked out once per change
    terrain: { high: new Map(), surface: new Map(), underground: new Map() }, colors: {}, mesh: {}, painting: null, decor: {},
    tool: { on: false, depth: 'surface', height: 2, brush: 3, mode: 'set', smooth: true },
    // level of detail: q scales every budget and follows how long frames take on this computer
    q: 1, shapeOK: new Set(), tileOK: null, sorted: {}, stats: {},
  };
  // How much detail one frame may draw, before the speed factor. What counts is what is on screen now, not how
  // much the map holds: zoomed in, few things are on screen and everything is drawn; zoomed out over a dense map,
  // trees thin out evenly, the smaller buildings go back to flat tiles and the terrain keeps its plain colours.
  const BUDGET = { decor: 1600, faces: 4500, drapes: 900, tiles: 450 };
  // PRESSURE makes every rule stricter at once: budgets divided by it, size thresholds multiplied by it
  const PRESSURE = 1.3;
  const SHAPE_MIN_S = 1.8 * PRESSURE; // further out, a 3D building would be a few pixels: a tile says more
  const DRAPE_MIN_S = 2.5 * PRESSURE; // a terrain block this small shows no road or label anyway
  const TERRAIN_PX = 4 * PRESSURE;    // a terrain piece narrower than this on screen is merged with its neighbours
  const ROAD_MIN_S = 1.5 * PRESSURE;  // further out, roads stay painted on the sheet
  const TILE_MIN_S = 1.6 * PRESSURE;  // further out, only places with dreams (and the selected one) keep a tile
  const DECOR_MIN_PX = 3 * PRESSURE, DECOR_FULL_PX = 6 * PRESSURE; // a tree smaller than this on screen is left out
  const budget = k => BUDGET[k] * S.q * (S.moving ? 1 : 1.6) / PRESSURE; // a still frame can take a bit longer
  const rank = i => { const v = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };
  const sprites = new Map(), widths = new Map();
  try { const v = JSON.parse(localStorage.getItem('dream-atlas.stack') || '{}'); if (v.view) Object.assign(S.view, v.view); if (v.show) Object.assign(S.show, v.show); } catch { /* ignore */ }
  const save = () => { try { localStorage.setItem('dream-atlas.stack', JSON.stringify({ view: S.view, show: S.show })); } catch { /* ignore */ } };

  // ---- data and the sheet pictures --------------------------------------------------------------------------
  async function load(keepTextures = false) {
    // the three maps, their terrain and the placed dreams, all asked for at once
    const [maps, ter, dreams] = await Promise.all([
      Promise.all(DEPTHS.map(d => safe(() => api('getMap', d)))),
      Promise.all(DEPTHS.map(d => safe(() => api('getTerrain', d)))),
      safe(() => api('stackDreams')),
    ]);
    if (maps.some(m => !m)) return false;
    S.maps = Object.fromEntries(DEPTHS.map((d, i) => [d, maps[i]]));
    S.regionIdx = null;
    DEPTHS.forEach((d, i) => { S.terrain[d] = new Map((ter[i] ?? []).map(([x, y, h]) => [x * 1000 + y, h])); S.mesh[d] = null; S.decor[d] = null; });
    S.angles = new Map();
    S.water = Object.fromEntries(DEPTHS.map(d => [d, buildWater(S.maps[d])]));
    S.spots = dreamSpots(dreams ?? []);
    if (!keepTextures || !S.B) { await loadModeLayers(); buildTextures(); }
    if (S.focus && !placeById(S.focus)?.floors?.length) S.focus = null;
    return true;
  }
  // Map modes in this view too: each layer's picture is coloured by the same mode and time range as the 2D map
  // (mood, themes, lucidity...), from that layer's own dreams.
  async function loadModeLayers() {
    S.modeLayers = {};
    if (!st.mode || st.mode === 'terrain') return;
    const range = st.mode === 'change' ? { from: null, to: null } : rangeDates(st.range);
    const split = rangeDates(st.range === 'all' ? '3m' : st.range).from;
    const extra = { lifeAreas: st.lifeAreas, split };
    const all = await Promise.all(DEPTHS.map(d => safe(() => api('modeData', { depth: d, ...range }))));
    DEPTHS.forEach((d, i) => {
      if (!all[i]) return;
      const agg = aggregate(all[i], split);
      S.modeLayers[d] = { agg, extra, layer: st.mode === 'quadrants' ? null : buildLayer(st.mode, agg, extra) };
    });
  }
  function bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const m of Object.values(S.maps)) {
      for (const p of m.places) add(p.x, p.y);
      for (const r of m.regions) for (const [x, y] of r.cells) { add(x, y); add(x + 1, y + 1); }
      for (const o of m.objects) { for (const [x, y] of o.geometry?.points ?? []) add(x, y); if (o.geometry?.point) add(...o.geometry.point); }
    }
    if (!isFinite(x0)) return { x0: 150, y0: 150, x1: 250, y1: 250 };
    const pad = 12;
    // square sheets, so turning them looks even
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, half = Math.max(x1 - x0, y1 - y0) / 2 + pad;
    return { x0: Math.max(0, cx - half), y0: Math.max(0, cy - half), x1: Math.min(400, cx + half), y1: Math.min(400, cy + half) };
  }
  // Pictures live in graphics memory: give back the old ones before making new ones, and keep them at most
  // 2048 px a side (too much graphics memory makes Chromium drop every canvas at once: black screen).
  function freeTextures() {
    for (const levels of Object.values(S.tex)) for (const c of levels ?? []) { c.width = 0; c.height = 0; }
    S.tex = {};
  }
  function buildTextures() {
    freeTextures();
    S.B = bounds();
    const w = S.B.x1 - S.B.x0, h = S.B.y1 - S.B.y0;
    S.ts = Math.max(2, Math.min(10, 2048 / Math.max(w, h)));
    // only the layers on show: a hidden layer's picture is made when it is shown again (about 21 MB each)
    for (const d of DEPTHS) if (S.show[d]) buildTex(d);
  }
  function texLevels(d) { return S.tex[d] ?? buildTex(d); }
  function freeTex(d) { for (const c of S.tex[d] ?? []) { c.width = 0; c.height = 0; } delete S.tex[d]; }
  function buildTex(d) {
    const w = S.B.x1 - S.B.x0, h = S.B.y1 - S.B.y0;
    {
      const m = S.maps[d];
      const c = document.createElement('canvas');
      c.width = Math.round(w * S.ts); c.height = Math.round(h * S.ts);
      const r = new Renderer(c);
      r.w = c.width; r.h = c.height; r.dpr = 1;
      r.draw({ ...st, depth: d, map: { ...m, places: [], links: [], objects: m.objects.filter(o => !(o.kind === 'path' && FLAT.includes(o.style))) }, regionCache: new Map(m.regions.map(x => [x.id, buildRegionCache(x)])),
        cam: { x: (S.B.x0 + S.B.x1) / 2, y: (S.B.y0 + S.B.y1) / 2, s: S.ts }, hover: null, selection: null, drag: null, draft: [],
        linking: null, picking: null, assigning: null, mode: S.modeLayers[d] ? st.mode : 'terrain', modeAgg: S.modeLayers[d]?.agg ?? null, modeLayer: S.modeLayers[d]?.layer ?? null, modeExtra: S.modeLayers[d]?.extra, ghost: null, showGhost: false, showNames: false, showGrid: true, gridMinor: false, relief: null });
      // smaller copies (each half the size) so a zoomed-out view never squeezes a huge picture every frame
      const levels = [c];
      while (levels.at(-1).width > 384) {
        const prev = levels.at(-1), h2 = document.createElement('canvas');
        h2.width = Math.ceil(prev.width / 2); h2.height = Math.ceil(prev.height / 2);
        const g = h2.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(prev, 0, 0, h2.width, h2.height);
        levels.push(h2);
      }
      S.tex[d] = levels;
      // one pixel per cell: the colour each terrain block takes from the map underneath
      const cw = Math.max(1, Math.round(w)), ch = Math.max(1, Math.round(h));
      const cc = document.createElement('canvas'); cc.width = cw; cc.height = ch;
      const g = cc.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, cw, ch);
      S.colors[d] = { x0: S.B.x0, y0: S.B.y0, w: cw, h: ch, sx: cw / w, sy: ch / h, data: g.getImageData(0, 0, cw, ch).data };
      cc.width = 0; cc.height = 0;
      S.mesh[d] = null;
    }
    return S.tex[d];
  }

  // ---- projection -------------------------------------------------------------------------------------------
  const cam = () => {
    const v = S.view, B = S.B;
    return { cos: Math.cos(v.yaw), sin: Math.sin(v.yaw), k: Math.sin(v.pitch), h: Math.cos(v.pitch), s: v.s,
      cx: (B.x0 + B.x1) / 2, cy: (B.y0 + B.y1) / 2, ox: renderer.w / 2 + v.px, oy: renderer.h / 2 + v.py };
  };
  const zOf = d => LEVEL[d] * S.view.gap;
  // height of one floor: small normally, spread out when the building is focused
  const floorH = id => S.view.gap / (S.focus === id ? 11.5 : 26);
  const hAt = (d, x, y) => S.terrain[d]?.get(Math.floor(x) * 1000 + Math.floor(y)) ?? 0;
  const floorZ = (p, level) => zOf(p.depth) + hAt(p.depth, p.x, p.y) + (level ?? 0) * floorH(p.id);
  function proj(x, y, z, c = cam()) {
    const dx = x - c.cx, dy = y - c.cy;
    const rx = dx * c.cos - dy * c.sin, ry = dx * c.sin + dy * c.cos;
    return [c.ox + c.s * rx, c.oy + c.s * (ry * c.k - z * c.h)];
  }
  function unproj(sx, sy, z, c = cam()) {
    const rx = (sx - c.ox) / c.s, ry = ((sy - c.oy) / c.s + z * c.h) / c.k;
    return [c.cx + rx * c.cos + ry * c.sin, c.cy - rx * c.sin + ry * c.cos];
  }
  const inSheet = (x, y) => x >= S.B.x0 && x <= S.B.x1 && y >= S.B.y0 && y <= S.B.y1;
  const visibleDepths = () => DEPTHS.filter(d => S.show[d]);
  const placeById = id => { for (const d of DEPTHS) { const p = S.maps?.[d].places.find(x => x.id === id); if (p) return { ...p, depth: d }; } return null; };
  function allLinks() {
    const seen = new Map();
    for (const d of DEPTHS) for (const l of S.maps[d].links) seen.set(l.id, l);
    return [...seen.values()];
  }
  const focusDepth = () => S.focus ? placeById(S.focus)?.depth : S.drag?.type === 'link' ? (S.hover?.depth ?? S.hoverLayer) : S.sel?.type === 'place' ? placeById(S.sel.id)?.depth ?? S.hoverLayer : S.hoverLayer;
  const isFocus = id => S.focus === id;
  const touchesFocus = l => !S.focus || l.a_id === S.focus || l.b_id === S.focus;

  // ---- drawing ----------------------------------------------------------------------------------------------
  function draw() {
    const { ctx } = renderer, dpr = renderer.dpr, W = renderer.w, H = renderer.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#F1F0EC'); bg.addColorStop(1, '#E4E2DC');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    if (!S.maps || !S.B) { ctx.fillStyle = '#8A8E96'; ctx.font = `13px ${FONT}`; ctx.textAlign = 'center'; ctx.fillText('Loading the three layers...', W / 2, H / 2); return; }
    const t0 = performance.now();
    S.frame = (S.frame ?? 0) + 1;
    const c = cam(), focus = focusDepth();
    S.boxes = []; S.slabs = []; S.curves = [];
    const corners = d => [[S.B.x0, S.B.y0], [S.B.x1, S.B.y0], [S.B.x1, S.B.y1], [S.B.x0, S.B.y1]].map(([x, y]) => proj(x, y, zOf(d), c));
    const vis = visibleDepths();
    // sheets you look through are see-through; the one under the pointer (or of the selection) is solid;
    // with a building focused, every sheet fades
    const alphaOf = d => S.tool.on ? (d === S.tool.depth ? 0.97 : 0.22)
      : S.focus ? (d === focus ? FADE * 1.6 : FADE) : focus ? (d === focus ? 0.97 : 0.34) : d === vis[0] ? 0.95 : 0.5;
    for (const d of vis) {
      const z = zOf(d), cs = corners(d);
      const alpha = alphaOf(d);
      ctx.save();
      const poly = (dy = 0) => { ctx.beginPath(); cs.forEach(([x, y], i) => i ? ctx.lineTo(x, y + dy) : ctx.moveTo(x, y + dy)); ctx.closePath(); };
      if (!S.focus) { ctx.fillStyle = 'rgba(40,36,60,0.06)'; poly(10); ctx.fill(); poly(5); ctx.fill(); } // a cheap soft shadow
      poly(); ctx.globalAlpha = alpha * 0.9; ctx.fillStyle = '#fff'; ctx.fill();
      ctx.restore();
      const [ex, ey] = proj(S.B.x0, S.B.y0, z, c);
      // the copy whose pixels are closest to (but not below) the pixels it covers on screen
      const levels = texLevels(d), perTex = c.s * dpr / S.ts;
      const li = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(1 / Math.max(perTex, 1e-6)))));
      const tex = levels[li], ts = S.ts * tex.width / levels[0].width;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.setTransform(dpr * c.s * c.cos / ts, dpr * c.s * c.k * c.sin / ts, dpr * -c.s * c.sin / ts, dpr * c.s * c.k * c.cos / ts, dpr * ex, dpr * ey);
      ctx.imageSmoothingQuality = S.moving ? 'low' : 'high';
      ctx.drawImage(tex, 0, 0);
      ctx.restore();
      if (d === 'underground') cave(cs, alpha);
      ctx.save();
      ctx.beginPath(); cs.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath();
      ctx.strokeStyle = EDGE[d]; ctx.globalAlpha = S.focus ? 0.35 : focus === d ? 1 : 0.7; ctx.lineWidth = focus === d ? 2 : 1.2; ctx.stroke();
      const left = cs.reduce((a, b) => (b[0] < a[0] ? b : a));
      ctx.font = `600 12px ${FONT}`; ctx.fillStyle = EDGE[d]; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.globalAlpha = S.focus ? 0.4 : 1; ctx.fillText(LABEL[d].toUpperCase(), left[0] - 10, left[1]);
      ctx.restore();
    }
    const T = []; const tick = n => T.push(n, performance.now());
    tick('sheets');
    const groundAlpha = d => S.focus ? FADE : S.tool.on && d !== S.tool.depth ? 0.3 : 1;
    if (S.show.water !== false) for (const d of vis) drawWater(d, c, groundAlpha(d));
    tick('water');
    planShapes(c, vis);
    // Night darkens what is drawn so far (the sheets and the water); everything after takes its night colours.
    if (S.show.night) nightShade();
    const decorOn = S.show.decor !== false && c.s >= 1.1, rects = decorOn ? markerRects(c, vis) : null;
    const decorAlpha = d => S.focus ? FADE : S.tool.on && d !== S.tool.depth ? 0.3 : 1;
    // One scene per layer, bottom layer first. Terrain, roads and bridges, waterfalls, trees and blocks, buildings
    // and markers, dream columns: all sorted by how far they are from the viewer and painted far to near, so
    // whatever is nearer covers what is behind it, from any angle (a road behind a mountain, a house in a hollow,
    // a tower behind a bridge). Nothing needs its own rule for this.
    for (const d of vis) {
      drawDoors(d, c, alphaOf(d));
      const ground = terrainItems(d, c, groundAlpha(d)); // already far to near
      const rest = [];
      if (S.show.water !== false) { roadItems(d, c, groundAlpha(d), rest); fallItems(d, c, groundAlpha(d), rest); }
      if (decorOn) decorItems(d, c, decorAlpha(d), rects, rest);
      drawMarkers(d, c, Math.max(0.55, alphaOf(d)), rest);
      if (S.show.columns !== false) columnItems(d, c, rest);
      rest.sort((a, b) => a.k - b.k);
      runScene(ground, rest);
    }
    tick('scene');
    atmosphere(c);
    if (S.tool.on) drawBrush(c);
    drawEdit(c);
    if (S.show.dreams !== false) drawDreams(c, vis);
    tick('markers'); drawLinks(c);
    drawLabels(c); tick('labels');
    S.stats.t = T.map((v, i) => i % 2 ? (v - (T[i - 2] ?? t0)).toFixed(1) : v).join(' ');
    if (S.drag?.type === 'link') {
      const a = S.drag.from, [ax, ay] = proj(a.x, a.y, floorZ(a, S.drag.fromFloor), c);
      const t = S.hover && S.hover.id !== a.id ? S.hover : null;
      const [bx, by] = t ? proj(t.x, t.y, floorZ(t, S.hoverFloor?.p.id === t.id ? S.hoverFloor.level : null), c) : S.mouse;
      ctx.save(); ctx.strokeStyle = t ? pairOf(a.depth, t.depth).color : '#6A64B8'; ctx.lineWidth = 2.5; ctx.setLineDash([6, 5]); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo((ax + bx) / 2, Math.min(ay, by) - 60, bx, by); ctx.stroke(); ctx.restore();
    }
    // follow this computer's speed: while the view moves, aim for frames under ~16 ms
    const ms = performance.now() - t0;
    S.stats.ms = ms;
    if (S.moving) S.q = Math.max(0.2, Math.min(2, S.q * (ms > 18 / PRESSURE ? 0.85 : ms < 9 / PRESSURE ? 1.06 : 1)));
  }

  // Which markers get their 3D shape this frame. If all of them fit the budget, all do; if not, the biggest
  // buildings (and the ones with dreams, the selected and hovered one) first, the rest stay flat tiles.
  function planShapes(c, vis) {
    const ok = new Set(); S.shapeOK = ok;
    const W = renderer.w, H = renderer.h, want = [], tiles = [];
    for (const d of vis) for (const p of S.maps[d].places) {
      const special = S.sel?.id === p.id || S.hover?.id === p.id || isFocus(p.id);
      const [tx, ty] = proj(p.x, p.y, zOf(d), c);
      if (tx > -80 && tx < W + 80 && ty > -150 && ty < H + 80) tiles.push({ id: p.id, imp: special ? 1e9 : (p.dreams ?? 0) * 10 + (p.kind === 'birth_house' ? 1e6 : 0) + (p.floors?.length ?? 0) + (p.kind_attrs?.group === 'annotation' ? 2 : 0) + rank(p.id) });
      if (c.s < SHAPE_MIN_S && !special) continue;
      if ((p.kind_attrs?.group ?? 'dream') === 'annotation') continue;
      const storeys = p.floors?.length ? Math.max(0, ...p.floors.map(f => f.level)) + 1 : null;
      const shp = shapeFor(p.kind, storeys);
      if (!shp) continue;
      const [x, y] = proj(p.x, p.y, zOf(d), c);
      if (x < -80 || x > W + 80 || y < -150 || y > H + 80) continue;
      want.push({ id: p.id, n: shp.faces.length, imp: special ? 1e9 : shp.height * 10 + (p.dreams ?? 0) * 3 + shp.faces.length * 0.01 });
    }
    let total = want.reduce((a, w) => a + w.n, 0);
    const cap = budget('faces');
    if (total > cap) want.sort((a, b) => b.imp - a.imp);
    let used = 0;
    for (const w of want) { if (used + w.n > cap && w.imp < 1e9) break; ok.add(w.id); used += w.n; }
    S.stats.shapes = `${ok.size}/${want.length}`;
    // marker tiles: when there are more on screen than fit, the less important ones become small dots
    const tcap = Math.round(budget('tiles'));
    if (c.s < TILE_MIN_S) S.tileOK = new Set([...tiles.filter(x => x.imp >= 10).slice(0, tcap).map(x => x.id), ...ok]);
    else if (tiles.length > tcap) { tiles.sort((a, b) => b.imp - a.imp); S.tileOK = new Set([...tiles.slice(0, tcap).map(x => x.id), ...ok]); }
    else S.tileOK = null;
    S.stats.tiles = `${S.tileOK ? S.tileOK.size : tiles.length}/${tiles.length}`;
  }

  // ---- terrain -----------------------------------------------------------------------------------------------
  // Shapes are worked out once, when the heights change (or the tool is put away), and kept: corners, triangles,
  // walls and their shaded colours. Each frame only turns those points to the screen and fills them.
  const LIGHT = (() => { const l = [-0.45, -0.65, 1]; const n = Math.hypot(...l); return l.map(v => v / n); })();
  // What the ground is made of under an area, for cliffs and steep slopes
  const MATERIAL = { rock: [158, 156, 150], chasm: [120, 116, 120], cavern: [130, 124, 128], sand: [214, 192, 146], mud: [150, 128, 100],
    woods: [126, 138, 100], meadow: [148, 158, 112], fields: [168, 158, 112], burned: [108, 98, 90], concrete: [178, 178, 174] };
  const EARTH = [178, 162, 136];
  function materialAt(d, x, y) {
    const m = S.maps?.[d];
    if (!m) return EARTH;
    S.areaPolys = S.areaPolys ?? {};
    let A = S.areaPolys[d];
    if (!A || A.m !== m) {
      A = { m, list: m.objects.filter(o => ['land', 'terrain', 'water', 'fog'].includes(o.kind) && (o.geometry?.points?.length ?? 0) >= 3).map(o => {
        const pts = o.geometry.points; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [px, py] of pts) { if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
        return { pts, style: o.style, box: [x0, y0, x1, y1] };
      }) };
      S.areaPolys[d] = A;
    }
    let mat = EARTH;
    for (const a of A.list) { // the last area drawn on top wins
      if (x < a.box[0] || x > a.box[2] || y < a.box[1] || y > a.box[3]) continue;
      let inside = false;
      for (let i = 0, j = a.pts.length - 1; i < a.pts.length; j = i++) {
        const [xi, yi] = a.pts[i], [xj, yj] = a.pts[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) mat = MATERIAL[a.style] ?? EARTH;
    }
    return mat;
  }
  function cellColor(d, x, y) {
    const C = S.colors[d];
    if (!C) return [200, 196, 186];
    const i = Math.max(0, Math.min(C.w - 1, Math.floor((x + 0.5 - C.x0) * C.sx))), j = Math.max(0, Math.min(C.h - 1, Math.floor((y + 0.5 - C.y0) * C.sy)));
    const k = (j * C.w + i) * 4;
    return [C.data[k], C.data[k + 1], C.data[k + 2]];
  }
  const shade = (rgb, f) => `rgb(${Math.min(255, Math.round(rgb[0] * f))},${Math.min(255, Math.round(rgb[1] * f))},${Math.min(255, Math.round(rgb[2] * f))})`;
  const lit = n => { const len = Math.hypot(...n) || 1; return 0.62 + 0.45 * Math.max(0, (n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / len); };

  // Smooth: every cell corner takes the height of its highest neighbouring block (the lowest, around an abyss),
  // and each cell is cut along one diagonal into two triangles. Blocks: cubes with their exposed walls.
  // k > 1: a coarser mesh for far views, each k x k block of cells as one (its average height). The same
  // landscape with k*k times fewer pieces to draw; the full one is used close up and while shaping.
  function buildMesh(d, smooth, k = 1) {
    let T = S.terrain[d];
    const polys = [];
    if (!T.size) return polys;
    if (k > 1) {
      const sum = new Map();
      for (const [key, h] of T) { const x = Math.floor(Math.floor(key / 1000) / k), y = Math.floor((key % 1000) / k), kk = x * 1000 + y; sum.set(kk, (sum.get(kk) ?? 0) + h); }
      T = new Map();
      for (const [kk, v] of sum) { const h = smooth ? v / (k * k) : Math.round(v / (k * k)); if (h) T.set(kk, h); }
      if (!T.size) return polys;
    }
    const H = (x, y) => T.get(x * 1000 + y) ?? 0;
    const W = ([x, y, z]) => [x * k, y * k, z]; // block corners back to map cells
    const colorAt = (x, y) => cellColor(d, x * k + (k - 1) / 2, y * k + (k - 1) / 2);
    const matAt = (x, y) => materialAt(d, x * k + k / 2, y * k + k / 2);
    const near = new Set();
    for (const key of T.keys()) { const x = Math.floor(key / 1000), y = key % 1000; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) near.add((x + dx) * 1000 + (y + dy)); }
    if (smooth) {
      const corner = (i, j) => {
        const v = [H(i - 1, j - 1), H(i, j - 1), H(i - 1, j), H(i, j)];
        const hi = Math.max(...v), lo = Math.min(...v);
        return hi > 0 ? hi : lo < 0 ? lo : 0;
      };
      for (const key of near) {
        const x = Math.floor(key / 1000), y = key % 1000;
        const a = corner(x, y), b = corner(x + 1, y), cc = corner(x + 1, y + 1), dd = corner(x, y + 1);
        if (!a && !b && !cc && !dd) continue;
        const rgb0 = colorAt(x, y), mat = matAt(x, y);
        const P = { a: W([x, y, a]), b: W([x + 1, y, b]), c: W([x + 1, y + 1, cc]), d: W([x, y + 1, dd]) };
        // cut along the diagonal whose two ends are closer in height: the slope folds where the blocks meet
        const tris = Math.abs(a - cc) <= Math.abs(b - dd) ? [[P.a, P.b, P.c], [P.a, P.c, P.d]] : [[P.a, P.b, P.d], [P.b, P.c, P.d]];
        for (const t of tris) {
          const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
          let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
          if (n[2] < 0) n = n.map(q => -q);
          // steep slopes show the ground's material (rock, sand, earth) more than the map painted on top
          const up = n[2] / (Math.hypot(...n) || 1), mt = Math.max(0, Math.min(1, (0.9 - up) / 0.4));
          const rgb = mt ? rgb0.map((v, i) => v + (mat[i] - v) * mt) : rgb0;
          polys.push({ pts: t, cx: (x + 0.5) * k, cy: (y + 0.5) * k, z: (t[0][2] + t[1][2] + t[2][2]) / 3, fill: shade(rgb, Math.round(lit(n) * 40) / 40), lit: lit(n), draped: k === 1 && n[2] / (Math.hypot(...n) || 1) > 0.8 });
        }
      }
      return polys;
    }
    const SIDES = [[1, 0, [[1, 0], [1, 1]]], [-1, 0, [[0, 1], [0, 0]]], [0, 1, [[1, 1], [0, 1]]], [0, -1, [[0, 0], [1, 0]]]];
    for (const key of near) {
      const x = Math.floor(key / 1000), y = key % 1000, h = H(x, y);
      const rgb = colorAt(x, y), mat = matAt(x, y);
      for (const [dx, dy, edge] of SIDES) {
        const hn = H(x + dx, y + dy);
        if (hn >= h) continue; // a wall stands where this cell is higher than its neighbour
        const [[ex0, ey0], [ex1, ey1]] = edge;
        polys.push({ pts: [W([x + ex0, y + ey0, h]), W([x + ex1, y + ey1, h]), W([x + ex1, y + ey1, hn]), W([x + ex0, y + ey0, hn])], wall: [dx, dy],
          cx: (x + 0.5 + dx * 0.5) * k, cy: (y + 0.5 + dy * 0.5) * k, z: (h + hn) / 2, fill: shade(mat, lit([dx, dy, 0.25]) * 0.92) });
      }
      if (h) polys.push({ pts: [W([x, y, h]), W([x + 1, y, h]), W([x + 1, y + 1, h]), W([x, y + 1, h])], cx: (x + 0.5) * k, cy: (y + 0.5) * k, z: h, top: true, fill: shade(rgb, lit([0, 0, 1])), lit: lit([0, 0, 1]), draped: k === 1 });
    }
    return polys;
  }
  // ---- water and roads ---------------------------------------------------------------------------------------
  // A lake or river is an opening in its sheet: inside its edge we see the same layer picture a little lower (the
  // water), and on the far side the bank going down to it. Everything is clipped to the opening, so the near bank
  // (which faces away) is never drawn.
  const BANK = [228, 216, 190];
  function texFor(d, c) {
    const levels = texLevels(d), perTex = c.s * renderer.dpr / S.ts;
    const li = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(1 / Math.max(perTex, 1e-6)))));
    const tex = levels[li];
    return { tex, ts: S.ts * tex.width / levels[0].width };
  }
  function drawWater(d, c, alpha) {
    const wa = S.water?.[d];
    if (!wa?.bodies.length) return;
    const { ctx } = renderer, dpr = renderer.dpr, z = zOf(d), W = renderer.w, H = renderer.h;
    const { tex, ts } = texFor(d, c);
    const line = pts => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); };
    for (const b of wa.bodies) {
      const open = b.outline.map(([x, y]) => proj(x, y, z, c));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of open) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0 || x0 > W || y1 < 0 || y0 > H + b.depth * c.h * c.s) continue;
      const zf = z - b.depth;
      ctx.save(); ctx.globalAlpha = alpha;
      line(open); ctx.clip();
      // the water: the layer's own picture, lower down
      const [ex, ey] = proj(S.B.x0, S.B.y0, zf, c);
      ctx.save();
      ctx.setTransform(dpr * c.s * c.cos / ts, dpr * c.s * c.k * c.sin / ts, dpr * -c.s * c.sin / ts, dpr * c.s * c.k * c.cos / ts, dpr * ex, dpr * ey);
      ctx.imageSmoothingQuality = S.moving ? 'low' : 'high';
      ctx.drawImage(tex, 0, 0);
      ctx.restore();
      ctx.fillStyle = b.river ? 'rgba(80,130,170,0.10)' : `rgba(70,115,160,${Math.min(0.22, b.depth * 0.1).toFixed(2)})`;
      ctx.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4 + b.depth * c.h * c.s);
      // the banks that look into the water, far ones first
      const walls = b.edges.filter(e => e.n[0] * c.sin + e.n[1] * c.cos > 0)
        .sort((p, q) => ((p.mx - c.cx) * c.sin + (p.my - c.cy) * c.cos) - ((q.mx - c.cx) * c.sin + (q.my - c.cy) * c.cos));
      ctx.lineWidth = 0.6; ctx.lineJoin = 'round';
      for (const e of walls) {
        const q = [proj(e.a[0], e.a[1], z, c), proj(e.b[0], e.b[1], z, c), proj(e.b[0], e.b[1], zf, c), proj(e.a[0], e.a[1], zf, c)];
        line(q); ctx.fillStyle = shade(BANK, 0.78 + 0.22 * lit([e.n[0], e.n[1], 0.35])); ctx.fill(); ctx.strokeStyle = ctx.fillStyle; ctx.stroke();
      }
      // a light line where the water meets the bank
      line(b.outline.map(([x, y]) => proj(x, y, zf, c)));
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.restore();
    }
  }
  // ---- waterfalls ----------------------------------------------------------------------------------------------
  // Where a river or stream runs down a steep bit of terrain, its water falls: a light sheet down the slope with
  // a few white streaks, and foam where it lands.
  function fallItems(d, c, alpha, out) {
    const bodies = S.water?.[d]?.bodies.filter(b => b.river);
    if (!bodies?.length || !S.terrain[d]?.size || c.s < 2) return;
    const { ctx } = renderer, z = zOf(d), key = S.mesh[d] ?? 'flat', live = S.tool.on, night = !!S.show.night;
    for (const b of bodies) {
      if (live || b.gKey !== key) { b.g = b.line.map(([x, y]) => groundAt(d, x, y)); b.gKey = live ? null : key; }
      for (let i = 1; i < b.line.length; i++) {
        const [x0, y0] = b.line[i - 1], [x1, y1] = b.line[i], g0 = b.g[i - 1], g1 = b.g[i];
        const run = Math.hypot(x1 - x0, y1 - y0) || 0.01, drop = Math.abs(g0 - g1);
        if (g1 >= g0 || drop < 0.35 || drop / run < 0.8) continue; // uphill or gentle: no fall (a river flows the way it was drawn)
        out.push({ k: ((x0 + x1) / 2 - c.cx) * c.sin + ((y0 + y1) / 2 - c.cy) * c.cos + 0.4, draw: () => {
        ctx.globalAlpha = alpha * (night ? 0.75 : 1); ctx.lineCap = 'round';
        const nx = -(y1 - y0) / run * b.w / 2, ny = (x1 - x0) / run * b.w / 2;
        const q = [proj(x0 - nx, y0 - ny, z + g0 + 0.05, c), proj(x0 + nx, y0 + ny, z + g0 + 0.05, c), proj(x1 + nx, y1 + ny, z + g1 + 0.05, c), proj(x1 - nx, y1 - ny, z + g1 + 0.05, c)];
        const hi = g0 > g1 ? [q[0], q[1]] : [q[3], q[2]], lo = g0 > g1 ? [q[3], q[2]] : [q[0], q[1]];
        const gr = ctx.createLinearGradient((hi[0][0] + hi[1][0]) / 2, (hi[0][1] + hi[1][1]) / 2, (lo[0][0] + lo[1][0]) / 2, (lo[0][1] + lo[1][1]) / 2);
        gr.addColorStop(0, 'rgba(190,220,242,0.95)'); gr.addColorStop(1, 'rgba(232,244,252,0.95)');
        ctx.beginPath(); q.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fillStyle = gr; ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = Math.max(1, c.s * 0.08);
        for (const f of [0.25, 0.5, 0.75]) {
          ctx.beginPath(); ctx.moveTo(hi[0][0] + (hi[1][0] - hi[0][0]) * f, hi[0][1] + (hi[1][1] - hi[0][1]) * f);
          ctx.lineTo(lo[0][0] + (lo[1][0] - lo[0][0]) * f, lo[0][1] + (lo[1][1] - lo[0][1]) * f); ctx.stroke();
        }
        const fx = (lo[0][0] + lo[1][0]) / 2, fy = (lo[0][1] + lo[1][1]) / 2, fr = Math.max(3, b.w * c.s * 0.6);
        ctx.beginPath(); ctx.ellipse(fx, fy, fr, fr * Math.max(0.35, c.k), 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fill();
        } });
      }
    }
  }

  // ---- dream columns over regions ------------------------------------------------------------------------------
  // A column on each region with dreams: as high as it has dreams (its places and cells count too), in the mix of
  // their moods, with the number on top.
  function regionColumns() {
    if (S.colKey === S.spots) return S.cols;
    const cols = new Map();
    for (const sp of S.spots) {
      const m = S.maps[sp.d];
      let rid = sp.key.includes('|r') ? +sp.key.split('|r')[1] : sp.place?.region_id ?? null;
      if (!rid) { const cx = Math.floor(sp.x), cy = Math.floor(sp.y); rid = m.regions.find(r => r.cells.some(([x, y]) => x === cx && y === cy))?.id ?? null; }
      if (!rid) continue;
      const reg = m.regions.find(r => r.id === rid);
      if (!reg?.cells.length) continue;
      let col = cols.get(rid);
      if (!col) {
        const mx = reg.cells.reduce((a, c) => a + c[0], 0) / reg.cells.length, my = reg.cells.reduce((a, c) => a + c[1], 0) / reg.cells.length;
        const best = reg.cells.reduce((b, c) => (Math.hypot(c[0] + 0.5 - mx, c[1] + 0.5 - my) < Math.hypot(b[0] + 0.5 - mx, b[1] + 0.5 - my) ? c : b));
        col = { d: sp.d, x: best[0] + 0.5, y: best[1] + 0.5, n: 0, rgb: [0, 0, 0], ids: new Set() };
        cols.set(rid, col);
      }
      for (const q of sp.dreams) {
        if (col.ids.has(q.number)) continue;
        col.ids.add(q.number); col.n++;
        const m3 = MOOD3[q.mood ?? 'neutral'] ?? MOOD3.neutral; col.rgb = col.rgb.map((v, i) => v + m3[i]);
      }
    }
    for (const col of cols.values()) col.rgb = col.rgb.map(v => v / col.n);
    S.colKey = S.spots; S.cols = cols;
    return cols;
  }
  const colHeight = n => Math.min(14, 0.5 + n * 0.7);
  function columnItems(d, c, out) {
    const { ctx } = renderer;
    for (const col of regionColumns().values()) {
      if (col.d !== d) continue;
      out.push({ k: (col.x - c.cx) * c.sin + (col.y - c.cy) * c.cos + 0.6, draw: () => { ctx.lineJoin = 'round';
      const z0 = zOf(col.d) + groundAt(col.d, col.x, col.y), z1 = z0 + colHeight(col.n), hw = 0.6;
      const cs = [[col.x - hw, col.y - hw], [col.x + hw, col.y - hw], [col.x + hw, col.y + hw], [col.x - hw, col.y + hw]];
      const bot = cs.map(([x, y]) => proj(x, y, z0, c)), top = cs.map(([x, y]) => proj(x, y, z1, c));
      if (top.every(p => p[0] < -20 || p[0] > renderer.w + 20)) return;
      const rgb = S.show.night ? col.rgb.map(v => Math.min(255, v * 1.1)) : col.rgb;
      ctx.globalAlpha = S.focus ? 0.25 : 0.82;
      for (const [a, b, n] of [[0, 1, [0, -1]], [1, 2, [1, 0]], [2, 3, [0, 1]], [3, 0, [-1, 0]]]) {
        if (n[0] * c.sin + n[1] * c.cos <= 0) continue;
        ctx.beginPath(); ctx.moveTo(...bot[a]); ctx.lineTo(...bot[b]); ctx.lineTo(...top[b]); ctx.lineTo(...top[a]); ctx.closePath();
        ctx.fillStyle = shade(rgb, lit([n[0], n[1], 0.2]) * 0.95); ctx.fill();
      }
      ctx.beginPath(); top.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p))); ctx.closePath();
      ctx.fillStyle = shade(rgb, 1.08); ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1; ctx.stroke();
      const tx = top.reduce((a, p) => a + p[0], 0) / 4, ty = Math.min(...top.map(p => p[1]));
      ctx.globalAlpha = S.focus ? 0.3 : 1; ctx.font = `700 12px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3; ctx.strokeStyle = S.show.night ? 'rgba(24,26,48,0.85)' : 'rgba(255,255,255,0.92)'; ctx.strokeText(String(col.n), tx, ty - 3);
      ctx.fillStyle = S.show.night ? '#F1EEE4' : '#3C3F45'; ctx.fillText(String(col.n), tx, ty - 3);
      } });
    }
  }

  // Roads, walls and bridges: a ribbon a little above the ground (its side a darker shade, its shadow on the
  // ground, or on the water under a bridge), cut into short pieces so each piece takes its own place in the scene.
  // The pieces share their corners exactly (mitred), so the ribbon looks whole.
  const darker = hex => shade(rgbOf(hex), 0.8);
  function roadItems(d, c, alpha, out) {
    const wa = S.water?.[d];
    if (!wa?.roads.length) return;
    const raisedOn = c.s >= ROAD_MIN_S; // further out, raised roads stay painted on the layer picture
    const z = zOf(d), W = renderer.w, H = renderer.h;
    const live = S.tool.on, key = S.mesh[d] ?? 'flat', night = !!S.show.night;
    const col = x => (night ? nightOf(x) : x);
    for (const r of wa.roads) {
      if (live || r.gKey !== key) { r.g = r.line.map(([x, y]) => groundAt(d, x, y)); r.gKey = live ? null : key; }
      if (!r.flat && !raisedOn) continue;
      const n = r.line.length;
      const top = r.line.map(([x, y], i) => proj(x, y, z + r.g[i] + r.lift[i], c));
      if (top.every(p => p[0] < -40) || top.every(p => p[0] > W + 40) || top.every(p => p[1] < -40) || top.every(p => p[1] > H + 40)) continue;
      // the mitre at each point: the side direction, made longer at bends so both pieces meet on the same corner
      if (!r.miter) {
        r.miter = r.line.map((_, i) => {
          const a = r.line[Math.max(0, i - 1)], b = r.line[i], cc = r.line[Math.min(n - 1, i + 1)];
          let t1 = [b[0] - a[0], b[1] - a[1]], t2 = [cc[0] - b[0], cc[1] - b[1]];
          const l1 = Math.hypot(...t1) || 1, l2 = Math.hypot(...t2) || 1; t1 = [t1[0] / l1, t1[1] / l1]; t2 = [t2[0] / l2, t2[1] / l2];
          if (i === 0) t1 = t2; if (i === n - 1) t2 = t1;
          let tx = t1[0] + t2[0], ty = t1[1] + t2[1]; const lt = Math.hypot(tx, ty) || 1; tx /= lt; ty /= lt;
          const cos = Math.max(0.5, tx * t2[0] + ty * t2[1]);
          return [-ty / cos, tx / cos];
        });
        r.len = [0]; for (let i = 1; i < n; i++) r.len.push(r.len[i - 1] + Math.hypot(r.line[i][0] - r.line[i - 1][0], r.line[i][1] - r.line[i - 1][1]));
      }
      const L = r.style.layers, thick = r.wall ? Math.min(...r.lift) : Math.min(0.3, Math.min(...r.lift));
      // Pieces: a run of segments whose distance from the viewer stays within about a cell and a half is one
      // piece. A road across the view is a single piece; one running towards the viewer is cut into many.
      const mids = [];
      for (let i = 1; i < n; i++) mids.push(((r.line[i - 1][0] + r.line[i][0]) / 2 - c.cx) * c.sin + ((r.line[i - 1][1] + r.line[i][1]) / 2 - c.cy) * c.cos);
      let s0 = 0;
      while (s0 < mids.length) {
        let s1 = s0, lo = mids[s0], hi = mids[s0];
        while (s1 + 1 < mids.length && s1 - s0 < 40) {
          const m = mids[s1 + 1];
          if (Math.max(hi, m) - Math.min(lo, m) > 1.5) break;
          s1++; lo = Math.min(lo, m); hi = Math.max(hi, m);
        }
        const a = s0, b = s1 + 1; // points a..b
        s0 = s1 + 1;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let i = a; i <= b; i++) { const [sx, sy] = top[i]; if (sx < x0) x0 = sx; if (sx > x1) x1 = sx; if (sy < y0) y0 = sy; if (sy > y1) y1 = sy; }
        if (x1 < -60 || x0 > W + 60 || y1 < -60 || y0 > H + 60) continue;
        if (r.flat) { // a thin line lying on the ground, layer by layer (dashes running on from piece to piece)
          out.push({ k: (lo + hi) / 2 + 0.45, draw: () => {
            const { ctx } = renderer;
            ctx.globalAlpha = alpha; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
            for (const l of L) {
              ctx.beginPath();
              for (let i = a; i <= b; i++) { const q = proj(r.line[i][0], r.line[i][1], z + r.g[i] + r.lift[i], c); i === a ? ctx.moveTo(q[0], q[1]) : ctx.lineTo(q[0], q[1]); }
              ctx.setLineDash(l.dash ? l.dash.map(v => Math.max(2, v * c.s)) : []); ctx.lineDashOffset = -r.len[a] * c.s;
              ctx.strokeStyle = col(l.c); ctx.lineWidth = Math.max(l.dash ? 1.2 : 1.5, l.w * c.s); ctx.stroke();
            }
            ctx.setLineDash([]);
          } });
          continue;
        }
        out.push({ k: (lo + hi) / 2 + 0.45, draw: () => {
          const { ctx } = renderer;
          ctx.globalAlpha = alpha; ctx.lineJoin = 'round';
          const at = (i, off, dz) => proj(r.line[i][0] + r.miter[i][0] * off, r.line[i][1] + r.miter[i][1] * off, z + r.g[i] + r.lift[i] + dz, c);
          const band = (offA, offB, dzA, dzB, fill) => { // from offA to offB across the road, along points a..b
            ctx.beginPath();
            for (let i = a; i <= b; i++) { const q = at(i, offA, dzA(i)); i === a ? ctx.moveTo(q[0], q[1]) : ctx.lineTo(q[0], q[1]); }
            for (let i = b; i >= a; i--) { const q = at(i, offB, dzB(i)); ctx.lineTo(q[0], q[1]); }
            ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = fill; ctx.lineWidth = 0.5; ctx.stroke();
          };
          const w0 = L[0].w / 2, flat = () => 0;
          // shadow on what lies under it
          const under = i => -r.lift[i] - r.under[i];
          band(-w0, w0, under, under, night ? 'rgba(10,10,30,0.25)' : 'rgba(40,36,60,0.14)');
          // the side facing the viewer: a wall all the way down, a bridge deck a slab, a road a low kerb
          const nx = -(r.line[b][1] - r.line[a][1]), ny = r.line[b][0] - r.line[a][0];
          const side = nx * c.sin + ny * c.cos > 0 ? -1 : 1;
          band(side * w0, side * w0, flat, () => -thick, col(darker(L[0].c)));
          // the deck, layer by layer; dashed layers as a dashed line along the middle, the dashes running on
          for (const l of L) {
            if (l.dash) {
              ctx.beginPath();
              for (let i = a; i <= b; i++) { const q = at(i, 0, 0.01); i === a ? ctx.moveTo(q[0], q[1]) : ctx.lineTo(q[0], q[1]); }
              ctx.setLineDash(l.dash.map(v => Math.max(2, v * c.s))); ctx.lineDashOffset = -r.len[a] * c.s;
              ctx.strokeStyle = col(l.c); ctx.lineWidth = Math.max(1, l.w * c.s); ctx.lineCap = 'butt'; ctx.stroke(); ctx.setLineDash([]);
            } else band(-l.w / 2, l.w / 2, flat, flat, col(l.c));
          }
        } });
      }
    }
  }

  // ---- dreams on the map ---------------------------------------------------------------------------------------
  // Each placed dream is a small glowing point in its mood's colour (a gold ring when it was lucid), floating just
  // above where it happened: on its place (and floor), in the middle of its region, or on its cell. Dreams of one
  // spot gather in a little ring; click one to list them in the panel.
  const NIGHT_RGB = [92 / 255, 100 / 255, 150 / 255]; // the night colour everything else is multiplied by
  const MOOD3 = { positive: [132, 199, 152], neutral: [184, 186, 196], negative: [232, 150, 166] };
  function dreamSpots(rows) {
    const spots = new Map();
    for (const r of rows) {
      const m = S.maps[r.depth];
      if (!m) continue;
      let x, y, key, label, place = null;
      if (r.place_id) {
        place = m.places.find(p => p.id === r.place_id);
        if (!place) continue;
        x = place.x; y = place.y; key = `p${r.place_id}|${r.floor ?? ''}`; label = place.display_name ?? place.name;
      } else if (r.region_id) {
        const reg = m.regions.find(g => g.id === r.region_id);
        if (!reg?.cells.length) continue;
        // the region's own cell nearest its middle (a bent region's middle can lie outside it)
        const mx = reg.cells.reduce((a, c) => a + c[0], 0) / reg.cells.length, my = reg.cells.reduce((a, c) => a + c[1], 0) / reg.cells.length;
        const best = reg.cells.reduce((b, c) => (Math.hypot(c[0] + 0.5 - mx, c[1] + 0.5 - my) < Math.hypot(b[0] + 0.5 - mx, b[1] + 0.5 - my) ? c : b));
        x = best[0] + 0.5; y = best[1] + 0.5; key = `r${r.region_id}`; label = reg.name;
      } else { x = r.cell_x + 0.5; y = r.cell_y + 0.5; key = `c${r.cell_x},${r.cell_y}`; label = `Cell ${r.cell_x}, ${r.cell_y}`; }
      key = r.depth + '|' + key;
      const sp = spots.get(key) ?? spots.set(key, { key, d: r.depth, x, y, place, floor: r.floor, label, dreams: [] }).get(key);
      if (!sp.dreams.some(q => q.number === r.number)) sp.dreams.push(r);
    }
    return [...spots.values()];
  }
  const orbSprites = new Map();
  function orbSprite(mood, lucid, night) {
    const key = `${mood}|${lucid}|${night}`;
    let c = orbSprites.get(key);
    if (c) return c;
    const R = 32, [r, g, b] = MOOD3[mood] ?? MOOD3.neutral;
    c = document.createElement('canvas'); c.width = c.height = R * 2;
    const x = c.getContext('2d');
    const glow = x.createRadialGradient(R, R, 0, R, R, R);
    glow.addColorStop(0, `rgba(${r},${g},${b},${night ? 0.75 : 0.55})`); glow.addColorStop(0.45, `rgba(${r},${g},${b},${night ? 0.32 : 0.2})`); glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = glow; x.fillRect(0, 0, R * 2, R * 2);
    const core = x.createRadialGradient(R - 3, R - 3, 1, R, R, 11);
    core.addColorStop(0, '#fff'); core.addColorStop(0.35, `rgb(${Math.min(255, r + 40)},${Math.min(255, g + 40)},${Math.min(255, b + 40)})`); core.addColorStop(1, `rgb(${r * 0.8 | 0},${g * 0.8 | 0},${b * 0.8 | 0})`);
    x.beginPath(); x.arc(R, R, 10, 0, Math.PI * 2); x.fillStyle = core; x.fill();
    x.lineWidth = lucid ? 3 : 1.5; x.strokeStyle = lucid ? '#E9B949' : 'rgba(255,255,255,0.9)'; x.stroke();
    orbSprites.set(key, c);
    return c;
  }
  function drawDreams(c, vis) {
    const { ctx } = renderer, W = renderer.w, H = renderer.h;
    S.orbs = [];
    const r = Math.max(5, Math.min(11, c.s * 0.9)), up = 0.9;
    ctx.save();
    for (const sp of S.spots) {
      if (!vis.includes(sp.d)) continue;
      const faded = S.focus && sp.place?.id !== S.focus;
      let z = sp.place && sp.floor != null && sp.place.floors?.length ? floorZ({ ...sp.place, depth: sp.d }, sp.floor) : zOf(sp.d) + groundAt(sp.d, sp.x, sp.y);
      if (S.show.columns !== false && sp.key.includes('|r')) { const col = regionColumns().get(+sp.key.split('|r')[1]); if (col) z += colHeight(col.n); }
      const [cx, cy] = proj(sp.x, sp.y, z + up, c);
      if (cx < -30 || cx > W + 30 || cy < -30 || cy > H + 30) continue;
      const n = sp.dreams.length, shown = Math.min(n, 6);
      // a small ring around the spot on screen, so they never sit exactly on each other
      const ring = shown > 1 ? r * (shown > 3 ? 1.6 : 1.25) : 0;
      for (let i = 0; i < shown; i++) {
        const q = sp.dreams[i], a = -Math.PI / 2 + i * 2 * Math.PI / shown;
        const ox = cx + Math.cos(a) * ring, oy = cy + Math.sin(a) * ring * 0.8;
        const hov = S.hoverOrb?.spot === sp && S.hoverOrb.i === i;
        const sel = S.sel?.type === 'dreams' && S.sel.key === sp.key;
        const spr = orbSprite(q.mood ?? 'neutral', q.lucidity && q.lucidity !== 'none', !!S.show.night);
        const rr = r * (hov ? 1.35 : sel ? 1.15 : 1);
        ctx.globalAlpha = faded ? 0.3 : 1;
        ctx.drawImage(spr, ox - rr * 3.2, oy - rr * 3.2, rr * 6.4, rr * 6.4);
        S.orbs.push({ x: ox, y: oy, r: rr * 1.2, spot: sp, i });
      }
      if (n > shown) {
        ctx.globalAlpha = faded ? 0.3 : 1;
        ctx.font = `600 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 3; ctx.strokeStyle = S.show.night ? 'rgba(24,26,48,0.85)' : 'rgba(255,255,255,0.9)'; ctx.strokeText(`+${n - shown}`, cx, cy);
        ctx.fillStyle = S.show.night ? '#F1EEE4' : '#3C3F45'; ctx.fillText(`+${n - shown}`, cx, cy);
      }
    }
    // the hovered dream's number and title
    const h = S.hoverOrb && S.orbs.find(o => o.spot === S.hoverOrb.spot && o.i === S.hoverOrb.i);
    if (h) {
      const q = h.spot.dreams[h.i], text = `#${String(q.number).padStart(3, '0')} ${q.title}`;
      ctx.globalAlpha = 1; ctx.font = `600 12px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.lineWidth = 4; ctx.strokeStyle = S.show.night ? 'rgba(24,26,48,0.9)' : 'rgba(255,255,255,0.95)'; ctx.strokeText(text, h.x, h.y - h.r - 4);
      ctx.fillStyle = S.show.night ? '#FFE7A8' : '#2B2A5A'; ctx.fillText(text, h.x, h.y - h.r - 4);
    }
    ctx.restore();
  }
  function hitOrb(sx, sy) {
    for (let i = S.orbs.length - 1; i >= 0; i--) { const o = S.orbs[i]; if (Math.hypot(sx - o.x, sy - o.y) <= o.r) return o; }
    return null;
  }

  // ---- the scene ------------------------------------------------------------------------------------------------
  // Two far-to-near lists (the terrain, everything else) merged and painted in order. Neighbouring terrain pieces
  // of one colour are filled as one shape.
  function runScene(ground, rest) {
    const { ctx } = renderer;
    let run = null, runA = 1;
    const flush = () => { if (run) { ctx.globalAlpha = runA; ctx.fillStyle = run; ctx.fill(); ctx.strokeStyle = run; ctx.lineWidth = 0.6; ctx.lineJoin = 'round'; ctx.stroke(); run = null; } };
    let i = 0, j = 0;
    while (i < ground.length || j < rest.length) {
      const it = j >= rest.length || (i < ground.length && ground[i].k <= rest[j].k) ? ground[i++] : rest[j++];
      if (it.fill) {
        if (it.fill !== run || it.a !== runA) { flush(); run = it.fill; runA = it.a; ctx.beginPath(); }
        const s0 = it.scr;
        ctx.moveTo(s0[0][0], s0[0][1]); for (let n = 1; n < s0.length; n++) ctx.lineTo(s0[n][0], s0[n][1]); ctx.closePath();
        continue;
      }
      flush();
      ctx.save(); it.draw(); ctx.restore();
    }
    flush();
    ctx.globalAlpha = 1;
  }
  // night colours: everything multiplied by the night blue
  const NIGHT_FILL = 'rgb(92,100,150)';
  const nightCache = new Map();
  function nightOf(col) {
    let v = nightCache.get(col);
    if (v) return v;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(col);
    const rgb = m ? [+m[1], +m[2], +m[3]] : rgbOf(col);
    const a = m && m[4] !== undefined ? m[4] : null;
    const r = rgb.map((x, i) => Math.round(x * NIGHT_RGB[i]));
    v = a !== null ? `rgba(${r[0]},${r[1]},${r[2]},${a})` : `rgb(${r[0]},${r[1]},${r[2]})`;
    if (nightCache.size > 4000) nightCache.clear();
    nightCache.set(col, v);
    return v;
  }
  function nightShade() {
    const { ctx } = renderer;
    ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = NIGHT_FILL; ctx.fillRect(0, 0, renderer.w, renderer.h); ctx.restore();
  }
  // the trees' picture sheet in night colours (copied when the day one changes)
  function nightSprites(src) {
    if (S.nightDecor?.src === src && S.nightDecor.frame === S.frame) return S.nightDecor.c;
    const c2 = S.nightDecor?.c ?? document.createElement('canvas');
    c2.width = src.width; c2.height = src.height;
    const g = c2.getContext('2d');
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'multiply'; g.fillStyle = NIGHT_FILL; g.fillRect(0, 0, c2.width, c2.height);
    g.globalCompositeOperation = 'destination-in'; g.drawImage(src, 0, 0); // keep the trees' own outlines
    g.globalCompositeOperation = 'source-over';
    S.nightDecor = { src, c: c2, frame: S.frame };
    return c2;
  }

  // ---- light and air -------------------------------------------------------------------------------------------
  // The underground is a cave: darker, and darker still towards its edges, as if lit from the middle.
  function cave(cs, alpha) {
    const { ctx } = renderer;
    ctx.save();
    ctx.beginPath(); cs.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); ctx.clip();
    ctx.globalAlpha = Math.min(1, alpha * 1.1);
    ctx.fillStyle = 'rgba(34,28,58,0.30)'; ctx.fill();
    const mx = cs.reduce((a, p) => a + p[0], 0) / 4, my = cs.reduce((a, p) => a + p[1], 0) / 4;
    const r = Math.max(...cs.map(([x, y]) => Math.hypot(x - mx, y - my)));
    const g = ctx.createRadialGradient(mx, my, r * 0.25, mx, my, r);
    g.addColorStop(0, 'rgba(20,16,38,0)'); g.addColorStop(1, 'rgba(20,16,38,0.5)');
    ctx.fillStyle = g; ctx.fill();
    ctx.restore();
  }
  // Haze: what is further away (higher on screen) fades into the air; more when the view looks across the map,
  // none when it looks straight down. Night: everything drawn so far is darkened; markers and names come after,
  // so they stay readable, like lit signs.
  function atmosphere(c) {
    const { ctx } = renderer, W = renderer.w, H = renderer.h, night = !!S.show.night;
    ctx.save();
    if (S.show.haze !== false) {
      const a = Math.max(0, Math.min(0.5, (1 - c.k) * 0.85));
      if (a > 0.02) {
        const col = night ? '26,30,56' : '246,245,242';
        const g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, `rgba(${col},${a.toFixed(3)})`); g.addColorStop(0.45, `rgba(${col},${(a * 0.3).toFixed(3)})`); g.addColorStop(0.8, `rgba(${col},0)`);
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      }
    }
    ctx.restore();
  }

  // Back-to-front order only changes when the view turns: sort again only then (or when the list changes).
  function sortedFor(key, items, c, depth) {
    const o = S.sorted[key];
    if (o && o.items === items && Math.abs(o.yaw - S.view.yaw) < 0.03) return o.list;
    const list = items.map(q => [depth(q), q]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    S.sorted[key] = { items, yaw: S.view.yaw, list };
    return list;
  }
  function terrainItems(d, c, alpha) {
    if (!S.terrain[d]?.size) return [];
    const smooth = S.tool.smooth && S.painting !== d;
    if (!S.mesh[d] || S.mesh[d].smooth !== smooth) S.mesh[d] = { smooth, lod: {} };
    // far away, a block of cells is only a few pixels: draw the coarser mesh (cells about TERRAIN_PX wide or more)
    const k = S.painting === d ? 1 : Math.min(8, 2 ** Math.max(0, Math.ceil(Math.log2(TERRAIN_PX / c.s))));
    const polys = S.mesh[d].lod[k] ??= buildMesh(d, smooth, k);
    S.stats['ter' + d] = `k${k} ${polys.length}`;
    const { ctx } = renderer, z0 = zOf(d);
    // back to front: further from the viewer first
    const depthOf = q => (q.cx - c.cx) * c.sin + (q.cy - c.cy) * c.cos;
    const list = sortedFor('ter' + d, polys, c, q => depthOf(q) * 4 + q.z * 0.02 + (q.top ? 0.5 : 0));
    // The ground of a layer is its map: areas, regions, paths and labels are laid over the terrain like a cloth.
    // Each hilltop, gentle slope and block top shows its piece of the layer picture, stretched onto it, then a light
    // shade. Steep slopes and walls (where a road could not be read anyway) keep their shaded colour.
    const dpr = renderer.dpr, levels = texLevels(d), perTex = c.s * dpr / S.ts;
    const li = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(1 / Math.max(perTex, 1e-6)))));
    const tex = levels[li], tsl = S.ts * tex.width / levels[0].width;
    const blocks = !S.tool.smooth || S.painting === d;
    // on screen first, then decide: laying the map onto every slope is the costly part, so it is done only when
    // the blocks are big enough to show it and there are not too many of them on screen
    const on = [];
    let draped = 0;
    // the part of the map the screen can show (with the highest and lowest terrain), to skip the rest cheaply
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const [sx, sy] of [[0, 0], [renderer.w, 0], [0, renderer.h], [renderer.w, renderer.h]]) for (const dz of [-11, 11]) {
      const [x, y] = unproj(sx, sy, z0 + dz, c); if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
    bx0 -= 9; by0 -= 9; bx1 += 9; by1 += 9;
    for (const q of list) {
      if (q.cx < bx0 || q.cx > bx1 || q.cy < by0 || q.cy > by1) continue;
      if (q.wall && (q.wall[0] * c.sin + q.wall[1] * c.cos) <= 0) continue; // a wall facing away
      const scr = q.pts.map(([x, y, z]) => proj(x, y, z0 + z, c));
      if (scr.every(p => p[0] < -20) || scr.every(p => p[0] > renderer.w + 20) || scr.every(p => p[1] < -20) || scr.every(p => p[1] > renderer.h + 20)) continue;
      on.push([q, scr]); if (q.draped) draped++;
    }
    const drapeOK = !S.moving && !S.show.night && c.s >= DRAPE_MIN_S && draped <= budget('drapes');
    S.stats['drape' + d] = drapeOK ? draped : 0;
    const night = !!S.show.night;
    // one piece on its own (a draped one carries the map; plain ones are batched by runScene)
    const paint = (q, scr) => {
      ctx.globalAlpha = alpha; ctx.lineJoin = 'round'; ctx.lineWidth = 0.6; ctx.imageSmoothingQuality = S.moving ? 'low' : 'high';
      const drape = q.draped && drapeOK;
      const path = (pts = scr) => { ctx.beginPath(); pts.forEach(([sx, sy], i) => (i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy))); ctx.closePath(); };
      path(); ctx.fillStyle = night ? nightOf(q.fill) : q.fill; ctx.fill();
      if (!drape) { ctx.strokeStyle = ctx.fillStyle; ctx.stroke(); } // plain colour: a thin edge in the same colour hides hairline seams
      // while the view moves, the plain colours are enough; the map is laid on again as soon as it stops
      if (drape) {
        // a hair larger than the triangle, so neighbours overlap and no light seam shows between them
        const mx = scr.reduce((a, p) => a + p[0], 0) / scr.length, my = scr.reduce((a, p) => a + p[1], 0) / scr.length;
        const grow = scr.map(([x, y]) => { const dx = x - mx, dy = y - my, l = Math.hypot(dx, dy) || 1; return [x + dx / l * 0.7, y + dy / l * 0.7]; });
        const uv = q.pts.map(([x, y]) => [(x - S.B.x0) * tsl, (y - S.B.y0) * tsl]);
        const m = affine(uv[0], uv[1], uv[2], scr[0], scr[1], scr[2]);
        if (m) {
          const us = uv.map(p => p[0]), vs = uv.map(p => p[1]);
          const sx0 = Math.max(0, Math.floor(Math.min(...us)) - 1), sy0 = Math.max(0, Math.floor(Math.min(...vs)) - 1);
          const sw = Math.min(tex.width, Math.ceil(Math.max(...us)) + 1) - sx0, sh = Math.min(tex.height, Math.ceil(Math.max(...vs)) + 1) - sy0;
          if (sw > 0 && sh > 0) {
            ctx.save(); path(grow); ctx.clip();
            ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
            ctx.drawImage(tex, sx0, sy0, sw, sh, sx0, sy0, sw, sh);
            ctx.restore();
            // the slope's light: darker away from the light, a touch brighter towards it
            const L = q.lit / 1.07; // flat ground stays as it is
            if (Math.abs(1 - L) > 0.03) { path(grow); ctx.fillStyle = L < 1 ? `rgba(30,26,45,${Math.min(0.55, (1 - L) * 1.4).toFixed(3)})` : `rgba(255,255,255,${Math.min(0.25, (L - 1) * 1.2).toFixed(3)})`;
            ctx.fill(); }
            if (night) { path(grow); ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = NIGHT_FILL; ctx.fill(); ctx.globalCompositeOperation = 'source-over'; }
          }
        }
      }
      if (blocks) { path(); ctx.strokeStyle = 'rgba(40,36,60,0.18)'; ctx.stroke(); }
    };
    // far to near; plain pieces carry their colour so runScene can fill neighbours of one colour together
    const out = [];
    for (const [q, scr] of on) {
      const k = ((q.cx - c.cx) * c.sin + (q.cy - c.cy) * c.cos) + q.z * 0.005 + (q.top ? 0.125 : 0);
      if (!(q.draped && drapeOK) && !blocks) out.push({ k, fill: night ? nightOf(q.fill) : q.fill, scr, a: alpha });
      else out.push({ k, draw: () => paint(q, scr) });
    }
    return out;
  }
  // the affine map taking three texture points to three screen points (exact for a flat triangle)
  function affine(s0, s1, s2, d0, d1, d2) {
    const du1 = s1[0] - s0[0], dv1 = s1[1] - s0[1], du2 = s2[0] - s0[0], dv2 = s2[1] - s0[1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-9) return null;
    const dx1 = d1[0] - d0[0], dx2 = d2[0] - d0[0], dy1 = d1[1] - d0[1], dy2 = d2[1] - d0[1];
    const a = (dx1 * dv2 - dx2 * dv1) / det, cc = (dx2 * du1 - dx1 * du2) / det;
    const b = (dy1 * dv2 - dy2 * dv1) / det, dd = (dy2 * du1 - dy1 * du2) / det;
    return [a, b, cc, dd, d0[0] - a * s0[0] - cc * s0[1], d0[1] - b * s0[0] - dd * s0[1]];
  }
  function brushCells(x, y) {
    const n = S.tool.brush, half = Math.floor(n / 2), out = [];
    for (let dx = -half; dx < n - half; dx++) for (let dy = -half; dy < n - half; dy++) {
      const cx = Math.floor(x) + dx, cy = Math.floor(y) + dy;
      if (cx >= 0 && cx < 400 && cy >= 0 && cy < 400) out.push([cx, cy]);
    }
    return out;
  }
  function drawBrush(c) {
    if (!S.mouse || !S.B) return;
    const d = S.tool.depth, [x, y] = unproj(S.mouse[0], S.mouse[1], zOf(d), c);
    if (!inSheet(x, y)) return;
    const { ctx } = renderer, n = S.tool.brush, half = Math.floor(n / 2);
    const x0 = Math.floor(x) - half, y0 = Math.floor(y) - half;
    const cur = hAt(d, x, y), t = S.tool;
    const target = t.mode === 'set' ? t.height : t.mode === 'flat' ? 0 : t.mode === 'raise' ? Math.min(10, cur + 1) : Math.max(-10, cur - 1);
    const sq = [[x0, y0], [x0 + n, y0], [x0 + n, y0 + n], [x0, y0 + n]];
    const ring = z => sq.map(([a, b]) => proj(a, b, z, c));
    const path = pts => { ctx.beginPath(); pts.forEach(([a, b], i) => i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)); ctx.closePath(); };
    const base = ring(zOf(d)), top = ring(zOf(d) + target);
    ctx.save();
    // the cells that change, marked red on the layer itself
    path(base); ctx.fillStyle = 'rgba(224,72,74,0.28)'; ctx.fill(); ctx.strokeStyle = '#E0484A'; ctx.lineWidth = 1.5; ctx.stroke();
    if (target !== 0) {
      // how far they go: corner posts up (or down) to an outline at the new height
      ctx.setLineDash([3, 3]); ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 1.2;
      ctx.beginPath(); base.forEach((b, i) => { ctx.moveTo(...b); ctx.lineTo(...top[i]); }); ctx.stroke(); ctx.setLineDash([]);
      path(top); ctx.fillStyle = 'rgba(106,100,184,0.16)'; ctx.fill(); ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 1.8; ctx.stroke();
      const right = top.reduce((a, b) => (b[0] > a[0] ? b : a));
      ctx.font = `700 12px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const label = `${target > 0 ? '+' : ''}${target}`;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.strokeText(label, right[0] + 8, right[1]);
      ctx.fillStyle = '#2B2A5A'; ctx.fillText(label, right[0] + 8, right[1]);
    }
    ctx.restore();
  }
  // ---- drawing on the layers with the 2D tools (markers, regions, paths, areas, labels) and moving regions ----------
  const EDIT_TOOLS = ['stamp', 'region', 'path', 'area', 'label'];
  const editTool = () => { const t = edit?.tool(); return S.on && !S.tool.on && EDIT_TOOLS.includes(t) ? t : null; };
  const groundPt = (d, x, y, c) => proj(x, y, zOf(d) + groundAt(d, x, y), c);
  // the outline of a set of cells, on the ground; dx, dy shift it (a region being dragged carries its hills along)
  function outlineCells(ctx, d, cells, dx, dy, c) {
    const set = new Set(cells.map(([x, y]) => x * 1000 + y));
    const seg = (ax, ay, bx, by) => {
      const [x1, y1] = proj(ax + dx, ay + dy, zOf(d) + groundAt(d, ax, ay), c), [x2, y2] = proj(bx + dx, by + dy, zOf(d) + groundAt(d, bx, by), c);
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    };
    ctx.beginPath();
    for (const [x, y] of cells) {
      if (!set.has(x * 1000 + y - 1)) seg(x, y, x + 1, y);
      if (!set.has(x * 1000 + y + 1)) seg(x, y + 1, x + 1, y + 1);
      if (!set.has((x - 1) * 1000 + y)) seg(x, y, x, y + 1);
      if (!set.has((x + 1) * 1000 + y)) seg(x + 1, y, x + 1, y + 1);
    }
  }
  function fillCells(ctx, d, cells, c) {
    ctx.beginPath();
    for (const [x, y] of cells) {
      const q = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([a, b]) => groundPt(d, a, b, c));
      ctx.moveTo(...q[0]); ctx.lineTo(...q[1]); ctx.lineTo(...q[2]); ctx.lineTo(...q[3]); ctx.closePath();
    }
  }
  function drawEdit(c) {
    if (!S.maps || !edit) return;
    const { ctx } = renderer;
    // the region selected for moving, and where it would land while it is dragged
    const sel = edit.selection?.();
    if (sel?.type === 'region' && S.show[sel.depth]) {
      const r = S.maps[sel.depth]?.regions.find(x => x.id === sel.id);
      if (r) {
        const mv = S.drag?.type === 'rmove' && S.drag.moved ? S.drag : null;
        ctx.save(); ctx.lineJoin = 'round';
        if (mv) { outlineCells(ctx, sel.depth, r.cells, 0, 0, c); ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(106,100,184,0.6)'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]); }
        outlineCells(ctx, sel.depth, r.cells, mv?.dx ?? 0, mv?.dy ?? 0, c);
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4; ctx.stroke();
        ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();
      }
    }
    const t = editTool();
    if (!t) return;
    const ov = edit.overlay();
    const m = S.mouse;
    const lock = S.drag?.type === 'rpaint' ? S.drag.depth : ov.draft?.length ? ov.depth : null;
    let hit = null;
    if (m) {
      if (lock) { const [x, y] = pickGround(m[0], m[1], lock, c); if (x >= 0 && y >= 0 && x < 400 && y < 400) hit = { depth: lock, x, y }; }
      else hit = groundHit(m[0], m[1]);
    }
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (t === 'region') {
      const col = ov.erase ? '#E0484A' : '#6A64B8';
      if (ov.painted?.length && lock) { fillCells(ctx, lock, ov.painted, c); ctx.fillStyle = ov.erase ? 'rgba(224,72,74,0.25)' : 'rgba(106,100,184,0.28)'; ctx.fill(); }
      if (hit) {
        const n = ov.brush, half = Math.floor(n / 2), x0 = Math.floor(hit.x) - half, y0 = Math.floor(hit.y) - half, cells = [];
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) cells.push([x0 + i, y0 + j]);
        outlineCells(ctx, hit.depth, cells, 0, 0, c); ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.stroke();
      }
    } else if (t === 'path' || t === 'area') {
      const d = ov.depth, pts = (ov.draft ?? []).map(([x, y]) => groundPt(d, x, y, c));
      if (pts.length) {
        ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p));
        if (hit && hit.depth === d) ctx.lineTo(...groundPt(d, hit.x, hit.y, c));
        if (t === 'area' && pts.length >= 2) ctx.lineTo(...pts[0]);
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4; ctx.stroke();
        ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
        for (const [i, p] of pts.entries()) { ctx.beginPath(); ctx.arc(p[0], p[1], i === 0 && t === 'area' ? 5 : 3.5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 1.6; ctx.stroke(); }
      }
      if (hit && (!pts.length || hit.depth === d)) { const [x, y] = groundPt(hit.depth, hit.x, hit.y, c); ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = '#6A64B8'; ctx.fill(); }
    } else if (hit) { // a marker or a label lands here
      const [x, y] = groundPt(hit.depth, hit.x, hit.y, c);
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fillStyle = '#6A64B8'; ctx.fill();
    }
    if (hit) { // which layer and cell it goes to
      ctx.font = `600 11px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      const label = `${LABEL[hit.depth]} · ${Math.floor(hit.x)}, ${Math.floor(hit.y)}`;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.strokeText(label, m[0] + 14, m[1] + 12);
      ctx.fillStyle = '#2B2A5A'; ctx.fillText(label, m[0] + 14, m[1] + 12);
    }
    ctx.restore();
  }

  function paintAt(sx, sy) {
    const d = S.tool.depth, [x, y] = unproj(sx, sy, zOf(d));
    if (!inSheet(x, y)) return;
    const T = S.terrain[d], stroke = S.stroke;
    for (const [cx, cy] of brushCells(x, y)) {
      const key = cx * 1000 + cy;
      if (stroke.has(key)) continue; // raise / lower once per stroke
      const old = T.get(key) ?? 0;
      const h = S.tool.mode === 'set' ? S.tool.height : S.tool.mode === 'raise' ? Math.min(10, old + 1) : S.tool.mode === 'lower' ? Math.max(-10, old - 1) : 0;
      stroke.set(key, h);
      if (h) T.set(key, h); else T.delete(key);
    }
    S.mesh[d] = null;
  }
  async function endStroke() {
    const d = S.tool.depth, cells = [...S.stroke].map(([key, h]) => [Math.floor(key / 1000), key % 1000, h]);
    S.stroke = null; S.painting = null; S.mesh[d] = null; S.decor[d] = null;
    if (cells.length) await safe(() => api('paintTerrain', d, cells));
    redraw();
  }

  // ---- what the areas grow (trees, blocks, rocks, clouds) ----------------------------------------------------------
  // the ground height at any point: smooth slopes follow the corners like the terrain mesh, blocks are flat
  function groundAt(d, x, y) {
    const T = S.terrain[d];
    if (!T?.size) return 0;
    if (!S.tool.smooth) return hAt(d, x, y);
    const H = (i, j) => T.get(i * 1000 + j) ?? 0;
    const C = (i, j) => { const v = [H(i - 1, j - 1), H(i, j - 1), H(i - 1, j), H(i, j)]; const hi = Math.max(...v), lo = Math.min(...v); return hi > 0 ? hi : lo < 0 ? lo : 0; };
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    return C(i, j) * (1 - fx) * (1 - fy) + C(i + 1, j) * fx * (1 - fy) + C(i, j + 1) * (1 - fx) * fy + C(i + 1, j + 1) * fx * fy;
  }
  // where the markers are on screen, in 64 px buckets, so a tree in front of one can fade quickly
  function markerRects(c, vis) {
    const grid = new Map(), t = markerSize(c);
    for (const d of vis) for (const p of S.maps[d].places) {
      const storeys = p.floors?.length ? Math.max(0, ...p.floors.map(f => f.level)) + 1 : null;
      const shp = S.shapeOK.has(p.id) ? shapeFor(p.kind, storeys) : null;
      const zb = zOf(d) + groundAt(d, p.x, p.y), [x, y] = proj(p.x, p.y, zb, c), [, yt] = proj(p.x, p.y, zb + (shp?.height ?? 0), c);
      const half = Math.max(t / 2 + 4, shp ? 1.6 * c.s : 0);
      const r = [x - half, yt - t * 1.6 - 18, x + half, y + 4];
      for (let bx = Math.floor(r[0] / 64); bx <= Math.floor(r[2] / 64); bx++) for (let by = Math.floor(r[1] / 64); by <= Math.floor(r[3] / 64); by++) {
        const k = bx * 10000 + by; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(r);
      }
    }
    return grid;
  }
  const covers = (grid, x0, y0, x1, y1) => {
    for (let bx = Math.floor(x0 / 64); bx <= Math.floor(x1 / 64); bx++) for (let by = Math.floor(y0 / 64); by <= Math.floor(y1 / 64); by++)
      for (const r of grid.get(bx * 10000 + by) ?? []) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true;
    return false;
  };
  function decorItems(d, c, alpha, rects, out) {
    if (c.s < 1.1) return; // from far away only the area's colour is left
    if (!S.decor[d]) S.decor[d] = buildDecor(S.maps[d], (x, y) => groundAt(d, x, y));
    const items = S.decor[d];
    if (!items.length) return;
    if (items[0].r === undefined) items.forEach((q, i) => { q.r = rank(i); });
    const { ctx } = renderer, z0 = zOf(d), W = renderer.w, H = renderer.h;
    const lod = Math.min(1, (c.s - 1.1) / 1.4); // fades in as you come closer
    const list = sortedFor('decor' + d, items, c, q => (q.x - c.cx) * c.sin + (q.y - c.cy) * c.cos);
    const up = Math.max(c.h, 0.45);
    // what is on screen and big enough to see; then keep an even share of it that fits the budget
    // (each item has a fixed random rank, so the same trees stay as you zoom and the thinning never flickers)
    const on = [];
    let cost = 0;
    for (const q of list) {
      if (q.w * c.s < DECOR_MIN_PX) continue; // too small to make out
      const [bx, by] = proj(q.x, q.y, z0 + q.z, c);
      if (bx < -80 || bx > W + 80 || by < -120 || by > H + 80) continue;
      on.push(q, bx, by); cost += q.box ? 4 : 1;
    }
    const keep = Math.min(1, budget('decor') / Math.max(1, cost));
    S.stats['decor' + d] = `${Math.round(keep * on.length / 3)}/${on.length / 3}`;
    const night = !!S.show.night;
    for (let i = 0; i < on.length; i += 3) {
      const q = on[i], bx = on[i + 1], by = on[i + 2];
      if (q.r >= keep) continue;
      const thin = (keep >= 1 ? 1 : Math.min(1, (keep - q.r) / (0.2 * keep))) // the last ones in fade rather than pop
        * Math.min(1, (q.w * c.s - DECOR_MIN_PX) / (DECOR_FULL_PX - DECOR_MIN_PX)); // and the small ones fade with size
      const k = (q.x - c.cx) * c.sin + (q.y - c.cy) * c.cos + 0.3;
      if (q.box) { out.push({ k, draw: () => drawBox(q, c, z0, alpha * lod * thin, rects) }); continue; }
      out.push({ k, draw: () => {
        const pw = q.w * c.s, ph = q.h * c.s * up;
        const fade = covers(rects, bx - pw / 2, by - ph, bx + pw / 2, by) ? 0.2 : 1;
        ctx.globalAlpha = alpha * lod * thin * fade * (q.cloud ? 0.85 : 1);
        const spr = decorSprite(q.sprite);
        ctx.drawImage(night ? nightSprites(spr.c) : spr.c, spr.x, spr.y, spr.w, spr.h, bx - pw / 2, by - ph, pw, ph);
      } });
    }
  }
  // a concrete block: a real box, its walls lit from the top left like the terrain
  function drawBox(q, c, z0, alpha, rects) {
    const { ctx } = renderer;
    const hx = q.w / 2, hy = q.d / 2, zb = z0 + q.z, zt = zb + q.h;
    const corners = [[q.x - hx, q.y - hy], [q.x + hx, q.y - hy], [q.x + hx, q.y + hy], [q.x - hx, q.y + hy]];
    const bot = corners.map(([x, y]) => proj(x, y, zb, c)), top = corners.map(([x, y]) => proj(x, y, zt, c));
    const xs = [...bot, ...top].map(p => p[0]), ys = [...bot, ...top].map(p => p[1]);
    const fade = covers(rects, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)) ? 0.2 : 1;
    ctx.globalAlpha = alpha * fade;
    const base = [205, 203, 198].map((v, i) => v * q.shade * (S.show.night ? NIGHT_RGB[i] : 1));
    const faces = [[0, 1, [0, -1]], [1, 2, [1, 0]], [2, 3, [0, 1]], [3, 0, [-1, 0]]];
    for (const [a, b, n] of faces) {
      if (n[0] * c.sin + n[1] * c.cos <= 0) continue; // facing away
      ctx.beginPath(); ctx.moveTo(...bot[a]); ctx.lineTo(...bot[b]); ctx.lineTo(...top[b]); ctx.lineTo(...top[a]); ctx.closePath();
      ctx.fillStyle = shade(base, lit([n[0], n[1], 0.25]) * 0.92); ctx.fill();
      ctx.strokeStyle = 'rgba(60,58,70,0.25)'; ctx.lineWidth = 0.7; ctx.stroke();
    }
    ctx.beginPath(); top.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p))); ctx.closePath();
    ctx.fillStyle = shade(base, lit([0, 0, 1]) * 1.03); ctx.fill(); ctx.strokeStyle = 'rgba(60,58,70,0.3)'; ctx.stroke();
    return [Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2];
  }

  function drawDoors(d, c, alpha) {
    const { ctx } = renderer;
    for (const p of S.maps[d].places) {
      for (const to of p.doors) {
        if (!S.show[to]) continue;
        const [ax, ay] = proj(p.x, p.y, zOf(d) + hAt(d, p.x, p.y), c), [bx, by] = proj(p.x, p.y, zOf(to) + hAt(to, p.x, p.y), c);
        ctx.save(); ctx.globalAlpha = S.focus && !isFocus(p.id) ? FADE : 0.55 * alpha + 0.2; ctx.strokeStyle = '#8A93A6'; ctx.lineWidth = 1.2; ctx.setLineDash([2, 4]);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
        ctx.beginPath(); ctx.ellipse(bx, by, 6, 6 * c.k, 0, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
    }
  }

  // One floor: a thin square slab around the building's spot, at its height.
  function slab(p, level, c, hs, color, alpha, strong) {
    const { ctx } = renderer, z = floorZ(p, level);
    const pts = [[p.x - hs, p.y - hs], [p.x + hs, p.y - hs], [p.x + hs, p.y + hs], [p.x - hs, p.y + hs]].map(([x, y]) => proj(x, y, z, c));
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath();
    ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = strong ? '#2B2A5A' : 'rgba(40,36,60,0.45)'; ctx.lineWidth = strong ? 2 : 1; ctx.stroke();
    ctx.restore();
    return pts;
  }

  // A marker's tile (white rounded square, its glyph, a soft shadow) drawn once per type, size and state, then
  // stamped: much cheaper than drawing paths and shadows for every marker on every frame.
  // All marker tiles share one picture (an atlas) instead of one canvas each: hundreds of small canvases eat
  // graphics memory too.
  const ATLAS = { c: null, g: null, size: 1024, slot: 80, next: 0 }; // 144 tiles, 4 MB; when full it starts over
  function atlasSlot() {
    if (!ATLAS.c) { ATLAS.c = document.createElement('canvas'); ATLAS.c.width = ATLAS.c.height = ATLAS.size; ATLAS.g = ATLAS.c.getContext('2d'); }
    const per = Math.floor(ATLAS.size / ATLAS.slot);
    if (ATLAS.next >= per * per) { sprites.clear(); ATLAS.g.setTransform(1, 0, 0, 1, 0, 0); ATLAS.g.clearRect(0, 0, ATLAS.size, ATLAS.size); ATLAS.next = 0; }
    const i = ATLAS.next++;
    return { x: (i % per) * ATLAS.slot, y: Math.floor(i / per) * ATLAS.slot };
  }
  function sprite(p, group, t, state) {
    const dpr = Math.min(2, renderer.dpr), key = `${p.kind}|${t}|${state}|${dpr}`;
    let c = sprites.get(key);
    if (c) return c;
    const pad = 4, size = t + pad * 2, px = Math.ceil(size * dpr);
    const at = atlasSlot();
    c = { x: at.x, y: at.y, w: px, h: px, size };
    const g = ATLAS.g;
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(at.x, at.y, ATLAS.slot, ATLAS.slot);
    g.translate(at.x, at.y); g.scale(dpr, dpr);
    g.shadowColor = 'rgba(30,30,40,0.15)'; g.shadowBlur = 3; g.shadowOffsetY = 1;
    g.beginPath(); g.roundRect(pad, pad, t, t, t * 0.28); g.fillStyle = '#fff'; g.fill();
    g.shadowColor = 'transparent';
    g.strokeStyle = state === 2 ? '#6A64B8' : state === 1 ? '#9C95E2' : '#D8D5CE'; g.lineWidth = state ? 2 : 1; g.stroke();
    const gl = t * 0.62;
    g.translate(pad + (t - gl) / 2, pad + (t - gl) / 2); g.scale(gl / 16, gl / 16);
    g.strokeStyle = p.kind === 'birth_house' ? '#6A64B8' : GROUP_COLOR[group]; g.lineWidth = 1.45; g.lineJoin = 'round'; g.lineCap = 'round';
    drawGlyph(g, p.kind, group, kindLabel(p.kind) ?? p.kind_label);
    g.restore();
    sprites.set(key, c);
    return c;
  }
  const textW = (ctx, text) => { let w = widths.get(text); if (w === undefined) { w = ctx.measureText(text).width; if (widths.size > 4000) widths.clear(); widths.set(text, w); } return w; };

  // A marker's 3D shape: its faces turned to the screen, the ones facing away left out, back to front, lit like the
  // terrain. Returns its box on screen (for clicks).
  const rgbOf = (() => { const m = new Map(); return h => { let v = m.get(h); if (!v) { v = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); m.set(h, v); } return v; }; })();
  // the direction of the path a bridge (or pier, toll gate) stands on; a bridge over water crosses it instead
  const WATER = new Set(['river', 'stream', 'coastline']);
  function pathAngle(d, p) {
    S.angles ??= new Map();
    const key = `${d}|${p.id}|${p.x}|${p.y}`;
    if (S.angles.has(key)) return S.angles.get(key);
    let best = null, bd = 2.5;
    for (const o of S.maps[d].objects) {
      if (o.kind !== 'path') continue;
      const pts = o.geometry?.points ?? [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / L)) : 0;
        const dist = Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
        if (dist < bd) { bd = dist; best = Math.atan2(dy, dx) + (WATER.has(o.style) && p.kind === 'bridge' ? Math.PI / 2 : 0); }
      }
    }
    S.angles.set(key, best ?? 0);
    return best ?? 0;
  }
  // a shape's faces turned to an angle, with their lit colours: worked out once per shape and angle
  const faceCache = new WeakMap();
  function facesOf(shape, angle) {
    let m = faceCache.get(shape); if (!m) { m = new Map(); faceCache.set(shape, m); }
    const key = Math.round(angle * 1000);
    let fs = m.get(key);
    if (!fs) {
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const rot = angle ? ([x, y, z]) => [x * ca - y * sa, x * sa + y * ca, z] : q => q;
      fs = shape.faces.map(f0 => { const f = angle ? { ...f0, pts: f0.pts.map(rot), n: rot(f0.n) } : { ...f0 }; f.fill = shade(rgbOf(f.col), lit(f.n)); f.nightFill = f.win ? '#FFD27A' : shade(rgbOf(f.col).map((v, i) => v * NIGHT_RGB[i]), lit(f.n)); return f; });
      m.set(key, fs);
    }
    return fs;
  }
  function drawShape(p, shape, z0, c, alpha, strong, angle = 0) {
    const { ctx } = renderer;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const faces = [];
    for (const f of facesOf(shape, angle)) {
      const nr = f.n[0] * c.sin + f.n[1] * c.cos;
      if (nr * c.h + f.n[2] * c.k <= 0.001) continue; // facing away from the viewer
      const scr = f.pts.map(([x, y, z]) => proj(p.x + x, p.y + y, z0 + z, c));
      let depth = 0; for (const [x, y] of f.pts) depth += (p.x + x - c.cx) * c.sin + (p.y + y - c.cy) * c.cos;
      depth /= f.pts.length;
      for (const [sx, sy] of scr) { if (sx < x0) x0 = sx; if (sx > x1) x1 = sx; if (sy < y0) y0 = sy; if (sy > y1) y1 = sy; }
      faces.push({ f, scr, k: depth + (f.flat ? 0.02 : 0) + (f.top ? 0.01 : 0) });
    }
    if (x1 < -50 || x0 > renderer.w + 50 || y1 < -50 || y0 > renderer.h + 50) return [x0, y0, x1, y1];
    faces.sort((a, b) => a.k - b.k);
    ctx.save(); ctx.globalAlpha = alpha; ctx.lineJoin = 'round';
    for (const { f, scr } of faces) {
      ctx.beginPath(); scr.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
      ctx.fillStyle = S.show.night ? f.nightFill : f.fill; ctx.fill();
      if (!f.flat) { ctx.strokeStyle = strong ? 'rgba(106,100,184,0.9)' : 'rgba(60,56,70,0.28)'; ctx.lineWidth = strong ? 1.4 : 0.7; ctx.stroke(); }
    }
    ctx.restore();
    return [x0, y0, x1, y1];
  }

  function markerSize(c) { return Math.max(13, Math.min(26, c.s * 1.5)); }
  function drawMarkers(d, c, alpha, out = null) {
    const { ctx } = renderer, t = markerSize(c), stem = t * 0.55;
    const list = S.maps[d].places.map(p => ({ p: { ...p, depth: d }, xy: proj(p.x, p.y, zOf(d), c) })).sort((a, b) => a.xy[1] - b.xy[1]);
    const dots = new Map();
    for (const { p } of list) {
      // each marker is one item of the scene (its building, floors and tile), placed at its own distance
      const one = () => {
      const group = p.kind_attrs?.group ?? 'dream';
      const sel = S.sel?.type === 'place' && S.sel.id === p.id, hov = S.hover?.id === p.id;
      const faded = S.focus && !isFocus(p.id);
      const a = faded ? FADE : sel || hov ? 1 : alpha;
      // floors: below the sheet first, then the ground slab, then the storeys; the marker stands on the top one
      const floors = group === 'annotation' ? [] : (p.floors ?? []);
      let top = 0;
      // a plain 3D shape for kinds that have one; its height comes from the floors above ground (when it is focused,
      // the floors are shown as slabs instead, so one can be picked)
      const storeys = floors.length ? Math.max(0, ...floors.map(f => f.level)) + 1 : null;
      const shape = group === 'annotation' || isFocus(p.id) || !S.shapeOK.has(p.id) ? null : shapeFor(p.kind, storeys);
      const lodFlat = !shape && !isFocus(p.id) && group !== 'annotation' && !!shapeFor(p.kind, storeys); // too far or too many: a tile
      let footZ = null, shapeBox = null;
      if (shape) {
        const z0 = zOf(d) + groundAt(d, p.x, p.y);
        shapeBox = drawShape(p, shape, z0, c, a, sel || hov, turnsWithPath(p.kind) ? pathAngle(d, p) : 0);
        footZ = z0 + shape.height + 0.15;
      } else if (floors.length && !lodFlat) {
        const focused = isFocus(p.id);
        const hs = focused ? Math.max(1.6, 15 / c.s) : Math.max(0.8, 7 / c.s);
        const levels = [...floors.map(f => f.level), 0].sort((x, y) => x - y);
        top = Math.max(0, ...levels);
        const [bx, by] = proj(p.x, p.y, floorZ(p, levels[0]), c), [tx, ty] = proj(p.x, p.y, floorZ(p, top), c);
        ctx.save(); ctx.globalAlpha = a; ctx.strokeStyle = 'rgba(60,56,80,0.55)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke(); ctx.restore();
        for (const level of levels) {
          const f = floors.find(x => x.level === level);
          const hovF = S.hoverFloor?.p.id === p.id && S.hoverFloor.level === level;
          const selF = S.sel?.type === 'floor' && S.sel.id === p.id && S.sel.level === level;
          const pts = slab(p, level, c, hs, level > 0 ? FLOOR_UP : level < 0 ? FLOOR_DOWN : FLOOR_GROUND, faded ? FADE : focused || hovF ? 0.92 : a * 0.8, hovF || selF);
          S.slabs.push({ p, level, name: f?.name ?? null, pts, focused });
        }
      }
      const [px, py] = proj(p.x, p.y, footZ ?? floorZ(p, top), c);
      if (px < -60 || px > renderer.w + 60 || py < -80 || py > renderer.h + 80) return;
      if (S.tileOK && !S.tileOK.has(p.id)) { // a dot: drawn all together below
        const col = group === 'annotation' ? PIN_COLOR[p.kind] ?? '#9AA0AA' : GROUP_COLOR[group] ?? '#8A8E96', key = col + '|' + a;
        (dots.get(key) ?? dots.set(key, { col, a, pts: [] }).get(key)).pts.push(px, py);
        S.boxes.push({ p, x: px, y: py, r: 5, faded, dot: true });
        return;
      }
      ctx.save(); ctx.globalAlpha = a;
      if (!shape) { ctx.beginPath(); ctx.ellipse(px, py, t * 0.22, t * 0.22 * c.k, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(40,36,60,0.25)'; ctx.fill(); }
      const st2 = shape ? stem * 0.5 : stem;
      ctx.strokeStyle = '#9C98A8'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - st2); ctx.stroke();
      const cy = py - st2 - t / 2;
      if (group === 'annotation') {
        ctx.beginPath(); ctx.arc(px, cy + t / 4, t * 0.3, 0, Math.PI * 2); ctx.fillStyle = PIN_COLOR[p.kind] ?? '#9AA0AA'; ctx.fill();
        ctx.strokeStyle = sel ? '#2B2A5A' : '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        if (PIN_MARK[p.kind]) { ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(t * 0.42)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(PIN_MARK[p.kind], px, cy + t / 4 + 0.5); }
      } else {
        const state = sel || isFocus(p.id) ? 2 : hov ? 1 : 0;
        const spr = sprite(p, group, Math.round(t), state);
        ctx.drawImage(ATLAS.c, spr.x, spr.y, spr.w, spr.h, px - spr.size / 2, cy - spr.size / 2, spr.size, spr.size);
        if (floors.length && !isFocus(p.id)) { // a small badge: this place has floors
          const label = `${Math.max(0, ...floors.map(f => f.level)) ? '▲' : ''}${Math.min(0, ...floors.map(f => f.level)) ? '▼' : ''}`;
          ctx.font = `700 ${Math.round(t * 0.36)}px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#6A64B8';
          ctx.fillText(label, px + t / 2 + 2, cy - t / 4);
        }
      }
      ctx.restore();
      S.boxes.push({ p, x: px, y: cy, r: t / 2 + 3, faded });
      if (shapeBox) S.boxes.push({ p, x: (shapeBox[0] + shapeBox[2]) / 2, y: (shapeBox[1] + shapeBox[3]) / 2, r: Math.max(6, Math.min(shapeBox[2] - shapeBox[0], shapeBox[3] - shapeBox[1]) / 2), faded, body: true });
      };
      // focused buildings (floors spread out) always come last, over everything
      if (out) out.push({ k: isFocus(p.id) ? 1e9 : (p.x - c.cx) * c.sin + (p.y - c.cy) * c.cos + 0.6, draw: one }); else one();
    }
    const dotsNow = () => {
    // one path per colour for all the dots
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.2;
    for (const { col, a, pts } of dots.values()) {
      ctx.globalAlpha = a; ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) { ctx.moveTo(pts[i] + 3, pts[i + 1] - 3); ctx.arc(pts[i], pts[i + 1] - 3, 3, 0, Math.PI * 2); }
      ctx.fillStyle = col; ctx.fill(); ctx.stroke();
    }
    ctx.restore();
    };
    if (out) out.push({ k: 2e9, draw: dotsNow }); else dotsNow();
  }

  function linkCurve(l, c) {
    const pa = placeById(l.a_id) ?? { id: l.a_id, x: l.a_x, y: l.a_y, depth: l.a_depth };
    const pb = placeById(l.b_id) ?? { id: l.b_id, x: l.b_x, y: l.b_y, depth: l.b_depth };
    const za = floorZ(pa, l.a_floor), zb = floorZ(pb, l.b_floor);
    const A = proj(l.a_x, l.a_y, za, c), Bp = proj(l.b_x, l.b_y, zb, c);
    if (l.a_depth === l.b_depth) {
      // on one layer: a low arc whose height follows the distance between the two places (about a fifth of it),
      // so nearby places get a small hop and far ones a gentle bow; never higher than a third of the layer gap
      const dx = l.b_x - l.a_x, dy = l.b_y - l.a_y, dist = Math.hypot(dx, dy);
      const hgt = Math.min(Math.max(dist * 0.2, 1.5), S.view.gap * 0.3) * 4 / 3; // control points 4/3 up = arc peak at hgt
      const c1 = proj(l.a_x + dx / 3, l.a_y + dy / 3, za + (zb - za) / 3 + hgt, c);
      const c2 = proj(l.a_x + dx * 2 / 3, l.a_y + dy * 2 / 3, za + (zb - za) * 2 / 3 + hgt, c);
      return [A, c1, c2, Bp];
    }
    const mid = (za + zb) / 2;
    const c1 = proj(l.a_x, l.a_y, mid, c), c2 = proj(l.b_x, l.b_y, mid, c);
    return [A, c1, c2, Bp];
  }
  function drawLinks(c) {
    const { ctx } = renderer;
    for (const l of allLinks()) {
      if (!S.show[l.a_depth] || !S.show[l.b_depth]) continue;
      const [A, c1, c2, Bp] = linkCurve(l, c);
      const sel = S.sel?.type === 'link' && S.sel.id === l.id, hov = S.hoverLink === l.id;
      const touch = (S.sel?.type === 'place' || S.sel?.type === 'floor') && (S.sel.id === l.a_id || S.sel.id === l.b_id);
      const focusTouch = S.focus && touchesFocus(l);
      ctx.save();
      ctx.lineCap = 'round';
      const cross = l.a_depth !== l.b_depth;
      ctx.strokeStyle = pairOf(l.a_depth, l.b_depth).color;
      // links through the sheets are see-through until you point at them or select one of their ends
      ctx.globalAlpha = S.focus && !focusTouch ? FADE : sel || hov || touch || focusTouch ? 1 : cross ? 0.5 : 0.7;
      ctx.lineWidth = sel ? 4.5 : hov ? 4 : l.kind === 'tunnel' ? (cross ? 3 : 2.5) : 2;
      if (l.kind !== 'tunnel') ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(...A); ctx.bezierCurveTo(...c1, ...c2, ...Bp); ctx.stroke();
      ctx.setLineDash([]);
      for (const [x, y] of [A, Bp]) { ctx.beginPath(); ctx.ellipse(x, y, 7, 7 * c.k, 0, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.stroke(); }
      ctx.restore();
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24, u = 1 - t;
        pts.push([u * u * u * A[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * Bp[0], u * u * u * A[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * Bp[1]]);
      }
      S.curves.push({ l, pts });
    }
  }

  function drawLabels(c) {
    const { ctx } = renderer, placed = [];
    // floor names beside the focused building's slabs
    ctx.save(); ctx.font = `600 11.5px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const s of S.slabs) {
      if (!s.focused && !(S.hoverFloor?.p.id === s.p.id && S.hoverFloor.level === s.level)) continue;
      const right = s.pts.reduce((a, b) => (b[0] > a[0] ? b : a));
      const text = `${floorTag(s.level)}${s.level === 0 ? ' Ground' : s.name ? ' ' + s.name : ''}`;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.strokeText(text, right[0] + 8, right[1]);
      ctx.fillStyle = s.level > 0 ? '#2F5F6E' : s.level < 0 ? '#4D4470' : '#6B6452'; ctx.fillText(text, right[0] + 8, right[1]);
      placed.push([right[0] + 6, right[1] - 8, right[0] + 10 + ctx.measureText(text).width, right[1] + 8]);
    }
    ctx.restore();
    const wanted = S.boxes.filter(b => !b.body && !(b.dot && b.p.id !== S.hover?.id && !(S.sel?.type === 'place' && S.sel.id === b.p.id))).filter(b => (S.sel?.type === 'place' && b.p.id === S.sel.id) || b.p.id === S.hover?.id || isFocus(b.p.id)
      || (!S.focus && st.showNames !== false && (c.s >= 1.6 || b.p.dreams > 0) && !/^(.*) \d+$/.test(b.p.display_name ?? '')));
    wanted.sort((a, b) => (isFocus(b.p.id) - isFocus(a.p.id)) || (b.p.id === S.hover?.id) - (a.p.id === S.hover?.id) || (b.p.dreams ?? 0) - (a.p.dreams ?? 0));
    ctx.save(); ctx.font = `500 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    for (const b of wanted) {
      const text = b.p.display_name ?? b.p.name, w = textW(ctx, text) + 6;
      const box = [b.x - w / 2, b.y - b.r - 16, b.x + w / 2, b.y - b.r];
      const strong = b.p.id === S.hover?.id || isFocus(b.p.id) || (S.sel?.type === 'place' && S.sel.id === b.p.id);
      if (!strong && placed.some(q => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
      placed.push(box);
      ctx.lineWidth = 3; ctx.strokeStyle = S.show.night ? 'rgba(24,26,48,0.85)' : 'rgba(255,255,255,0.9)'; ctx.strokeText(text, b.x, b.y - b.r - 4);
      ctx.fillStyle = S.show.night ? (strong ? '#FFE7A8' : '#F1EEE4') : strong ? '#2B2A5A' : '#3C3F45'; ctx.fillText(text, b.x, b.y - b.r - 4);
    }
    ctx.restore();
  }

  // ---- hit testing --------------------------------------------------------------------------------------------
  // anyFaded: while dragging a tunnel out of a focused building, the faded places around it are still targets
  function hitMarker(sx, sy, anyFaded = false) {
    for (let i = S.boxes.length - 1; i >= 0; i--) { const b = S.boxes[i]; if (b.faded && !anyFaded) continue; if (Math.abs(sx - b.x) <= b.r && Math.abs(sy - b.y) <= b.r) return b.p; }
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
  function hitFloor(sx, sy, anyFaded = false) {
    // focused slabs first, then the topmost one drawn; thin slabs get a few pixels of slack
    const order = [...S.slabs].sort((a, b) => b.focused - a.focused);
    for (const s of order) {
      if (S.focus && !s.focused && !anyFaded) continue;
      if (inPoly(sx, sy, s.pts) || inPoly(sx, sy + 3, s.pts) || inPoly(sx, sy - 3, s.pts)) return s;
    }
    return null;
  }
  function hitLink(sx, sy) {
    let best = null, bd = 7;
    for (const { l, pts } of S.curves) {
      if (S.focus && !touchesFocus(l)) continue;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [a, b] = [pts[i], pts[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((sx - a[0]) * dx + (sy - a[1]) * dy) / L)) : 0;
        const d = Math.hypot(sx - (a[0] + t * dx), sy - (a[1] + t * dy));
        if (d < bd) { bd = d; best = l; }
      }
    }
    return best;
  }
  function hitLayer(sx, sy) {
    const c = cam();
    for (const d of visibleDepths().slice().reverse()) { const [x, y] = unproj(sx, sy, zOf(d), c); if (inSheet(x, y)) return { depth: d, x, y }; }
    return null;
  }
  // The point of a layer's ground under the pointer, hills included: start from the flat layer and follow the
  // slope a few times (each step moves the guess to where the ray meets the ground at the last guess's height).
  function pickGround(sx, sy, d, c = cam()) {
    const z0 = zOf(d);
    let [x, y] = unproj(sx, sy, z0, c);
    for (let i = 0; i < 5; i++) { const g = groundAt(d, x, y); [x, y] = unproj(sx, sy, z0 + g, c); }
    return [x, y];
  }
  // The topmost visible layer whose ground is under the pointer.
  function groundHit(sx, sy) {
    const c = cam();
    for (const d of visibleDepths().slice().reverse()) {
      const [x, y] = pickGround(sx, sy, d, c);
      if (inSheet(x, y) && x >= 0 && y >= 0 && x < 400 && y < 400) return { depth: d, x, y };
    }
    return null;
  }
  // Which region a cell belongs to on a layer: the smallest one that has it, like on the 2D map.
  function regionAt(d, x, y) {
    if (!S.regionIdx?.[d]) {
      S.regionIdx ??= {};
      const idx = new Map();
      for (const r of S.maps[d].regions) for (const [cx, cy] of r.cells) {
        const k = cx * 1000 + cy, cur = idx.get(k);
        if (!cur || cur.cells.length > r.cells.length) idx.set(k, r);
      }
      S.regionIdx[d] = idx;
    }
    return S.regionIdx[d].get(Math.floor(x) * 1000 + Math.floor(y)) ?? null;
  }

  // ---- focusing a building ----------------------------------------------------------------------------------
  function focusOn(p) {
    S.focus = p.id;
    S.sel = { type: 'place', id: p.id };
    // bring it to the middle of the view, close enough to read its floors
    if (S.view.s < 6) S.view.s = 6;
    const [x, y] = proj(p.x, p.y, zOf(p.depth), cam());
    S.view.px += renderer.w / 2 - x; S.view.py += renderer.h * 0.58 - y;
    save(); renderPanel(); redraw();
  }
  function setTool(on) {
    if (on) edit?.toolOff(); // shaping terrain puts the 2D drawing tools away
    S.tool.on = on; S.focus = null; S.sel = null; S.mesh = {}; // put away: the smooth shapes are worked out once, here
    canvas.style.cursor = on ? 'crosshair' : '';
    renderPanel(); redraw();
  }
  function unfocus() { if (!S.focus) return false; S.focus = null; renderPanel(); redraw(); return true; }

  // If the graphics process drops the canvases anyway, start the pictures over when they come back.
  canvas.addEventListener('contextrestored', () => { sprites.clear(); ATLAS.c = null; ATLAS.next = 0; if (S.on && S.maps) { buildTextures(); redraw(); } });

  // ---- interaction ---------------------------------------------------------------------------------------------
  // Turning goes around what is in the middle of the screen, not around the middle of the map: the point of the
  // layer under the screen centre is found when the drag starts, and kept at the centre while the view turns.
  function pivotAtCentre() {
    const cx = renderer.w / 2, cy = renderer.h / 2;
    const d = S.tool.on ? S.tool.depth : S.focus ? placeById(S.focus)?.depth : hitLayer(cx, cy)?.depth ?? 'surface';
    const z = zOf(d ?? 'surface'), [x, y] = unproj(cx, cy, z);
    return { x, y, z: z + hAt(d ?? 'surface', x, y) };
  }
  function keepPivot(p) {
    if (!p) return;
    S.view.px = 0; S.view.py = 0;
    const [sx, sy] = proj(p.x, p.y, p.z);
    S.view.px = renderer.w / 2 - sx; S.view.py = renderer.h / 2 - sy;
  }
  // While the view moves, pictures are drawn with quick smoothing; a moment after it stops, once more in full quality.
  function moved() {
    S.moving = true;
    clearTimeout(S.idleTimer);
    S.idleTimer = setTimeout(() => { S.moving = false; redraw(); }, 160);
  }
  const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', async e => {
    if (!S.on) return;
    closePop();
    const [sx, sy] = pos(e);
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    S.mouse = [sx, sy];
    const base = { sx, sy, moved: false, view: { ...S.view } };
    if (S.tool.on) { // terrain tool: left paints, right drag turns the view, Space or the middle button moves it
      if (e.button === 1 || isSpaceDown()) { S.drag = { ...base, type: 'pan' }; canvas.style.cursor = 'grabbing'; return; }
      if (e.button === 2) { S.drag = { ...base, type: 'orbit', right: true, pivot: pivotAtCentre() }; return; }
      if (e.button !== 0) return;
      if (e.altKey) { // pick up the height under the pointer
        const [x, y] = unproj(sx, sy, zOf(S.tool.depth));
        if (inSheet(x, y)) { S.tool.height = hAt(S.tool.depth, x, y); S.tool.mode = 'set'; renderPanel(); toast(`Height ${S.tool.height > 0 ? '+' : ''}${S.tool.height} picked.`, false); }
        return;
      }
      S.drag = { ...base, type: 'paint' }; S.stroke = new Map(); S.painting = S.tool.depth;
      paintAt(sx, sy); redraw();
      return;
    }
    const et = editTool();
    if (et) { // drawing with a 2D tool: left places or draws, right or middle drag (or Space) moves the view
      if (e.button === 1 || e.button === 2 || isSpaceDown()) { S.drag = { ...base, type: 'pan', right: e.button === 2, edit: true }; canvas.style.cursor = 'grabbing'; return; }
      if (e.button !== 0) return;
      const ov = edit.overlay(), lock = (et === 'path' || et === 'area') && ov.draft?.length ? ov.depth : null;
      let hit;
      if (lock) { const [x, y] = pickGround(sx, sy, lock); hit = x >= 0 && y >= 0 && x < 400 && y < 400 ? { depth: lock, x, y } : null; }
      else hit = groundHit(sx, sy);
      if (!hit) { toast('Click on one of the layers.', false); return; }
      S.sel = null;
      const toS = (x, y) => groundPt(hit.depth, x, y);
      if (et === 'region') {
        if (await edit.paintStart(hit.depth, hit.x, hit.y, e.altKey)) S.drag = { ...base, type: 'rpaint', depth: hit.depth };
      } else if (et === 'path' || et === 'area') await edit.draftClick(hit.depth, hit.x, hit.y, sx, sy, toS);
      else await edit.placeAt(et, hit.depth, hit.x, hit.y);
      redraw();
      return;
    }
    if (e.button === 1 || e.button === 2 || isSpaceDown()) { S.drag = { ...base, type: 'pan', right: e.button === 2 }; canvas.style.cursor = 'grabbing'; return; }
    if (e.button !== 0) return;
    const o = S.show.dreams !== false ? hitOrb(sx, sy) : null;
    if (o) { S.drag = { ...base, type: 'orb', orb: o }; return; }
    const m = hitMarker(sx, sy);
    if (m) { S.drag = { ...base, type: 'link', from: m, fromFloor: null }; return; }
    const f = hitFloor(sx, sy);
    if (f) { S.drag = { ...base, type: 'link', from: f.p, fromFloor: f.level, slab: f }; return; }
    const l = hitLink(sx, sy);
    if (l) { S.drag = { ...base, type: 'pick-link', link: l }; return; }
    // a region: a click selects it, dragging the selected one moves it (with what is inside, like in 2D)
    const g = edit ? groundHit(sx, sy) : null, reg = g ? regionAt(g.depth, g.x, g.y) : null, sel = edit?.selection?.();
    if (reg && sel?.type === 'region' && sel.id === reg.id) {
      const xs = reg.cells.map(c => c[0]), ys = reg.cells.map(c => c[1]);
      S.drag = { ...base, type: 'rmove', depth: g.depth, region: reg, z: zOf(g.depth) + groundAt(g.depth, g.x, g.y), x0: g.x, y0: g.y, dx: 0, dy: 0,
        lim: [-Math.min(...xs), 399 - Math.max(...xs), -Math.min(...ys), 399 - Math.max(...ys)] };
      canvas.style.cursor = 'move';
      return;
    }
    S.drag = { ...base, type: 'orbit', pivot: pivotAtCentre(), clickRegion: reg ? { id: reg.id, depth: g.depth } : null };
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', e => {
    if (!S.on) return;
    const [sx, sy] = pos(e);
    S.mouse = [sx, sy];
    const d = S.drag;
    if (d && Math.hypot(sx - d.sx, sy - d.sy) > 3) d.moved = true;
    let changed = false;
    if (S.tool.on) changed = true; // the brush outline follows the pointer
    if (editTool()) changed = true; // the brush, the next point or the marker spot follows the pointer
    if (d?.type === 'paint') { paintAt(sx, sy); changed = true; }
    else if (d?.type === 'rpaint') {
      const [x, y] = pickGround(sx, sy, d.depth);
      if (x >= 0 && y >= 0 && x < 400 && y < 400) edit.paintAt(x, y);
      changed = true;
    } else if (d?.type === 'rmove') {
      const [x, y] = unproj(sx, sy, d.z);
      const dx = Math.max(d.lim[0], Math.min(d.lim[1], Math.round(x - d.x0))), dy = Math.max(d.lim[2], Math.min(d.lim[3], Math.round(y - d.y0)));
      if (dx !== d.dx || dy !== d.dy) { d.dx = dx; d.dy = dy; changed = true; }
    }
    else if (d?.type === 'orbit' && d.moved) {
      S.view.yaw = d.view.yaw - (sx - d.sx) * 0.006;
      S.view.pitch = Math.max(0.3, Math.min(1.45, d.view.pitch + (sy - d.sy) * 0.004));
      keepPivot(d.pivot);
      changed = true; moved();
    } else if (d?.type === 'pan' && d.moved) {
      S.view.px = d.view.px + (sx - d.sx); S.view.py = d.view.py + (sy - d.sy);
      changed = true; moved();
    }
    if (!S.tool.on && !editTool() && !d && S.show.dreams !== false) {
      const o = hitOrb(sx, sy), was = S.hoverOrb;
      S.hoverOrb = o ? { spot: o.spot, i: o.i } : null;
      if (o) {
        if (!was || was.spot !== o.spot || was.i !== o.i) redraw();
        if (S.hover) { S.hover = null; redraw(); }
        canvas.style.cursor = 'pointer';
        return;
      }
      if (was) changed = true;
    }
    if (!S.tool.on && !editTool() && (!d || d.type === 'link')) {
      const dragging = d?.type === 'link' && d.moved;
      const m = hitMarker(sx, sy, dragging);
      const f = m ? null : hitFloor(sx, sy, dragging);
      const hover = m ?? f?.p ?? null, hoverLink = m || f ? null : hitLink(sx, sy)?.id ?? null;
      const hoverLayer = hover?.depth ?? hitLayer(sx, sy)?.depth ?? null;
      const fk = f ? `${f.p.id}|${f.level}` : null, oldFk = S.hoverFloor ? `${S.hoverFloor.p.id}|${S.hoverFloor.level}` : null;
      // only draw again when what is under the pointer changed (or a link is being dragged)
      if (hover?.id !== S.hover?.id || fk !== oldFk || hoverLink !== S.hoverLink || hoverLayer !== S.hoverLayer || d?.type === 'link') changed = true;
      S.hover = hover; S.hoverFloor = f; S.hoverLink = hoverLink; S.hoverLayer = hoverLayer;
      canvas.style.cursor = d?.type === 'link' ? 'crosshair' : m || f || S.hoverLink ? 'pointer' : isSpaceDown() ? 'grab' : '';
    }
    if (changed) redraw();
  });
  canvas.addEventListener('pointerup', async e => {
    if (!S.on) return;
    const d = S.drag; S.drag = null;
    canvas.style.cursor = '';
    if (!d) return;
    if (d.type === 'paint') { await endStroke(); return; }
    if (d.type === 'rpaint') { await edit.paintEnd(); redraw(); return; }
    if (d.type === 'rmove') {
      if (d.moved && (d.dx || d.dy)) await edit.moveRegion(d.region.id, d.depth, d.dx, d.dy);
      redraw(); return;
    }
    if (d.edit && d.right && !d.moved) { await edit.cancel(); redraw(); return; } // right click: back to Select, like in 2D
    if (S.tool.on && d.right && !d.moved) { setTool(false); return; } // right click: put the terrain tool away
    if (d.type === 'orb') {
      if (!d.moved) { S.sel = { type: 'dreams', key: d.orb.spot.key }; renderPanel(); }
      redraw(); return;
    }
    if (d.type === 'orbit' || d.type === 'pan') {
      if (d.moved) save();
      else if (d.type === 'orbit' && d.clickRegion && !S.focus) { S.sel = null; await edit.selectRegion(d.clickRegion.depth, d.clickRegion.id); }
      else if (d.type === 'orbit' || d.right) { if (!unfocus()) { S.sel = null; edit?.clearSelection(); renderPanel(); } }
    } else if (d.type === 'pick-link' && !d.moved) {
      S.sel = { type: 'link', id: d.link.id }; renderPanel();
    } else if (d.type === 'link') {
      const [sx, sy] = pos(e);
      if (!d.moved) {
        if (d.slab && (d.slab.focused || isFocus(d.from.id))) { S.sel = { type: 'floor', id: d.from.id, level: d.fromFloor }; renderPanel(); }
        else if (d.from.floors?.length && !isFocus(d.from.id)) focusOn(d.from);
        else { S.sel = { type: 'place', id: d.from.id }; renderPanel(); }
      } else {
        const m = hitMarker(sx, sy, true), f = m ? null : hitFloor(sx, sy, true);
        const target = m ?? f?.p;
        if (target && target.id !== d.from.id) await newLink(d.from, d.fromFloor, target, f ? f.level : null, sx, sy, d.slab != null, f != null);
        else toast('Drop it on another marker or floor (on any layer) to make a tunnel.', false);
      }
    }
    redraw();
  });
  canvas.addEventListener('pointerleave', () => { if (!S.on) return; S.hover = null; S.hoverFloor = null; S.hoverLink = null; S.hoverLayer = null; redraw(); });
  canvas.addEventListener('wheel', e => {
    if (!S.on) return;
    e.preventDefault();
    const [sx, sy] = pos(e), v = S.view;
    const ns = Math.max(0.4, Math.min(90, v.s * Math.pow(1.0015, -e.deltaY)));
    // keep the point under the cursor in place
    v.px = sx - renderer.w / 2 - (sx - renderer.w / 2 - v.px) * ns / v.s;
    v.py = sy - renderer.h / 2 - (sy - renderer.h / 2 - v.py) * ns / v.s;
    v.s = ns; moved(); redraw();
    clearTimeout(S.saveTimer); S.saveTimer = setTimeout(save, 400);
  }, { passive: false });
  canvas.addEventListener('dblclick', async e => {
    if (!S.on || S.tool.on) return;
    const et = editTool();
    if (et === 'path' || et === 'area') { await edit.finish(); redraw(); return; }
    if (et) return;
    const [sx, sy] = pos(e);
    const m = hitMarker(sx, sy) ?? hitFloor(sx, sy)?.p;
    if (m) { openInMap({ depth: m.depth, place_id: m.id }); return; }
    const h = hitLayer(sx, sy);
    if (h) openInMap({ depth: h.depth, x: h.x, y: h.y });
  });
  window.addEventListener('keydown', e => {
    if (!S.on || st.view !== 'map') return;
    if (e.key === 'Escape') { if (S.pop) { closePop(); e.stopImmediatePropagation(); return; } if (S.tool.on) { setTool(false); e.stopImmediatePropagation(); return; } if (unfocus()) e.stopImmediatePropagation(); }
  }, true);

  // ---- making a link: if either end has floors, a small popup asks which floor ------------------------------------
  function closePop() { S.pop?.remove(); S.pop = null; }
  async function newLink(a, aFloor, b, bFloor, sx, sy, aExact, bExact) {
    const needA = a.floors?.length && !aExact, needB = b.floors?.length && !bExact;
    if (!needA && !needB) { await makeLink(a, aFloor, b, bFloor, 'tunnel'); return; }
    closePop();
    const pop = document.createElement('div');
    pop.className = 'st-floor-pop';
    const sel = (p, f, key) => p.floors?.length ? `<label>${esc(p.display_name ?? p.name)} · ${LABEL[p.depth]}<select class="sel sm" data-end="${key}">${floorOptions(p, f, esc)}</select></label>`
      : `<label>${esc(p.display_name ?? p.name)} · ${LABEL[p.depth]}<span class="hint" style="margin:0">no floors</span></label>`;
    pop.innerHTML = `<h4>Which floors does the tunnel join?</h4>${sel(a, aFloor, 'a')}${sel(b, bFloor, 'b')}
      <div class="row-btns"><button class="btn primary sm" data-ok>Make tunnel</button><button class="btn sm" data-same>Same place</button><button class="btn sm" data-cancel>Cancel</button></div>`;
    const host = canvas.parentElement, r = host.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
    pop.style.left = Math.min(cr.left - r.left + sx + 12, r.width - 320) + 'px';
    pop.style.top = Math.min(cr.top - r.top + sy + 12, r.height - 220) + 'px';
    host.appendChild(pop); S.pop = pop;
    const val = k => { const s = pop.querySelector(`[data-end="${k}"]`); return s ? (s.value === '' ? null : +s.value) : null; };
    const go = async kind => { const fa = val('a') ?? (a.floors?.length ? null : aFloor), fb = val('b') ?? (b.floors?.length ? null : bFloor); closePop(); await makeLink(a, fa, b, fb, kind); };
    pop.querySelector('[data-ok]').addEventListener('click', () => go('tunnel'));
    pop.querySelector('[data-same]').addEventListener('click', () => go('same'));
    pop.querySelector('[data-cancel]').addEventListener('click', closePop);
  }
  async function makeLink(a, aFloor, b, bFloor, kind) {
    const id = await safe(() => api('linkPlaces', { a: a.id, b: b.id, kind, a_floor: aFloor, b_floor: bFloor }));
    if (!id) return;
    await load(true);
    S.sel = { type: 'link', id };
    const end = (p, f) => `${p.display_name ?? p.name}${f !== null && f !== undefined ? `, ${floorText(f, p.floors?.find(x => x.level === f)?.name).toLowerCase()}` : ''} (${LABEL[p.depth]})`;
    toast(`${kind === 'tunnel' ? 'Tunnel' : 'Link'}: ${end(a, aFloor)} to ${end(b, bFloor)}. Ctrl Z undoes it.`, false);
    renderPanel(); redraw();
  }

  // ---- the right-hand panel ---------------------------------------------------------------------------------------
  function renderPanel() {
    const el = $('#inspector');
    if (!S.on) return;
    if (S.sel) edit?.clearSelection(); // one selection at a time: this view's (markers, links, dreams) or the 2D one
    if (!S.tool.on && edit?.panelTaken()) { edit.renderPanel(); return; } // drawing tools and selected regions use the 2D panel
    const links = S.maps ? allLinks() : [];
    const between = links.filter(l => l.a_depth !== l.b_depth).length;
    let body = '';
    const placeRow = (p, depth, floor) => `<button class="list-btn" data-open-place="${p.id}" data-depth="${depth}"><span class="swatch" style="background:${EDGE[depth]}"></span>${esc(p.display_name ?? p.name)}${floor !== null && floor !== undefined ? ` <span class="fl-tag ${floor > 0 ? 'up' : floor < 0 ? 'down' : ''}" style="width:auto;padding:1px 5px">${floorTag(floor)}</span>` : ''}<span style="margin-left:auto;color:var(--faint);font-size:12px">${LABEL[depth]}</span></button>`;
    const linkRows = (p, level) => {
      const mine = links.filter(l => (l.a_id === p.id && (level === undefined || l.a_floor === level)) || (l.b_id === p.id && (level === undefined || l.b_floor === level)));
      return mine.length ? mine.map(l => {
        const aSide = l.a_id === p.id;
        const other = aSide ? { id: l.b_id, name: l.b_name, depth: l.b_depth, floor: l.b_floor } : { id: l.a_id, name: l.a_name, depth: l.a_depth, floor: l.a_floor };
        const from = aSide ? l.a_floor : l.b_floor;
        const op = placeById(other.id) ?? other;
        return `<div class="link-row"><button class="list-btn" data-sel-link="${l.id}"><span class="link-kind ${l.kind}" style="border-top-color:${pairOf(l.a_depth, l.b_depth).color}"></span>${level === undefined && from !== null ? `${floorTag(from)} → ` : ''}${esc(op.display_name ?? op.name)}${other.floor !== null ? ` ${floorTag(other.floor)}` : ''}<span style="margin-left:auto;color:var(--faint);font-size:12px">${l.kind === 'tunnel' ? 'tunnel' : 'same place'} · ${LABEL[other.depth]}</span></button></div>`;
      }).join('') : '<div class="hint">None yet. Drag this onto another marker or floor, on any layer, to make a tunnel.</div>';
    };
    if (S.sel?.type === 'dreams') {
      const sp = S.spots.find(x => x.key === S.sel.key);
      if (sp) body = `<div><span class="field-label">${sp.dreams.length} dream${sp.dreams.length === 1 ? '' : 's'} here · ${esc(sp.label)} · ${LABEL[sp.d]}</span>
        ${sp.dreams.map(q => `<button class="list-btn" data-open-dream="${q.number}"><span class="swatch" style="background:rgb(${MOOD3[q.mood ?? 'neutral']});border-radius:50%${q.lucidity && q.lucidity !== 'none' ? ';box-shadow:0 0 0 2px #E9B949' : ''}"></span>#${String(q.number).padStart(3, '0')} ${esc(q.title)}<span style="margin-left:auto;color:var(--faint);font-size:12px">${esc((q.date ?? '').slice(0, 7))}</span></button>`).join('')}
        <div class="hint">Click a dream to open it in the journal. Gold ring: lucid.</div></div>`;
    } else if (S.sel?.type === 'place' || S.sel?.type === 'floor') {
      const p = placeById(S.sel.id);
      if (p) {
        const isF = S.sel.type === 'floor';
        const f = isF ? p.floors.find(x => x.level === S.sel.level) : null;
        body = `<div><span class="field-label">${isF ? 'Selected floor' : 'Selected marker'}</span>${placeRow(p, p.depth, isF ? S.sel.level : undefined)}
          <div class="hint">${isF ? esc(floorText(S.sel.level, f?.name)) : `${esc(kindLabel(p.kind) ?? p.kind_label ?? '')}${p.dreams ? ` · ${p.dreams} dream${p.dreams === 1 ? '' : 's'}` : ''}`}</div></div>
          <div><span class="field-label">Links from ${isF ? 'this floor' : 'here'}</span>${linkRows(p, isF ? S.sel.level : undefined)}</div>
          ${isF ? '' : (p.kind_attrs?.group === 'annotation' ? '' : floorsHtml(p, esc))}
          <div class="row-btns">${p.floors?.length && !isFocus(p.id) ? `<button class="btn" id="st-focus">Show its floors</button>` : ''}${isFocus(p.id) ? `<button class="btn" id="st-unfocus">Back to all layers</button>` : ''}${isF ? `<button class="btn" id="st-floor-back">Whole building</button>` : ''}<button class="btn" data-open-place="${p.id}" data-depth="${p.depth}">Open in 2D</button></div>`;
      }
    } else if (S.sel?.type === 'link') {
      const l = links.find(x => x.id === S.sel.id);
      if (l) {
        const a = placeById(l.a_id) ?? { id: l.a_id, name: l.a_name, floors: [] }, b = placeById(l.b_id) ?? { id: l.b_id, name: l.b_name, floors: [] };
        const endSel = (p, f, key) => p.floors?.length ? `<label class="field-label" style="margin-top:6px">Floor of ${esc(p.display_name ?? p.name)}</label><select class="sel sm" data-lfloor="${key}">${floorOptions(p, f, esc)}</select>` : '';
        body = `<div><span class="field-label">Link</span>${placeRow(a, l.a_depth, l.a_floor)}${placeRow(b, l.b_depth, l.b_floor)}${endSel(a, l.a_floor, 'a')}${endSel(b, l.b_floor, 'b')}</div>
          <div><span class="field-label">Kind</span><div class="seg" id="st-kind"><button data-k="tunnel" class="${l.kind === 'tunnel' ? 'on' : ''}">Dream tunnel</button><button data-k="same" class="${l.kind === 'same' ? 'on' : ''}">Same place</button></div>
            <div class="hint">${l.kind === 'tunnel' ? 'Going through one place brings you out at the other.' : 'One place that shows up in two spots.'}</div></div>
          <div><label class="field-label" for="st-note">Note</label><textarea class="txt" id="st-note" placeholder="e.g. through the cellar door, you come out under the bridge">${esc(l.note ?? '')}</textarea></div>
          <div class="row-btns"><button class="btn danger" id="st-del">Remove link</button></div>`;
      }
    }
    if (S.tool.on) {
      const t = S.tool, count = S.terrain[t.depth]?.size ?? 0;
      el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6A64B8" stroke-width="1.4"><path d="M1.5 12.5h13M2.5 12.5l3-5 2 3 2.5-6 3.5 8"/></svg></div><b style="font-size:15px">Terrain</b></div>
          <div class="sub">Blocks of one cell, 10 up to 10 down. Only in this view; the 2D map stays flat. ${count} raised or sunk cell${count === 1 ? '' : 's'} on ${LABEL[t.depth]}.</div></div>
        <div><span class="field-label">Shape</span><div class="seg" id="tt-depth">${DEPTHS.slice().reverse().map(d => `<button data-d="${d}" class="${t.depth === d ? 'on' : ''}">${d === 'high' ? 'High' : LABEL[d]}</button>`).join('')}</div></div>
        <div><span class="field-label">Brush does</span><div class="seg" id="tt-mode">${[['set', 'Set height'], ['raise', '+1'], ['lower', '-1'], ['flat', 'Flatten']].map(([k, l]) => `<button data-m="${k}" class="${t.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div ${t.mode === 'set' ? '' : 'hidden'}><label class="field-label" for="tt-h">Height: <b id="tt-hv">${t.height > 0 ? '+' : ''}${t.height}</b> ${t.height < 0 ? '(abyss)' : ''}</label><input type="range" id="tt-h" min="-10" max="10" value="${t.height}" style="width:100%"></div>
        <div><span class="field-label">Brush size</span><div class="row-btns">${[1, 3, 5, 9].map(n => `<button class="btn ${t.brush === n ? 'primary' : ''}" data-b="${n}">${n} x ${n}</button>`).join('')}</div></div>
        <div><span class="field-label">Look</span><div class="seg" id="tt-look"><button data-l="smooth" class="${t.smooth ? 'on' : ''}">Smooth slopes</button><button data-l="blocks" class="${t.smooth ? '' : 'on'}">Blocks</button></div></div>
        <div class="row-btns"><button class="btn primary" id="tt-done">Done</button></div>
        <div class="hint">Drag on the layer to paint. While you paint you see blocks; when you let go they become smooth slopes. Alt + click picks up a height. Right drag turns the view, Space moves it, right click puts the tool away. Ctrl Z undoes a stroke.</div>`;
      el.querySelectorAll('#tt-depth [data-d]').forEach(b => b.addEventListener('click', () => { t.depth = b.dataset.d; renderPanel(); redraw(); }));
      el.querySelectorAll('#tt-mode [data-m]').forEach(b => b.addEventListener('click', () => { t.mode = b.dataset.m; renderPanel(); redraw(); }));
      el.querySelectorAll('[data-b]').forEach(b => b.addEventListener('click', () => { t.brush = +b.dataset.b; renderPanel(); }));
      el.querySelectorAll('#tt-look [data-l]').forEach(b => b.addEventListener('click', () => { t.smooth = b.dataset.l === 'smooth'; S.mesh = {}; S.decor = {}; renderPanel(); redraw(); }));
      const hr = el.querySelector('#tt-h');
      hr?.addEventListener('input', () => { t.height = +hr.value; el.querySelector('#tt-hv').textContent = `${t.height > 0 ? '+' : ''}${t.height}`; redraw(); });
      hr?.addEventListener('change', renderPanel);
      el.querySelector('#tt-done').addEventListener('click', () => setTool(false));
      return;
    }
    el.innerHTML = `<div><div class="ins-head"><div class="ins-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#6A64B8" stroke-width="1.4"><path d="M2 5l6-3 6 3-6 3zM2 8l6 3 6-3M2 11l6 3 6-3"/></svg></div><b style="font-size:15px">${S.focus ? esc(placeById(S.focus)?.display_name ?? 'Building') : 'All layers'}</b></div>
        <div class="sub">${S.focus ? 'Its floors, spread out. Esc, right click or a click on empty space goes back.' : `${between} link${between === 1 ? '' : 's'} between layers · ${links.length - between} on one layer · ${S.spots.reduce((a, x) => a + x.dreams.length, 0)} dream points`}</div></div>
      ${body}
      <div><span class="field-label">Link colours</span><div class="st-legend">${[...Object.values(PAIR), SAME_LAYER].map(p => `<span><i style="border-top-color:${p.color}"></i>${p.label}</span>`).join('')}
        <span><i class="dot" style="border-top-color:#8A8E96"></i>Dotted: the same place in two spots</span></div></div>
      <div><span class="field-label">Show</span><div class="checks">${DEPTHS.slice().reverse().map(d => `<label><input type="checkbox" data-show="${d}" ${S.show[d] ? 'checked' : ''}> <span class="swatch" style="background:${EDGE[d]};display:inline-block;vertical-align:-1px"></span> ${LABEL[d]}</label>`).join('')}</div></div>
      <div class="checks"><label><input type="checkbox" id="st-decor" ${S.show.decor !== false ? 'checked' : ''}> Trees, blocks and rocks from the areas</label></div>
      <div class="checks"><label><input type="checkbox" id="st-water" ${S.show.water !== false ? 'checked' : ''}> Water lower than the ground, roads and bridges raised</label></div>
      <div class="checks"><label><input type="checkbox" id="st-dreams" ${S.show.dreams !== false ? 'checked' : ''}> Dreams, as points in their mood's colour</label></div>
      <div class="checks"><label><input type="checkbox" id="st-cols" ${S.show.columns !== false ? 'checked' : ''}> Columns on regions: how many dreams</label></div>
      <div class="checks"><label><input type="checkbox" id="st-haze" ${S.show.haze !== false ? 'checked' : ''}> Haze in the distance</label></div>
      <div><span class="field-label">Light</span><div class="seg" id="st-light"><button data-l="day" class="${S.show.night ? '' : 'on'}">Day</button><button data-l="night" class="${S.show.night ? 'on' : ''}">Night</button></div></div>
      <div><label class="field-label" for="st-gap">Space between layers</label><input type="range" id="st-gap" min="15" max="180" value="${S.view.gap}" style="width:100%"></div>
      <div class="row-btns"><button class="btn primary" id="st-terrain" title="Raise hills and dig abysses, in blocks, in this view only">Shape terrain</button></div>
      <div class="row-btns"><button class="btn" id="st-reset">Reset view</button><button class="btn" id="st-names">${st.showNames !== false ? 'Hide names' : 'Show names'}</button></div>
      <div class="hint"><b>Make a tunnel:</b> drag a marker (or one floor of a building) onto another marker or floor, on the same or another layer. Click a line to change it, add a note or remove it.</div>
      <div class="hint"><b>Draw here too:</b> the tools at the top (<kbd>M</kbd> marker, <kbd>B</kbd> region, <kbd>P</kbd> path, <kbd>F</kbd> area, <kbd>T</kbd> label) work on whichever layer is under the pointer. Click a region to select it, then drag it to move it with what is inside. Right click or <kbd>V</kbd> goes back to Select.</div>
      <div class="hint"><b>Buildings with floors</b> (▲▼ beside the marker): click to see their floors spread out. Add floors to any marker in its panel.</div>
      <div class="hint">Drag empty space to turn and tilt, right drag (or Space) to move, wheel to zoom. Double-click a marker or a spot to open it in the normal 2D map.</div>`;
    el.querySelectorAll('[data-show]').forEach(i => i.addEventListener('change', () => { S.show[i.dataset.show] = i.checked; if (!i.checked) freeTex(i.dataset.show); save(); redraw(); }));
    el.querySelector('#st-decor')?.addEventListener('change', e => { S.show.decor = e.target.checked; save(); redraw(); });
    el.querySelector('#st-water')?.addEventListener('change', e => { S.show.water = e.target.checked; save(); redraw(); });
    el.querySelector('#st-haze')?.addEventListener('change', e => { S.show.haze = e.target.checked; save(); redraw(); });
    el.querySelector('#st-cols')?.addEventListener('change', e => { S.show.columns = e.target.checked; save(); redraw(); });
    el.querySelector('#st-dreams')?.addEventListener('change', e => { S.show.dreams = e.target.checked; S.hoverOrb = null; save(); redraw(); });
    el.querySelectorAll('[data-open-dream]').forEach(b => b.addEventListener('click', () => openDream?.(+b.dataset.openDream)));
    el.querySelectorAll('#st-light [data-l]').forEach(b => b.addEventListener('click', () => { S.show.night = b.dataset.l === 'night'; save(); renderPanel(); redraw(); }));
    const gap = el.querySelector('#st-gap');
    gap.addEventListener('input', () => { S.view.gap = +gap.value; redraw(); });
    gap.addEventListener('change', save);
    el.querySelector('#st-terrain').addEventListener('click', () => setTool(true));
    el.querySelector('#st-reset').addEventListener('click', () => { S.focus = null; fit(); save(); renderPanel(); redraw(); });
    el.querySelector('#st-names').addEventListener('click', () => { st.showNames = st.showNames === false; renderPanel(); redraw(); });
    el.querySelector('#st-focus')?.addEventListener('click', () => { const p = placeById(S.sel.id); if (p) focusOn(p); });
    el.querySelector('#st-unfocus')?.addEventListener('click', unfocus);
    el.querySelector('#st-floor-back')?.addEventListener('click', () => { S.sel = { type: 'place', id: S.sel.id }; renderPanel(); redraw(); });
    el.querySelectorAll('[data-open-place]').forEach(b => b.addEventListener('click', () => openInMap({ depth: b.dataset.depth, place_id: +b.dataset.openPlace })));
    el.querySelectorAll('[data-sel-link]').forEach(b => b.addEventListener('click', () => { S.sel = { type: 'link', id: +b.dataset.selLink }; renderPanel(); redraw(); }));
    if (S.sel?.type === 'place') {
      const p = placeById(S.sel.id);
      if (p) bindFloors(el, p, { api, safe, toast, after: async () => { await load(true); renderPanel(); redraw(); } });
    }
    el.querySelectorAll('#st-kind [data-k]').forEach(b => b.addEventListener('click', async () => {
      const l = links.find(x => x.id === S.sel.id);
      if (!l || l.kind === b.dataset.k) return;
      await safe(() => api('linkPlaces', { a: l.a_id, b: l.b_id, kind: b.dataset.k }));
      await load(true); renderPanel(); redraw();
    }));
    el.querySelectorAll('[data-lfloor]').forEach(s => s.addEventListener('change', async () => {
      const l = links.find(x => x.id === S.sel.id);
      if (!l) return;
      const v = s.value === '' ? null : +s.value;
      await safe(() => api('linkPlaces', { a: l.a_id, b: l.b_id, kind: l.kind, [s.dataset.lfloor === 'a' ? 'a_floor' : 'b_floor']: v }));
      await load(true); renderPanel(); redraw();
    }));
    el.querySelector('#st-note')?.addEventListener('change', async e => {
      const l = links.find(x => x.id === S.sel.id);
      if (l) { await safe(() => api('linkPlaces', { a: l.a_id, b: l.b_id, kind: l.kind, note: e.target.value })); await load(true); }
    });
    el.querySelector('#st-del')?.addEventListener('click', async () => {
      await safe(() => api('unlinkPlaces', S.sel.id));
      S.sel = null; await load(true); renderPanel(); redraw();
      toast('Link removed. Ctrl Z brings it back.', false);
    });
  }

  function fit() {
    const w = S.B.x1 - S.B.x0;
    Object.assign(S.view, DEFAULT_VIEW, { px: 0, py: 0 });
    S.view.gap = Math.round(Math.max(30, Math.min(140, w * 0.35)));
    S.view.s = Math.max(0.5, Math.min(10, Math.min(renderer.w * 0.62, renderer.h * 0.95) / (w * 1.25)));
    S.view.py = renderer.h * 0.04;
  }

  return {
    get on() { return S.on; },
    async enter() {
      S.on = true; st.stack = true;
      document.body.classList.add('stack-mode');
      S.sel = null; S.hover = null; S.focus = null;
      redraw(); renderPanel();
      const fresh = !S.fitted;
      if (!(await load())) return;
      if (fresh || !S.view.s) { fit(); S.fitted = true; }
      renderPanel(); redraw();
    },
    exit() {
      if (!S.on) return;
      S.on = false; st.stack = false; S.drag = null; S.focus = null; S.tool.on = false;
      freeTextures(); S.B = null; S.mesh = {}; S.decor = {}; sprites.clear(); ATLAS.next = 0; if (ATLAS.c) { ATLAS.c.width = ATLAS.c.height = 0; ATLAS.c = null; ATLAS.g = null; } resetDecorAtlas(); // give the graphics memory back
      closePop();
      document.body.classList.remove('stack-mode');
      canvas.style.cursor = '';
      onExit?.();
    },
    async reload() { if (S.on && await load(true)) { if (S.sel?.type === 'link' && !allLinks().some(l => l.id === S.sel.id)) S.sel = null; renderPanel(); redraw(); } },
    async rebuild() { if (S.on && await load(false)) { renderPanel(); redraw(); } },
    async modesChanged() { if (!S.on || !S.maps) return; await loadModeLayers(); buildTextures(); redraw(); },
    get boxes() { return S.boxes; },
    get orbs() { return S.orbs; },
    get slabs() { return S.slabs; },
    get tool() { return S.tool; }, setTool, terrainOf: d => S.terrain[d],
    focusOn: id => { const p = placeById(id); if (p) focusOn(p); },
    get focus() { return S.focus; },
    get stats() { return { ...S.stats, q: +S.q.toFixed(2) }; },
    get view() { return S.view; },
    lookAt(x, y, d = 'surface') { S.view.px = 0; S.view.py = 0; const [sx, sy] = proj(x, y, zOf(d)); S.view.px = renderer.w / 2 - sx; S.view.py = renderer.h / 2 - sy; redraw(); },
    panBy(dx, dy) { S.view.px -= dx; S.view.py -= dy; moved(); redraw(); },
    clearSel() { S.sel = null; },
    toScreen: (x, y, d = 'surface') => S.B ? groundPt(d, x, y) : null, // where a map point is on screen (tests, tours)
    draw, renderPanel,
  };
}
