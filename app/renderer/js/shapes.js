// Plain 3D shapes for markers in the all-layers view: boxes, gable roofs, cylinders and cones, nothing more.
// A recipe gives the footprint and the look; the height comes from the place's floors (each storey above the
// ground floor adds one level). Kinds without a recipe keep their upright marker tile.
// Every shape is a list of flat faces in map units around the place (x, y), z up from the ground; worked out
// once per kind and storey count, then only turned to the screen each frame.

const C = {
  wall: '#E9E1D2', wall2: '#E3E4E6', wall3: '#EFEAE2', roof: '#B9705A', roof2: '#8F9AA8', roof3: '#A7896D',
  dark: '#6E6577', glass: '#C9D6E2', stone: '#C8C1B6', green: '#7FAE86', trunk: '#9A7B62', snow: '#F4F6F8',
  lava: '#9C6A55', concrete: '#CFCCC6', violet: '#8E86C9',
};

function box(x0, y0, z0, w, d, h, col, roofCol) {
  const x1 = x0 + w, y1 = y0 + d, z1 = z0 + h;
  return [
    { pts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], n: [0, -1, 0], col },
    { pts: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], n: [1, 0, 0], col },
    { pts: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], n: [0, 1, 0], col },
    { pts: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], n: [-1, 0, 0], col },
    { pts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], n: [0, 0, 1], col: roofCol ?? col, top: true },
  ];
}
// a gable roof along x over the box (x0, y0, w, d) starting at height z
function gable(x0, y0, z, w, d, h, col, wallCol) {
  const x1 = x0 + w, y1 = y0 + d, ym = y0 + d / 2, zt = z + h;
  const slope = Math.hypot(d / 2, h);
  return [
    { pts: [[x0, y0, z], [x1, y0, z], [x1, ym, zt], [x0, ym, zt]], n: [0, -h / slope, (d / 2) / slope], col, top: true },
    { pts: [[x1, y1, z], [x0, y1, z], [x0, ym, zt], [x1, ym, zt]], n: [0, h / slope, (d / 2) / slope], col, top: true },
    { pts: [[x0, y1, z], [x0, y0, z], [x0, ym, zt]], n: [-1, 0, 0], col: wallCol },
    { pts: [[x1, y0, z], [x1, y1, z], [x1, ym, zt]], n: [1, 0, 0], col: wallCol },
  ];
}
function cylinder(cx, cy, z0, r, h, col, sides = 8, topCol) {
  const out = [], z1 = z0 + h, ring = [];
  for (let i = 0; i < sides; i++) { const a = (i / sides) * Math.PI * 2; ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  for (let i = 0; i < sides; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % sides], m = ((i + 0.5) / sides) * Math.PI * 2;
    out.push({ pts: [[ax, ay, z0], [bx, by, z0], [bx, by, z1], [ax, ay, z1]], n: [Math.cos(m), Math.sin(m), 0], col });
  }
  out.push({ pts: ring.map(([x, y]) => [x, y, z1]), n: [0, 0, 1], col: topCol ?? col, top: true });
  return out;
}
function cone(cx, cy, z0, r, h, col, sides = 8) {
  const out = [], tip = [cx, cy, z0 + h];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2, b = ((i + 1) / sides) * Math.PI * 2, m = ((i + 0.5) / sides) * Math.PI * 2;
    const sl = Math.hypot(r, h);
    out.push({ pts: [[cx + Math.cos(a) * r, cy + Math.sin(a) * r, z0], [cx + Math.cos(b) * r, cy + Math.sin(b) * r, z0], tip],
      n: [Math.cos(m) * h / sl, Math.sin(m) * h / sl, r / sl], col, top: true });
  }
  return out;
}
// lines of windows on the long walls of a tall block (thin dark strips, one per storey)
function windows(x0, y0, w, d, storeys, storeyH, col) {
  const out = [];
  for (let s = 0; s < storeys; s++) {
    const z = s * storeyH + storeyH * 0.45, zt = z + storeyH * 0.22;
    out.push({ pts: [[x0 + 0.15, y0 - 0.01, z], [x0 + w - 0.15, y0 - 0.01, z], [x0 + w - 0.15, y0 - 0.01, zt], [x0 + 0.15, y0 - 0.01, zt]], n: [0, -1, 0], col, flat: true, win: true });
    out.push({ pts: [[x0 + w - 0.15, y0 + d + 0.01, z], [x0 + 0.15, y0 + d + 0.01, z], [x0 + 0.15, y0 + d + 0.01, zt], [x0 + w - 0.15, y0 + d + 0.01, zt]], n: [0, 1, 0], col, flat: true, win: true });
  }
  return out;
}

