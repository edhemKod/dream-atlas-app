// Canvas renderer for the infinite map. World units are grid cells (0..400); the camera maps them to pixels.
import { glyphName, glyphPath, drawGlyph, GROUP_COLOR, PIN_COLOR, PIN_MARK, PATH_STYLES, AREA_STYLES, regionColors, DEPTH_BG } from './styles.js';
import { moodColor, cellFill } from './modes.js';
import { drawRelief } from './relief.js';

const WORLD = 400;
const FONT = 'Inter, "Segoe UI", system-ui, sans-serif';

// Catmull-Rom spline through points -> canvas path (open or closed).
export function splinePath(ctx, pts, closed, toS) {
  const n = pts.length;
  if (n < 2) return;
  const P = i => toS(pts[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))]);
  const first = P(0);
  ctx.moveTo(first[0], first[1]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    ctx.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
                      p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
  if (closed) ctx.closePath();
}

// the box around an area's or path's points (a spline stays close to its points; a little margin covers the rest).
// Worked out each frame: points get moved in place while editing, and a few dozen points cost next to nothing.
function objBox(o) {
  const pts = o.geometry?.points;
  if (!pts?.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0 - 3, y0 - 3, x1 + 3, y1 + 3];
}
export function buildRegionCache(region) {
  const set = new Set(region.cells.map(([x, y]) => x * 1000 + y));
  const edges = [];
  let sx = 0, sy = 0;
  for (const [x, y] of region.cells) {
    sx += x; sy += y;
    if (!set.has((x - 1) * 1000 + y)) edges.push(x, y, x, y + 1);
    if (!set.has((x + 1) * 1000 + y)) edges.push(x + 1, y, x + 1, y + 1);
    if (!set.has(x * 1000 + y - 1)) edges.push(x, y, x + 1, y);
    if (!set.has(x * 1000 + y + 1)) edges.push(x, y + 1, x + 1, y + 1);
  }
  const n = region.cells.length || 1;
  let top = Infinity;
  for (const [, y] of region.cells) if (y < top) top = y;
  return { set, edges, cx: sx / n + 0.5, cy: sy / n + 0.5, top };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false }); // opaque: cheaper to put on screen
    this.w = 0; this.h = 0; this.dpr = 1;
    this.fog = null;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
  }

  toS(cam, x, y) { return [(x - cam.x) * cam.s + this.w / 2, (y - cam.y) * cam.s + this.h / 2]; }
  toW(cam, sx, sy) { return [(sx - this.w / 2) / cam.s + cam.x, (sy - this.h / 2) / cam.s + cam.y]; }

  fogPattern() {
    if (this.fog) return this.fog;
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    const g = c.getContext('2d');
    g.fillStyle = '#DEDBD4';
    g.beginPath(); g.arc(2, 2, 0.9, 0, Math.PI * 2); g.fill();
    this.fog = this.ctx.createPattern(c, 'repeat');
    return this.fog;
  }

  // Light textures for some terrain: concrete slabs, ash and charred stumps, mud ripples.
  texture(name) {
    this.textures ??= {};
    if (this.textures[name] !== undefined) return this.textures[name];
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    if (name === 'slabs') {
      c.width = c.height = 22; g.strokeStyle = 'rgba(150,146,138,0.35)'; g.lineWidth = 1;
      g.strokeRect(0.5, 0.5, 22, 22); g.beginPath(); g.moveTo(11.5, 0); g.lineTo(11.5, 11); g.stroke();
    } else if (name === 'ash') {
      c.width = c.height = 14; g.fillStyle = 'rgba(90,78,70,0.45)';
      g.fillRect(3, 3, 1.2, 4); g.fillRect(10, 9, 1.2, 3.5); g.beginPath(); g.arc(9, 3, 0.8, 0, Math.PI * 2); g.arc(4, 11, 0.7, 0, Math.PI * 2); g.fill();
    } else if (name === 'mud') {
      c.width = 16; c.height = 10; g.strokeStyle = 'rgba(150,120,85,0.4)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(1, 4); g.quadraticCurveTo(4, 2, 7, 4); g.moveTo(9, 8); g.quadraticCurveTo(12, 6, 15, 8); g.stroke();
    } else if (name === 'furrows') {
      c.width = c.height = 12; g.strokeStyle = 'rgba(160,165,95,0.45)'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(0, 12); g.lineTo(12, 0); g.moveTo(-6, 6); g.lineTo(6, -6); g.moveTo(6, 18); g.lineTo(18, 6); g.stroke();
    } else { this.textures[name] = null; return null; }
    return (this.textures[name] = this.ctx.createPattern(c, 'repeat'));
  }

  draw(st) {
    const { ctx } = this, cam = st.cam, s = cam.s;
    const toS = p => this.toS(cam, p[0], p[1]);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.fillStyle = '#ECEBE7';
    ctx.fillRect(0, 0, this.w, this.h);
    const [wx0, wy0] = this.toS(cam, 0, 0), [wx1, wy1] = this.toS(cam, WORLD, WORLD);
    ctx.fillStyle = DEPTH_BG[st.depth];
    ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
    if (!st.map) return;
    const [vx0, vy0] = this.toW(cam, 0, 0), [vx1, vy1] = this.toW(cam, this.w, this.h);
    const inView = (x, y, m = 2) => x >= vx0 - m && x <= vx1 + m && y >= vy0 - m && y <= vy1 + m;
    // areas and paths wholly off screen are skipped (their box is worked out once per shape)
    const boxInView = o => { const b = objBox(o); return b && b[2] >= vx0 - 3 && b[0] <= vx1 + 3 && b[3] >= vy0 - 3 && b[1] <= vy1 + 3; };

    if (st.ghost && st.depth !== 'surface') this.drawGhost(st, inView);

    // areas: water, terrain, fog
    for (const o of st.map.objects) {
      if (!['water', 'terrain', 'fog', 'land'].includes(o.kind)) continue;
      const style = AREA_STYLES[o.style] ?? AREA_STYLES.meadow;
      const pts = o.geometry?.points ?? [];
      if (pts.length < 3 || !boxInView(o)) continue;
      ctx.beginPath(); splinePath(ctx, pts, true, toS);
      ctx.fillStyle = style.fill === 'fog' ? this.fogPattern() : style.fill;
      ctx.fill();
      const tex = style.texture && this.texture(style.texture);
      if (tex) { ctx.fillStyle = tex; ctx.fill(); }
      if (style.shore) { ctx.strokeStyle = style.shore; ctx.lineWidth = Math.max(2, 0.5 * s); ctx.stroke(); }
      ctx.strokeStyle = style.stroke; ctx.lineWidth = style.wall ? Math.max(1.5, style.wall * s) : 1; ctx.stroke();
    }

    // terrain height (made in the all-layers view): tint, hill shading and contour lines, under everything else
    if (st.showRelief !== false && st.relief) drawRelief(ctx, st.relief, toS, s);

    // regions
    for (const r of st.map.regions) {
      const cache = st.regionCache.get(r.id);
      if (!cache || !r.cells.length) continue;
      const [fill, line] = regionColors(r.color);
      ctx.beginPath();
      for (const [x, y] of r.cells) {
        if (!inView(x, y)) continue;
        const [px, py] = this.toS(cam, x, y);
        ctx.rect(px, py, s + 0.6, s + 0.6);
      }
      ctx.fillStyle = fill; ctx.globalAlpha = 0.35; ctx.fill(); ctx.globalAlpha = 1;
      const selected = (st.selection?.type === 'region' && st.selection.id === r.id) || st.multi?.regions.has(r.id);
      ctx.beginPath();
      const e = cache.edges;
      for (let i = 0; i < e.length; i += 4) {
        const [a, b] = this.toS(cam, e[i], e[i + 1]), [c, d] = this.toS(cam, e[i + 2], e[i + 3]);
        ctx.moveTo(a, b); ctx.lineTo(c, d);
      }
      ctx.strokeStyle = selected ? '#7A76C9' : line; ctx.lineWidth = selected ? 2 : 1.2; ctx.stroke();
    }

    // map modes: wash the terrain out, then colour the cells
    if (st.mode && st.mode !== 'terrain' && st.modeAgg) {
      ctx.fillStyle = 'rgba(247,246,243,0.62)';
      ctx.fillRect(wx0, wy0, wx1 - wx0, wy1 - wy0);
      if (st.mode === 'quadrants') this.drawQuadrantMode(st, wx0, wy0, wx1, wy1);
      else if (st.modeLayer) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(st.modeLayer, wx0, wy0, wx1 - wx0, wy1 - wy0);
        ctx.imageSmoothingEnabled = true;
      }
    }
    if (st.selection?.type === 'cell') {
      const [px, py] = this.toS(cam, st.selection.x, st.selection.y);
      ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 2; ctx.strokeRect(px, py, s, s);
    }

    // grid
    if (st.showGrid) {
      const minor = s >= 6 && st.gridMinor !== false, major = s >= 1.2;
      ctx.beginPath();
      const x0 = Math.max(0, Math.floor(vx0)), x1 = Math.min(WORLD, Math.ceil(vx1));
      const y0 = Math.max(0, Math.floor(vy0)), y1 = Math.min(WORLD, Math.ceil(vy1));
      if (minor) {
        for (let x = x0; x <= x1; x++) { if (x % 10) { const [px] = this.toS(cam, x, 0); ctx.moveTo(px, Math.max(wy0, 0)); ctx.lineTo(px, Math.min(wy1, this.h)); } }
        for (let y = y0; y <= y1; y++) { if (y % 10) { const [, py] = this.toS(cam, 0, y); ctx.moveTo(Math.max(wx0, 0), py); ctx.lineTo(Math.min(wx1, this.w), py); } }
        ctx.strokeStyle = `rgba(150,140,120,${Math.min(0.16, (s - 6) / 60 + 0.06)})`; ctx.lineWidth = 1; ctx.stroke();
      }
      if (major) {
        ctx.beginPath();
        for (let x = Math.ceil(x0 / 10) * 10; x <= x1; x += 10) { const [px] = this.toS(cam, x, 0); ctx.moveTo(px, Math.max(wy0, 0)); ctx.lineTo(px, Math.min(wy1, this.h)); }
        for (let y = Math.ceil(y0 / 10) * 10; y <= y1; y += 10) { const [, py] = this.toS(cam, 0, y); ctx.moveTo(Math.max(wx0, 0), py); ctx.lineTo(Math.min(wx1, this.w), py); }
        ctx.strokeStyle = 'rgba(150,140,120,0.18)'; ctx.lineWidth = 1; ctx.stroke();
      }
    }
    ctx.strokeStyle = '#DCD9D1'; ctx.lineWidth = 1; ctx.strokeRect(wx0, wy0, wx1 - wx0, wy1 - wy0);

    // paths
    for (const o of st.map.objects) {
      if (o.kind !== 'path' || !boxInView(o)) continue;
      this.strokePath(o.geometry?.points ?? [], PATH_STYLES[o.style] ?? PATH_STYLES.street, s, toS);
      if (o.props?.name && s >= 3) this.pathLabel(o, toS);
    }

    // quadrants around the birth house
    if (st.showQuadrants) {
      const [ox, oy] = this.toS(cam, st.map.origin.x, st.map.origin.y);
      ctx.save();
      ctx.setLineDash([4, 6]); ctx.strokeStyle = '#D3D0C8'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(ox, wy0); ctx.lineTo(ox, wy1); ctx.moveTo(wx0, oy); ctx.lineTo(wx1, oy); ctx.stroke();
      ctx.setLineDash([]);
      if (st.mode === 'quadrants') { ctx.restore(); } else {
      ctx.font = `600 11px ${FONT}`; ctx.fillStyle = '#B9B6AE';
      if ('letterSpacing' in ctx) ctx.letterSpacing = '1.5px';
      const d = 44;
      ctx.textAlign = 'right'; ctx.fillText('NW', ox - d, oy - 14); ctx.fillText('SW', ox - d, oy + 44);
      ctx.textAlign = 'left'; ctx.fillText('NE', ox + d, oy - 14); ctx.fillText('SE', ox + d, oy + 44);
      ctx.restore(); }
    }

    // region labels
    ctx.save();
    ctx.textAlign = 'center'; ctx.font = `600 10.5px ${FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1.2px';
    for (const r of st.map.regions) {
      const cache = st.regionCache.get(r.id);
      if (!cache || !r.cells.length || s * Math.sqrt(r.cells.length) < 46) continue;
      const [px, py] = this.toS(cam, cache.cx, cache.top);
      ctx.fillStyle = regionColors(r.color)[2];
      const label = r.name.toUpperCase();
      this.halo(label, px, py - 6, 'rgba(255,255,255,0.8)');
      // dreams placed on the region itself (not on a marker inside it): a red count beside the name
      if (r.region_dreams > 0) {
        const txt = String(r.region_dreams), w = ctx.measureText(label).width;
        ctx.save();
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
        ctx.font = `600 10px ${FONT}`;
        const rad = Math.max(8, ctx.measureText(txt).width / 2 + 4), cx = px + w / 2 + rad + 4, cy = py - 9.5;
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fillStyle = '#E5484D'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, cx, cy + 0.5);
        ctx.restore();
      }
    }
    ctx.restore();

    // text labels
    for (const o of st.map.objects) {
      if (o.kind !== 'label') continue;
      const [x, y] = o.geometry?.point ?? [0, 0];
      if (!inView(x, y, 10)) continue;
      const [px, py] = this.toS(cam, x, y);
      const size = Math.max(10, Math.min(30, (o.props?.size ?? 1.2) * s));
      ctx.save();
      ctx.font = `500 ${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = o.props?.color ?? '#6B6F76';
      this.halo(o.props?.text ?? 'Label', px, py + size / 3, 'rgba(255,255,255,0.75)');
      if ((st.selection?.type === 'object' && st.selection.id === o.id) || st.multi?.objects.has(o.id)) {
        const w = ctx.measureText(o.props?.text ?? 'Label').width;
        ctx.strokeStyle = '#7A76C9'; ctx.setLineDash([3, 3]); ctx.strokeRect(px - w / 2 - 4, py - size / 2 - 2, w + 8, size + 4);
      }
      ctx.restore();
    }

    // loose dream cells
    for (const c of st.map.dream_cells) {
      if (!inView(c.x, c.y)) continue;
      const [px, py] = this.toS(cam, c.x + 0.5, c.y + 0.5);
      ctx.beginPath(); ctx.arc(px, py, Math.max(3, Math.min(6, s * 0.25)), 0, Math.PI * 2);
      ctx.fillStyle = '#B9B5F2'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    }

    // links between places: dotted for "the same place seen elsewhere", dashed for a dream tunnel
    for (const l of st.map.links ?? []) {
      if (l.a_depth !== st.depth || l.b_depth !== st.depth) continue;
      const dragged = id => (st.drag?.type === 'place' && st.drag.id === id ? st.drag : null);
      const da = dragged(l.a_id), db = dragged(l.b_id);
      const [ax, ay] = this.toS(cam, da ? da.x : l.a_x, da ? da.y : l.a_y), [bx, by] = this.toS(cam, db ? db.x : l.b_x, db ? db.y : l.b_y);
      const mx = (ax + bx) / 2, my = (ay + by) / 2, len = Math.hypot(bx - ax, by - ay) || 1;
      const bend = Math.min(80, len * 0.18), cx = mx - (by - ay) / len * bend, cy = my + (bx - ax) / len * bend;
      const sel = st.selection?.type === 'place' && (st.selection.id === l.a_id || st.selection.id === l.b_id);
      ctx.save();
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(cx, cy, bx, by);
      ctx.lineCap = 'round';
      if (l.kind === 'tunnel') { ctx.strokeStyle = sel ? '#6A64B8' : 'rgba(106,100,184,0.55)'; ctx.lineWidth = sel ? 2.5 : 2; ctx.setLineDash([7, 5]); }
      else { ctx.strokeStyle = sel ? '#9A6BB0' : 'rgba(154,107,176,0.5)'; ctx.lineWidth = sel ? 2.2 : 1.6; ctx.setLineDash([1.5, 5]); }
      ctx.stroke(); ctx.restore();
    }

    // places
    const showLabels = st.showNames !== false;
    const labels = [];
    for (const p of st.map.places) {
      if (!inView(p.x, p.y, 3)) continue;
      const drag = st.drag?.type === 'place' && st.drag.id === p.id ? st.drag : null;
      this.drawPlace(p, drag ? drag.x : p.x, drag ? drag.y : p.y, st, showLabels, labels);
    }
    this.drawPlaceLabels(labels);
    if (st.mode === 'quadrants' && st.modeAgg) this.drawQuadrantLabels(st);

    // selection handles for paths and areas
    if (st.selection?.type === 'object') {
      const o = st.map.objects.find(x => x.id === st.selection.id);
      if (o && o.geometry?.points) {
        const pts = o.geometry.points;
        ctx.beginPath(); splinePath(ctx, pts, o.kind !== 'path', toS);
        ctx.strokeStyle = '#7A76C9'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
        for (const pt of pts) {
          const [px, py] = toS(pt);
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 1.5;
          ctx.fillRect(px - 4, py - 4, 8, 8); ctx.strokeRect(px - 4, py - 4, 8, 8);
        }
      }
    }

    // box selection: outline every path and area in it (no point handles, they move as a whole)
    if (st.multi) {
      ctx.save(); ctx.strokeStyle = '#7A76C9'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
      for (const o of st.map.objects) {
        if (!st.multi.objects.has(o.id) || !o.geometry?.points) continue;
        ctx.beginPath(); splinePath(ctx, o.geometry.points, o.kind !== 'path', toS); ctx.stroke();
      }
      ctx.restore();
    }
    if (st.drag?.type === 'marquee' && st.drag.moved) {
      const d = st.drag, x = Math.min(d.sx, d.ex), y = Math.min(d.sy, d.ey), w = Math.abs(d.ex - d.sx), h = Math.abs(d.ey - d.sy);
      ctx.save(); ctx.fillStyle = 'rgba(122,118,201,0.10)'; ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#7A76C9'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.strokeRect(x + 0.5, y + 0.5, w, h); ctx.restore();
    }

    this.drawOverlay(st, toS);
  }

  strokePath(pts, style, s, toS) {
    if (pts.length < 2) return;
    const { ctx } = this;
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const l of style.layers) {
      ctx.beginPath(); splinePath(ctx, pts, false, toS);
      ctx.strokeStyle = l.c; ctx.lineWidth = Math.max(l.dash ? 1.2 : 1.5, l.w * s);
      ctx.setLineDash(l.dash ? l.dash.map(d => Math.max(2, d * s)) : []);
      ctx.stroke();
    }
    ctx.restore();
  }

  pathLabel(o, toS) {
    const pts = o.geometry.points, mid = Math.floor((pts.length - 1) / 2);
    const a = toS(pts[mid]), b = toS(pts[Math.min(pts.length - 1, mid + 1)]);
    let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
    const { ctx } = this;
    ctx.save(); ctx.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); ctx.rotate(ang);
    ctx.font = `italic 500 11px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = o.style === 'river' || o.style === 'stream' || o.style === 'coastline' ? '#5A87A8' : '#7D8290';
    this.halo(o.props.name, 0, -6, 'rgba(255,255,255,0.8)');
    ctx.restore();
  }

  drawQuadrantMode(st, wx0, wy0, wx1, wy1) {
    const { ctx } = this, cam = st.cam, agg = st.modeAgg;
    const [ox, oy] = this.toS(cam, st.map.origin.x, st.map.origin.y);
    const rects = { NW: [wx0, wy0, ox, oy], NE: [ox, wy0, wx1, oy], SW: [wx0, oy, ox, wy1], SE: [ox, oy, wx1, wy1] };
    const max = Math.max(1, ...Object.values(agg.quads).map(q => q.n));
    for (const [q, [x0, y0, x1, y1]] of Object.entries(rects)) {
      const s = agg.quads[q];
      if (!s) continue;
      const c = moodColor(s);
      ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${(0.22 + 0.4 * s.n / max).toFixed(3)})`;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    const cq = agg.quads.C;
    const r = Math.max(10, 2.5 * cam.s);
    if (cq) { const c = moodColor(cq); ctx.beginPath(); ctx.arc(ox, oy, r, 0, Math.PI * 2); ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},0.85)`; ctx.fill(); }
  }

  // The surface drawn faintly under the underground or high elevation, so you can see what lies above or below.
  // Doors on the surface that lead to this depth are marked clearly: that is where the two layers meet.
  drawGhost(st, inView) {
    const { ctx } = this, cam = st.cam, s = cam.s, g = st.ghost;
    const toS = p => this.toS(cam, p[0], p[1]);
    ctx.save();
    ctx.globalAlpha = st.depth === 'underground' ? 0.32 : 0.4;
    for (const o of g.objects) {
      const pts = o.geometry?.points ?? [];
      if (['water', 'terrain', 'fog', 'land'].includes(o.kind) && pts.length >= 3) {
        const style = AREA_STYLES[o.style] ?? AREA_STYLES.meadow;
        ctx.beginPath(); splinePath(ctx, pts, true, toS);
        ctx.fillStyle = style.fill === 'fog' ? '#E4E1DA' : style.fill; ctx.fill();
      } else if (o.kind === 'path' && pts.length >= 2) {
        const style = PATH_STYLES[o.style] ?? PATH_STYLES.street;
        ctx.beginPath(); splinePath(ctx, pts, false, toS);
        ctx.strokeStyle = style.layers[0].c; ctx.lineWidth = Math.max(1, style.layers[0].w * s * 0.8); ctx.stroke();
      }
    }
    for (const r of g.regions) {
      ctx.beginPath();
      for (const [x, y] of r.cells) { if (!inView(x, y)) continue; const [px, py] = this.toS(cam, x, y); ctx.rect(px, py, s + 0.5, s + 0.5); }
      ctx.fillStyle = regionColors(r.color)[0]; ctx.fill();
    }
    ctx.globalAlpha = st.depth === 'underground' ? 0.5 : 0.6;
    for (const p of g.places) {
      if (!inView(p.x, p.y)) continue;
      const [px, py] = this.toS(cam, p.x, p.y);
      ctx.beginPath(); ctx.arc(px, py, Math.max(2.5, s * 0.35), 0, Math.PI * 2); ctx.fillStyle = '#A7A3B5'; ctx.fill();
      if (s >= 6 && st.showNames !== false) { ctx.font = `500 10.5px ${FONT}`; ctx.fillStyle = '#8D8A98'; ctx.textAlign = 'center'; ctx.fillText(p.name, px, py + 13); }
    }
    ctx.restore();
    for (const p of g.places) {
      if (!p.doors.includes(st.depth) || !inView(p.x, p.y)) continue;
      const [px, py] = this.toS(cam, p.x, p.y);
      const r = Math.max(9, s * 1.1);
      ctx.save();
      ctx.setLineDash([3, 3]); ctx.strokeStyle = st.depth === 'underground' ? '#8E78C8' : '#5FA3C0'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 10.5px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = st.depth === 'underground' ? '#6E5AA8' : '#3F7F9C';
      this.halo(`${st.depth === 'underground' ? '↓' : '↑'} ${p.name}`, px, py - r - 5, 'rgba(255,255,255,0.85)');
      ctx.restore();
    }
  }

  drawQuadrantLabels(st) {
    const { ctx } = this, cam = st.cam, agg = st.modeAgg;
    const [ox, oy] = this.toS(cam, st.map.origin.x, st.map.origin.y);
    const [wx0, wy0] = this.toS(cam, 0, 0), [wx1, wy1] = this.toS(cam, WORLD, WORLD);
    const vx0 = Math.max(wx0, 0), vy0 = Math.max(wy0, 0), vx1 = Math.min(wx1, this.w), vy1 = Math.min(wy1, this.h);
    const centre = (a, b) => (a + b) / 2;
    const spots = {
      NW: [centre(vx0, Math.min(ox, vx1)), centre(vy0, Math.min(oy, vy1))], NE: [centre(Math.max(ox, vx0), vx1), centre(vy0, Math.min(oy, vy1))],
      SW: [centre(vx0, Math.min(ox, vx1)), centre(Math.max(oy, vy0), vy1)], SE: [centre(Math.max(ox, vx0), vx1), centre(Math.max(oy, vy0), vy1)],
    };
    ctx.save();
    for (const [q, [x, y]] of Object.entries(spots)) {
      const inQ = (q[1] === 'W' ? x < ox : x > ox) && (q[0] === 'N' ? y < oy : y > oy);
      if (!inQ) continue;
      const s = agg.quads[q];
      const line = s ? `${s.n} dream${s.n === 1 ? '' : 's'} · ${s.positive} positive · ${s.negative} negative${s.lucid ? ` · ${s.lucid} lucid` : ''}` : 'no dreams';
      ctx.textAlign = 'center';
      ctx.font = `600 22px ${FONT}`; ctx.fillStyle = 'rgba(60,63,69,0.75)';
      this.halo(q, x, y, 'rgba(255,255,255,0.85)');
      ctx.font = `500 12px ${FONT}`; ctx.fillStyle = '#5B5F66';
      this.halo(line, x, y + 20, 'rgba(255,255,255,0.9)');
    }
    const cq = agg.quads.C;
    if (cq) {
      ctx.textAlign = 'center'; ctx.font = `500 11.5px ${FONT}`; ctx.fillStyle = '#5B5F66';
      this.halo(`C · ${cq.n} dream${cq.n === 1 ? '' : 's'}`, ox, oy - Math.max(10, 2.5 * cam.s) - 22, 'rgba(255,255,255,0.9)');
    }
    ctx.restore();
  }

  halo(text, x, y, color) {
    const { ctx } = this, fill = ctx.fillStyle;
    ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y);
  }

  // Names like "Forest 13" (the marker type plus a number) are what the app gave a stamp, not a real name.
  // A lone "Paradise" or "Labyrinth" still says something, so the bare type name is hidden only when there
  // are several of that kind on the map (then it's just one of "Forest", "Forest 2", "Forest 3"...).
  isDefaultName(p, places) {
    if (p.kind === 'birth_house') return false;
    const k = (p.kind_label ?? '').trim().toLowerCase(), n = (p.name ?? '').trim().toLowerCase();
    if (!n) return true;
    if (n.startsWith(k + ' ') && /^\d+$/.test(n.slice(k.length + 1))) return true;
    return n === k && (places ?? []).filter(o => o.kind === p.kind).length > 1;
  }

  // Place names are drawn last, most important first, and a name that would overlap one already drawn is left
  // out (zoom in to see it). Order: selected, birth house, names you gave, type names, then dreams and length.
  drawPlaceLabels(labels) {
    const { ctx } = this;
    ctx.font = `500 11.5px ${FONT}`; ctx.textAlign = 'center';
    const taken = [];
    labels.sort((a, b) => b.prio - a.prio);
    for (const l of labels) {
      const w = ctx.measureText(l.text).width + 6, box = { x0: l.x - w / 2, x1: l.x + w / 2, y0: l.y - 11, y1: l.y + 4 };
      if (!l.selected && taken.some(t => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0)) continue;
      taken.push(box);
      ctx.fillStyle = l.selected ? '#2B2A5A' : '#3C3F45';
      this.halo(l.text, l.x, l.y, 'rgba(255,255,255,0.85)');
    }
  }

  drawPlace(p, x, y, st, showLabels, labels) {
    const label = (ly, selected) => {
      const auto = this.isDefaultName(p, st.map.places);
      if (!selected && (!showLabels || auto)) return;
      // names you gave beat bare type names ("Paradise"); then more dreams; then the longer, more telling name
      const own = !(p.name ?? '').toLowerCase().startsWith((p.kind_label ?? '').toLowerCase());
      const prio = selected ? 1e6 : p.kind === 'birth_house' ? 1e5 : (own ? 5000 : 1000) + (p.dreams ?? 0) * 50 + Math.min(40, (p.name ?? '').length);
      if (labels) labels.push({ text: p.name, x: px, y: ly, selected, prio });
      else { ctx.font = `500 11.5px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = selected ? '#2B2A5A' : '#3C3F45'; this.halo(p.name, px, ly, 'rgba(255,255,255,0.85)'); }
    };
    const { ctx } = this, s = st.cam.s;
    const [px, py] = this.toS(st.cam, x, y);
    const group = p.kind_attrs.group ?? 'dream';
    const selected = (st.selection?.type === 'place' && st.selection.id === p.id) || !!st.multi?.places.has(p.id);
    const birth = p.kind === 'birth_house';
    if (group === 'annotation') {
      const r = Math.max(PIN_MARK[p.kind] ? 6 : 4, Math.min(8, s * 0.35));
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = PIN_COLOR[p.kind] ?? '#9AA0AA'; ctx.fill();
      ctx.strokeStyle = selected ? '#2B2A5A' : '#fff'; ctx.lineWidth = selected ? 2.5 : 2; ctx.stroke();
      if (PIN_MARK[p.kind]) { ctx.font = `700 ${Math.round(r * 1.6)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.fillText(PIN_MARK[p.kind], px, py + 0.5); ctx.textBaseline = 'alphabetic'; }
      label(py + r + 13, selected);
      return;
    }
    if (s < 1.6 && !selected && !birth) {
      ctx.beginPath(); ctx.arc(px, py, 2.5, 0, Math.PI * 2); ctx.fillStyle = GROUP_COLOR[group]; ctx.fill();
      return;
    }
    const t = Math.max(22, Math.min(32, s * 1.6));
    // In a map mode, a place's own cell is hidden under its marker: show its colour as a halo instead.
    if (st.modeLayer && st.modeAgg) {
      const c = st.modeAgg.cells.get(Math.floor(x) * 400 + Math.floor(y));
      const f = c && cellFill(st.mode, c, st.modeAgg.maxN, st.modeExtra);
      if (f) { ctx.beginPath(); ctx.arc(px, py, t * 0.95, 0, Math.PI * 2); ctx.fillStyle = f; ctx.fill(); }
    }
    ctx.save();
    ctx.shadowColor = 'rgba(30,30,40,0.08)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1;
    ctx.beginPath(); ctx.roundRect(px - t / 2, py - t / 2, t, t, t * 0.28);
    ctx.fillStyle = '#fff'; ctx.fill(); ctx.restore();
    ctx.beginPath(); ctx.roundRect(px - t / 2, py - t / 2, t, t, t * 0.28);
    ctx.strokeStyle = selected ? '#6A64B8' : birth ? '#C9C6F5' : '#E2E0DB'; ctx.lineWidth = selected || birth ? 2 : 1; ctx.stroke();
    const g = t * 0.62;
    ctx.save(); ctx.translate(px - g / 2, py - g / 2); ctx.scale(g / 16, g / 16);
    ctx.strokeStyle = birth ? '#6A64B8' : GROUP_COLOR[group]; ctx.lineWidth = 1.45; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    drawGlyph(ctx, p.kind, group, st.kindByCode?.[p.kind]?.label ?? p.kind_label);
    ctx.restore();
    // doors and dream count
    let bx = px + t / 2 - 1;
    for (const d of p.doors) {
      ctx.beginPath(); ctx.arc(bx, py - t / 2 + 1, 4, 0, Math.PI * 2);
      ctx.fillStyle = d === 'high' ? '#BFE6EA' : d === 'underground' ? '#D9CCF2' : '#F1EDE4'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      bx -= 9;
    }
    if (p.dreams > 0 && s >= 3) {
      const txt = String(p.dreams);
      ctx.font = `600 10px ${FONT}`;
      const w = Math.max(14, ctx.measureText(txt).width + 8);
      ctx.beginPath(); ctx.roundRect(px + t / 2 - w + 4, py + t / 2 - 7, w, 14, 7);
      ctx.fillStyle = '#2B2A5A'; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(txt, px + t / 2 - w / 2 + 4, py + t / 2 + 3.5);
    }
    label(py + t / 2 + 14, selected);
  }

  drawOverlay(st, toS) {
    const { ctx } = this, s = st.cam.s;
    const h = st.hover;
    if (!h) return;
    if (st.tool === 'region' && !st.assigning) {
      const r = st.brush, half = Math.floor(r / 2);
      const cx = Math.floor(h[0]), cy = Math.floor(h[1]);
      const [px, py] = this.toS(st.cam, cx - half, cy - half);
      ctx.strokeStyle = st.erasing ? '#E59AA8' : '#7A76C9'; ctx.lineWidth = 1.5; ctx.setLineDash([3, 3]);
      ctx.strokeRect(px, py, r * s, r * s); ctx.setLineDash([]);
    }
    if (st.tool === 'stamp' && st.stampKind && !st.assigning) {
      const [px, py] = toS(h);
      ctx.globalAlpha = 0.55;
      ctx.beginPath(); ctx.roundRect(px - 12, py - 12, 24, 24, 7); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.strokeStyle = '#7A76C9'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if ((st.tool === 'path' || st.tool === 'area') && st.draft.length) {
      const pts = [...st.draft, h];
      if (st.tool === 'path') this.strokePath(pts, PATH_STYLES[st.pathStyle] ?? PATH_STYLES.street, s, toS);
      else {
        const style = AREA_STYLES[st.areaStyle] ?? AREA_STYLES.water;
        ctx.beginPath(); splinePath(ctx, pts, true, toS);
        ctx.fillStyle = style.fill === 'fog' ? this.fogPattern() : style.fill; ctx.globalAlpha = 0.8; ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = style.stroke; ctx.stroke();
      }
      for (const pt of st.draft) {
        const [px, py] = toS(pt);
        ctx.fillStyle = '#fff'; ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    if (st.assigning) {
      const cx = Math.floor(h[0]), cy = Math.floor(h[1]);
      const [px, py] = this.toS(st.cam, cx, cy);
      ctx.strokeStyle = '#6A64B8'; ctx.lineWidth = 2; ctx.strokeRect(px, py, s, s);
    }
  }
}
