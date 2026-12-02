// The life lane: a timeline under the map with every dream (dots, coloured by mood) and every life event (bars).
// Old dreams remembered without an exact day show as faint bars across the month, year or life period they belong to.
// Drag across it to pick a time window; the map modes then show only that window. Click a life event to use its dates.

const MOOD_DOT = { positive: '#84C798', neutral: '#C9CAD0', negative: '#E896A6' };
const KIND_BAR = { period: '#D9D4F5', event: '#F4D8B0', change: '#C5E3E6' };
const DAY = 86400000;
const iso = t => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const ts = d => new Date(d + 'T12:00:00').getTime();

export function createLane(ctx) {
  const { st, api, safe, esc, $, setRange, setMode, openDream } = ctx;
  const L = { open: false, dreams: [], events: [], rows: [], hover: null, drag: null, t0: 0, t1: 0 };
  try { L.open = JSON.parse(localStorage.getItem('dream-atlas.lane') || 'false') === true; } catch { /* ignore */ }

  const el = $('#lane');
  el.innerHTML = `<div class="lane-head"><b>Life lane</b><span class="muted" id="lane-info">Drag to pick a time window · click a life event to use its dates</span><div class="grow"></div><button class="icon-btn" id="lane-close" aria-label="Close the life lane" title="Close (L)">×</button></div><canvas id="lane-c"></canvas>`;
  const canvas = el.querySelector('#lane-c');
  const g = canvas.getContext('2d');
  el.querySelector('#lane-close').addEventListener('click', () => toggle(false));

  async function load() {
    const [j, e, n] = await Promise.all([safe(() => api('journal', { limit: 2000 })), safe(() => api('lifeEvents')), safe(() => api('nights', {}))]);
    if (j) L.dreams = j.dreams;
    if (e) L.events = e;
    if (n) L.nights = n;
    render();
  }

  function toggle(force) {
    L.open = force ?? !L.open;
    try { localStorage.setItem('dream-atlas.lane', JSON.stringify(L.open)); } catch { /* ignore */ }
    document.body.classList.toggle('lane-open', L.open);
    document.querySelector('[data-lane]')?.classList.toggle('on', L.open);
    if (L.open) load();
  }

  function layout() {
    const now = Date.now() + 3 * DAY;
    const dates = [...L.dreams.map(d => ts(d.date_from || d.dreamed_on)), ...L.events.map(e => ts(e.starts_on))];
    const earliest = dates.length ? Math.min(...dates) : now - 90 * DAY;
    L.t0 = Math.min(earliest - 7 * DAY, now - 90 * DAY);
    L.t1 = now;
    // pack life events into rows so overlapping ones don't cover each other
    const rows = [];
    for (const e of [...L.events].sort((a, b) => a.starts_on.localeCompare(b.starts_on))) {
      const a = ts(e.starts_on), b = ts(e.ends_on || e.starts_on) + DAY;
      let r = rows.findIndex(end => end <= a);
      if (r < 0) { r = rows.length; rows.push(0); }
      rows[r] = b;
      e._row = r; e._a = a; e._b = b;
    }
    L.rowCount = Math.min(3, rows.length);
  }

  const X = t => 12 + (t - L.t0) / (L.t1 - L.t0) * (L.w - 24);
  const T = x => L.t0 + (x - 12) / (L.w - 24) * (L.t1 - L.t0);

  function render() {
    if (!L.open) return;
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    L.w = r.width; L.h = r.height;
    if (!L.w) return;
    canvas.width = L.w * dpr; canvas.height = L.h * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, L.w, L.h);
    layout();
    const font = 'Inter, "Segoe UI", system-ui, sans-serif';

    // selected window
    const win = st.range && typeof st.range === 'object' ? st.range
      : st.mode !== 'terrain' && st.range !== 'all' ? { from: iso(Date.now() - (st.range === '3m' ? 91 : 365) * DAY), to: null } : null;
    if (win) {
      const a = X(win.from ? ts(win.from) : L.t0), b = X(win.to ? ts(win.to) + DAY : L.t1);
      g.fillStyle = 'rgba(176,168,240,0.16)'; g.fillRect(a, 0, b - a, L.h - 16);
      g.strokeStyle = 'rgba(106,100,184,0.5)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(a + 0.5, 0); g.lineTo(a + 0.5, L.h - 16); g.moveTo(b - 0.5, 0); g.lineTo(b - 0.5, L.h - 16); g.stroke();
    }

    // month ticks
    g.font = `500 10.5px ${font}`; g.fillStyle = '#9A9DA4'; g.textAlign = 'left';
    const d = new Date(L.t0); d.setDate(1); d.setHours(12);
    const months = (L.t1 - L.t0) / (30 * DAY);
    if (months > 60) {
      // long spans (old dreams from years back): one line per year, labels every year or every 5
      const years = months / 12, every = years > 50 ? 10 : years > 20 ? 5 : 1;
      d.setMonth(0);
      while (d.getTime() < L.t1) {
        const x = X(d.getTime());
        if (x >= 12) {
          g.strokeStyle = '#EEEDEA'; g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, L.h - 16); g.stroke();
          if (d.getFullYear() % every === 0) g.fillText(String(d.getFullYear()), x + 3, L.h - 4);
        }
        d.setFullYear(d.getFullYear() + 1);
      }
    }
    const step = months > 30 ? 6 : months > 14 ? 3 : 1;
    while (months <= 60 && d.getTime() < L.t1) {
      const x = X(d.getTime());
      if (x >= 12) {
        g.strokeStyle = '#EEEDEA'; g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, L.h - 16); g.stroke();
        if (d.getMonth() % step === 0) g.fillText(d.toLocaleString('en-GB', { month: 'short' }) + (d.getMonth() === 0 || x < 40 ? ' ' + d.getFullYear() : ''), x + 3, L.h - 4);
      }
      d.setMonth(d.getMonth() + 1);
    }

    // recall: a thin line of dreams remembered per morning (check-ins and logged dreams), breaks after 3 days without
    const nights = [...(L.nights ?? [])].reverse();
    if (nights.length) {
      const top = Math.max(4, ...nights.map(n => n.remembered));
      const Y = v => 32 - Math.min(v, top) / top * 26;
      g.save(); g.strokeStyle = 'rgba(139,135,214,0.55)'; g.lineWidth = 1.5; g.lineJoin = 'round';
      g.beginPath();
      let prev = null;
      for (const n of nights) {
        const x = X(ts(n.morning) + DAY / 2), y = Y(n.remembered);
        if (prev && ts(n.morning) - prev <= 3 * DAY) g.lineTo(x, y); else g.moveTo(x, y);
        prev = ts(n.morning);
      }
      g.stroke();
      for (const n of nights) if (n.checked_in && !n.remembered) {
        g.beginPath(); g.arc(X(ts(n.morning) + DAY / 2), Y(0), 2, 0, Math.PI * 2); g.strokeStyle = 'rgba(139,135,214,0.8)'; g.lineWidth = 1; g.stroke();
      }
      g.restore();
    }

    // dreams: one dot each, stacked on the same day
    const perDay = new Map();
    L.dots = [];
    const spanRows = [];
    for (const dr of [...L.dreams].filter(x => x.date_precision && x.date_precision !== 'day').sort((a, b) => a.date_from.localeCompare(b.date_from))) {
      const a = X(ts(dr.date_from)), b = Math.max(a + 5, X(ts(dr.date_to) + DAY));
      let r = spanRows.findIndex(end => end + 2 <= a);
      if (r < 0) { r = spanRows.length; spanRows.push(0); }
      spanRows[r] = b;
      const y = 9 + (r % 4) * 6;
      g.globalAlpha = 0.45; g.beginPath(); g.roundRect(a, y - 2, b - a, 4, 2);
      g.fillStyle = MOOD_DOT[dr.mood] ?? '#B9B9C2'; g.fill(); g.globalAlpha = 1;
      L.dots.push({ x: (a + b) / 2, y, a, b, d: dr });
    }
    for (const dr of [...L.dreams].filter(x => !x.date_precision || x.date_precision === 'day').reverse()) {
      const k = dr.dreamed_on, n = perDay.get(k) ?? 0;
      perDay.set(k, n + 1);
      const x = X(ts(k)), y = 12 + n * 7;
      if (y > 30) continue;
      g.beginPath(); g.arc(x, y, 3.2, 0, Math.PI * 2);
      g.fillStyle = MOOD_DOT[dr.mood] ?? '#D8D8DD'; g.fill();
      L.dots.push({ x, y, d: dr });
    }

    // life events
    L.bars = [];
    for (const e of L.events) {
      if (e._row >= 3) continue;
      const a = X(e._a), b = Math.max(a + 6, X(e._b)), y = 40 + e._row * 15;
      g.beginPath(); g.roundRect(a, y, b - a, 12, 4);
      g.fillStyle = KIND_BAR[e.kind] ?? '#E4E2EA'; g.fill();
      if (b - a > 40) {
        g.save(); g.beginPath(); g.rect(a, y, b - a, 12); g.clip();
        g.font = `500 10.5px ${font}`; g.fillStyle = '#4A4D55'; g.textAlign = 'left'; g.fillText(e.title, a + 5, y + 9.5);
        g.restore();
      }
      L.bars.push({ a, b, y, e });
    }

    // drag preview
    if (L.drag?.moved) {
      const a = Math.min(L.drag.x0, L.drag.x1), b = Math.max(L.drag.x0, L.drag.x1);
      g.fillStyle = 'rgba(106,100,184,0.18)'; g.fillRect(a, 0, b - a, L.h - 16);
    }
  }

  const hit = (x, y) => {
    const bar = L.bars?.find(b => x >= b.a && x <= b.b && y >= b.y && y <= b.y + 12);
    if (bar) return { bar };
    const dot = L.dots?.find(d => (d.a !== undefined ? x >= d.a - 2 && x <= d.b + 2 && Math.abs(d.y - y) < 4 : Math.hypot(d.x - x, d.y - y) < 5));
    return dot ? { dot } : null;
  };
  const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', e => {
    const [x] = pos(e);
    L.drag = { x0: x, x1: x, moved: false };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  });
  canvas.addEventListener('pointermove', e => {
    const [x, y] = pos(e);
    if (L.drag) { L.drag.x1 = x; if (Math.abs(x - L.drag.x0) > 4) L.drag.moved = true; render(); return; }
    const h = hit(x, y);
    const info = $('#lane-info');
    if (h?.bar) { const ev = h.bar.e; info.textContent = `${ev.title} · ${ev.starts_on}${ev.ends_on && ev.ends_on !== ev.starts_on ? ' to ' + ev.ends_on : ''} · ${ev.dreams} dream${ev.dreams === 1 ? '' : 's'}`; }
    else if (h?.dot) { const d = h.dot.d; info.textContent = `#${String(d.number).padStart(3, '0')} · ${d.date_precision && d.date_precision !== 'day' ? `${d.era ? d.era + ', ' : ''}${d.date_from.slice(0, 4)}${d.date_to.slice(0, 4) !== d.date_from.slice(0, 4) ? '-' + d.date_to.slice(0, 4) : ''} (remembered)` : d.dreamed_on} · ${d.title}`; }
    else info.textContent = `${iso(T(x))} · drag to pick a time window · click a life event to use its dates`;
    canvas.style.cursor = h ? 'pointer' : 'crosshair';
  });
  canvas.addEventListener('pointerup', e => {
    const drag = L.drag; L.drag = null;
    if (!drag) return;
    const [x, y] = pos(e);
    if (drag.moved) {
      const a = Math.min(drag.x0, drag.x1), b = Math.max(drag.x0, drag.x1);
      pick({ from: iso(T(a)), to: iso(T(b)) });
      return;
    }
    const h = hit(x, y);
    if (h?.bar) pick({ from: h.bar.e.starts_on, to: h.bar.e.ends_on || h.bar.e.starts_on });
    else if (h?.dot) openDream(h.dot.d.number);
    else render();
  });

  function pick(range) {
    if (st.mode === 'terrain') setMode('mood');
    setRange(range);
  }

  window.addEventListener('resize', () => render());
  if (L.open) toggle(true);
  return { toggle, render, refresh: () => { if (L.open) load(); }, get open() { return L.open; } };
}
