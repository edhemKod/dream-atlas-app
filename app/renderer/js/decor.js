// What areas grow in the all-layers view: trees in woodland, bare trunks in a burned forest, low concrete blocks,
// boulders on rock, hay in the fields, tufts in a meadow, clouds over unexplored fog. Nothing is drawn by hand:
// each area style has a recipe, and the spots are picked once from a seed made of the area itself, so the same
// tree always stands in the same place. Small things are pictures from one shared atlas; blocks are real boxes.

// a small, fast random generator with a fixed seed (mulberry32)
function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// spacing: one thing per `step` cells on a jittered grid; size in cells (width, height); kinds: sprite variants
const RECIPES = {
  woods:    { step: 1.6, sprites: ['tree1', 'tree2', 'tree3', 'pine'], w: [1.1, 1.8], h: [1.6, 2.8] },
  burned:   { step: 2.4, sprites: ['dead1', 'dead2', 'stump'], w: [0.9, 1.4], h: [1.4, 2.4] },
  rock:     { step: 3.2, sprites: ['rock1', 'rock2'], w: [0.8, 1.6], h: [0.6, 1.1] },
  meadow:   { step: 2.6, sprites: ['tuft'], w: [0.6, 0.9], h: [0.4, 0.6] },
  fields:   { step: 6.5, sprites: ['hay'], w: [0.9, 1.2], h: [0.7, 0.9] },
  sand:     { step: 7, sprites: ['shrub'], w: [0.6, 0.9], h: [0.5, 0.7] },
  fog:      { step: 7, sprites: ['cloud'], w: [3, 5], h: [1.6, 2.6], float: [3, 7] },
  cloud:    { step: 6, sprites: ['cloud'], w: [3, 5], h: [1.6, 2.6], float: [1, 4] },
  concrete: { step: 3.6, boxes: true, w: [1.2, 2.6], h: [0.8, 3.8] },
};

export function buildDecor(map, heightAt) {
  const items = [];
  const places = map.places ?? [];
  for (const o of map.objects ?? []) {
    const r = RECIPES[o.style];
    const pts = o.geometry?.points;
    if (!r || !pts || pts.length < 3) continue;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const rand = rng(o.id * 7919 + Math.round(x0 * 31 + y0 * 17));
    const cap = 2500; // per area: enough for a big forest, never thousands more
    let n = 0;
    for (let gy = y0; gy < y1 && n < cap; gy += r.step) for (let gx = x0; gx < x1 && n < cap; gx += r.step) {
      const x = gx + rand() * r.step, y = gy + rand() * r.step;
      if (!inPoly(x, y, pts)) { rand(); rand(); continue; }
      const w = r.w[0] + rand() * (r.w[1] - r.w[0]), h = r.h[0] + rand() * (r.h[1] - r.h[0]);
      // keep the very spot of a marker clear
      if (places.some(p => Math.abs(p.x - x) < 1.8 && Math.abs(p.y - y) < 1.8)) continue; // room for the marker's building
      const z = heightAt(x, y) + (r.float ? r.float[0] + rand() * (r.float[1] - r.float[0]) : 0);
      if (r.boxes) items.push({ box: true, x, y, z, w, d: w * (0.6 + rand() * 0.8), h, shade: 0.86 + rand() * 0.14 });
      else items.push({ x, y, z, w, h, sprite: r.sprites[Math.floor(rand() * r.sprites.length)], cloud: o.style === 'fog' || o.style === 'cloud' });
      n++;
    }
  }
  return items;
}

// ---- the pictures (drawn once into the atlas, 64 x 64 each, standing on the bottom middle) ------------------------
const SIZE = 64;
// Deliberately plain: a trunk and a cone, a lit half and a shaded half, nothing more.
function draw(g, kind) {
  const twoTone = (pts, light, dark, splitX = 32) => { // left half lit, right half shaded
    g.save(); g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.clip();
    g.fillStyle = light; g.fillRect(0, 0, splitX, SIZE); g.fillStyle = dark; g.fillRect(splitX, 0, SIZE - splitX, SIZE); g.restore();
  };
  const trunk = (top, w = 5, col = '#9A7B62') => { g.fillStyle = col; g.fillRect(32 - w / 2, top, w, SIZE - top); };
  const cone = (base, top, half, light, dark) => twoTone([[32 - half, base], [32 + half, base], [32, top]], light, dark);
  switch (kind) {
    case 'tree1': trunk(48); cone(52, 6, 15, '#86B48A', '#6C9C74'); break;
    case 'tree2': trunk(50); cone(54, 14, 12, '#7FAE86', '#64946E'); break;
    case 'tree3': trunk(46); cone(50, 2, 17, '#8FBB8C', '#74A278'); break;
    case 'pine':  trunk(52); cone(56, 4, 11, '#6F9E7B', '#577F63'); break;
    case 'dead1': trunk(10, 4, '#55504C'); break;
    case 'dead2': trunk(16, 4, '#5E5853'); g.fillStyle = '#5E5853'; g.fillRect(32, 28, 10, 3); break;
    case 'stump': trunk(48, 10, '#6B605A'); break;
    case 'rock1': twoTone([[14, 64], [26, 40], [44, 44], [52, 64]], '#B9B3AA', '#9C968D'); break;
    case 'rock2': twoTone([[18, 64], [30, 46], [46, 50], [50, 64]], '#C2BCB3', '#A39D94'); break;
    case 'tuft':  twoTone([[22, 64], [32, 42], [42, 64]], '#9CC690', '#82AE79'); break;
    case 'shrub': twoTone([[16, 64], [32, 46], [48, 64]], '#BFCB97', '#A6B37F'); break;
    case 'hay':   g.fillStyle = '#D9C27E'; g.fillRect(18, 44, 28, 20); g.fillStyle = '#E8D594'; g.fillRect(18, 40, 28, 5); break;
    case 'cloud': g.fillStyle = 'rgba(255,255,255,0.85)'; g.beginPath(); g.ellipse(32, 48, 28, 11, 0, 0, Math.PI * 2); g.fill(); break;
  }
}
let atlas = null;
const slots = new Map();
export function decorSprite(kind) {
  if (!atlas) { atlas = document.createElement('canvas'); atlas.width = 512; atlas.height = 128; }
  let s = slots.get(kind);
  if (s) return s;
  const i = slots.size, per = atlas.width / SIZE;
  s = { c: atlas, x: (i % per) * SIZE, y: Math.floor(i / per) * SIZE, w: SIZE, h: SIZE };
  const g = atlas.getContext('2d');
  g.save(); g.translate(s.x, s.y); draw(g, kind); g.restore();
  slots.set(kind, s);
  return s;
}
export function resetDecorAtlas() { if (atlas) { atlas.width = 0; atlas = null; } slots.clear(); }
