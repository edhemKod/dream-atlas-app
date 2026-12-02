// Map modes, Paradox style: the same cells coloured by what the dreams there were like.
// Data comes from modeData (one call per depth and time range); everything here is pure colouring.

export const MODES = [
  { id: 'terrain', label: 'Terrain', key: '1' },
  { id: 'mood', label: 'Mood', key: '2' },
  { id: 'themes', label: 'Themes', key: '3' },
  { id: 'lucidity', label: 'Lucidity', key: '4' },
  { id: 'feelings', label: 'Feelings', key: '5' },
  { id: 'quadrants', label: 'Quadrants', key: '6' },
  { id: 'change', label: 'Change', key: '7' },
  { id: 'life', label: 'Life', key: '8' },
];
export const RANGES = [['3m', '3 months'], ['1y', '1 year'], ['all', 'All time']];

export const THEME_COLOR = {
  nightmare: '#D9899A', adventure: '#E9B464', lucid: '#7DAFE3', flying: '#8FCFE0', discussion: '#B49CE0', symbolic: '#C9A66A',
  learning: '#86C394', exploration: '#E5C458', reunion: '#E6A2C6', loss: '#A4AABB', conflict: '#E28D6A', absurd: '#B9CF64',
};
// Willcox Feeling Wheel core feelings.
export const FEELING_COLOR = { joyful: '#F0D06E', powerful: '#F0AE74', peaceful: '#93CFA8', sad: '#8CAEDA', mad: '#E3928A', scared: '#B49DDA' };
export const FEELING_ORDER = ['joyful', 'powerful', 'peaceful', 'sad', 'mad', 'scared'];
const MOOD_NEG = [232, 150, 166], MOOD_NEU = [214, 215, 220], MOOD_POS = [132, 199, 152];
const LUCID = [96, 150, 220];

export function rangeDates(range) {
  if (range && typeof range === 'object') return { from: range.from ?? null, to: range.to ?? null };
  if (range === 'all') return { from: null, to: null };
  const d = new Date();
  d.setMonth(d.getMonth() - (range === '3m' ? 3 : 12));
  return { from: new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10), to: null };
}

const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
const dominant = counts => {
  let best = null, n = 0, total = 0;
  for (const [k, v] of Object.entries(counts)) { total += v; if (v > n) { best = k; n = v; } }
  return { best, n, total };
};

// Life areas, coloured by their WHOQOL domain; areas within a domain get lighter shades.
const DOMAIN_RGB = { physical: [229, 140, 120], psychological: [160, 140, 220], social: [232, 176, 84], environment: [96, 178, 172] };
export function lifeAreaColor(code, areas) {
  const a = areas?.find(x => x.code === code);
  const domain = a?.parent ?? code;
  const base = DOMAIN_RGB[domain] ?? [184, 180, 200];
  const sibs = areas?.filter(x => x.parent === domain) ?? [];
  const i = Math.max(0, sibs.findIndex(x => x.code === code));
  return mix(base, [255, 255, 255], Math.min(0.55, i * 0.07));
}

// Per cell: how many dreams, their moods, lucid count, theme and feeling counts, life areas,
// and (for the change mode) the same split into before and after `split`.
export function aggregate(data, split) {
  const dreams = new Map(data.dreams.map(d => [d[0], { id: d[0], number: d[1], mood: d[2], lucidity: d[3], themes: d[4], feelings: d[5], date: d[6], areas: d[7] ?? [] }]));
  const cells = new Map();
  for (let i = 0; i < data.cells.length; i += 3) {
    const d = dreams.get(data.cells[i]); if (!d) continue;
    const key = data.cells[i + 1] * 400 + data.cells[i + 2];
    let c = cells.get(key);
    if (!c) {
      c = { x: data.cells[i + 1], y: data.cells[i + 2], n: 0, positive: 0, neutral: 0, negative: 0, lucid: 0, themes: {}, feelings: {}, areas: {},
        recent: { n: 0, positive: 0, neutral: 0, negative: 0 }, earlier: { n: 0, positive: 0, neutral: 0, negative: 0 } };
      cells.set(key, c);
    }
    c.n++;
    if (split) { const half = d.date >= split ? c.recent : c.earlier; half.n++; if (d.mood) half[d.mood]++; }
    for (const a of d.areas) c.areas[a] = (c.areas[a] ?? 0) + 1;
    if (d.mood) c[d.mood]++;
    if (d.lucidity !== 'none') c.lucid++;
    for (const t of d.themes) c.themes[t] = (c.themes[t] ?? 0) + 1;
    for (const f of d.feelings) c.feelings[f] = (c.feelings[f] ?? 0) + 1;
  }
  const quads = {};
  for (const [id, q] of data.quadrants) {
    const d = dreams.get(id); if (!d) continue;
    const s = quads[q] ??= { n: 0, positive: 0, neutral: 0, negative: 0, lucid: 0, ids: new Set() };
    if (s.ids.has(id)) continue;
    s.ids.add(id); s.n++; if (d.mood) s[d.mood]++; if (d.lucidity !== 'none') s.lucid++;
  }
  let maxN = 0;
  for (const c of cells.values()) maxN = Math.max(maxN, c.n);
  return { dreams, cells, quads, maxN, inRange: data.dreams.length, total: data.total };
}

