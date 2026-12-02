// Water and roads with some depth, for the all-layers view only. Worked out once per map (not per frame):
// - lakes and seas (water areas) and rivers and streams (water paths) become openings: the ground ends at their
//   edge and the water lies a little lower, with the bank showing on the far side;
// - roads, walls and bridges become ribbons a little above the ground; a bridge path arches over its middle.
// All shapes follow the same smooth curve the 2D map draws through the points.
import { PATH_STYLES, AREA_STYLES } from './styles.js';

// how far below the ground the water lies, in terrain blocks
const SINK = { water: 0.8, deep: 1.3, river: 0.35, stream: 0.2 };
// how far above the ground a path runs; bridges also arch (ARCH: extra height in the middle, at most)
const LIFT = { street: 0.12, avenue: 0.14, bridge: 0.3, skybridge: 0.18, railway: 0.14, wall: 0.7, tunnel: 0.12, passage: 0.1 };
const ARCH = 1.6;
// thin paths that lie flat on the ground: drawn as lines in the all-layers view (and left out of the layer
// picture), so they stay crisp at any zoom
export const FLAT = ['footpath', 'border', 'coastline', 'sealed', 'sightline'];

// the curve the 2D map draws (Catmull-Rom through the points), as a list of points
export function sampleSpline(pts, closed, per = 6) {
  const n = pts.length;
  if (n < 2) return pts.map(p => [...p]);
  const P = i => pts[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  const out = [[...P(0)]], segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    for (let k = 1; k <= per; k++) {
      const t = k / per, u = 1 - t;
      out.push([u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0],
                u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1]]);
    }
  }
  if (closed) out.pop(); // the last point is the first one again
  return out;
}

// a band of the given width along a line, as a closed outline (left side out, right side back)
function ribbon(line, w) {
  const left = [], right = [], h = w / 2;
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    left.push([line[i][0] - dy * h, line[i][1] + dx * h]);
    right.push([line[i][0] + dy * h, line[i][1] - dx * h]);
  }
  return [...left, ...right.reverse()];
}

function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// For each edge: which way is out of the water (so the bank's face looking into the water can be found).
function edges(outline) {
  let area = 0;
  for (let i = 0; i < outline.length; i++) { const [x1, y1] = outline[i], [x2, y2] = outline[(i + 1) % outline.length]; area += x1 * y2 - x2 * y1; }
  const sgn = area > 0 ? 1 : -1, out = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    // the normal pointing into the water
    out.push({ a, b, n: [-dy / l * sgn, dx / l * sgn], mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 });
  }
  return out;
}

export function buildWater(map) {
  const bodies = [], roads = [];
  for (const o of map.objects ?? []) {
    const pts = o.geometry?.points;
    if (!pts) continue;
    if (o.kind === 'water' && pts.length >= 3 && SINK[o.style ?? 'water']) {
      const outline = sampleSpline(pts, true, 5);
      bodies.push({ outline, depth: SINK[o.style ?? 'water'], color: AREA_STYLES[o.style]?.fill ?? '#DCEAF4', edges: edges(outline), bbox: bboxOf(outline) });
    } else if (o.kind === 'path' && pts.length >= 2 && SINK[o.style]) {
      const line = sampleSpline(pts, false, 5), outline = ribbon(line, PATH_STYLES[o.style].layers[0].w);
      bodies.push({ outline, depth: SINK[o.style], color: PATH_STYLES[o.style].layers[0].c, edges: edges(outline), bbox: bboxOf(outline), river: true, line, w: PATH_STYLES[o.style].layers[0].w });
    }
  }
  // lakes first, then rivers on top of them
  bodies.sort((a, b) => (a.river ? 1 : 0) - (b.river ? 1 : 0));
  for (const o of map.objects ?? []) {
    const pts = o.geometry?.points;
    const flat = FLAT.includes(o.style);
    if (o.kind !== 'path' || !pts || pts.length < 2 || !(o.style in LIFT || flat)) continue;
    const line = sampleSpline(pts, false, 6);
    let total = 0; const at = [0];
    for (let i = 1; i < line.length; i++) { total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]); at.push(total); }
    const arch = o.style === 'bridge' ? Math.min(ARCH, total * 0.08) : 0;
    // how high each point runs above the ground, and how deep the water is under it (for the shadow)
    const lift = at.map(s => (flat ? 0.03 : LIFT[o.style]) + arch * Math.sin(Math.PI * (total ? s / total : 0)));
    const under = line.map(([x, y]) => { let d = 0; for (const b of bodies) if (x >= b.bbox[0] && x <= b.bbox[2] && y >= b.bbox[1] && y <= b.bbox[3] && inPoly(x, y, b.outline)) d = Math.max(d, b.depth); return d; });
    roads.push({ line, lift, under, style: PATH_STYLES[o.style], wall: o.style === 'wall', flat, bbox: bboxOf(line) });
  }
  return { bodies, roads };
}

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}
