// Journal, morning capture and life events: the pages that replace the map when you open Journal or Life,
// and the drawer for writing or editing a dream or a life event.
// Everything here talks to the same database as the map and the Claude extension.

import { floorOptions } from './floors.js';

// The Typical Dreams Questionnaire motifs in groups, so the right one is quick to find.
const MOTIF_GROUPS = [
  ['Danger and threat', ['tdq01', 'tdq02', 'tdq04', 'tdq09', 'tdq24', 'tdq27', 'tdq39', 'tdq40', 'tdq42', 'tdq43']],
  ['Body and movement', ['tdq07', 'tdq11', 'tdq12', 'tdq15', 'tdq18', 'tdq33', 'tdq37', 'tdq44']],
  ['Failure and embarrassment', ['tdq03', 'tdq06', 'tdq08', 'tdq13', 'tdq14', 'tdq30', 'tdq31', 'tdq38']],
  ['Forces of nature', ['tdq21', 'tdq22', 'tdq23', 'tdq34']],
  ['Becoming something else', ['tdq17', 'tdq19', 'tdq25', 'tdq26', 'tdq28', 'tdq49', 'tdq50']],
  ['Powers and other worlds', ['tdq16', 'tdq20', 'tdq46', 'tdq47', 'tdq48', 'tdq51', 'tdq52', 'tdq54']],
  ['People, death and closeness', ['tdq29', 'tdq32', 'tdq35', 'tdq36', 'tdq45', 'tdq55']],
  ['Pleasant and everyday', ['tdq05', 'tdq10', 'tdq41', 'tdq53']],
];
const MOODS = [['positive', 'Positive'], ['neutral', 'Neutral'], ['negative', 'Negative']];
const MOOD_COLOR = { positive: '#BFE3C8', neutral: '#E4E5E9', negative: '#F4C7CF' };
const DEPTHS = [['surface', 'Surface'], ['high', 'High'], ['underground', 'Underground']];
const DEPTH_LABEL = { surface: 'Surface', high: 'High elevation', underground: 'Underground' };
const QUADS = ['NW', 'NE', 'C', 'SW', 'SE'];
const KIND_LABEL = { period: 'Period', event: 'Event', change: 'Change' };
const pad = n => '#' + String(n).padStart(3, '0');
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const nowHM = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const monthLabel = ym => { const [y, m] = ym.split('-'); return new Date(+y, +m - 1, 1).toLocaleString('en-GB', { month: 'long', year: 'numeric' }); };
const dayLabel = d => new Date(d + 'T12:00:00').toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const clone = o => JSON.parse(JSON.stringify(o));
const PRECISION = [['month', 'Month'], ['year', 'Year'], ['era', 'Life period']];
const RECURRING = [['few', 'A few times'], ['often', 'Often'], ['years', 'For years']];
const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
const RECUR_LABEL = { few: 'came back a few times', often: 'came back often', years: 'came back for years' };
const yr = d => d ? d.slice(0, 4) : '';
// "Wed 3 Dec 2026" for a known day; "February 2004", "~1998" or "Childhood (1994-2001)" for old remembered dreams.
export function whenLabel(d) {
  const p = d.date_precision || 'day';
  if (p === 'day') return `${dayLabel(d.dreamed_on)} ${yr(d.dreamed_on)}`;
  if (p === 'month') return monthLabel((d.date_from || d.dreamed_on).slice(0, 7));
  if (p === 'year') return '~' + yr(d.date_from || d.dreamed_on);
  const span = yr(d.date_from) === yr(d.date_to) ? '~' + yr(d.date_from) : `${yr(d.date_from)}-${yr(d.date_to)}`;
  return d.era ? `${d.era} (${span})` : span;
}