export function moodColor(c) {
  const n = c.positive + c.neutral + c.negative;
  if (!n) return MOOD_NEU;
  const score = (c.positive - c.negative) / n; // -1 .. 1
  return score >= 0 ? mix(MOOD_NEU, MOOD_POS, score) : mix(MOOD_NEU, MOOD_NEG, -score);
}

// How a cell changed between the earlier period and the recent one.
export const CHANGE = {
  new: { label: 'New: only in the recent period', color: [125, 175, 227] },
  faded: { label: 'Faded: only before', color: [190, 188, 200] },
  brighter: { label: 'Brighter: mood went up', color: [132, 199, 152] },
  darker: { label: 'Darker: mood went down', color: [232, 150, 166] },
  steady: { label: 'Steady: about the same', color: [222, 210, 180] },
};
export function changeOf(c) {
  const { recent: r, earlier: e } = c;
  if (r.n && !e.n) return 'new';
  if (!r.n && e.n) return 'faded';
  if (!r.n && !e.n) return null;
  const score = h => (h.positive - h.negative) / h.n;
  const d = score(r) - score(e);
  return d >= 0.25 ? 'brighter' : d <= -0.25 ? 'darker' : 'steady';
}

// Colour for one cell in a mode, or null to leave it out.
export function cellFill(mode, c, maxN, extra) {
  const weight = 0.5 + 0.4 * Math.min(1, Math.log2(1 + c.n) / Math.log2(1 + Math.max(2, maxN)));
  if (mode === 'mood') return rgba(moodColor(c), weight);
  if (mode === 'themes') {
    const { best } = dominant(c.themes);
    return best ? rgba(hex(THEME_COLOR[best] ?? '#B8B4C8'), weight) : rgba([205, 205, 210], 0.35);
  }
  if (mode === 'lucidity') {
    if (!c.lucid) return rgba([205, 205, 210], 0.35);
    return rgba(mix([200, 220, 245], LUCID, c.lucid / c.n), 0.55 + 0.35 * (c.lucid / c.n));
  }
  if (mode === 'feelings') {
    const { best } = dominant(c.feelings);
    return best ? rgba(hex(FEELING_COLOR[best] ?? '#B8B4C8'), weight) : rgba([205, 205, 210], 0.35);
  }
  if (mode === 'change') {
    const k = changeOf(c);
    return k ? rgba(CHANGE[k].color, k === 'faded' ? 0.55 : 0.8) : null;
  }
  if (mode === 'life') {
    const { best } = dominant(c.areas);
    return best ? rgba(lifeAreaColor(best, extra?.lifeAreas), weight) : rgba([205, 205, 210], 0.35);
  }
  return null;
}

// One pixel per cell; drawn scaled up with smoothing off, so a 400 x 400 world costs one drawImage.
export function buildLayer(mode, agg, extra) {
  const c = document.createElement('canvas');
  c.width = c.height = 400;
  const g = c.getContext('2d');
  for (const cell of agg.cells.values()) {
    const f = cellFill(mode, cell, agg.maxN, extra);
    if (!f) continue;
    g.fillStyle = f; g.fillRect(cell.x, cell.y, 1, 1);
  }
  return c;
}