const HOUSES = ['house', 'home', 'childhood_home', 'grandparents_house', 'friends_house', 'character_home', 'birth_house'];
const CIVIC = ['school', 'office', 'university', 'hospital', 'police_station', 'court', 'library', 'museum', 'barracks', 'prison'];
const SHOPS = ['shop', 'cafe', 'restaurant', 'kafana', 'club', 'cinema', 'theatre'];

// storeys: levels above ground (ground floor counts as 1). def: used when the place has no floors of its own.
function recipe(kind, storeysGiven) {
  const st = def => Math.max(1, storeysGiven ?? def);
  if (HOUSES.includes(kind)) {
    const n = st(1), sh = 0.9, h = n * sh, roof = kind === 'birth_house' ? C.violet : C.roof;
    return { height: h + 0.8, faces: [...box(-0.8, -0.7, 0, 1.6, 1.4, h, C.wall), ...gable(-0.9, -0.8, h, 1.8, 1.6, 0.8, roof, C.wall)] };
  }
  if (kind === 'block' || kind === 'hotel') {
    const n = st(4), sh = 0.8, h = n * sh;
    return { height: h, faces: [...box(-0.9, -0.8, 0, 1.8, 1.6, h, C.wall2, '#C9CBD0'), ...windows(-0.9, -0.8, 1.8, 1.6, n, sh, '#9FAFC0')] };
  }
  if (CIVIC.includes(kind)) {
    const n = st(2), sh = 0.85, h = n * sh;
    return { height: h, faces: [...box(-1.2, -0.9, 0, 2.4, 1.8, h, C.wall3, kind === 'hospital' ? '#E6B3AE' : '#C5BDB0'), ...windows(-1.2, -0.9, 2.4, 1.8, n, sh, '#A9B5C2')] };
  }
  if (SHOPS.includes(kind)) {
    const n = st(1), h = n * 0.85;
    return { height: h, faces: [...box(-1, -0.8, 0, 2, 1.6, h, C.wall, '#D2B48E'), ...windows(-1, -0.8, 2, 1.6, n, 0.85, '#A9C2D6')] };
  }
  if (kind === 'warehouse') {
    const n = st(1), h = n * 1.2;
    return { height: h + 0.5 + 1.4, faces: [...box(-1.3, -0.9, 0, 2.6, 1.8, h, C.concrete), ...gable(-1.35, -0.95, h, 2.7, 1.9, 0.5, C.roof2, C.concrete), ...cylinder(0.9, 0.5, 0, 0.18, h + 1.9, '#A69C94', 6)] };
  }
  // small things for the road and the water
  if (kind === 'toll') return { height: 0.75, faces: [...box(-0.25, -0.25, 0, 0.5, 0.5, 0.6, C.wall2, '#B9C2CC'), ...box(0.25, -0.04, 0.42, 1.3, 0.08, 0.08, '#D9534F')] };
  if (kind === 'bus_stop') return { height: 0.75, faces: [...box(-0.5, 0.15, 0, 1, 0.08, 0.65, C.glass), ...box(-0.55, -0.2, 0.65, 1.1, 0.45, 0.08, '#9FA8B3')] };
  if (kind === 'gas_station') return { height: 0.85, faces: [...box(-0.8, -0.05, 0, 0.12, 0.12, 0.75, '#B7B2AA'), ...box(0.68, -0.05, 0, 0.12, 0.12, 0.75, '#B7B2AA'), ...box(-0.95, -0.45, 0.75, 1.9, 0.9, 0.1, '#D9534F', '#E9E4DC'), ...box(-0.15, -0.1, 0, 0.3, 0.2, 0.4, C.wall2)] };
  if (kind === 'market') { // an open market: three stalls with striped roofs
    const f = [];
    [[-0.75, '#D9725F'], [0, '#6FA3C7'], [0.75, '#E2B04A']].forEach(([x, roof]) => {
      f.push(...box(x - 0.28, -0.2, 0, 0.56, 0.4, 0.35, '#C9A98A'));
      f.push(...box(x - 0.27, -0.25, 0.35, 0.04, 0.04, 0.3, '#9A7B62'), ...box(x + 0.23, -0.25, 0.35, 0.04, 0.04, 0.3, '#9A7B62'));
      f.push(...gable(x - 0.33, -0.32, 0.65, 0.66, 0.64, 0.22, roof, roof));
    });
    return { height: 0.9, faces: f };
  }
  if (kind === 'beach_resort') { // a couple of sun umbrellas and a lounger
    const f = [];
    for (const [x, y, col] of [[-0.45, -0.2, '#E46F5C'], [0.5, 0.25, '#4FA3C7']]) f.push(...cylinder(x, y, 0, 0.04, 0.75, '#E9E4DC', 4), ...cone(x, y, 0.62, 0.5, 0.22, col, 8));
    f.push(...box(-0.1, 0.35, 0, 0.6, 0.25, 0.12, '#F1EDE4'));
    return { height: 0.85, faces: f };
  }
  if (kind === 'pier') return { height: 0.35, faces: [...box(-0.12, -0.3, 0, 0.1, 0.1, 0.25, '#7D6A58'), ...box(-0.12, 0.2, 0, 0.1, 0.1, 0.25, '#7D6A58'), ...box(0.8, -0.3, 0, 0.1, 0.1, 0.25, '#7D6A58'), ...box(0.8, 0.2, 0, 0.1, 0.1, 0.25, '#7D6A58'), ...box(-0.2, -0.32, 0.25, 1.2, 0.64, 0.08, '#A98E6E')] };
  if (kind === 'harbour') return { height: 0.9, faces: [...box(-1, -0.5, 0, 2, 1, 0.28, '#B7AFA4', '#A99C8C'), ...box(-0.75, -0.3, 0.28, 0.6, 0.5, 0.5, C.wall2, '#8F9AA8'), ...cylinder(0.75, 0.25, 0.28, 0.06, 0.4, '#5B5552', 4)] };
  if (kind === 'port') {
    return { height: 2.3, faces: [...box(-1.6, -0.8, 0, 3.2, 1.6, 0.35, '#B2ABA1', '#A39A8F'),
      ...box(-1.3, -0.5, 0.35, 0.7, 0.35, 0.35, '#C9735F'), ...box(-1.3, 0.05, 0.35, 0.7, 0.35, 0.35, '#5F8FB3'), ...box(-0.5, -0.5, 0.35, 0.7, 0.35, 0.35, '#7FA36B'),
      ...box(0.8, -0.1, 0.35, 0.18, 0.18, 1.8, '#D9A441'), ...box(0.2, -0.06, 2.0, 1.4, 0.1, 0.1, '#D9A441')] };
  }
  if (kind === 'parking_lot') { // flat asphalt with a few cars
    const f = [...box(-1.3, -0.8, 0, 2.6, 1.6, 0.04, '#9A9895', '#8E8C89')];
    for (const [x, y, col] of [[-1.0, -0.6, '#C9735F'], [-0.3, -0.6, '#5F8FB3'], [0.7, -0.6, '#E2E2DE'], [-0.6, 0.2, '#7FA36B'], [0.4, 0.2, '#3F4652']])
      f.push(...box(x, y, 0.04, 0.42, 0.28, 0.16, col), ...box(x + 0.08, y + 0.04, 0.2, 0.26, 0.2, 0.1, col));
    return { height: 0.32, faces: f };
  }
  if (kind === 'vantage') { // a lookout: four legs and a platform
    const f = [];
    for (const [x, y] of [[-0.35, -0.35], [0.27, -0.35], [0.27, 0.27], [-0.35, 0.27]]) f.push(...box(x, y, 0, 0.08, 0.08, 1.1, '#9A7B62'));
    f.push(...box(-0.45, -0.45, 1.1, 0.9, 0.9, 0.1, '#B9997A'));
    return { height: 1.25, faces: f };
  }
  if (kind === 'parking_garage' || kind === 'station' || kind === 'metro' || kind === 'airport') {
    const n = st(kind === 'parking_garage' ? 3 : 1), h = n * 0.7;
    const f = [...box(-1.4, -0.7, 0, 2.8, 1.4, h, C.concrete, '#B8B4AC')];
    if (kind === 'airport') f.push(...cylinder(1.1, 0.4, 0, 0.25, h + 1.6, C.wall2, 6, C.glass));
    return { height: h, faces: f };
  }
  if (kind === 'church') {
    const n = st(1), h = n * 1.1;
    return { height: h + 3.4, faces: [...box(-0.6, -0.9, 0, 1.2, 1.8, h, C.wall3), ...gable(-0.65, -0.95, h, 1.3, 1.9, 0.7, C.roof, C.wall3).map(f => f),
      ...box(-0.35, -1.5, 0, 0.7, 0.6, h + 1.4, C.wall3), ...cone(0, -1.2, h + 1.4, 0.42, 2, C.roof2, 4)] };
  }
  if (kind === 'castle') {
    const n = st(2), h = n * 0.9;
    const f = [...box(-1, -1, 0, 2, 2, h, C.stone)];
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) f.push(...cylinder(x, y, 0, 0.35, h + 0.8, C.stone, 6), ...cone(x, y, h + 0.8, 0.42, 0.8, C.roof2, 6));
    return { height: h + 1.6, faces: f };
  }
  if (kind === 'tower' || kind === 'giant_structure' || kind === 'landmark') {
    const n = st(kind === 'giant_structure' ? 6 : kind === 'tower' ? 4 : 3), h = n * 0.7, r = kind === 'giant_structure' ? 0.8 : 0.45;
    return { height: h + 1.2, faces: [...cylinder(0, 0, 0, r, h, C.stone, 8), ...cone(0, 0, h, r * 1.15, 1.2, C.roof2, 8)] };
  }
  if (kind === 'stadium') return { height: 0.8, faces: cylinder(0, 0, 0, 1.6, 0.8, C.concrete, 12, '#9DBF8F') };
  if (kind === 'bridge') {
    // an arched deck on two stone feet, open underneath so the water shows through
    const f = [...box(-1.9, -0.32, 0, 0.45, 0.64, 0.35, C.stone), ...box(1.45, -0.32, 0, 0.45, 0.64, 0.35, C.stone)];
    const N = 8, x0 = -1.9, x1 = 1.9, zAt = x => 0.35 + 0.55 * Math.cos(Math.PI * x / (x1 - x0)), t = 0.22, y0 = -0.5, y1 = 0.5;
    for (let i = 0; i < N; i++) {
      const xa = x0 + (x1 - x0) * i / N, xb = x0 + (x1 - x0) * (i + 1) / N, za = zAt(xa), zb = zAt(xb);
      const dz = zb - za, dx = xb - xa, l = Math.hypot(dx, dz);
      f.push({ pts: [[xa, y0, za + t], [xb, y0, zb + t], [xb, y1, zb + t], [xa, y1, za + t]], n: [-dz / l, 0, dx / l], col: '#A8A196', top: true });
      f.push({ pts: [[xa, y0, za], [xb, y0, zb], [xb, y0, zb + t], [xa, y0, za + t]], n: [0, -1, 0], col: '#B9B2A6' });
      f.push({ pts: [[xb, y1, zb], [xa, y1, za], [xa, y1, za + t], [xb, y1, zb + t]], n: [0, 1, 0], col: '#B9B2A6' });
      f.push({ pts: [[xa, y0, za], [xa, y1, za], [xb, y1, zb], [xb, y0, zb]], n: [dz / l, 0, -dx / l], col: '#9C958A' }); // underside
    }
    f.push({ pts: [[x0, y1, zAt(x0)], [x0, y0, zAt(x0)], [x0, y0, zAt(x0) + t], [x0, y1, zAt(x0) + t]], n: [-1, 0, 0], col: '#B9B2A6' });
    f.push({ pts: [[x1, y0, zAt(x1)], [x1, y1, zAt(x1)], [x1, y1, zAt(x1) + t], [x1, y0, zAt(x1) + t]], n: [1, 0, 0], col: '#B9B2A6' });
    return { height: 0.9 + t, faces: f };
  }
  if (kind === 'labyrinth') {
    const w = (x, y, ww, dd) => box(x, y, 0, ww, dd, 0.55, '#B7AFC7', '#C9C2D8');
    return { height: 0.55, faces: [...w(-1.3, -1.3, 2.6, 0.2), ...w(-1.3, 1.1, 2.6, 0.2), ...w(-1.3, -1.3, 0.2, 2.6), ...w(1.1, -1.3, 0.2, 1.6), ...w(-0.6, -0.6, 1.3, 0.2), ...w(-0.6, -0.6, 0.2, 1.3), ...w(0.4, 0.1, 0.2, 1.0)] };
  }
  if (kind === 'hut' || kind === 'cottage') {
    const h = st(1) * 0.6;
    return { height: h + 0.7, faces: [...box(-0.5, -0.45, 0, 1, 0.9, h, '#C9A98A'), ...gable(-0.6, -0.55, h, 1.2, 1.1, 0.7, '#A98E5E', '#C9A98A')] };
  }
  if (kind === 'camp') return { height: 0.9, faces: gable(-0.6, -0.5, 0, 1.2, 1, 0.9, '#C98E62', '#B97E52') };
  if (kind === 'cave' || kind === 'portal' || kind === 'tunnel' || kind === 'sealed_door') {
    const col = kind === 'portal' ? '#9A8FD6' : kind === 'sealed_door' ? '#8D8480' : '#8E857E';
    return { height: 1.5, faces: [...box(-0.8, -0.25, 0, 0.35, 0.5, 1.2, col), ...box(0.45, -0.25, 0, 0.35, 0.5, 1.2, col), ...box(-0.8, -0.25, 1.2, 1.6, 0.5, 0.3, col)] };
  }
  // peaks and hills are made with the terrain tool; their markers keep the plain tile
  if (kind === 'volcano' || kind === 'glacier') return { height: 1.8, faces: cone(0, 0, 0, 1.1, 1.8, kind === 'volcano' ? C.lava : C.snow, 8) };
  if (kind === 'great_tree') return { height: 4.2, faces: [...cylinder(0, 0, 0, 0.25, 1.4, C.trunk, 6), ...cone(0, 0, 1.2, 1.3, 3, C.green, 8)] };
  if (kind === 'ruins') return { height: 0.9, faces: [...box(-0.9, -0.6, 0, 0.5, 0.4, 0.9, C.stone), ...box(0.1, -0.7, 0, 0.8, 0.3, 0.5, C.stone), ...box(-0.4, 0.3, 0, 1.2, 0.35, 0.3, C.stone)] };
  return null;
}

// everything a little smaller than one cell per unit, so buildings sit comfortably on the map
const SCALE = 0.72;
const cache = new Map();
// storeysGiven: floors above ground + 1, or null when the place has no floors of its own
export function shapeFor(kind, storeysGiven) {
  const key = `${kind}|${storeysGiven ?? ''}`;
  if (!cache.has(key)) {
    const r = recipe(kind, storeysGiven);
    cache.set(key, r && { height: r.height * SCALE, faces: r.faces.map(f => ({ ...f, pts: f.pts.map(([x, y, z]) => [x * SCALE, y * SCALE, z * SCALE]) })) });
  }
  return cache.get(key);
}
// Bridges follow the path they stand on (crossing it when it is water); angle in radians.
export const turnsWithPath = kind => kind === 'bridge' || kind === 'pier' || kind === 'toll';