export function createJournal(ctx) {
  const { st, api, safe, toast, esc, $ } = ctx;
  const J = {
    vocab: null, filters: { q: '', mood: '', type: '', theme: '', depth: '', region_id: '', lucid: false, unplaced: false, from: '', to: '' },
    list: [], total: 0, openNumber: null, detail: null,
    events: [], openEvent: null, eventDreams: [],
    people: [], openPerson: null, personDreams: [], personEdit: null,
    drawer: null, // { kind: 'dream'|'life', draft, base, dirty }
    openSections: new Set(),
  };
  try { const s = JSON.parse(localStorage.getItem('dream-atlas.journal') || '{}'); if (Array.isArray(s.open)) J.openSections = new Set(s.open); } catch { /* ignore */ }
  const savePrefs = () => { try { localStorage.setItem('dream-atlas.journal', JSON.stringify({ open: [...J.openSections] })); } catch { /* ignore */ } };

  async function loadVocab(force) {
    if (!J.vocab || force) J.vocab = await safe(() => api('journalVocab'));
    return J.vocab;
  }
  const label = (list, code) => J.vocab?.[list]?.find(t => t.code === code)?.label ?? code;
  const feelingCore = code => { const f = J.vocab.feeling.find(t => t.code === code); return f?.parent ?? code; };

  // ---- journal page -------------------------------------------------------------------------

  async function loadList() {
    const f = { ...J.filters, region_id: J.filters.region_id ? +J.filters.region_id : null };
    const r = await safe(() => api('journal', f));
    if (!r) return;
    J.list = r.dreams; J.total = r.total;
    if (st.view === 'journal') { renderJournalList(); }
  }

  function renderJournalSide() {
    const el = $('#side-panel');
    const f = J.filters, v = J.vocab;
    const opt = (val, text, cur) => `<option value="${esc(val)}" ${String(cur) === String(val) ? 'selected' : ''}>${esc(text)}</option>`;
    el.innerHTML = `<div class="sec">RECALL</div>
      <div class="recall-card" id="recall-card"><div class="hint">Loading...</div></div>
      <div class="sec">JOURNAL</div>
      <div class="filters">
        <input class="txt" id="jf-q" placeholder="Search words..." value="${esc(f.q)}" aria-label="Search dream text">
        <div class="seg small" id="jf-mood">${[['', 'All'], ...MOODS.map(([k, l]) => [k, l])].map(([k, l]) => `<button data-v="${k}" class="${f.mood === k ? 'on' : ''}" ${k ? `title="${l}"` : ''}>${k ? `<span class="dot" style="background:${MOOD_COLOR[k]}"></span>` : l}</button>`).join('')}</div>
        <label class="fl">Theme<select class="sel" id="jf-theme">${opt('', 'Any', f.theme)}${v.theme.map(t => opt(t.code, t.label, f.theme)).join('')}</select></label>
        <label class="fl">Type<select class="sel" id="jf-type">${opt('', 'Any', f.type)}${v.dream_type.map(t => opt(t.code, t.label, f.type)).join('')}</select></label>
        <label class="fl">Depth<select class="sel" id="jf-depth">${opt('', 'Any', f.depth)}${DEPTHS.map(([k, l]) => opt(k, l, f.depth)).join('')}</select></label>
        <label class="fl">Region<select class="sel" id="jf-region">${opt('', 'Any', f.region_id)}${v.regions.map(r => opt(r.id, `${r.name} (${DEPTH_LABEL[r.depth].split(' ')[0].toLowerCase()})`, f.region_id)).join('')}</select></label>
        <div class="fl-row"><label class="fl">From<input type="date" class="txt" id="jf-from" value="${esc(f.from)}"></label><label class="fl">To<input type="date" class="txt" id="jf-to" value="${esc(f.to)}"></label></div>
        <label class="check"><input type="checkbox" id="jf-lucid" ${f.lucid ? 'checked' : ''}> Lucid moments only</label>
        <label class="check"><input type="checkbox" id="jf-unplaced" ${f.unplaced ? 'checked' : ''}> Waiting to be placed</label>
        <button class="sec-link" id="jf-clear">Clear filters</button>
      </div>
`;
    renderRecall();
    const set = (k, val) => { J.filters[k] = val; loadList(); };
    let t;
    el.querySelector('#jf-q').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => set('q', e.target.value), 200); });
    el.querySelectorAll('#jf-mood button').forEach(b => b.addEventListener('click', () => { J.filters.mood = b.dataset.v; renderJournalSide(); loadList(); }));
    for (const [id, k] of [['theme', 'theme'], ['type', 'type'], ['depth', 'depth'], ['region', 'region_id'], ['from', 'from'], ['to', 'to']]) {
      el.querySelector('#jf-' + id).addEventListener('change', e => set(k, e.target.value));
    }
    el.querySelector('#jf-lucid').addEventListener('change', e => set('lucid', e.target.checked));
    el.querySelector('#jf-unplaced').addEventListener('change', e => set('unplaced', e.target.checked));
    el.querySelector('#jf-clear').addEventListener('click', () => {
      J.filters = { q: '', mood: '', type: '', theme: '', depth: '', region_id: '', lucid: false, unplaced: false, from: '', to: '' };
      renderJournalSide(); loadList();
    });
  }

  function renderJournalPage() {
    const page = $('#page');
    page.innerHTML = `<div class="page-cols">
        <section class="list-col"><div class="list-head"><b>Dreams</b><span id="j-count"></span><div class="grow"></div><button class="btn primary sm" id="j-new">New dream</button></div><div class="list-scroll" id="j-list"></div></section>
        <section class="detail-col" id="j-detail"></section>
      </div>`;
    page.querySelector('#j-new').addEventListener('click', () => newDream());
    renderJournalList();
    renderDetail();
  }

  function renderJournalList() {
    const box = $('#j-list');
    if (!box) return;
    const filtered = J.list.length !== J.total;
    $('#j-count').textContent = filtered ? `${J.list.length} of ${J.total}` : String(J.total);
    if (!J.list.length) {
      box.innerHTML = J.total ? `<div class="empty">No dreams match these filters.</div>`
        : `<div class="empty">No dreams yet. Press <kbd>Ctrl N</kbd> to write this morning's dream, or tell it to Claude with the Dream Atlas extension on.</div>`;
      return;
    }
    let html = '', month = '';
    for (const d of J.list) {
      const p = d.date_precision || 'day';
      const m = p === 'day' || p === 'month' ? d.dreamed_on.slice(0, 7) : p === 'era' && d.era ? 'era:' + d.era : d.dreamed_on.slice(0, 4);
      if (m !== month) {
        month = m;
        html += `<div class="month">${m.startsWith('era:') ? `${esc(d.era)}, remembered later` : m.length === 4 ? `${m}, remembered later` : monthLabel(m)}</div>`;
      }
      const dateCell = p === 'day' ? `<b>${new Date(d.dreamed_on + 'T12:00:00').getDate()}</b><small>${dayLabel(d.dreamed_on).split(' ')[0]}</small>`
        : `<b class="approx">~</b><small>${p === 'month' ? 'month' : p === 'year' ? 'year' : 'period'}</small>`;
      html += `<button class="jrow ${J.openNumber === d.number ? 'on' : ''} ${p !== 'day' ? 'old' : ''}" data-n="${d.number}" title="${esc(whenLabel(d))}">
        <span class="jdate">${dateCell}</span>
        <span class="jbody"><span class="jtitle">${d.mood ? `<span class="dot" style="background:${MOOD_COLOR[d.mood]}"></span>` : ''}${esc(d.title)}${d.lucidity !== 'none' ? ' <span class="tag lucid">lucid</span>' : ''}${d.recurring ? ' <span class="tag">recurring</span>' : ''}${d.unplaced ? ' <span class="tag warn">to place</span>' : ''}</span>
        <span class="jex">${esc(d.excerpt ?? '')}</span>
        <span class="jmeta"><span>${pad(d.number)}</span>${p !== 'day' ? `<span>${esc(whenLabel(d))}</span>` : ''}${d.where ? `<span>${esc(d.where)}</span>` : ''}${d.themes ? `<span>${esc(d.themes)}</span>` : ''}</span></span>
      </button>`;
    }
    box.innerHTML = html;
    box.querySelectorAll('.jrow').forEach(b => b.addEventListener('click', () => openDream(+b.dataset.n)));
  }

  async function openDream(number) {
    J.openNumber = number;
    const d = await safe(() => api('dreamEdit', number));
    if (!d) return;
    J.detail = d;
    if (st.view !== 'journal') ctx.setView('journal');
    else { renderJournalList(); renderDetail(); }
  }

  function tagChips(tags, list) {
    const ts = tags.filter(t => t.list === list);
    if (!ts.length) return '';
    return ts.map(t => `<span class="chip ${t.by === 'claude' ? 'by-claude' : ''}" title="${t.by === 'claude' ? 'Picked by Claude' : 'Yours'}">${esc(t.label)}</span>`).join('');
  }

  function renderDetail() {
    const el = $('#j-detail');
    if (!el) return;
    const d = J.detail;
    if (!d || d.dream.number !== J.openNumber) {
      el.innerHTML = `<div class="detail-empty"><div class="hint">Pick a dream on the left, or start a new one.</div><div class="hint"><kbd>Ctrl N</kbd> new dream · <kbd>Ctrl K</kbd> search the map</div></div>`;
      return;
    }
    const x = d.dream, v = J.vocab;
    const facts = [
      x.mood && `<span class="chip"><span class="dot" style="background:${MOOD_COLOR[x.mood]}"></span>${x.mood[0].toUpperCase() + x.mood.slice(1)}</span>`,
      x.dream_type && `<span class="chip">${esc(label('dream_type', x.dream_type))}</span>`,
      x.lucidity !== 'none' && `<span class="chip lucid">Lucid: ${esc(label('lucidity', x.lucidity).toLowerCase())}</span>`,
      x.vividness && `<span class="chip">Vivid ${x.vividness}/5</span>`,
      x.recall && `<span class="chip">Recall ${x.recall}/5</span>`,
      x.last_of_night && `<span class="chip">Last of the night</span>`,
      x.recurring && `<span class="chip">Recurring: ${RECUR_LABEL[x.recurring]}</span>`,
      x.logged_later && `<span class="chip">Written down later</span>`,
    ].filter(Boolean).join('');
    const locs = d.locations.map(l => {
      const exact = l.place ? `${l.place}${l.floor_label ? ` · ${l.floor_label}` : ''}` : l.region || (l.cell ? `cell ${l.cell.x}, ${l.cell.y}` : null);
      const mismatch = l.quadrant && l.placed_quadrant && l.quadrant !== l.placed_quadrant;
      return `<div class="loc-line"><span class="chip">${esc(DEPTH_LABEL[l.depth])}</span>${exact ? `<b>${esc(exact)}</b>` : `<span class="tag warn">to place</span>`}
        ${l.quadrant ? `<span class="muted">said ${l.quadrant}${mismatch ? `, map says ${l.placed_quadrant}` : ''}</span>` : ''}${l.note ? `<span class="muted">· ${esc(l.note)}</span>` : ''}
        <span class="grow"></span>${exact ? `<button class="btn sm" data-show="${l.id}">Show on map</button>` : `<button class="btn sm primary" data-place="${l.id}">Place it</button>`}</div>`;
    }).join('');
    const block = (title, body) => body ? `<div class="dsec"><span class="field-label">${title}</span>${body}</div>` : '';
    const feelings = d.tags.filter(t => t.list === 'feeling');
    const hvdc = d.tags.filter(t => t.list.startsWith('hvdc_'));
    el.innerHTML = `<div class="detail">
      <div class="d-head"><div><div class="d-meta">${pad(x.number)} · ${esc(whenLabel({ ...x, era: d.life_periods?.find(e => e.id === x.era_event_id)?.title }))}${x.date_note ? ` (${esc(x.date_note)})` : ''}${d.period_order?.position ? ` · ${ordinal(d.period_order.position)} of ${d.period_order.in_period} in this period` : ''}${x.woke_at ? ` · woke ${esc(x.woke_at.slice(0, 5))}` : ''} · ${x.created_by === 'claude' ? 'logged with Claude' : 'written in the app'}</div>
        <h2>${esc(x.title)}</h2></div>
        <div class="row-btns"><button class="btn" id="d-edit">Edit</button><button class="btn danger" id="d-del">Delete</button></div></div>
      ${facts ? `<div class="chips">${facts}</div>` : ''}
      ${block('Where', locs || '<div class="hint">No location yet. Edit the dream to add a quadrant, region or place.</div>')}
      ${block('The dream', `<div class="raw big">${esc(x.raw_text)}</div>`)}
      ${block('Summary', x.summary ? `<div class="hint">${esc(x.summary)}</div>` : '')}
      ${block('Themes', tagChips(d.tags, 'theme') && `<div class="chips">${tagChips(d.tags, 'theme')}</div>`)}
      ${block('Motifs', tagChips(d.tags, 'motif') && `<div class="chips">${tagChips(d.tags, 'motif')}</div>`)}
      ${block('Feelings', feelings.length ? `<div class="chips">${feelings.map(t => `<span class="chip ${t.by === 'claude' ? 'by-claude' : ''}">${esc(label('feeling', feelingCore(t.code)))}${feelingCore(t.code) !== t.code ? ' · ' + esc(t.label) : ''}</span>`).join('')}</div>` : '')}
      ${block('Life area - quality - feeling', d.triplets.length ? `<div class="chips">${d.triplets.map(t => `<span class="chip ${t.by === 'claude' ? 'by-claude' : ''}">${esc(label('life_area', t.area))} - ${esc(label('quality', t.quality).toLowerCase())} - ${esc(label('feeling', t.feeling).toLowerCase())}</span>`).join('')}</div>` : '')}
      ${block('Places that looked different', d.place_changes.map(p => `<div class="loc-line"><b>${esc(p.place)}</b><span class="muted">${esc(p.description)}</span></div>`).join(''))}
      ${block('Characters', d.characters.length ? `<div class="chips">${d.characters.map(c => `<span class="chip by-claude">${esc(c.label || c.person || c.identity)}${c.label || c.person ? ` <span class="muted">${esc(c.identity)}</span>` : ''}${c.metamorphosis ? ` <span class="muted">→ ${esc(c.metamorphosis)}</span>` : ''}</span>`).join('')}</div>` : '')}
      ${block('Interactions', d.interactions.length ? `<div class="chips">${d.interactions.map(i => `<span class="chip by-claude">${esc(i.type)}${i.with_character ? ' with ' + esc(i.with_character) : ''} <span class="muted">${esc(i.dreamer_role ?? '')}</span></span>`).join('')}</div>` : '')}
      ${block('Hall and Van de Castle codes', hvdc.length ? `<div class="chips">${hvdc.map(t => `<span class="chip ${t.by === 'claude' ? 'by-claude' : ''}">${esc(t.label)}</span>`).join('')}</div>` : '')}
      ${block('Associations', x.associations ? `<div class="raw">${esc(x.associations)}</div>` : '')}
      ${block('Sketches', d.sketches.length ? `<div class="thumbs">${d.sketches.map(s => thumb(s)).join('')}</div>` : '')}
      ${block('In waking life', d.life_events.length ? d.life_events.map(e => `<div class="loc-line"><b>${esc(e.title)}</b><span class="muted">${esc(e.starts_on)}${e.ends_on && e.ends_on !== e.starts_on ? ' to ' + esc(e.ends_on) : ''}</span></div>`).join('') : '')}
      ${d.tags.some(t => t.by === 'claude') || d.triplets.some(t => t.by === 'claude') || d.characters.length ? '<div class="hint"><span class="chip by-claude">dashed</span> means Claude picked it. Anything you add or change becomes yours.</div>' : ''}
    </div>`;
    el.querySelector('#d-edit').addEventListener('click', () => editDream(d));
    el.querySelector('#d-del').addEventListener('click', () => deleteDream(x));
    el.querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => ctx.showLocation(d.locations.find(l => l.id === +b.dataset.show))));
    el.querySelectorAll('[data-place]').forEach(b => b.addEventListener('click', () => ctx.placeLater(+b.dataset.place, x)));
    el.querySelectorAll('[data-sketch]').forEach(b => b.addEventListener('click', () => viewSketch(d.sketches.find(s => s.id === +b.dataset.sketch), x.number)));
  }

  function thumb(s) {
    if (s.kind === 'photo') return `<button class="thumb" data-sketch="${s.id}" title="${esc(s.name ?? 'Photo')}">${s.src ? `<img src="${s.src}" alt="">` : '<span class="muted">missing file</span>'}</button>`;
    return `<button class="thumb" data-sketch="${s.id}" title="Drawing"><img src="${drawingDataUrl(s.vector, 240, 160)}" alt=""></button>`;
  }

  async function deleteDream(x) {
    if (!confirm(`Delete dream ${pad(x.number)} "${x.title}"?\n\nThis removes it from the journal and the map. A copy of the text stays in the audit log.`)) return;
    if (await safe(() => api('deleteDream', x.number))) {
      toast(`${pad(x.number)} deleted.`);
      J.detail = null; J.openNumber = null;
      await Promise.all([loadList(), ctx.loadMap(), ctx.loadInbox()]);
      renderDetail();
    }
  }

  // ---- the dream drawer ---------------------------------------------------------------------

  function emptyDream() {
    const h = new Date().getHours();
    return {
      number: null,
      dream: { dreamed_on: today(), woke_at: h < 12 ? nowHM() : '', title: '', raw_text: '', summary: '', dream_type: '', lucidity: 'none',
        mood: '', vividness: null, recall: null, last_of_night: false, associations: '',
        date_precision: 'day', era: '', date_note: '', recurring: '' },
      tags: [], triplets: [], locations: [{ depth: 'surface', quadrant: '', region_id: null, place_id: null, cell: null, note: '' }],
      place_changes: [], sketches: [], characters: [],
    };
  }

  function draftFrom(d) {
    return {
      number: d.dream.number,
      dream: { ...d.dream, woke_at: d.dream.woke_at ? d.dream.woke_at.slice(0, 5) : '', summary: d.dream.summary ?? '', associations: d.dream.associations ?? '',
        dream_type: d.dream.dream_type ?? '', mood: d.dream.mood ?? '',
        date_note: d.dream.date_note ?? '', recurring: d.dream.recurring ?? '', era: d.dream.era_event_id ?? '',
        dreamed_on: d.dream.date_precision === 'month' ? d.dream.date_from.slice(0, 7)
          : d.dream.date_precision === 'year' ? d.dream.date_from.slice(0, 4) : d.dream.dreamed_on },
      tags: d.tags.filter(t => ['theme', 'motif', 'feeling'].includes(t.list)).map(t => ({ list: t.list, code: t.code, by: t.by })),
      triplets: d.triplets.map(t => ({ ...t })),
      locations: d.locations.map(l => ({ id: l.id, depth: l.depth, quadrant: l.quadrant ?? '', region_id: l.region_id, place_id: l.place_id, floor: l.floor ?? null, cell: l.cell, note: l.note ?? '', by: l.by })),
      place_changes: d.place_changes.map(p => ({ ...p })),
      sketches: d.sketches,
      characters: (d.characters ?? []).map(c => ({ id: c.id, label: c.label ?? '', identity: c.identity, person: c.person ?? '', gender: c.gender ?? '',
        age: c.age ?? 'A', is_group: c.is_group, is_dead: c.is_dead, is_imaginary: c.is_imaginary, metamorphosis: c.metamorphosis ?? '', by: c.by })),
    };
  }

  async function loadPeriods() {
    const e = await safe(() => api('lifeEvents'));
    J.periods = (e?.events ?? e ?? []).filter(x => x.ends_on || x.kind === 'period').sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  }
  async function newDream(opts = {}) {
    await Promise.all([loadVocab(true), loadPeriods()]);
    const draft = emptyDream();
    if (opts.dreamed_on) draft.dream.dreamed_on = opts.dreamed_on;
    openDrawer({ kind: 'dream', draft });
    setTimeout(() => $('#dr-text')?.focus(), 30);
  }
  async function editDream(d) {
    await Promise.all([loadVocab(true), loadPeriods()]);
    openDrawer({ kind: 'dream', draft: draftFrom(d) });
  }

  function openDrawer(state) {
    J.drawer = { ...state, base: JSON.stringify(state.draft), dirty: false };
    $('#drawer-wrap').hidden = false;
    document.body.classList.add('drawer-open');
    if (state.kind === 'dream') renderDreamDrawer(); else renderLifeDrawer();
  }
  function isDirty() { return J.drawer && JSON.stringify(J.drawer.draft) !== J.drawer.base; }
  function closeDrawer(force) {
    if (!J.drawer) return true;
    if (!force && isDirty() && !confirm('Close without saving? Your changes will be lost.')) return false;
    J.drawer = null;
    $('#drawer-wrap').hidden = true;
    $('#drawer').innerHTML = '';
    document.body.classList.remove('drawer-open');
    return true;
  }

  function section(key, title, summary, body, openByDefault) {
    const open = J.openSections.has(key) || (openByDefault && !J.openSections.has('!' + key));
    return `<div class="fsec ${open ? 'open' : ''}" data-sec="${key}">
      <button class="fsec-head" type="button"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg><span>${title}</span><span class="fsum">${summary}</span></button>
      <div class="fsec-body">${body}</div></div>`;
  }

  function renderDreamDrawer() {
    const D = J.drawer.draft, x = D.dream, v = J.vocab;
    const editing = !!D.number;
    const has = (list, code) => D.tags.some(t => t.list === list && t.code === code);
    const count = list => D.tags.filter(t => t.list === list).length;
    const scale = (key, val) => `<div class="dots" data-scale="${key}">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-n="${n}" class="${val >= n ? 'on' : ''}" aria-label="${n}"></button>`).join('')}</div>`;
    const motifQuery = J.motifQuery ?? '';
    const qualGroups = groupQualities(v.quality);

    $('#drawer').innerHTML = `
      <div class="dr-head"><b>${editing ? `Edit ${pad(D.number)}` : 'New dream'}</b><span class="muted">${editing ? '' : 'Write it down fast; the rest can wait.'}</span><div class="grow"></div><button class="icon-btn" id="dr-close" aria-label="Close" title="Close (Esc)">×</button></div>
      <div class="dr-body" id="dr-body">
        <div id="dr-when"></div>
        <label class="fl">Title<input class="txt" id="dr-title" value="${esc(x.title)}" placeholder="Optional: the first words are used if you leave it empty"></label>
        <label class="fl">The dream<textarea class="txt dream-text" id="dr-text" placeholder="Everything you remember, in your own words. It is stored exactly as you write it.">${esc(x.raw_text)}</textarea></label>
        <div class="fl">Mood<div class="seg" id="dr-mood">${MOODS.map(([k, l]) => `<button type="button" data-v="${k}" class="${x.mood === k ? 'on' : ''}"><span class="dot" style="background:${MOOD_COLOR[k]}"></span>${l}</button>`).join('')}</div></div>
        <div class="fl">Where<div id="dr-locs"></div><button type="button" class="sec-link" id="dr-add-loc">+ Another location</button></div>

        <div class="more-head"><span>Details</span><button type="button" class="sec-link" id="dr-expand">${editing ? 'Collapse all' : 'Expand all'}</button></div>
        ${section('kind', 'Type and lucidity', [x.dream_type && label('dream_type', x.dream_type), x.lucidity !== 'none' && 'lucid', x.vividness && `vivid ${x.vividness}`].filter(Boolean).join(' · '), `
          <div class="fl">Dream type<div class="seg wrap" id="dr-type">${v.dream_type.map(t => `<button type="button" data-v="${t.code}" class="${x.dream_type === t.code ? 'on' : ''}" title="${esc(t.description ?? '')}">${esc(t.label)}</button>`).join('')}</div></div>
          <div class="fl">Lucidity<div class="seg wrap" id="dr-lucid">${v.lucidity.map(t => `<button type="button" data-v="${t.code}" class="${x.lucidity === t.code ? 'on' : ''}" title="${esc(t.description ?? '')}">${esc(t.label)}</button>`).join('')}</div></div>
          <div class="frow"><div class="fl">Vividness${scale('vividness', x.vividness)}</div><div class="fl">Recall${scale('recall', x.recall)}</div></div>`, editing)}
        ${section('themes', 'Themes', count('theme') || '', `<div class="chips pick" data-list="theme">${v.theme.map(t => `<button type="button" data-code="${t.code}" class="chip ${has('theme', t.code) ? 'on' : ''}" title="${esc(t.description ?? '')}">${esc(t.label)}</button>`).join('')}</div>`, true)}
        ${section('motifs', 'Motifs', count('motif') || '', `<input class="txt sm" id="dr-motif-q" placeholder="Filter motifs..." value="${esc(motifQuery)}"><div class="chips pick" data-list="motif" id="dr-motifs"></div><div class="hint">From the Typical Dreams Questionnaire (Nielsen et al., 2003).</div>`, editing)}
        ${section('feelings', 'Feelings', count('feeling') || '', `<div id="dr-feelings">${v.feeling.filter(f => !f.parent).map(core => `<div class="frow-feel"><button type="button" data-code="${core.code}" class="chip core ${has('feeling', core.code) ? 'on' : ''}">${esc(core.label)}</button><div class="chips">${v.feeling.filter(f => f.parent === core.code).map(f => `<button type="button" data-code="${f.code}" class="chip ${has('feeling', f.code) ? 'on' : ''}">${esc(f.label)}</button>`).join('')}</div></div>`).join('')}</div><div class="hint">Willcox Feeling Wheel: pick the core feeling or a more precise word.</div>`, editing)}
        ${section('triplets', 'Life area - quality - feeling', D.triplets.length || '', `<div id="dr-trips"></div><button type="button" class="sec-link" id="dr-add-trip">+ Add a triplet</button><div class="hint">Like "work - hard - hopeful". The same words describe life events, so dreams and waking life can be lined up.</div>`, editing)}
        ${section('characters', 'Characters', D.characters.length || '', `<div id="dr-chars"></div><button type="button" class="sec-link" id="dr-add-char">+ Add a character</button><div class="hint">Anyone or anything in the dream. Tie recurring people to a name (Ana, mom...) so all their dreams show up under People.</div>`, editing && D.characters.length)}
        ${section('places', 'Places that looked different', D.place_changes.length || '', `<div id="dr-pcs"></div><button type="button" class="sec-link" id="dr-add-pc">+ Add a place</button>`, editing && D.place_changes.length)}
        ${section('notes', 'Associations and summary', [x.associations && 'associations', x.summary && 'summary'].filter(Boolean).join(', '), `
          <label class="fl">Associations and waking thoughts<textarea class="txt" id="dr-assoc" placeholder="What it reminds you of, what happened the day before...">${esc(x.associations)}</textarea></label>
          <label class="fl">Short summary<textarea class="txt" id="dr-summary" rows="2" placeholder="Optional one or two lines">${esc(x.summary)}</textarea></label>`, editing && (x.associations || x.summary))}
        ${section('sketches', 'Sketches', D.sketches.length || '', `<div class="thumbs" id="dr-sketches"></div><div class="row-btns"><button type="button" class="btn sm" id="dr-draw">Draw a sketch</button><button type="button" class="btn sm" id="dr-photo">Add a photo</button></div>${editing ? '' : '<div class="hint">Adding a sketch saves the dream first.</div>'}`, editing && D.sketches.length)}
      </div>
      <div class="dr-foot"><span class="muted" id="dr-status"><kbd>Ctrl Enter</kbd> save</span><div class="grow"></div><button class="btn" id="dr-cancel">Cancel</button><button class="btn primary" id="dr-save">${editing ? 'Save changes' : 'Save dream'}</button></div>`;

    const root = $('#drawer');
    const bind = (id, key, fn = e => e.target.value) => root.querySelector(id).addEventListener('input', e => { x[key] = fn(e); });
    bind('#dr-title', 'title'); bind('#dr-text', 'raw_text');
    renderWhen();
    root.querySelector('#dr-assoc').addEventListener('input', e => { x.associations = e.target.value; });
    root.querySelector('#dr-summary').addEventListener('input', e => { x.summary = e.target.value; });
    const segPick = (id, key, toggle = true) => root.querySelectorAll(`${id} button`).forEach(b => b.addEventListener('click', () => {
      x[key] = toggle && x[key] === b.dataset.v ? (key === 'lucidity' ? 'none' : '') : b.dataset.v;
      root.querySelectorAll(`${id} button`).forEach(o => o.classList.toggle('on', o.dataset.v === x[key]));
      refreshSummaries();
    }));
    segPick('#dr-mood', 'mood'); segPick('#dr-type', 'dream_type'); segPick('#dr-lucid', 'lucidity');
    root.querySelectorAll('[data-scale]').forEach(box => box.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const k = box.dataset.scale, n = +b.dataset.n;
      x[k] = x[k] === n ? null : n;
      box.querySelectorAll('button').forEach(o => o.classList.toggle('on', x[k] >= +o.dataset.n));
      refreshSummaries();
    })));
    const toggleTag = (list, code, btn) => {
      const i = D.tags.findIndex(t => t.list === list && t.code === code);
      if (i >= 0) D.tags.splice(i, 1); else D.tags.push({ list, code });
      btn.classList.toggle('on', i < 0);
      refreshSummaries();
    };
    root.querySelectorAll('[data-list="theme"] [data-code]').forEach(b => b.addEventListener('click', () => toggleTag('theme', b.dataset.code, b)));
    root.querySelectorAll('#dr-feelings [data-code]').forEach(b => b.addEventListener('click', () => toggleTag('feeling', b.dataset.code, b)));
    const renderMotifs = () => {
      const q = (J.motifQuery ?? '').toLowerCase();
      const box = root.querySelector('#dr-motifs');
      const list = v.motif.filter(m => !q || m.label.toLowerCase().includes(q));
      const chip = t => `<button type="button" data-code="${t.code}" class="chip ${has('motif', t.code) ? 'on' : ''}">${esc(t.label)}</button>`;
      const abc = arr => arr.sort((a, b) => a.label.localeCompare(b.label));
      // grouped by what the dream is about, each group alphabetical; the ones already picked also show on top
      const groups = new Map(MOTIF_GROUPS.map(([name]) => [name, []]));
      for (const t of list) {
        const g = MOTIF_GROUPS.find(([, codes]) => codes.includes(t.code))?.[0] ?? 'Other';
        (groups.get(g) ?? groups.set(g, []).get(g)).push(t);
      }
      const picked = abc(list.filter(t => has('motif', t.code)));
      box.innerHTML = list.length ? (picked.length ? `<div class="motif-group"><div class="motif-head">Picked</div>${picked.map(chip).join('')}</div>` : '')
        + [...groups].filter(([, arr]) => arr.length).map(([name, arr]) => `<div class="motif-group"><div class="motif-head">${esc(name)}</div>${abc(arr).map(chip).join('')}</div>`).join('')
        : '<span class="hint">No motif matches.</span>';
      box.querySelectorAll('[data-code]').forEach(b => b.addEventListener('click', () => toggleTag('motif', b.dataset.code, b)));
    };
    root.querySelector('#dr-motif-q').addEventListener('input', e => { J.motifQuery = e.target.value; renderMotifs(); });
    renderMotifs();

    // locations
    const renderLocs = () => {
      const box = root.querySelector('#dr-locs');
      box.innerHTML = D.locations.map((l, i) => {
        // narrow down: quadrant -> regions in it -> places in the chosen region (or in the quadrant)
        const inQ = x => !l.quadrant || x.quadrant === l.quadrant;
        const fr = l.region_id ?? l.fregion ?? null;
        const regions = v.regions.filter(r => r.depth === l.depth && (inQ(r) || r.id === fr));
        const places = v.places.filter(p => p.depth === l.depth && (fr ? p.region_ids.includes(fr) : inQ(p)) || p.id === l.place_id);
        const exact = l.place_id ? `<b>${esc(v.places.find(p => p.id === l.place_id)?.name ?? 'place')}</b>`
          : l.region_id ? `<b>${esc(v.regions.find(r => r.id === l.region_id)?.name ?? 'region')}</b>`
          : l.cell ? `<b>cell ${l.cell.x}, ${l.cell.y}</b>` : '';
        return `<div class="loc" data-i="${i}">
          <div class="loc-top">
            <div class="compass" role="group" aria-label="Quadrant">${QUADS.map(q => `<button type="button" data-q="${q}" class="q-${q} ${l.quadrant === q ? 'on' : ''}" title="${q === 'C' ? 'At or right around the birth house' : q}">${q}</button>`).join('')}</div>
            <div class="loc-fields">
              <div class="seg small" data-depth>${DEPTHS.map(([k, lbl]) => `<button type="button" data-v="${k}" class="${l.depth === k ? 'on' : ''}">${lbl}</button>`).join('')}</div>
              <input class="txt sm" data-note value="${esc(l.note)}" placeholder="Rough note: far, past the river...">
              <div class="loc-exact">
                <select class="sel sm" data-region title="${l.quadrant ? `Regions in ${l.quadrant}` : 'Pick a quadrant first to shorten this list'}"><option value="">${l.quadrant ? `Region in ${l.quadrant}...` : 'Region...'} (${regions.length})</option>${regions.map(r => `<option value="${r.id}" ${fr === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
                <select class="sel sm" data-place><option value="">${fr ? 'Place in this region...' : l.quadrant ? `Place in ${l.quadrant}...` : 'Place...'} (${places.length})</option>${places.map(p => `<option value="${p.id}" ${l.place_id === p.id ? 'selected' : ''}>${esc(fr ? p.name.replace(`${v.regions.find(r => r.id === fr)?.name} · `, '') : p.name)}</option>`).join('')}</select>
                <button type="button" class="btn sm" data-pick title="Click the spot on the map">Pick on map</button>
              </div>
              ${(() => { const pl = l.place_id && v.places.find(p => p.id === l.place_id); return pl?.floors?.length ? `<div class="loc-exact"><select class="sel sm" data-floor title="Which floor of ${esc(pl.name)}">${floorOptions(pl, l.floor, esc)}</select></div>` : ''; })()}
              <div class="loc-status">${exact ? `Exact: ${exact} <button type="button" class="sec-link" data-clear>clear</button>` : (l.quadrant ? '<span class="muted">Only a quadrant: it waits in To place until you pin it down.</span>' : '<span class="muted">A quadrant is enough for now.</span>')}</div>
            </div>
            ${D.locations.length > 1 ? `<button type="button" class="icon-btn" data-rm aria-label="Remove location">×</button>` : ''}
          </div></div>`;
      }).join('');
      box.querySelectorAll('.loc').forEach(row => {
        const l = D.locations[+row.dataset.i];
        row.querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => {
          l.quadrant = l.quadrant === b.dataset.q ? '' : b.dataset.q;
          const r = v.regions.find(x => x.id === (l.region_id ?? l.fregion));
          if (r && l.quadrant && r.quadrant !== l.quadrant && !l.place_id) { l.region_id = null; l.fregion = null; }
          renderLocs();
        }));
        row.querySelectorAll('[data-depth] button').forEach(b => b.addEventListener('click', () => {
          if (l.depth === b.dataset.v) return;
          l.depth = b.dataset.v; l.region_id = null; l.place_id = null; renderLocs();
        }));
        row.querySelector('[data-note]').addEventListener('input', e => { l.note = e.target.value; });
        // a region on its own is a location; picking a place in it narrows the location to that place
        row.querySelector('[data-region]').addEventListener('change', e => { l.region_id = e.target.value ? +e.target.value : null; l.fregion = l.region_id; l.place_id = null; l.cell = null; renderLocs(); });
        row.querySelector('[data-place]').addEventListener('change', e => { l.floor = null; l.place_id = e.target.value ? +e.target.value : null; if (l.place_id) { l.fregion = l.region_id ?? l.fregion; l.region_id = null; l.cell = null; } renderLocs(); });
        row.querySelector('[data-floor]')?.addEventListener('change', e => { l.floor = e.target.value === '' ? null : +e.target.value; });
        row.querySelector('[data-clear]')?.addEventListener('click', () => { l.region_id = null; l.place_id = null; l.cell = null; renderLocs(); });
        row.querySelector('[data-rm]')?.addEventListener('click', () => { D.locations.splice(+row.dataset.i, 1); renderLocs(); });
        row.querySelector('[data-pick]').addEventListener('click', () => pickOnMap(l));
      });
    };
    root.querySelector('#dr-add-loc').addEventListener('click', () => { D.locations.push({ depth: D.locations.at(-1)?.depth ?? 'surface', quadrant: '', region_id: null, place_id: null, cell: null, note: '' }); renderLocs(); });
    renderLocs();

    // triplets
    const tripSelect = (kind, cur) => {
      if (kind === 'area') return `<select class="sel sm" data-k="area"><option value="">Life area...</option>${v.life_area.filter(a => !a.parent).map(g => `<optgroup label="${esc(g.label)}">${v.life_area.filter(a => a.parent === g.code).map(a => `<option value="${a.code}" ${cur === a.code ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</optgroup>`).join('')}</select>`;
      if (kind === 'quality') return `<select class="sel sm" data-k="quality"><option value="">Quality...</option>${qualGroups.map(([g, list]) => `<optgroup label="${g}">${list.map(q => `<option value="${q.code}" ${cur === q.code ? 'selected' : ''}>${esc(q.label)}</option>`).join('')}</optgroup>`).join('')}</select>`;
      return `<select class="sel sm" data-k="feeling"><option value="">Feeling...</option>${v.feeling.filter(f => !f.parent).map(c => `<optgroup label="${esc(c.label)}"><option value="${c.code}" ${cur === c.code ? 'selected' : ''}>${esc(c.label)}</option>${v.feeling.filter(f => f.parent === c.code).map(f => `<option value="${f.code}" ${cur === f.code ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</optgroup>`).join('')}</select>`;
    };
    const renderTrips = () => {
      const box = root.querySelector('#dr-trips');
      box.innerHTML = D.triplets.map((t, i) => `<div class="trip" data-i="${i}">${tripSelect('area', t.area)}<span class="muted">-</span>${tripSelect('quality', t.quality)}<span class="muted">-</span>${tripSelect('feeling', t.feeling)}<button type="button" class="icon-btn" data-rm aria-label="Remove">×</button></div>`).join('');
      box.querySelectorAll('.trip').forEach(row => {
        const t = D.triplets[+row.dataset.i];
        row.querySelectorAll('select').forEach(s => s.addEventListener('change', e => { t[s.dataset.k] = e.target.value; refreshSummaries(); }));
        row.querySelector('[data-rm]').addEventListener('click', () => { D.triplets.splice(+row.dataset.i, 1); renderTrips(); refreshSummaries(); });
      });
    };
    root.querySelector('#dr-add-trip').addEventListener('click', () => { D.triplets.push({ area: '', quality: '', feeling: '' }); renderTrips(); refreshSummaries(); });
    renderTrips();

    // characters
    const renderChars = () => {
      const box = root.querySelector('#dr-chars');
      const ids = v.hvdc_character_identity ?? [];
      box.innerHTML = D.characters.map((c, i) => `<div class="char ${c.by === 'claude' ? 'by-claude' : ''}" data-i="${i}">
        <div class="frow">
          <input class="txt sm" data-k="label" value="${esc(c.label)}" placeholder="In your words: the ferryman, my brother...">
          <select class="sel sm" data-k="identity"><option value="">Type...</option>${ids.map(t => `<option value="${t.code}" ${c.identity === t.code ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
          <button type="button" class="icon-btn" data-rm aria-label="Remove character">×</button>
        </div>
        <div class="frow">
          <input class="txt sm" data-k="person" list="dr-people" value="${esc(c.person)}" placeholder="Person, if recurring: Ana...">
          <select class="sel sm" data-k="gender"><option value="">Gender...</option>${[['M', 'Male'], ['F', 'Female'], ['I', 'Unclear'], ['J', 'Mixed group']].map(([k, l]) => `<option value="${k}" ${c.gender === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <select class="sel sm" data-k="age">${[['A', 'Adult'], ['T', 'Teen'], ['C', 'Child'], ['B', 'Baby']].map(([k, l]) => `<option value="${k}" ${c.age === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </div>
        <div class="frow chk">
          <label class="check"><input type="checkbox" data-b="is_group" ${c.is_group ? 'checked' : ''}> Group</label>
          <label class="check"><input type="checkbox" data-b="is_dead" ${c.is_dead ? 'checked' : ''}> Dead</label>
          <label class="check"><input type="checkbox" data-b="is_imaginary" ${c.is_imaginary ? 'checked' : ''}> Imaginary</label>
          <input class="txt sm" data-k="metamorphosis" value="${esc(c.metamorphosis)}" placeholder="Turned into... (optional)">
        </div></div>`).join('') + `<datalist id="dr-people">${(v.people ?? []).map(p => `<option value="${esc(p.name)}">${esc(p.relation ?? '')}</option>`).join('')}</datalist>`;
      box.querySelectorAll('.char').forEach(row => {
        const c = D.characters[+row.dataset.i];
        row.querySelectorAll('[data-k]').forEach(el => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', e => {
          c[el.dataset.k] = e.target.value;
          if (el.dataset.k === 'person' && e.target.value && !c.identity) {
            const known = (v.people ?? []).find(p => p.name.toLowerCase() === e.target.value.toLowerCase());
            if (known) { c.identity = known.identity ?? 'K'; row.querySelector('[data-k="identity"]').value = c.identity; }
          }
        }));
        row.querySelectorAll('[data-b]').forEach(el => el.addEventListener('change', e => { c[el.dataset.b] = e.target.checked; }));
        row.querySelector('[data-rm]').addEventListener('click', () => { D.characters.splice(+row.dataset.i, 1); renderChars(); refreshSummaries(); });
      });
    };
    root.querySelector('#dr-add-char').addEventListener('click', () => {
      D.characters.push({ label: '', identity: '', person: '', gender: '', age: 'A', is_group: false, is_dead: false, is_imaginary: false, metamorphosis: '' });
      renderChars(); refreshSummaries();
      root.querySelector('#dr-chars .char:last-child [data-k="label"]')?.focus();
    });
    renderChars();

    // place changes
    const renderPcs = () => {
      const box = root.querySelector('#dr-pcs');
      box.innerHTML = D.place_changes.map((p, i) => `<div class="pc" data-i="${i}">
        <select class="sel sm" data-place><option value="">Place...</option>${DEPTHS.map(([k, lbl]) => { const ps = v.places.filter(x => x.depth === k); return ps.length ? `<optgroup label="${lbl}">${ps.map(x => `<option value="${x.id}" ${p.place_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : ''; }).join('')}</select>
        <input class="txt sm" data-desc value="${esc(p.description ?? '')}" placeholder="How it looked this time: the pit had water instead of machines">
        <label class="check"><input type="checkbox" data-change ${p.is_change !== false ? 'checked' : ''}> Changed</label>
        <button type="button" class="icon-btn" data-rm aria-label="Remove">×</button></div>`).join('');
      box.querySelectorAll('.pc').forEach(row => {
        const p = D.place_changes[+row.dataset.i];
        row.querySelector('[data-place]').addEventListener('change', e => { p.place_id = e.target.value ? +e.target.value : null; });
        row.querySelector('[data-desc]').addEventListener('input', e => { p.description = e.target.value; });
        row.querySelector('[data-change]').addEventListener('change', e => { p.is_change = e.target.checked; });
        row.querySelector('[data-rm]').addEventListener('click', () => { D.place_changes.splice(+row.dataset.i, 1); renderPcs(); });
      });
    };
    root.querySelector('#dr-add-pc').addEventListener('click', () => { D.place_changes.push({ place_id: null, description: '', is_change: true }); renderPcs(); });
    renderPcs();

    // sketches
    const renderSketches = () => {
      const box = root.querySelector('#dr-sketches');
      box.innerHTML = D.sketches.map(s => `<div class="thumb-wrap">${thumb(s)}<button type="button" class="icon-btn" data-rm-sketch="${s.id}" aria-label="Remove sketch">×</button></div>`).join('');
      box.querySelectorAll('[data-sketch]').forEach(b => b.addEventListener('click', () => {
        const s = D.sketches.find(x => x.id === +b.dataset.sketch);
        if (s.kind === 'drawing') openPad(s); else viewSketch(s, D.number);
      }));
      box.querySelectorAll('[data-rm-sketch]').forEach(b => b.addEventListener('click', async () => {
        if (!confirm('Remove this sketch?')) return;
        if (await safe(() => api('deleteSketch', +b.dataset.rmSketch))) { await reloadSketches(); }
      }));
    };
    const reloadSketches = async () => {
      const d = await safe(() => api('dreamEdit', D.number));
      if (!d) return;
      D.sketches = d.sketches; J.drawer.base = JSON.stringify({ ...JSON.parse(J.drawer.base), sketches: d.sketches });
      renderSketches(); refreshSummaries();
    };
    const ensureSaved = async () => {
      if (D.number) return true;
      const r = await save({ keepOpen: true });
      return !!r;
    };
    const openPad = s => drawingPad(s?.vector, async vector => {
      if (!(await ensureSaved())) return;
      if (await safe(() => api('saveDrawing', { number: D.number, id: s?.id, vector }))) await reloadSketches();
    });
    root.querySelector('#dr-draw').addEventListener('click', () => openPad(null));
    root.querySelector('#dr-photo').addEventListener('click', async () => {
      if (!(await ensureSaved())) return;
      const id = await safe(() => window.atlas.pickPhoto(D.number));
      if (id) await reloadSketches();
    });
    renderSketches();

    // sections
    root.querySelectorAll('.fsec-head').forEach(h => h.addEventListener('click', () => {
      const sec = h.parentElement, key = sec.dataset.sec;
      const open = !sec.classList.contains('open');
      sec.classList.toggle('open', open);
      J.openSections.delete(key); J.openSections.delete('!' + key);
      J.openSections.add(open ? key : '!' + key);
      savePrefs();
    }));
    root.querySelector('#dr-expand').addEventListener('click', e => {
      const secs = [...root.querySelectorAll('.fsec')];
      const open = !secs.every(s => s.classList.contains('open'));
      for (const s of secs) {
        s.classList.toggle('open', open);
        J.openSections.delete(s.dataset.sec); J.openSections.delete('!' + s.dataset.sec);
        J.openSections.add(open ? s.dataset.sec : '!' + s.dataset.sec);
      }
      e.target.textContent = open ? 'Collapse all' : 'Expand all';
      savePrefs();
    });

    function refreshSummaries() {
      const sum = {
        kind: [x.dream_type && label('dream_type', x.dream_type), x.lucidity !== 'none' && 'lucid', x.vividness && `vivid ${x.vividness}`].filter(Boolean).join(' · '),
        themes: count('theme') || '', motifs: count('motif') || '', feelings: count('feeling') || '',
        triplets: D.triplets.length || '', characters: D.characters.length || '', places: D.place_changes.length || '', sketches: D.sketches.length || '',
      };
      for (const [k, val] of Object.entries(sum)) { const s = root.querySelector(`[data-sec="${k}"] .fsum`); if (s) s.textContent = val; }
    }

    root.querySelector('#dr-close').addEventListener('click', () => closeDrawer());
    root.querySelector('#dr-cancel').addEventListener('click', () => closeDrawer());
    root.querySelector('#dr-save').addEventListener('click', () => save());
  }

  function groupQualities(list) {
    const groups = [['Good', []], ['Bad', []], ['Strong', []], ['Weak', []], ['Active', []], ['Passive', []], ['Other', []]];
    const by = Object.fromEntries(groups);
    for (const q of list) {
      const a = q.attrs ?? {};
      const g = a.e > 0 ? 'Good' : a.e < 0 ? 'Bad' : a.p > 0 ? 'Strong' : a.p < 0 ? 'Weak' : a.a > 0 ? 'Active' : a.a < 0 ? 'Passive' : 'Other';
      by[g].push(q);
    }
    return groups.filter(([, l]) => l.length);
  }

  // When it was dreamed: this morning (the usual case), or an old dream remembered later with only a month,
  // a year or a life period. Old dreams can also be marked as recurring.
  function renderWhen() {
    const box = $('#dr-when');
    if (!box) return;
    const x = J.drawer.draft.dream;
    const old = x.date_precision !== 'day';
    const periods = J.periods ?? [];
    const seg = (id, items, cur) => `<div class="seg wrap" id="${id}">${items.map(([k, l]) => `<button type="button" data-v="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    let input = '';
    if (x.date_precision === 'month') input = `<label class="fl">Month<input type="month" class="txt" id="dr-when-v" value="${esc(/^\d{4}-\d{2}/.test(x.dreamed_on) ? x.dreamed_on.slice(0, 7) : '')}"></label>`;
    else if (x.date_precision === 'year') input = `<label class="fl">Year<input type="number" min="1900" max="2100" class="txt" id="dr-when-v" value="${esc(/^\d{4}/.test(x.dreamed_on) ? x.dreamed_on.slice(0, 4) : '')}" placeholder="1998"></label>`;
    else if (x.date_precision === 'era') input = periods.length
      ? `<label class="fl">Life period<select class="sel" id="dr-era"><option value="">Pick one...</option>${periods.map(e => `<option value="${e.id}" ${String(x.era) === String(e.id) ? 'selected' : ''}>${esc(e.title)} (${yr(e.starts_on)}-${yr(e.ends_on ?? e.starts_on)})</option>`).join('')}</select></label>`
      : `<div class="hint">No life periods yet. Add one under Life (like "Childhood by the river", 1994-2001), then come back.</div>`;
    box.innerHTML = old ? `
        <div class="old-box">
          <div class="frow"><div class="fl">When, roughly${seg('dr-prec', PRECISION, x.date_precision)}</div>${input}</div>
          <label class="fl">In your words<input class="txt" id="dr-note" value="${esc(x.date_note)}" placeholder="Optional: 'the summer before school', 'around age 7'"></label>
          <div class="fl">Recurring${seg('dr-recur', RECURRING, x.recurring)}</div>
          <button type="button" class="sec-link" id="dr-old">This morning's dream instead</button>
        </div>` : `
        <div class="frow">
          <label class="fl">Morning of<input type="date" class="txt" id="dr-date" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(x.dreamed_on) ? x.dreamed_on : today())}"></label>
          <label class="fl">Woke at<input type="time" class="txt" id="dr-woke" value="${esc(x.woke_at)}"></label>
          <label class="check top"><input type="checkbox" id="dr-last" ${x.last_of_night ? 'checked' : ''}> Last dream of the night</label>
        </div>
        <button type="button" class="sec-link" id="dr-old">An old dream I remember (no exact date)</button>`;
    const q = s => box.querySelector(s);
    q('#dr-old').addEventListener('click', () => {
      if (old) { x.date_precision = 'day'; x.dreamed_on = today(); }
      else { x.date_precision = 'year'; x.dreamed_on = ''; x.woke_at = ''; x.last_of_night = false; }
      renderWhen();
    });
    if (!old) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x.dreamed_on)) x.dreamed_on = today();
      q('#dr-date').addEventListener('input', e => { x.dreamed_on = e.target.value; });
      q('#dr-woke').addEventListener('input', e => { x.woke_at = e.target.value; });
      q('#dr-last').addEventListener('change', e => { x.last_of_night = e.target.checked; });
      return;
    }
    box.querySelectorAll('#dr-prec button').forEach(b => b.addEventListener('click', () => {
      const keep = x.dreamed_on && x.dreamed_on.slice(0, 4);
      x.date_precision = b.dataset.v;
      x.dreamed_on = b.dataset.v === 'month' ? '' : (keep || '');
      renderWhen();
    }));
    box.querySelectorAll('#dr-recur button').forEach(b => b.addEventListener('click', () => {
      x.recurring = x.recurring === b.dataset.v ? '' : b.dataset.v;
      box.querySelectorAll('#dr-recur button').forEach(o => o.classList.toggle('on', o.dataset.v === x.recurring));
    }));
    q('#dr-when-v')?.addEventListener('input', e => { x.dreamed_on = e.target.value; });
    q('#dr-era')?.addEventListener('change', e => { x.era = e.target.value ? +e.target.value : ''; });
    q('#dr-note').addEventListener('input', e => { x.date_note = e.target.value; });
  }

  async function save(opts = {}) {
    const dr = J.drawer;
    if (!dr || dr.kind !== 'dream') return null;
    const D = dr.draft;
    const payload = {
      number: D.number ?? undefined,
      dream: { ...D.dream, vividness: D.dream.vividness ?? null, recall: D.dream.recall ?? null,
        era: D.dream.date_precision === 'era' ? D.dream.era : undefined, logged_later: D.number ? D.dream.logged_later : undefined },
      tags: D.tags.map(t => ({ list: t.list, code: t.code })),
      triplets: D.triplets.filter(t => t.area || t.quality || t.feeling).map(t => ({ id: t.id, area: t.area, quality: t.quality, feeling: t.feeling })),
      locations: D.locations.map(l => ({ id: l.id, depth: l.depth, quadrant: l.quadrant || null, region_id: l.region_id, place_id: l.place_id, floor: l.place_id ? l.floor ?? null : null, cell: l.cell, note: l.note })),
      place_changes: D.place_changes.filter(p => p.place_id && p.description?.trim()),
      characters: D.characters.filter(c => c.label.trim() || c.identity || c.person.trim()).map(({ by, ...c }) => c),
    };
    const btn = $('#dr-save'); if (btn) btn.disabled = true;
    const r = await safe(() => api('saveDream', payload));
    if (btn) btn.disabled = false;
    if (!r) return null;
    const wasNew = !D.number;
    J.openNumber = r.number;
    await Promise.all([loadList(), ctx.loadMap(), ctx.loadInbox()]);
    if (opts.keepOpen) {
      const d = await safe(() => api('dreamEdit', r.number));
      if (d) { J.drawer.draft = draftFrom(d); J.drawer.base = JSON.stringify(J.drawer.draft); renderDreamDrawer(); }
      J.detail = d;
    } else {
      closeDrawer(true);
      toast(`${r.label} saved${r.unplaced ? ': it waits in To place until you pin down where it happened.' : '.'}`);
      if (st.view === 'journal') await openDream(r.number);
      else J.detail = null;
    }
    if (wasNew && opts.keepOpen) toast(`${r.label} saved.`);
    return r;
  }

  // ---- picking a spot on the map from the drawer -----------------------------------------------

  function pickOnMap(loc) {
    const dr = J.drawer;
    $('#drawer-wrap').hidden = true;
    ctx.startPicking(loc.depth, target => {
      $('#drawer-wrap').hidden = false;
      if (!target || !J.drawer || J.drawer !== dr) return;
      loc.depth = target.depth;
      loc.place_id = target.place_id ?? null; loc.region_id = target.region_id ?? null; loc.cell = target.cell ?? null;
      if (!loc.quadrant && target.quadrant) loc.quadrant = target.quadrant;
      renderDreamDrawer();
    });
  }

  // ---- sketches -------------------------------------------------------------------------------

  function drawStrokes(c2, vector, w, h) {
    const sx = w / (vector?.w || w), sy = h / (vector?.h || h), s = Math.min(sx, sy);
    c2.fillStyle = '#FBFAF7'; c2.fillRect(0, 0, w, h);
    c2.lineCap = 'round'; c2.lineJoin = 'round';
    for (const st of vector?.strokes ?? []) {
      if (!st.p.length) continue;
      c2.strokeStyle = st.c; c2.lineWidth = st.w * s;
      c2.beginPath(); c2.moveTo(st.p[0][0] * s, st.p[0][1] * s);
      for (const [px, py] of st.p.slice(1)) c2.lineTo(px * s, py * s);
      if (st.p.length === 1) c2.lineTo(st.p[0][0] * s + 0.1, st.p[0][1] * s);
      c2.stroke();
    }
  }
  function drawingDataUrl(vector, w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    drawStrokes(c.getContext('2d'), vector, w, h);
    return c.toDataURL('image/png');
  }

  function drawingPad(vector, onSave) {
    const W = 900, H = 600;
    const data = vector ? clone(vector) : { w: W, h: H, strokes: [] };
    data.w = data.w || W; data.h = data.h || H;
    const colors = ['#2B2A2F', '#6F97B4', '#7FA77A', '#C08A5B', '#B56A7A', '#8A83C9'];
    let color = colors[0], width = 2.5, erasing = false;
    const m = $('#modal');
    m.innerHTML = `<div class="pad">
      <div class="pad-head"><b>Sketch</b><span class="muted">Draw the terrain as you remember it. North is up.</span><div class="grow"></div>
        <div class="swatches">${colors.map((c, i) => `<button type="button" data-c="${c}" class="${i ? '' : 'on'}" style="background:${c}" aria-label="Colour"></button>`).join('')}</div>
        <div class="seg small" id="pad-w">${[[1.5, 'Thin'], [2.5, 'Pen'], [6, 'Marker']].map(([n, l]) => `<button type="button" data-w="${n}" class="${n === width ? 'on' : ''}">${l}</button>`).join('')}</div>
        <button type="button" class="btn sm" id="pad-erase">Eraser</button><button type="button" class="btn sm" id="pad-undo">Undo</button><button type="button" class="btn sm" id="pad-clear">Clear</button></div>
      <canvas id="pad-c" width="${data.w}" height="${data.h}"></canvas>
      <div class="pad-foot"><div class="grow"></div><button type="button" class="btn" id="pad-cancel">Cancel</button><button type="button" class="btn primary" id="pad-save">Save sketch</button></div></div>`;
    m.hidden = false;
    const c = m.querySelector('#pad-c'), g = c.getContext('2d');
    const redrawPad = () => drawStrokes(g, data, data.w, data.h);
    redrawPad();
    let cur = null;
    const pos = e => { const r = c.getBoundingClientRect(); return [+((e.clientX - r.left) * data.w / r.width).toFixed(1), +((e.clientY - r.top) * data.h / r.height).toFixed(1)]; };
    c.addEventListener('pointerdown', e => { try { c.setPointerCapture(e.pointerId); } catch { /* synthetic events */ } cur = { c: erasing ? '#FBFAF7' : color, w: erasing ? 18 : width, p: [pos(e)] }; data.strokes.push(cur); redrawPad(); });
    c.addEventListener('pointermove', e => { if (!cur) return; const p = pos(e), l = cur.p.at(-1); if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 1.5) { cur.p.push(p); redrawPad(); } });
    const end = () => { cur = null; };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    m.querySelectorAll('[data-c]').forEach(b => b.addEventListener('click', () => { color = b.dataset.c; erasing = false; m.querySelector('#pad-erase').classList.remove('primary'); m.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b)); }));
    m.querySelectorAll('[data-w]').forEach(b => b.addEventListener('click', () => { width = +b.dataset.w; m.querySelectorAll('[data-w]').forEach(x => x.classList.toggle('on', x === b)); }));
    m.querySelector('#pad-erase').addEventListener('click', e => { erasing = !erasing; e.target.classList.toggle('primary', erasing); });
    m.querySelector('#pad-undo').addEventListener('click', () => { data.strokes.pop(); redrawPad(); });
    m.querySelector('#pad-clear').addEventListener('click', () => { if (data.strokes.length && confirm('Clear the whole sketch?')) { data.strokes = []; redrawPad(); } });
    const close = () => { m.hidden = true; m.innerHTML = ''; };
    m.querySelector('#pad-cancel').addEventListener('click', close);
    m.querySelector('#pad-save').addEventListener('click', async () => {
      if (!data.strokes.length) { toast('Draw something first.'); return; }
      close(); await onSave(data);
    });
  }

  function viewSketch(s, number) {
    if (!s) return;
    if (s.kind === 'drawing' && !J.drawer) {
      // From the read view: open the pad to edit it in place.
      drawingPad(s.vector, async vector => { if (await safe(() => api('saveDrawing', { number, id: s.id, vector }))) await openDream(number); });
      return;
    }
    const m = $('#modal');
    m.innerHTML = `<div class="pad viewer"><div class="pad-head"><b>${s.kind === 'photo' ? 'Photo' : 'Sketch'}</b><div class="grow"></div><button type="button" class="btn" id="v-close">Close</button></div>
      <div class="viewer-img">${s.src ? `<img src="${s.src}" alt="">` : s.vector ? `<img src="${drawingDataUrl(s.vector, s.vector.w, s.vector.h)}" alt="">` : '<div class="hint">The image file is missing.</div>'}</div></div>`;
    m.hidden = false;
    m.querySelector('#v-close').addEventListener('click', () => { m.hidden = true; m.innerHTML = ''; });
  }

  // ---- morning check-in and recall over time -----------------------------------------------

  const yesterday = m => new Date(Date.parse(m + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);

  async function renderRecall() {
    const box = $('#recall-card');
    if (!box) return;
    const from = new Date(Date.parse(today() + 'T12:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
    const [stats, nights] = await Promise.all([safe(() => api('recallStats', today())), safe(() => api('nights', { from, to: today() }))]);
    if (!stats || !nights) return;
    const by = new Map(nights.map(n => [n.morning, n]));
    const days = [...Array(30)].map((_, i) => new Date(Date.parse(from + 'T12:00:00Z') + i * 86400000).toISOString().slice(0, 10));
    const max = Math.max(3, ...nights.map(n => n.remembered));
    const bars = days.map(d => {
      const n = by.get(d);
      const h = n ? Math.max(2, n.remembered / max * 34) : 0;
      return `<i title="${d}: ${n ? `${n.remembered} remembered${n.fragments ? ` (${n.fragments} fragments)` : ''}` : 'no check-in'}" class="${n ? (n.remembered ? '' : 'zero') : 'none'}" style="height:${n ? h : 34}px"></i>`;
    }).join('');
    const s7 = stats.last_7, s30 = stats.last_30;
    box.innerHTML = `<div class="recall-bars">${bars}</div>
      <div class="recall-nums"><div><b>${s7.per_night ?? '-'}</b><span>per night, 7 days</span></div><div><b>${s30.per_night ?? '-'}</b><span>per night, 30 days</span></div><div><b>${s30.with_recall ?? '-'}${s30.with_recall === null ? '' : '%'}</b><span>nights with recall</span></div></div>
      <div class="hint">${stats.check_in_streak ? `Check-in streak: ${stats.check_in_streak} morning${stats.check_in_streak === 1 ? '' : 's'}. ` : ''}${stats.best_night?.remembered ? `Best: ${stats.best_night.remembered} on ${stats.best_night.morning}.` : ''}</div>
      <div class="row-btns"><button class="btn sm" id="rc-check">${by.get(today())?.checked_in ? 'Edit this morning' : 'Morning check-in'}</button><button class="btn sm" id="rc-habits" title="Compare nights with and without each evening habit">Habits</button></div>`;
    box.querySelector('#rc-check').addEventListener('click', () => openCheckIn());
    box.querySelector('#rc-habits').addEventListener('click', () => ctx.setView('habits'));
  }

  // A small dialog: how many dreams you remembered this morning (even none), how you slept.
  async function openCheckIn(morning = today()) {
    const had = (await safe(() => api('nights', { from: morning, to: morning })))?.[0];
    const n = { morning, recalled: had?.checked_in ? had.recalled : (had?.logged ?? 0), fragments: had?.fragments ?? 0,
      sleep_quality: had?.sleep_quality ?? null, hours: had?.hours ?? '', intention: had?.intention ?? false, note: had?.note ?? '',
    };
    const eveningOf = yesterday(morning);
    const evDone = (await safe(() => api('evenings', { from: eveningOf, to: eveningOf })))?.[0];
    document.querySelector('#checkin')?.remove();
    const el = document.createElement('div');
    el.id = 'checkin'; el.className = 'ci-wrap';
    const stepper = (id, v, label) => `<div class="fl">${label}<div class="stepper" id="${id}"><button type="button" data-d="-1" aria-label="Less">−</button><b>${v}</b><button type="button" data-d="1" aria-label="More">+</button></div></div>`;
    const draw = () => {
      el.innerHTML = `<div class="ci-box" role="dialog" aria-label="Morning check-in">
        <div class="ci-head"><b>Morning check-in</b><input type="date" class="txt sm" id="ci-date" value="${n.morning}"><div class="grow"></div><button class="icon-btn" id="ci-x" aria-label="Close">×</button></div>
        <div class="frow">${stepper('ci-rec', n.recalled, 'Dreams remembered')}${stepper('ci-frag', n.fragments, 'Of those, only fragments')}</div>
        ${had?.logged ? `<div class="hint">${had.logged} dream${had.logged === 1 ? ' is' : 's are'} already logged for this morning; they count on their own.</div>` : ''}
        <div class="fl">Sleep<div class="seg" id="ci-q">${[1, 2, 3, 4, 5].map(q => `<button type="button" data-v="${q}" class="${n.sleep_quality === q ? 'on' : ''}" title="${['Bad', 'Poor', 'OK', 'Good', 'Great'][q - 1]}">${['Bad', 'Poor', 'OK', 'Good', 'Great'][q - 1]}</button>`).join('')}</div></div>
        <div class="frow"><label class="fl">Hours slept<input type="number" step="0.5" min="0" max="24" class="txt" id="ci-h" value="${n.hours ?? ''}" placeholder="7"></label>
          <label class="check top"><input type="checkbox" id="ci-int" ${n.intention ? 'checked' : ''}> Set the intention to remember last night</label></div>
        <label class="fl">Note<input class="txt" id="ci-note" value="${esc(n.note ?? '')}" placeholder="Woke up a lot, Viki woke me at 4, a fragment about water..."></label>
        <div class="ev-sum"><span class="hint">${evDone ? `Last evening: ${evDone.bedtime ? `in bed ${evDone.bedtime} · ` : ''}${evDone.habits.length ? esc(evDone.habits.map(habitText).join(' · ')) : 'nothing special'}` : 'Last evening is not filled in.'}</span>
          <button type="button" class="btn sm" id="ci-evening">${evDone ? 'Edit evening' : 'Add last evening'}</button></div>
        <div class="row-btns"><button class="btn primary" id="ci-save">Save</button>${n.recalled > (had?.logged ?? 0) ? '<button class="btn" id="ci-save-write">Save and write a dream</button>' : ''}<button class="btn" id="ci-cancel">Cancel</button></div>
      </div>`;
      const q = s => el.querySelector(s);
      el.querySelectorAll('.stepper').forEach(st_ => st_.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        const k = st_.id === 'ci-rec' ? 'recalled' : 'fragments';
        n[k] = Math.max(0, Math.min(20, n[k] + +b.dataset.d));
        if (n.fragments > n.recalled) { if (k === 'fragments') n.recalled = n.fragments; else n.fragments = n.recalled; }
        draw();
      })));
      el.querySelectorAll('#ci-q button').forEach(b => b.addEventListener('click', () => { n.sleep_quality = n.sleep_quality === +b.dataset.v ? null : +b.dataset.v; draw(); }));
      q('#ci-date').addEventListener('change', e => { if (e.target.value) openCheckIn(e.target.value); });
      q('#ci-h').addEventListener('input', e => { n.hours = e.target.value; });
      q('#ci-int').addEventListener('change', e => { n.intention = e.target.checked; });
      q('#ci-note').addEventListener('input', e => { n.note = e.target.value; });
      q('#ci-evening').addEventListener('click', () => openEvening(eveningOf));
      const close = () => el.remove();
      q('#ci-x').addEventListener('click', close); q('#ci-cancel').addEventListener('click', close);
      const save = async write => {
        const r = await safe(() => api('saveNight', n));
        if (!r) return;
        close();
        toast(r.remembered ? `Saved: ${r.remembered} remembered.` : 'Saved: nothing remembered. It still counts.', false);
        renderRecall(); ctx.onNight?.();
        if (write) newDream({ dreamed_on: n.morning });
      };
      q('#ci-save').addEventListener('click', () => save(false));
      q('#ci-save-write')?.addEventListener('click', () => save(true));
    };
    draw();
    el.addEventListener('click', e => { if (e.target === el) el.remove(); });
    document.body.appendChild(el);
  }

  // ---- the evening before a night: bedtime and habits ---------------------------------------
  // Which habits there are, and the kinds each one offers, come from the vocabulary (habit, meal, tea, pillow_herb, stone).

  let habitVocabCache = null;
  async function habitVocab() {
    if (habitVocabCache) return habitVocabCache;
    const kinds = await safe(() => api('vocab', 'habit'));
    if (!kinds?.length) return null;
    const lists = [...new Set(kinds.map(k => k.attrs.items).filter(Boolean))];
    const items = await Promise.all(lists.map(l => safe(() => api('vocab', l))));
    habitVocabCache = { kinds, items: Object.fromEntries(lists.map((l, i) => [l, items[i] ?? []])) };
    return habitVocabCache;
  }

  function eveningHtml(n, HV) {
    const opts = (list, v, none) => `<option value="">${none}</option>` + (HV.items[list] ?? []).map(t => `<option value="${esc(t.code)}" ${t.code === v ? 'selected' : ''}>${esc(t.label)}</option>`).join('');
    // Rough hours are enough: a list of full hours, the evening first (12:00 ... 23:00, then 00:00 ... 11:00).
    // A time saved earlier with minutes (22:15) stays as it is until you pick another hour.
    const hourOpts = v => {
      const hours = [...Array(24)].map((_, k) => `${String((k + 12) % 24).padStart(2, '0')}:00`);
      const odd = v && !hours.includes(v) ? `<option value="${esc(v)}" selected>${esc(v)}</option>` : '';
      return `<option value="">--:--</option>${odd}` + hours.map(h => `<option value="${h}" ${h === v ? 'selected' : ''}>${h}</option>`).join('');
    };
    const time = (i, v) => `<select class="sel sm ev-at ev-hour" data-i="${i}" aria-label="Hour">${hourOpts(v)}</select>`;
    const rows = [];
    const toggles = [];
    for (const k of HV.kinds) {
      const a = k.attrs, idx = n.habits.map((h, i) => (h.habit === k.code ? i : -1)).filter(i => i >= 0);
      if (a.many) {
        rows.push(`<div class="ev-row"><span class="ev-name">${esc(k.label)}</span><div class="ev-many">${idx.map(i => `<div class="ev-line">${time(i, n.habits[i].at)}
          <select class="sel sm ev-item" data-i="${i}">${opts(a.items, n.habits[i].item, 'Kind...')}</select><button type="button" class="icon-btn ev-del" data-i="${i}" aria-label="Remove">×</button></div>`).join('')}
          <button type="button" class="btn sm ev-add" data-h="${k.code}">+ ${esc(k.label)}</button></div></div>`);
      } else if (a.items && !a.time) {
        const i = idx[0];
        rows.push(`<div class="ev-row"><span class="ev-name">${esc(k.label)}</span><select class="sel sm ev-pick" data-h="${k.code}">${opts(a.items, i >= 0 ? n.habits[i].item : '', 'None')}</select></div>`);
      } else if (a.items || a.time || a.minutes) {
        const i = idx[0], on = i >= 0;
        rows.push(`<div class="ev-row"><label class="check"><input type="checkbox" class="ev-on" data-h="${k.code}" ${on ? 'checked' : ''}> ${esc(k.label)}</label>
          ${on ? `<div class="ev-line">${a.time ? time(i, n.habits[i].at) : ''}${a.items ? `<select class="sel sm ev-item" data-i="${i}">${opts(a.items, n.habits[i].item, 'Kind...')}</select>` : ''}
          ${a.minutes ? `<input type="number" min="0" max="600" class="txt sm ev-min" data-i="${i}" value="${esc(n.habits[i].minutes ?? '')}" placeholder="min" aria-label="Minutes">` : ''}
          ${k.code === 'dinner' ? `<input class="txt sm ev-note" data-i="${i}" value="${esc(n.habits[i].note ?? '')}" placeholder="What you ate">` : ''}</div>` : ''}</div>`);
      } else {
        toggles.push(`<button type="button" class="${idx.length ? 'on' : ''} ev-tog" data-h="${k.code}">${esc(k.label)}</button>`);
      }
    }
    return `<div class="ev-sec"><div class="hint">Anything not ticked counts as not done, so an ordinary evening still counts.</div>
      <div class="ev-row"><span class="ev-name">In bed at</span><select class="sel sm ev-hour" id="ev-bed" aria-label="Hour">${hourOpts(n.bedtime)}</select></div>
      ${rows.join('')}
      ${toggles.length ? `<div class="seg small wrap">${toggles.join('')}</div>` : ''}</div>`;
  }

  function bindEvening(el, n, HV, draw) {
    const all = s => el.querySelectorAll(s);
    const blank = habit => ({ habit, item: '', at: '', minutes: '', note: '' });
    el.querySelector('#ev-bed')?.addEventListener('change', e => { n.bedtime = e.target.value; });
    all('.ev-add').forEach(b => b.addEventListener('click', () => { n.habits.push(blank(b.dataset.h)); draw(); }));
    all('.ev-del').forEach(b => b.addEventListener('click', () => { n.habits.splice(+b.dataset.i, 1); draw(); }));
    all('.ev-on').forEach(b => b.addEventListener('change', () => {
      if (b.checked) n.habits.push(blank(b.dataset.h)); else n.habits = n.habits.filter(h => h.habit !== b.dataset.h);
      draw();
    }));
    all('.ev-tog').forEach(b => b.addEventListener('click', () => {
      if (n.habits.some(h => h.habit === b.dataset.h)) n.habits = n.habits.filter(h => h.habit !== b.dataset.h); else n.habits.push(blank(b.dataset.h));
      draw();
    }));
    all('.ev-pick').forEach(b => b.addEventListener('change', () => {
      n.habits = n.habits.filter(h => h.habit !== b.dataset.h);
      if (b.value) n.habits.push({ ...blank(b.dataset.h), item: b.value });
    }));
    const field = (sel, key) => all(sel).forEach(b => b.addEventListener('input', () => { n.habits[+b.dataset.i][key] = b.value; }));
    all('.ev-at').forEach(b => b.addEventListener('change', () => { n.habits[+b.dataset.i].at = b.value; })); field('.ev-item', 'item'); field('.ev-min', 'minutes'); field('.ev-note', 'note');
  }

  const habitText = h => {
    const item = h.item_label ? h.item_label.toLowerCase() : '';
    const what = h.habit === 'dinner' ? `dinner${item ? ` (${item})` : ''}` : h.habit === 'tea' ? `${item ? item + ' ' : ''}tea`.replace('tea tea', 'tea')
      : h.habit === 'pillow_herb' || h.habit === 'pillow_stone' ? `${item || h.habit_label.toLowerCase()} under the pillow`
      : h.habit === 'meditation' ? `meditation${h.minutes ? ` ${h.minutes} min` : ''}` : h.habit_label.toLowerCase();
    return (h.at ? h.at + ' ' : '') + what;
  };
  // The evening you are in: before 5 in the morning it is still last night's evening.
  const thisEvening = () => (new Date().getHours() < 5 ? yesterday(today()) : today());
  const fmtEvening = d => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  // A dialog for one evening: bedtime and habits. The night it belongs to ends the next morning.
  async function openEvening(evening = thisEvening()) {
    const [HV, had] = await Promise.all([habitVocab(), safe(() => api('evenings', { from: evening, to: evening }))]);
    if (!HV) return;
    const e = had?.[0];
    const n = { evening, bedtime: e?.bedtime ?? '',
      habits: (e?.habits ?? []).map(h => ({ habit: h.habit, item: h.item ?? '', at: h.at ?? '', minutes: h.minutes ?? '', note: h.note ?? '' })) };
    document.querySelector('#evening-dlg')?.remove();
    const el = document.createElement('div');
    el.id = 'evening-dlg'; el.className = 'ci-wrap';
    const draw = () => {
      el.innerHTML = `<div class="ci-box" role="dialog" aria-label="Evening">
        <div class="ci-head"><b>Evening</b><input type="date" class="txt sm" id="ev-date" value="${n.evening}"><div class="grow"></div><button class="icon-btn" id="ev-x" aria-label="Close">×</button></div>
        <div class="hint">For the night that ends on the morning of ${fmtEvening(new Date(Date.parse(n.evening + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10))}.${e?.morning_done ? ` That morning: ${e.remembered} remembered.` : ' Dreams and recall come from the morning check-in.'}</div>
        ${eveningHtml(n, HV)}
        <div class="row-btns"><button class="btn primary" id="ev-save">Save</button><button class="btn" id="ev-cancel">Cancel</button></div></div>`;
      bindEvening(el, n, HV, draw);
      el.querySelector('#ev-date').addEventListener('change', x => { if (x.target.value) openEvening(x.target.value); });
      const close = () => el.remove();
      el.querySelector('#ev-x').addEventListener('click', close); el.querySelector('#ev-cancel').addEventListener('click', close);
      el.querySelector('#ev-save').addEventListener('click', async () => {
        const r = await safe(() => api('saveEvening', { evening: n.evening, bedtime: n.bedtime || null,
          habits: n.habits.filter(h => h.habit).map(h => ({ habit: h.habit, item: h.item || undefined, at: h.at || undefined,
            minutes: h.minutes === '' || h.minutes == null ? undefined : +h.minutes, note: h.note || undefined })) }));
        if (!r) return;
        close();
        toast(`Evening saved: ${r.habits.length ? `${r.habits.length} habit${r.habits.length === 1 ? '' : 's'}` : 'nothing special'}${r.bedtime ? `, in bed ${r.bedtime}` : ''}.`, false);
        if (st.view === 'habits') await loadHabits();
        if ($('#checkin')) openCheckIn(r.morning);
      });
    };
    draw();
    el.addEventListener('click', x => { if (x.target === el) el.remove(); });
    document.body.appendChild(el);
  }

  // ---- the Habits page: evenings on the left, the comparison on the right --------------------

  function renderHabitsSide() {
    $('#side-panel').innerHTML = `<div class="sec">HABITS</div>
      <div class="filters"><button class="btn primary" id="hb-new-side">Log this evening</button>
      <div class="hint">What you did in the evening: when you went to bed, dinner, tea, a herb or a stone under the pillow, meditation, alcohol, caffeine, screens. Log it before sleep (the Evening button at the top) or the next morning.</div>
      <div class="hint">A night is compared once its morning check-in is in. Under 10 nights on either side a difference is mostly chance; even later it is a hint, not proof.</div></div>`;
    $('#hb-new-side').addEventListener('click', () => openEvening());
  }

  function renderHabitsPage() {
    $('#page').innerHTML = `<div class="page-cols">
      <section class="list-col"><div class="list-head"><b>Evenings</b><span id="hb-count"></span><div class="grow"></div><button class="btn primary sm" id="hb-new">Log this evening</button></div><div class="list-scroll" id="hb-list"><div class="empty">Loading...</div></div></section>
      <section class="detail-col" id="hb-detail"></section></div>`;
    $('#hb-new').addEventListener('click', () => openEvening());
  }

  async function loadHabits() {
    const [list, d] = await Promise.all([safe(() => api('evenings', {})), safe(() => api('habitStats', {}))]);
    const box = $('#hb-list');
    if (!box || !list || !d) return;
    $('#hb-count').textContent = String(list.length);
    box.innerHTML = list.length ? list.map(e => `<button class="jrow" data-ev="${e.evening}">
        <span class="jdate"><b>${new Date(e.evening + 'T12:00:00Z').getUTCDate()}</b><small>${new Date(e.evening + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })}</small></span>
        <span class="jbody"><span class="jtitle">${fmtEvening(e.evening)}${e.bedtime ? ` <span class="tag">in bed ${esc(e.bedtime)}</span>` : ''}</span>
        <span class="jmeta">${e.habits.length ? e.habits.map(h => `<span>${esc(habitText(h))}</span>`).join('') : '<span>nothing special</span>'}</span>
        <span class="jmeta">${e.morning_done ? `<span><b>${e.remembered}</b> remembered next morning</span>` : '<span class="pending">waiting for the morning check-in</span>'}</span></span></button>`).join('')
      : `<div class="empty">No evenings yet. Log one tonight before you sleep, or this morning for last night.</div>`;
    box.querySelectorAll('.jrow').forEach(b => b.addEventListener('click', () => openEvening(b.dataset.ev)));
    const v = (x, unit = '') => (x === null || x === undefined ? '-' : x + unit);
    const pair = (a, b, k, unit) => `<td>${v(a[k], unit)}</td><td class="hb-vs">${v(b[k], unit)}</td>`;
    const cmpRow = g => `<tr class="${g.with.enough && g.without.enough ? '' : 'few'}"><th>${esc(g.label)}</th><td>${g.with.nights} / ${g.without.nights}</td>
      ${pair(g.with, g.without, 'dreams_per_night')}${pair(g.with, g.without, 'nights_with_recall', '%')}${pair(g.with, g.without, 'lucid', '%')}${pair(g.with, g.without, 'nightmares', '%')}${pair(g.with, g.without, 'positive', '%')}</tr>`;
    const cmpTable = (title, rows) => rows.length ? `<h4>${title}</h4><table class="hb-t"><thead><tr><th></th><th>Nights<br><small>with / without</small></th>
      <th colspan="2">Dreams per night</th><th colspan="2">Nights with a dream</th><th colspan="2">Lucid dreams</th><th colspan="2">Nightmares</th><th colspan="2">Positive dreams</th></tr></thead>
      <tbody>${rows.map(cmpRow).join('')}</tbody></table>` : '';
    const one = g => `<tr class="${g.enough ? '' : 'few'}"><th>${esc(g.label)}</th><td>${g.nights}</td><td>${v(g.dreams_per_night)}</td><td>${v(g.nights_with_recall, '%')}</td><td>${v(g.lucid, '%')}</td><td>${v(g.nightmares, '%')}</td><td>${v(g.positive, '%')}</td>
      <td>${g.top_themes.map(t => esc(t.theme)).join(', ') || '-'}</td></tr>`;
    const oneTable = (title, rows) => rows.length ? `<h4>${title}</h4><table class="hb-t"><thead><tr><th></th><th>Nights</th><th>Dreams per night</th><th>Nights with a dream</th><th>Lucid</th><th>Nightmares</th><th>Positive</th><th>Top themes</th></tr></thead>
      <tbody>${rows.map(one).join('')}</tbody></table>` : '';
    $('#hb-detail').innerHTML = `<div class="hb-page"><h3>What the evenings did to the nights</h3>
      <div class="hint">${esc(d.note)} In each pair the first number is with the habit, the grey one without. Faded rows have fewer than 10 nights on a side.</div>
      ${d.nights ? cmpTable('Habits', d.habits) + cmpTable('Kinds', d.items) + oneTable('Bedtime', d.bedtime) + oneTable('Dinner before bed', d.dinner_gap)
        : '<div class="empty">Nothing to compare yet. A night counts once both its evening and its morning check-in are in.</div>'}</div>`;
  }

  // ---- people: recurring persons across dreams -------------------------------------------

  async function loadPeople() {
    const r = await safe(() => api('people'));
    if (!r) return;
    J.people = r;
    if (st.view === 'people') { renderPeopleList(); if (!J.personEdit) renderPersonDetail(); }
  }

  function renderPeopleSide() {
    $('#side-panel').innerHTML = `<div class="sec">PEOPLE</div>
      <div class="filters"><button class="btn primary" id="pe-new-side">New person</button>
      <div class="hint">People who come back in your dreams: family, friends, exes, colleagues. Tie a dream character to a person (in the dream's Characters) and all their dreams collect here.</div>
      <div class="hint">One-off figures (a stranger, the ferryman) stay as characters of their dream; they don't need a person.</div></div>`;
    $('#pe-new-side').addEventListener('click', () => newPerson());
  }

  function renderPeoplePage() {
    $('#page').innerHTML = `<div class="page-cols">
      <section class="list-col"><div class="list-head"><b>People</b><span id="pe-count"></span><div class="grow"></div><button class="btn primary sm" id="pe-new">New person</button></div><div class="list-scroll" id="pe-list"></div></section>
      <section class="detail-col" id="pe-detail"></section></div>`;
    $('#pe-new').addEventListener('click', () => newPerson());
    renderPeopleList(); renderPersonDetail();
  }

  const moodBar = p => {
    const n = p.positive + p.neutral + p.negative;
    if (!n) return '';
    return `<span class="moodbar">${['positive', 'neutral', 'negative'].map(k => p[k] ? `<i style="flex:${p[k]};background:${MOOD_COLOR[k]}"></i>` : '').join('')}</span>`;
  };

  function renderPeopleList() {
    const box = $('#pe-list');
    if (!box) return;
    $('#pe-count').textContent = String(J.people.length);
    if (!J.people.length) { box.innerHTML = `<div class="empty">No people yet. Add someone who keeps showing up in your dreams, or tie a dream character to a name.</div>`; return; }
    box.innerHTML = J.people.map(p => `<button class="jrow ${J.openPerson === p.id ? 'on' : ''}" data-id="${p.id}">
        <span class="jdate"><b>${p.dreams}</b><small>dream${p.dreams === 1 ? '' : 's'}</small></span>
        <span class="jbody"><span class="jtitle">${esc(p.name)}${p.relation ? ` <span class="tag">${esc(p.relation)}</span>` : ''}</span>
        <span class="jmeta">${p.identity_label ? `<span>${esc(p.identity_label)}</span>` : ''}${p.last_dream ? `<span>last ${esc(p.last_dream)}</span>` : ''}</span>
        ${moodBar(p)}</span></button>`).join('');
    box.querySelectorAll('.jrow').forEach(b => b.addEventListener('click', () => openPerson(+b.dataset.id)));
  }

  async function openPerson(id) {
    J.openPerson = id; J.personEdit = null;
    J.personDreams = (await safe(() => api('personDreams', id))) ?? [];
    renderPeopleList(); renderPersonDetail();
  }
  async function newPerson() {
    await loadVocab();
    J.openPerson = null; J.personEdit = { id: null, name: '', relation: '', identity: '', note: '', interpretation: '' };
    renderPeopleList(); renderPersonDetail();
    setTimeout(() => $('#pe-name')?.focus(), 30);
  }

  function renderPersonDetail() {
    const el = $('#pe-detail');
    if (!el) return;
    const E = J.personEdit;
    if (E) {
      const ids = J.vocab?.hvdc_character_identity ?? [];
      el.innerHTML = `<div class="detail"><div class="d-head"><div><div class="d-meta">${E.id ? 'Edit person' : 'New person'}</div></div></div>
        <label class="fl">Name<input class="txt" id="pe-name" value="${esc(E.name)}" placeholder="Ana, mom, a friend..."></label>
        <div class="frow"><label class="fl">Who they are to you<input class="txt" id="pe-rel" value="${esc(E.relation)}" placeholder="brother, ex, old friend, boss..."></label>
          <label class="fl">Type<select class="sel" id="pe-id"><option value="">...</option>${ids.map(t => `<option value="${t.code}" ${E.identity === t.code ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label></div>
        <label class="fl">Note<textarea class="txt" id="pe-note" placeholder="Anything worth remembering about them">${esc(E.note)}</textarea></label>
        <label class="fl">What do they stand for in me?<textarea class="txt" id="pe-int" placeholder="Your own reading: what this person carries in your dreams">${esc(E.interpretation)}</textarea></label>
        <div class="row-btns"><button class="btn primary" id="pe-save">Save</button><button class="btn" id="pe-cancel">Cancel</button></div></div>`;
      const bind = (id, k) => el.querySelector(id).addEventListener('input', e => { E[k] = e.target.value; });
      bind('#pe-name', 'name'); bind('#pe-rel', 'relation'); bind('#pe-note', 'note'); bind('#pe-int', 'interpretation');
      el.querySelector('#pe-id').addEventListener('change', e => { E.identity = e.target.value; });
      el.querySelector('#pe-cancel').addEventListener('click', () => { J.personEdit = null; renderPersonDetail(); });
      el.querySelector('#pe-save').addEventListener('click', async () => {
        const id = await safe(() => api('savePerson', E));
        if (!id) return;
        J.personEdit = null; await loadPeople(); await loadVocab(true); openPerson(id); toast(`${E.name} saved.`);
      });
      return;
    }
    const p = J.people.find(x => x.id === J.openPerson);
    if (!p) { el.innerHTML = `<div class="detail-empty"><div class="hint">Pick a person, or add a new one.</div></div>`; return; }
    const n = p.positive + p.neutral + p.negative;
    el.innerHTML = `<div class="detail">
      <div class="d-head"><div><div class="d-meta">${[p.relation, p.identity_label].filter((x, i, a) => x && a.findIndex(y => y?.toLowerCase() === x.toLowerCase()) === i).map(esc).join(' · ') || 'Person'} · ${p.dreams} dream${p.dreams === 1 ? '' : 's'}</div><h2>${esc(p.name)}</h2></div>
        <div class="row-btns"><button class="btn" id="pe-edit">Edit</button><button class="btn danger" id="pe-del">Delete</button></div></div>
      ${n ? `<div class="dsec"><span class="field-label">Mood of their dreams</span><div class="chips">${['positive', 'neutral', 'negative'].filter(k => p[k]).map(k => `<span class="chip"><span class="dot" style="background:${MOOD_COLOR[k]}"></span>${p[k]} ${k}</span>`).join('')}</div></div>` : ''}
      ${p.interpretation ? `<div class="dsec"><span class="field-label">What they stand for in me</span><div class="raw">${esc(p.interpretation)}</div></div>` : ''}
      ${p.note ? `<div class="dsec"><span class="field-label">Note</span><div class="raw">${esc(p.note)}</div></div>` : ''}
      <div class="dsec"><span class="field-label">Dreams with ${esc(p.name)} (${J.personDreams.length})</span>${J.personDreams.length ? J.personDreams.map(d => `<button class="dream-row" data-dream="${d.number}"><span class="n">${pad(d.number)}</span>${d.mood ? `<span class="dot" style="background:${MOOD_COLOR[d.mood]};margin-top:5px"></span>` : ''}<span>${esc(d.title)}${d.as_label && d.as_label.toLowerCase() !== p.name.toLowerCase() ? ` <span class="muted">as ${esc(d.as_label)}</span>` : ''}${d.metamorphosis ? ` <span class="muted">→ ${esc(d.metamorphosis)}</span>` : ''}</span><span class="grow"></span><span class="n">${esc(whenLabel(d))}</span></button>`).join('') : '<div class="hint">Not in any dream yet. In a dream\'s Characters, type this name as the recurring person.</div>'}</div>
    </div>`;
    el.querySelector('#pe-edit').addEventListener('click', async () => {
      await loadVocab();
      J.personEdit = { id: p.id, name: p.name, relation: p.relation ?? '', identity: p.identity ?? '', note: p.note ?? '', interpretation: p.interpretation ?? '' };
      renderPersonDetail();
    });
    el.querySelector('#pe-del').addEventListener('click', async () => {
      if (!confirm(`Delete ${p.name}? Their dreams and dream characters stay; they just won't be tied to this name any more.`)) return;
      if (await safe(() => api('deletePerson', p.id))) { J.openPerson = null; await loadPeople(); renderPersonDetail(); toast(`${p.name} deleted.`); }
    });
    el.querySelectorAll('[data-dream]').forEach(b => b.addEventListener('click', () => openDream(+b.dataset.dream)));
  }

  // ---- life events ------------------------------------------------------------------------

  async function loadEvents() {
    const e = await safe(() => api('lifeEvents'));
    if (!e) return;
    J.events = e;
    if (st.view === 'life') renderLifeList();
  }

  function renderLifeSide() {
    $('#side-panel').innerHTML = `<div class="sec">LIFE</div>
      <div class="filters"><button class="btn primary" id="le-new-side">New life event</button>
      <div class="hint">What was happening in waking life: a period (a tough month at work), an event (a move, a trip) or a change (a new job). Dreams that fall inside its dates are linked automatically.</div>
      <div class="hint">Describe it with the same <b>life area - quality - feeling</b> triplets as dreams, so the two can be compared later on the map.</div></div>`;
    $('#le-new-side').addEventListener('click', () => newLifeEvent());
  }

  function renderLifePage() {
    $('#page').innerHTML = `<div class="page-cols">
      <section class="list-col"><div class="list-head"><b>Life events</b><span id="le-count"></span><div class="grow"></div><button class="btn primary sm" id="le-new">New life event</button></div><div class="list-scroll" id="le-list"></div></section>
      <section class="detail-col" id="le-detail"></section></div>`;
    $('#le-new').addEventListener('click', () => newLifeEvent());
    renderLifeList(); renderLifeDetail();
  }

  function renderLifeList() {
    const box = $('#le-list');
    if (!box) return;
    $('#le-count').textContent = String(J.events.length);
    if (!J.events.length) { box.innerHTML = `<div class="empty">Nothing logged yet. Add what is going on in your life now, so this month's dreams have context.</div>`; return; }
    let html = '', year = '';
    for (const e of J.events) {
      const y = e.starts_on.slice(0, 4);
      if (y !== year) { year = y; html += `<div class="month">${y}</div>`; }
      html += `<button class="jrow ${J.openEvent === e.id ? 'on' : ''}" data-id="${e.id}">
        <span class="jdate"><b>${new Date(e.starts_on + 'T12:00:00').getDate()}</b><small>${new Date(e.starts_on + 'T12:00:00').toLocaleString('en-GB', { month: 'short' })}</small></span>
        <span class="jbody"><span class="jtitle">${esc(e.title)} <span class="tag">${KIND_LABEL[e.kind]}</span></span>
        <span class="jmeta"><span>${esc(e.starts_on)}${e.ends_on && e.ends_on !== e.starts_on ? ' to ' + esc(e.ends_on) : ''}</span><span>${e.dreams} dream${e.dreams === 1 ? '' : 's'}</span></span>
        ${e.triplets.length ? `<span class="jex">${e.triplets.map(t => esc(t.label)).join(' · ')}</span>` : ''}</span></button>`;
    }
    box.innerHTML = html;
    box.querySelectorAll('.jrow').forEach(b => b.addEventListener('click', () => openEvent(+b.dataset.id)));
  }

  async function openEvent(id) {
    J.openEvent = id;
    const [all, period] = await Promise.all([safe(() => api('lifeEventDreams', id)), safe(() => api('periodDreamsOf', id))]);
    J.periodDreams = period ?? [];
    const inPeriod = new Set(J.periodDreams.map(d => d.number));
    J.eventDreams = (all ?? []).filter(d => !inPeriod.has(d.number));
    renderLifeList(); renderLifeDetail();
  }

  function renderLifeDetail() {
    const el = $('#le-detail');
    if (!el) return;
    const e = J.events.find(x => x.id === J.openEvent);
    if (!e) { el.innerHTML = `<div class="detail-empty"><div class="hint">Pick a life event, or add a new one.</div></div>`; return; }
    el.innerHTML = `<div class="detail">
      <div class="d-head"><div><div class="d-meta">${KIND_LABEL[e.kind]} · ${esc(e.starts_on)}${e.ends_on && e.ends_on !== e.starts_on ? ' to ' + esc(e.ends_on) : ''} · ${e.created_by === 'claude' ? 'logged with Claude' : 'written in the app'}</div><h2>${esc(e.title)}</h2></div>
        <div class="row-btns"><button class="btn" id="le-edit">Edit</button><button class="btn danger" id="le-del">Delete</button></div></div>
      ${e.triplets.length ? `<div class="dsec"><span class="field-label">Life area - quality - feeling</span><div class="chips">${e.triplets.map(t => `<span class="chip ${t.by === 'claude' ? 'by-claude' : ''}">${esc(t.label)}</span>`).join('')}</div></div>` : ''}
      ${e.note ? `<div class="dsec"><span class="field-label">Note</span><div class="raw">${esc(e.note)}</div></div>` : ''}
      ${J.periodDreams?.length ? `<div class="dsec"><span class="field-label">Old dreams from this period, earliest first (${J.periodDreams.length})</span>
        ${J.periodDreams.map((d, i) => `<div class="order-row"><span class="ord">${d.period_seq ? i + 1 : '?'}</span><button class="dream-row" data-dream="${d.number}"><span class="n">${pad(d.number)}</span>${d.mood ? `<span class="dot" style="background:${MOOD_COLOR[d.mood]};margin-top:5px"></span>` : ''}<span>${esc(d.title)}</span></button>
          <button class="icon-btn" data-move="${d.number}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Earlier" aria-label="Earlier">↑</button><button class="icon-btn" data-move="${d.number}" data-dir="1" ${i === J.periodDreams.length - 1 ? 'disabled' : ''} title="Later" aria-label="Later">↓</button></div>`).join('')}
        <div class="hint">${J.periodDreams.some(d => !d.period_seq) ? 'Dreams marked ? have no known place yet. ' : ''}Put them in the order you remember them; their dates spread across the period in that order.</div></div>` : ''}
      <div class="dsec"><span class="field-label">${J.periodDreams?.length ? 'Other dreams in this time' : 'Dreams in this time'} (${J.eventDreams.length})</span>${J.eventDreams.length ? J.eventDreams.map(d => `<button class="dream-row" data-dream="${d.number}"><span class="n">${pad(d.number)}</span>${d.mood ? `<span class="dot" style="background:${MOOD_COLOR[d.mood]};margin-top:5px"></span>` : ''}<span>${esc(d.title)}</span><span class="grow"></span><span class="n">${esc(d.dreamed_on)}</span></button>`).join('') : '<div class="hint">No dreams fall inside these dates yet.</div>'}</div>
    </div>`;
    el.querySelector('#le-edit').addEventListener('click', () => editLifeEvent(e));
    el.querySelector('#le-del').addEventListener('click', async () => {
      if (!confirm(`Delete the life event "${e.title}"? Dreams are not affected.`)) return;
      if (await safe(() => api('deleteLifeEvent', e.id))) { J.openEvent = null; await loadEvents(); renderLifeDetail(); toast('Life event deleted.'); }
    });
    el.querySelectorAll('[data-dream]').forEach(b => b.addEventListener('click', () => openDream(+b.dataset.dream)));
    el.querySelectorAll('[data-move]').forEach(b => b.addEventListener('click', async () => {
      if (await safe(() => api('moveInPeriod', +b.dataset.move, +b.dataset.dir))) openEvent(e.id);
    }));
  }

  async function newLifeEvent() {
    await loadVocab();
    openDrawer({ kind: 'life', draft: { id: null, kind: 'period', starts_on: today(), ends_on: '', title: '', note: '', triplets: [{ area: '', quality: '', feeling: '' }] } });
    setTimeout(() => $('#le-title')?.focus(), 30);
  }
  async function editLifeEvent(e) {
    await loadVocab();
    openDrawer({ kind: 'life', draft: { id: e.id, kind: e.kind, starts_on: e.starts_on, ends_on: e.ends_on ?? '', title: e.title, note: e.note ?? '', triplets: e.triplets.map(t => ({ id: t.id, area: t.area, quality: t.quality, feeling: t.feeling })) } });
  }

  function renderLifeDrawer() {
    const D = J.drawer.draft, v = J.vocab, qualGroups = groupQualities(v.quality);
    $('#drawer').innerHTML = `
      <div class="dr-head"><b>${D.id ? 'Edit life event' : 'New life event'}</b><div class="grow"></div><button class="icon-btn" id="dr-close" aria-label="Close">×</button></div>
      <div class="dr-body">
        <label class="fl">Title<input class="txt" id="le-title" value="${esc(D.title)}" placeholder="e.g. Big release at work, moved flats, family trip"></label>
        <div class="fl">Kind<div class="seg" id="le-kind">${v.life_event_kind.map(k => `<button type="button" data-v="${k.code}" class="${D.kind === k.code ? 'on' : ''}" title="${esc(k.description ?? '')}">${esc(k.label)}</button>`).join('')}</div></div>
        <div class="frow"><label class="fl">From<input type="date" class="txt" id="le-start" value="${esc(D.starts_on)}"></label><label class="fl">To<input type="date" class="txt" id="le-end" value="${esc(D.ends_on)}"></label></div>
        <div class="hint" style="margin-top:-6px">Leave "To" empty for a single day.</div>
        <div class="fl">Life area - quality - feeling<div id="le-trips"></div><button type="button" class="sec-link" id="le-add-trip">+ Add a triplet</button></div>
        <label class="fl">Note<textarea class="txt" id="le-note" placeholder="Anything worth remembering about this time">${esc(D.note)}</textarea></label>
      </div>
      <div class="dr-foot"><span class="muted"><kbd>Ctrl Enter</kbd> save</span><div class="grow"></div><button class="btn" id="dr-cancel">Cancel</button><button class="btn primary" id="dr-save">Save</button></div>`;
    const root = $('#drawer');
    root.querySelector('#le-title').addEventListener('input', e => { D.title = e.target.value; });
    root.querySelector('#le-start').addEventListener('input', e => { D.starts_on = e.target.value; });
    root.querySelector('#le-end').addEventListener('input', e => { D.ends_on = e.target.value; });
    root.querySelector('#le-note').addEventListener('input', e => { D.note = e.target.value; });
    root.querySelectorAll('#le-kind button').forEach(b => b.addEventListener('click', () => { D.kind = b.dataset.v; root.querySelectorAll('#le-kind button').forEach(o => o.classList.toggle('on', o === b)); }));
    const sel = (k, cur) => k === 'area'
      ? `<select class="sel sm" data-k="area"><option value="">Life area...</option>${v.life_area.filter(a => !a.parent).map(g => `<optgroup label="${esc(g.label)}">${v.life_area.filter(a => a.parent === g.code).map(a => `<option value="${a.code}" ${cur === a.code ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</optgroup>`).join('')}</select>`
      : k === 'quality'
        ? `<select class="sel sm" data-k="quality"><option value="">Quality...</option>${qualGroups.map(([g, l]) => `<optgroup label="${g}">${l.map(q => `<option value="${q.code}" ${cur === q.code ? 'selected' : ''}>${esc(q.label)}</option>`).join('')}</optgroup>`).join('')}</select>`
        : `<select class="sel sm" data-k="feeling"><option value="">Feeling...</option>${v.feeling.filter(f => !f.parent).map(c => `<optgroup label="${esc(c.label)}"><option value="${c.code}" ${cur === c.code ? 'selected' : ''}>${esc(c.label)}</option>${v.feeling.filter(f => f.parent === c.code).map(f => `<option value="${f.code}" ${cur === f.code ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</optgroup>`).join('')}</select>`;
    const renderTrips = () => {
      const box = root.querySelector('#le-trips');
      box.innerHTML = D.triplets.map((t, i) => `<div class="trip" data-i="${i}">${sel('area', t.area)}<span class="muted">-</span>${sel('quality', t.quality)}<span class="muted">-</span>${sel('feeling', t.feeling)}<button type="button" class="icon-btn" data-rm aria-label="Remove">×</button></div>`).join('');
      box.querySelectorAll('.trip').forEach(row => {
        const t = D.triplets[+row.dataset.i];
        row.querySelectorAll('select').forEach(s => s.addEventListener('change', e => { t[s.dataset.k] = e.target.value; }));
        row.querySelector('[data-rm]').addEventListener('click', () => { D.triplets.splice(+row.dataset.i, 1); renderTrips(); });
      });
    };
    root.querySelector('#le-add-trip').addEventListener('click', () => { D.triplets.push({ area: '', quality: '', feeling: '' }); renderTrips(); });
    renderTrips();
    root.querySelector('#dr-close').addEventListener('click', () => closeDrawer());
    root.querySelector('#dr-cancel').addEventListener('click', () => closeDrawer());
    root.querySelector('#dr-save').addEventListener('click', () => saveLife());
  }

  async function saveLife() {
    const D = J.drawer.draft;
    const id = await safe(() => api('saveLifeEvent', { ...D, id: D.id ?? undefined, triplets: D.triplets.filter(t => t.area || t.quality || t.feeling) }));
    if (!id) return;
    closeDrawer(true);
    toast('Life event saved.');
    await loadEvents();
    if (st.view === 'life') await openEvent(id);
  }

  // ---- keys -------------------------------------------------------------------------------------

  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && !e.shiftKey) {
      e.preventDefault();
      if (J.drawer) return;
      if (st.view === 'life') newLifeEvent(); else newDream();
      return;
    }
    if (!J.drawer || !$('#modal').hidden) {
      if (e.key === 'Escape' && !$('#modal').hidden && !$('#modal .pad:not(.viewer)')) { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
      return;
    }
    if ($('#drawer-wrap').hidden) return; // picking on the map
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (J.drawer.kind === 'dream') save(); else saveLife(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeDrawer(); }
  }, true);
  window.addEventListener('beforeunload', e => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

  // ---- public ---------------------------------------------------------------------------------

  return {
    get drawerOpen() { return !!J.drawer && !$('#drawer-wrap').hidden; },
    async show(view) {
      await loadVocab();
      if (view === 'journal') { renderJournalSide(); renderJournalPage(); await loadList(); }
      else if (view === 'people') { renderPeopleSide(); renderPeoplePage(); await loadPeople(); }
      else if (view === 'habits') { renderHabitsSide(); renderHabitsPage(); await loadHabits(); }
      else { renderLifeSide(); renderLifePage(); await loadEvents(); }
    },
    async refresh() {
      if (J.drawer) return;
      if (st.view === 'journal') await loadList();
      if (st.view === 'life') await loadEvents();
      if (st.view === 'people' && !J.personEdit) await loadPeople();
    },
    openDream, newDream, newLifeEvent, openCheckIn, openEvening, renderRecall, openEvent,
    vocabChanged() { J.vocab = null; },
  };
}