// The legend: what the colours mean, with counts from the current range.
export function legend(mode, agg, esc, extra = {}) {
  const sw = (color, text, n) => `<div class="lg-row"><span class="lg-sw" style="background:${color}"></span><span>${esc(text)}</span>${n != null ? `<span class="lg-n">${n}</span>` : ''}</div>`;
  const placed = new Set(); for (const c of agg.cells.values()) placed.add(c.x * 400 + c.y);
  const head = `${agg.inRange} dream${agg.inRange === 1 ? '' : 's'} in range${agg.inRange !== agg.total ? ` of ${agg.total}` : ''} · ${placed.size} cell${placed.size === 1 ? '' : 's'}`;
  let body = '';
  if (mode === 'mood') {
    const t = { positive: 0, neutral: 0, negative: 0 };
    for (const d of agg.dreams.values()) if (d.mood) t[d.mood]++;
    body = `<div class="lg-grad"></div><div class="lg-ends"><span>Negative</span><span>Mixed</span><span>Positive</span></div>`
      + `<div class="hint">Colour = share of positive vs negative dreams in a cell; stronger = more dreams. ${t.positive} positive · ${t.neutral} neutral · ${t.negative} negative.</div>`;
  } else if (mode === 'themes') {
    const counts = {};
    for (const d of agg.dreams.values()) for (const t of d.themes) counts[t] = (counts[t] ?? 0) + 1;
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    body = (rows.length ? rows.map(([k, n]) => sw(THEME_COLOR[k] ?? '#B8B4C8', k === 'discussion' ? 'Meaningful discussion' : k[0].toUpperCase() + k.slice(1), n)).join('') : '<div class="hint">No themes tagged in this range yet.</div>')
      + sw('rgba(205,205,210,.6)', 'Dreams without a theme') + '<div class="hint">Each cell shows its most frequent theme.</div>';
  } else if (mode === 'lucidity') {
    let lucid = 0; for (const d of agg.dreams.values()) if (d.lucidity !== 'none') lucid++;
    body = sw(rgba(LUCID, 0.9), 'Mostly lucid') + sw(rgba(mix([200, 220, 245], LUCID, 0.3), 0.65), 'Sometimes lucid') + sw('rgba(205,205,210,.6)', 'Never lucid here')
      + `<div class="hint">${lucid} lucid dream${lucid === 1 ? '' : 's'} in range.</div>`;
  } else if (mode === 'feelings') {
    const counts = {};
    for (const d of agg.dreams.values()) for (const f of d.feelings) counts[f] = (counts[f] ?? 0) + 1;
    body = FEELING_ORDER.map(k => sw(FEELING_COLOR[k], k[0].toUpperCase() + k.slice(1), counts[k] ?? 0)).join('')
      + sw('rgba(205,205,210,.6)', 'No feelings tagged') + '<div class="hint">Core feelings of the Willcox wheel; precise words and triplet feelings roll up to them.</div>';
  } else if (mode === 'change') {
    const counts = {};
    for (const c of agg.cells.values()) { const k = changeOf(c); if (k) counts[k] = (counts[k] ?? 0) + 1; }
    body = Object.entries(CHANGE).map(([k, v]) => sw(rgba(v.color, 0.85), v.label, counts[k] ?? 0)).join('')
      + `<div class="hint">Compares cells since ${esc(extra.split ?? '')} with everything before. Counts are cells.</div>`;
  } else if (mode === 'life') {
    const counts = {};
    let none = 0;
    for (const d of agg.dreams.values()) { if (!d.areas.length) none++; for (const a of d.areas) counts[a] = (counts[a] ?? 0) + 1; }
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const lbl = code => extra.lifeAreas?.find(a => a.code === code)?.label ?? code;
    body = (rows.length ? rows.map(([k, n]) => sw(rgba(lifeAreaColor(k, extra.lifeAreas), 0.85), lbl(k), n)).join('') : '<div class="hint">No life events with triplets overlap these dreams yet. Add them on the Life page.</div>')
      + sw('rgba(205,205,210,.6)', 'No life event at the time', none) + '<div class="hint">Each cell shows the life area most active in waking life when its dreams happened. Counts are dreams.</div>';
  } else if (mode === 'quadrants') {
    body = ['NW', 'NE', 'C', 'SW', 'SE'].map(q => { const s = agg.quads[q]; return sw(s ? rgba(moodColor(s), 0.8) : 'rgba(205,205,210,.4)', q === 'C' ? 'C (birth house)' : q, s ? s.n : 0); }).join('')
      + '<div class="hint">Counts every dream at this depth, including ones still waiting to be placed (their morning quadrant). Colour = mood.</div>';
  }
  return `<div class="lg-head">${head}</div>${body}`;
}
