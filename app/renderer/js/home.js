// Home: a dashboard of everything logged so far, and how it changed from one life period to the next.
// Colours: mood is a diverging scale (positive blue, neutral grey midpoint, negative red; validated for colour
// blindness), counts in the "what changed" grid use one violet ramp, light to dark. Every mark has a hover note,
// and every number is also written out, so nothing depends on colour alone.

const MOOD = { positive: '#257de0', neutral: '#c2c2c2', negative: '#ec4647' };
const MOOD_LABEL = { positive: 'Positive', neutral: 'Neutral', negative: 'Negative' };
const HEAT = ['#F1EFFC', '#DCD8F7', '#C1BAF0', '#A097E6', '#7F74D9', '#6155C4', '#4A3EA6'];
const LUCID_LABEL = { flicker: 'flicker', sustained: 'sustained', control: 'control' };
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function createHome({ st, api, safe, esc, $, openDream, showOnMap, revealOnMap, setView, openLifeEvent }) {
  const H = { data: null, newestFirst: false, onlyWithDreams: false, grid: 'themes' };
  try { const p = JSON.parse(localStorage.getItem('dream-atlas.home') || '{}'); Object.assign(H, { newestFirst: !!p.newestFirst, onlyWithDreams: !!p.onlyWithDreams, grid: p.grid ?? 'themes' }); } catch { /* ignore */ }
  const savePrefs = () => { try { localStorage.setItem('dream-atlas.home', JSON.stringify({ newestFirst: H.newestFirst, onlyWithDreams: H.onlyWithDreams, grid: H.grid })); } catch { /* ignore */ } };

  const short = t => String(t).split(' - ')[0].trim();
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const fmtDay = d => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${+dd} ${MONTH[+m - 1]} ${y}`; };
  const fmtMonth = d => { const [y, m] = d.split('-'); return `${MONTH[+m - 1]} ${y}`; };
  const span = e => {
    const a = fmtMonth(e.starts_on), b = e.ends_on ? fmtMonth(e.ends_on) : 'now';
    return a === b ? a : `${a} - ${b}`;
  };
  const duration = e => {
    const ms = Date.parse((e.ends_on ?? H.data.today) + 'T12:00:00') - Date.parse(e.starts_on + 'T12:00:00');
    const days = Math.round(ms / 86400000) + 1;
    if (days < 60) return plural(days, 'day');
    const months = Math.round(days / 30.44);
    if (months < 24) return plural(months, 'month');
    return `${Math.round(months / 12 * 10) / 10} years`;
  };
  const tip = text => `data-tip="${esc(text)}"`;

  // ---- pieces ----------------------------------------------------------------------------------------------
  function moodBar(m, { width = 120, height = 8 } = {}) {
    const n = m.positive + m.neutral + m.negative;
    if (!n) return `<span class="hm-moodbar empty" style="width:${width}px;height:${height}px"></span>`;
    const parts = ['positive', 'neutral', 'negative'].filter(k => m[k]);
    return `<span class="hm-moodbar" style="width:${width}px;height:${height}px" ${tip(parts.map(k => `${m[k]} ${k}`).join(' · '))}>${parts.map(k => `<i style="flex:${m[k]};background:${MOOD[k]}"></i>`).join('')}</span>`;
  }
  const chips = (list, n = 3) => list.length ? list.slice(0, n).map(x => `<span class="hm-chip">${esc(x.label)}${x.n > 1 ? ` <b>${x.n}</b>` : ''}</span>`).join('') : '<span class="hm-none">-</span>';
  const legend = () => `<div class="hm-legend">${['positive', 'neutral', 'negative'].map(k => `<span><i style="background:${MOOD[k]}"></i>${MOOD_LABEL[k]}</span>`).join('')}</div>`;

  function tiles(d) {
    const t = d.totals, r = d.recall;
    const lucidBest = ['control', 'sustained', 'flicker'].find(k => t.lucidity[k]);
    const tile = (label, value, sub, act) => `<div class="hm-tile${act ? ' click' : ''}" ${act ? `data-act="${act}" role="button" tabindex="0"` : ''}><span class="hm-tl">${label}</span><b class="hm-tv">${value}</b><span class="hm-ts">${sub}</span></div>`;
    return `<div class="hm-tiles">
      ${tile('Dreams logged', t.dreams, [t.last_30 ? `${t.last_30} in the last 30 days` : 'none in the last 30 days', t.old ? `${t.old} remembered from earlier years` : ''].filter(Boolean).join(' · '), 'journal')}
      ${tile('Lucid dreams', t.lucid, t.dreams ? `${pct(t.lucid, t.dreams)}% of dreams${lucidBest ? ` · deepest: ${LUCID_LABEL[lucidBest]}` : ''}` : 'nothing logged yet')}
      ${tile('Recall, last 30 days', r.last_30.per_night ?? '-', r.last_30.nights ? `dreams per night · ${plural(r.last_30.nights, 'check-in')}${r.check_in_streak > 1 ? ` · ${r.check_in_streak}-morning streak` : ''}` : 'no morning check-ins yet', 'morning')}
      ${tile('Mood', t.dreams ? moodBar(t.mood, { width: 132, height: 10 }) : '-', t.dreams ? ['positive', 'neutral', 'negative'].map(k => `${t.mood[k]} ${k}`).join(' · ') : 'nothing logged yet')}
      ${tile('On the map', t.places, `markers · ${plural(t.regions, 'region')}${t.to_place ? ` · <span class="hm-warn">${t.to_place} to place</span>` : ''}`, t.to_place ? 'inbox' : 'map')}
      ${tile('People in dreams', t.people, `${plural(t.life_events, 'life event')} logged`, 'people')}
    </div>`;
  }

  function periodsTable(d) {
    let rows = d.events.slice();
    if (H.onlyWithDreams) rows = rows.filter(e => e.dreams);
    if (H.newestFirst) rows.reverse();
    const maxN = Math.max(1, ...d.events.map(e => e.dreams), d.outside?.dreams ?? 0);
    const row = (e, outside = false) => {
      const where = e.where.slice(0, 2).map(w => `${w.label}${e.where.length > 1 ? ` ${w.n}` : ''}`).join(', ');
      return `<tr class="${e.dreams ? '' : 'dim'}${e.current ? ' now' : ''}">
        <td class="hm-pt">${outside ? '<b>Outside any life period</b><span class="hm-sub">dreams whose dates fall between periods</span>'
          : `<button class="hm-link" data-event="${e.id}" title="${esc(e.title)}"><b>${esc(short(e.title))}</b>${e.current ? ' <span class="hm-now">now</span>' : ''}</button><span class="hm-sub">${esc(span(e))} · ${duration(e)}${e.kind !== 'period' ? ` · ${e.kind}` : ''}</span>`}</td>
        <td class="hm-num"><span class="hm-count"><i style="width:${Math.round(e.dreams / maxN * 56)}px"></i><b>${e.dreams}</b></span></td>
        <td>${e.dreams ? moodBar(e.mood) : '<span class="hm-none">no dreams logged</span>'}</td>
        <td class="hm-num">${e.dreams ? `${e.lucid}<span class="hm-sub">${pct(e.lucid, e.dreams)}%</span>` : ''}</td>
        <td>${e.dreams ? chips(e.themes) : ''}</td>
        <td>${e.dreams ? chips(e.feelings) : ''}</td>
        <td>${e.dreams ? esc(where || '-') : ''}</td>
        <td>${e.dreams ? chips(e.people, 2) : ''}</td>
        <td>${!outside && e.dreams ? `<button class="btn sm" data-map="${e.id}" title="Open the map in Mood mode, showing only this period">Map</button>` : ''}</td></tr>`;
    };
    const outside = d.outside ? row({ ...d.outside, id: 0 }, true) : '';
    return `<section class="hm-card">
      <div class="hm-head"><div><h3>Life periods</h3><span class="hm-sub">What your dreams looked like in each part of your life. A dream counts in every period its dates fall in.</span></div>
        <div class="grow"></div>${legend()}
        <label class="hm-check"><input type="checkbox" id="hm-only" ${H.onlyWithDreams ? 'checked' : ''}> Only periods with dreams</label>
        <div class="seg small"><button data-order="old" class="${H.newestFirst ? '' : 'on'}">Oldest first</button><button data-order="new" class="${H.newestFirst ? 'on' : ''}">Newest first</button></div></div>
      ${d.events.length ? `<div class="hm-tablewrap"><table class="hm-table">
        <thead><tr><th>Period</th><th class="hm-num">Dreams</th><th>Mood</th><th class="hm-num">Lucid</th><th>Themes</th><th>Feelings</th><th>Where</th><th>People</th><th></th></tr></thead>
        <tbody>${H.newestFirst ? outside : ''}${rows.map(e => row(e)).join('')}${H.newestFirst ? '' : outside}</tbody></table></div>`
        : '<div class="hm-empty">No life events yet. Add the periods of your life on the Life page and this table shows how your dreams changed between them.</div>'}
    </section>`;
  }

  function changeGrid(d) {
    const cols = d.events.filter(e => e.dreams);
    if (d.outside) cols.push({ ...d.outside, id: 0, title: 'Outside periods', starts_on: '' });
    const pick = { themes: 'themes', feelings: 'feelings', where: 'where', people: 'people' }[H.grid];
    const totals = new Map();
    for (const c of cols) for (const x of c[pick]) { const e = totals.get(x.key) ?? { key: x.key, label: x.label, n: 0 }; e.n += x.n; totals.set(x.key, e); }
    const rows = [...totals.values()].sort((a, b) => b.n - a.n || String(a.label).localeCompare(String(b.label))).slice(0, 10);
    const tabs = [['themes', 'Themes'], ['feelings', 'Feelings'], ['where', 'Where'], ['people', 'People']];
    let body;
    if (cols.length < 1 || !rows.length) body = `<div class="hm-empty">${cols.length ? `No ${H.grid} tagged in these dreams yet.` : 'Once dreams fall into your life periods, this grid shows which themes, feelings, places and people come and go between them.'}</div>`;
    else {
      const cell = (c, r) => {
        const n = c[pick].find(x => x.key === r.key)?.n ?? 0;
        const share = c.dreams ? n / c.dreams : 0;
        const step = n ? Math.min(HEAT.length - 1, 1 + Math.floor(share * (HEAT.length - 1))) : -1;
        const ink = step >= 4 ? '#fff' : 'var(--ink)';
        return `<td><span class="hm-cell${n ? '' : ' zero'}" style="${n ? `background:${HEAT[step]};color:${ink}` : ''}" ${tip(`${short(c.title)}: ${r.label} in ${n} of ${plural(c.dreams, 'dream')}${n ? ` (${pct(n, c.dreams)}%)` : ''}`)}>${n || ''}</span></td>`;
      };
      body = `<div class="hm-tablewrap"><table class="hm-grid"><thead><tr><th></th>${cols.map(c => `<th title="${esc(c.title)}"><span>${esc(short(c.title))}</span><small>${c.starts_on ? c.starts_on.slice(0, 4) : ''}</small></th>`).join('')}<th class="hm-num">All</th></tr></thead>
        <tbody>${rows.map(r => `<tr><th>${esc(r.label)}</th>${cols.map(c => cell(c, r)).join('')}<td class="hm-num">${r.n}</td></tr>`).join('')}
        <tr class="hm-foot"><th>Dreams</th>${cols.map(c => `<td class="hm-num">${c.dreams}</td>`).join('')}<td></td></tr></tbody></table></div>
        <div class="hm-scale"><span>Share of that period's dreams</span>${HEAT.map(h => `<i style="background:${h}"></i>`).join('')}<span>more</span></div>`;
    }
    return `<section class="hm-card">
      <div class="hm-head"><div><h3>What changed between periods</h3><span class="hm-sub">How often each one shows up in every period that has dreams. Darker = a bigger share of that period's dreams.</span></div><div class="grow"></div>
        <div class="seg small">${tabs.map(([k, l]) => `<button data-grid="${k}" class="${H.grid === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      ${body}</section>`;
  }

  function yearsChart(d) {
    if (!d.years.length) return `<section class="hm-card"><div class="hm-head"><div><h3>Dreams per year</h3></div></div><div class="hm-empty">Nothing logged yet.</div></section>`;
    const first = +d.years[0].year, last = Math.max(+d.today.slice(0, 4), +d.years[d.years.length - 1].year);
    const by = new Map(d.years.map(y => [+y.year, y]));
    const list = []; for (let y = first; y <= last; y++) list.push(by.get(y) ?? { year: String(y), n: 0, positive: 0, neutral: 0, negative: 0, none: 0 });
    const max = Math.max(...list.map(y => y.n));
    const W = 560, Hh = 150, padL = 28, padB = 22, padT = 8, plotW = W - padL - 4, plotH = Hh - padB - padT;
    const step = plotW / list.length, bw = Math.max(3, Math.min(28, step - 4));
    const ticks = max <= 4 ? [...Array(max + 1).keys()] : [0, Math.round(max / 2), max];
    const y = v => padT + plotH - v / max * plotH;
    let bars = '';
    list.forEach((yr, i) => {
      const x = padL + i * step + (step - bw) / 2;
      let top = padT + plotH;
      const parts = [['negative', yr.negative], ['neutral', yr.neutral + yr.none], ['positive', yr.positive]].filter(p => p[1]);
      parts.forEach(([k, v], j) => {
        const h = v / max * plotH;
        const gap = j < parts.length - 1 ? 2 : 0;
        const rTop = j === parts.length - 1;
        top -= h;
        bars += rTop ? `<path d="M${x},${top + h - gap} V${top + Math.min(3, h)} Q${x},${top} ${x + Math.min(3, bw / 2)},${top} H${x + bw - Math.min(3, bw / 2)} Q${x + bw},${top} ${x + bw},${top + Math.min(3, h)} V${top + h - gap} Z" fill="${MOOD[k]}"/>`
          : `<rect x="${x}" y="${top}" width="${bw}" height="${Math.max(0, h - gap)}" fill="${MOOD[k]}"/>`;
      });
      bars += `<rect class="hm-hit" x="${padL + i * step}" y="${padT}" width="${step}" height="${plotH}" ${tip(`${yr.year}: ${plural(yr.n, 'dream')}${yr.n ? ' · ' + ['positive', 'neutral', 'negative'].filter(k => yr[k]).map(k => `${yr[k]} ${k}`).join(' · ') : ''}`)}/>`;
    });
    const every = Math.ceil(list.length / 10);
    const xl = list.map((yr, i) => (i % every === 0 || i === list.length - 1) ? `<text x="${padL + i * step + step / 2}" y="${Hh - 6}" text-anchor="middle">${yr.year}</text>` : '').join('');
    const yl = ticks.map(t => `<line x1="${padL}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}" class="${t ? 'grid' : 'base'}"/><text x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('');
    return `<section class="hm-card"><div class="hm-head"><div><h3>Dreams per year</h3><span class="hm-sub">Old dreams count in the year they are placed in. Empty years are years with nothing logged yet.</span></div><div class="grow"></div>${legend()}</div>
      <svg class="hm-chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Dreams per year by mood">${yl}${bars}${xl}</svg></section>`;
  }

  function recallCard(d) {
    const nights = new Map(d.recall.nights.map(n => [n.morning, n]));
    const end = new Date(d.today + 'T12:00:00Z');
    const dow = (end.getUTCDay() + 6) % 7; // Monday = 0
    const start = new Date(end.getTime() - (7 * 7 + dow) * 86400000);
    const max = Math.max(1, ...d.recall.nights.map(n => n.remembered));
    let cells = '';
    for (let w = 0; w < 8; w++) {
      let col = '';
      for (let k = 0; k < 7; k++) {
        const t = new Date(start.getTime() + (w * 7 + k) * 86400000);
        const iso = t.toISOString().slice(0, 10);
        if (iso > d.today) { col += '<i class="future"></i>'; continue; }
        const n = nights.get(iso);
        const v = n?.remembered ?? 0;
        const cls = !n ? 'none' : v ? '' : 'zero';
        const step = v ? Math.min(HEAT.length - 1, 2 + Math.round((v / max) * (HEAT.length - 3))) : 0;
        col += `<i class="${cls}" style="${v ? `background:${HEAT[step]}` : ''}" ${tip(`${fmtDay(iso)}: ${!n ? 'no check-in, no dream logged' : `${plural(v, 'dream')} remembered${n.checked_in ? '' : ' (logged, no check-in)'}`}`)}></i>`;
      }
      cells += `<span class="hm-week">${col}</span>`;
    }
    const r = d.recall;
    return `<section class="hm-card"><div class="hm-head"><div><h3>Recall, last 8 weeks</h3><span class="hm-sub">One square per morning, Monday on top. Darker = more dreams remembered.</span></div><div class="grow"></div><button class="btn sm" data-act="morning">Morning check-in</button></div>
      <div class="hm-recall"><div class="hm-cal">${cells}</div>
        <div class="hm-rstats"><div><b>${r.last_7.per_night ?? '-'}</b><span>per night, last 7 days</span></div><div><b>${r.last_30.with_recall ?? '-'}${r.last_30.with_recall != null ? '%' : ''}</b><span>of checked mornings with a dream</span></div>
          <div><b>${r.best_night?.remembered ?? '-'}</b><span>best night${r.best_night?.remembered ? ` (${fmtDay(r.best_night.morning)})` : ''}</span></div></div></div>
      <div class="hm-scale"><i class="none"></i><span>nothing</span><i class="zero"></i><span>checked in, none remembered</span>${HEAT.slice(2).map(h => `<i style="background:${h}"></i>`).join('')}<span>more dreams</span></div></section>`;
  }

  function topLists(d) {
    const t = d.totals;
    const list = (title, items, kind, empty) => `<div class="hm-top"><h4>${title}</h4>${items.length ? items.slice(0, 6).map(x =>
      `<button class="hm-toprow" ${kind ? `data-reveal="${kind}" data-id="${x.key}" data-depth="${x.depth ?? ''}"` : 'disabled'}><span>${esc(x.label)}</span><b>${x.n}</b></button>`).join('') : `<div class="hm-none">${empty}</div>`}</div>`;
    return `<section class="hm-card"><div class="hm-head"><div><h3>Most dreamed</h3><span class="hm-sub">All dreams. Click a place or region to show it on the map.</span></div></div>
      <div class="hm-tops">${list('Places', t.places_top ?? [], 'place', 'No dreams placed on markers yet.')}${list('Regions', d.top_regions, 'region', 'No dreams in regions yet.')}
        ${list('People', t.people_top ?? [], null, 'Nobody tagged yet.')}${list('Themes', t.themes, null, 'No themes yet.')}</div></section>`;
  }

  function recentCard(d) {
    const when = r => r.date_precision === 'day' ? fmtDay(r.dreamed_on) : r.day_from.slice(0, 4) === r.day_to.slice(0, 4) ? `around ${r.day_from.slice(0, 4)}` : `${r.day_from.slice(0, 4)}-${r.day_to.slice(0, 4)}`;
    return `<section class="hm-card"><div class="hm-head"><div><h3>Latest dreams</h3></div><div class="grow"></div><button class="btn sm" data-act="journal">Journal</button></div>
      ${d.recent.length ? d.recent.map(r => `<button class="hm-dream" data-dream="${r.number}"><span class="hm-dot" style="background:${r.mood ? MOOD[r.mood] : '#e7e7e7'}" ${tip(r.mood ? MOOD_LABEL[r.mood] : 'No mood')}></span>
        <span class="hm-dn">#${String(r.number).padStart(3, '0')}</span><span class="hm-dt">${esc(r.title)}</span>${r.lucidity !== 'none' ? `<span class="tag lucid">${esc(r.lucidity)}</span>` : ''}<span class="hm-dw">${esc(when(r))}</span></button>`).join('')
        : '<div class="hm-empty">No dreams yet.</div>'}</section>`;
  }

  // ---- page ---------------------------------------------------------------------------------------------------
  function render() {
    const d = H.data, page = $('#page');
    if (!d) { page.innerHTML = '<div class="hm"><div class="hm-empty">Loading...</div></div>'; return; }
    const keep = page.querySelector('.hm')?.scrollTop ?? 0;
    const t = d.totals;
    page.innerHTML = `<div class="hm"><div class="hm-inner">
      <div class="hm-title"><h2>Home</h2><span class="hm-sub">${t.dreams ? `${plural(t.dreams, 'dream')}${t.first ? ` going back to ${t.first.slice(0, 4)}` : ''} · ${plural(d.events.filter(e => e.dreams).length, 'life period')} with dreams` : 'Log your first dream to start filling this in.'}</span></div>
      ${tiles(d)}
      ${periodsTable(d)}
      ${changeGrid(d)}
      <div class="hm-two">${yearsChart(d)}${recallCard(d)}</div>
      <div class="hm-two">${topLists(d)}${recentCard(d)}</div>
    </div><div class="hm-tip" hidden></div></div>`;
    const root = page.querySelector('.hm');
    root.scrollTop = keep;
    bind(root);
  }

  function bind(root) {
    const tipEl = root.querySelector('.hm-tip');
    root.addEventListener('mouseover', e => {
      const el = e.target.closest('[data-tip]');
      if (!el) { tipEl.hidden = true; return; }
      tipEl.textContent = el.dataset.tip; tipEl.hidden = false;
    });
    root.addEventListener('mousemove', e => {
      if (tipEl.hidden) return;
      const r = root.getBoundingClientRect();
      const x = Math.min(e.clientX - r.left + 14, r.width - tipEl.offsetWidth - 8);
      tipEl.style.left = x + 'px'; tipEl.style.top = (e.clientY - r.top + root.scrollTop + 16) + 'px';
    });
    root.addEventListener('mouseleave', () => { tipEl.hidden = true; });
    root.querySelector('#hm-only')?.addEventListener('change', e => { H.onlyWithDreams = e.target.checked; savePrefs(); render(); });
    root.querySelectorAll('[data-order]').forEach(b => b.addEventListener('click', () => { H.newestFirst = b.dataset.order === 'new'; savePrefs(); render(); }));
    root.querySelectorAll('[data-grid]').forEach(b => b.addEventListener('click', () => { H.grid = b.dataset.grid; savePrefs(); render(); }));
    root.querySelectorAll('[data-map]').forEach(b => b.addEventListener('click', () => {
      const e = H.data.events.find(x => x.id === +b.dataset.map);
      if (e) showOnMap({ from: e.starts_on, to: e.ends_on ?? null });
    }));
    root.querySelectorAll('[data-event]').forEach(b => b.addEventListener('click', () => openLifeEvent(+b.dataset.event)));
    root.querySelectorAll('[data-dream]').forEach(b => b.addEventListener('click', () => openDream(+b.dataset.dream)));
    root.querySelectorAll('[data-reveal]').forEach(b => b.addEventListener('click', () => revealOnMap(b.dataset.reveal, +b.dataset.id, b.dataset.depth || 'surface')));
    root.querySelectorAll('[data-act]').forEach(b => {
      const go = () => ({ journal: () => setView('journal'), people: () => setView('people'), inbox: () => setView('inbox'), map: () => setView('map'), morning: () => $('#morning').click() })[b.dataset.act]?.();
      b.addEventListener('click', go);
      b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
  }

  async function load() {
    const d = await safe(() => api('dashboard'));
    if (!d) return;
    const same = H.data && JSON.stringify(H.data) === JSON.stringify(d);
    H.data = d;
    if (!same && st.view === 'home') render();
  }

  return {
    async show() {
      $('#side-panel').innerHTML = `<div class="sec">HOME</div><div class="filters"><div class="hint">Everything you have logged, and how your dreams changed between the periods of your life. It updates on its own as you log dreams and check in.</div>
        <button class="btn primary" id="hm-new">New dream</button><button class="btn" id="hm-life">Add a life period</button></div>`;
      $('#hm-new').addEventListener('click', () => $('#new-dream').click());
      $('#hm-life').addEventListener('click', () => openLifeEvent(null));
      render();
      await load();
      render();
    },
    refresh: load,
  };
}
