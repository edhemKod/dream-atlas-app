// Terrain height on the flat 2D map, worked out once whenever the heights change: a soft tint (lighter and warmer
// = higher, darker and cooler = deeper), hill shading (slopes facing the light from the top left are lighter, the
// others darker) and contour lines every 2 blocks. The 2D map stays top-down; this only reads the heights.

// the same corner rule as the 3D view: a corner takes its highest neighbouring block (the lowest, around an abyss)
function corners(T) {
  const H = (x, y) => T.get(x * 1000 + y) ?? 0;
  const memo = new Map();
  return (i, j) => {
    const k = i * 1000 + j;
    let v = memo.get(k);
    if (v === undefined) {
      const a = [H(i - 1, j - 1), H(i, j - 1), H(i - 1, j), H(i, j)];
      const hi = Math.max(...a), lo = Math.min(...a);
      v = hi > 0 ? hi : lo < 0 ? lo : 0;
      memo.set(k, v);
    }
    return v;
  };
}

export function buildRelief(cells) {
  if (!cells?.length) return null;
  const T = new Map(cells.map(([x, y, h]) => [x * 1000 + y, h]));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of cells) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  x0 -= 2; y0 -= 2; x1 += 3; y1 += 3; // a ring around it for the slopes
  const w = x1 - x0, h = y1 - y0, C = corners(T);

  // tint + shade, one pixel per cell, drawn smoothed and enlarged so the edges come out soft
  const img = document.createElement('canvas'); img.width = w; img.height = h;
  const g = img.getContext('2d'), data = g.createImageData(w, h), px = data.data;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = x0 + i, y = y0 + j;
    const a = C(x, y), b = C(x + 1, y), c = C(x + 1, y + 1), d = C(x, y + 1);
    const mean = (a + b + c + d) / 4;
    // slope: rising to the right (gx) and downwards (gy); the light comes from the top left
    const gx = (b + c - a - d) / 2, gy = (c + d - a - b) / 2;
    const lightDot = -(gx * -0.7 + gy * -0.7) / Math.SQRT2; // > 0: faces the light
    let r = 0, gg = 0, bb = 0, al = 0;
    if (mean > 0) { r = 255; gg = 246; bb = 225; al = Math.min(0.5, 0.08 + mean * 0.045); }        // higher: lighter, warm
    else if (mean < 0) { r = 52; gg = 40; bb = 92; al = Math.min(0.55, 0.08 - mean * 0.05); }       // deeper: darker, cool
    const sh = Math.max(-1, Math.min(1, lightDot / 3));
    if (sh) { // fold the hill shading into the same pixel
      const sr = sh > 0 ? 255 : 30, sg = sh > 0 ? 255 : 26, sb = sh > 0 ? 250 : 45, sa = Math.abs(sh) * 0.35;
      const out = al + sa * (1 - al);
      if (out > 0) { r = (r * al + sr * sa * (1 - al)) / out; gg = (gg * al + sg * sa * (1 - al)) / out; bb = (bb * al + sb * sa * (1 - al)) / out; }
      al = out;
    }
    const k = (j * w + i) * 4;
    px[k] = r; px[k + 1] = gg; px[k + 2] = bb; px[k + 3] = Math.round(al * 255);
  }
  g.putImageData(data, 0, 0);

  // contour lines every 2 blocks (marching squares over the cell corners), kept in map units
  const lines = [];
  const levels = [-9, -7, -5, -3, -1, 1, 3, 5, 7, 9].map(v => v + 0.0001); // between 0|2, 2|4 ... and below
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const q = [C(x, y), C(x + 1, y), C(x + 1, y + 1), C(x, y + 1)];
    const hi = Math.max(...q), lo = Math.min(...q);
    if (hi === lo) continue;
    for (const L of levels) {
      if (L < lo || L > hi) continue;
      const P = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
      const pts = [];
      for (let e = 0; e < 4; e++) {
        const va = q[e], vb = q[(e + 1) % 4];
        if ((va < L) !== (vb < L)) {
          const t = (L - va) / (vb - va), [ax, ay] = P[e], [bx, by] = P[(e + 1) % 4];
          pts.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
        }
      }
      if (pts.length === 2) lines.push({ a: pts[0], b: pts[1], up: L > 0 });
      else if (pts.length === 4) { lines.push({ a: pts[0], b: pts[1], up: L > 0 }); lines.push({ a: pts[2], b: pts[3], up: L > 0 }); }
    }
  }
  return { img, x0, y0, w, h, lines };
}

export function drawRelief(ctx, relief, toS, s) {
  if (!relief) return;
  const [ax, ay] = toS([relief.x0, relief.y0]), [bx, by] = toS([relief.x0 + relief.w, relief.y0 + relief.h]);
  ctx.save();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(relief.img, ax, ay, bx - ax, by - ay);
  if (s >= 1.5 && relief.lines.length) {
    ctx.lineWidth = Math.max(0.6, Math.min(1.3, s * 0.08)); ctx.lineCap = 'round';
    for (const up of [true, false]) {
      ctx.beginPath();
      for (const l of relief.lines) { if (l.up !== up) continue; const [x1, y1] = toS(l.a), [x2, y2] = toS(l.b); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
      ctx.strokeStyle = up ? 'rgba(120,92,52,0.45)' : 'rgba(70,58,130,0.45)'; ctx.stroke();
    }
  }
  ctx.restore();
}
