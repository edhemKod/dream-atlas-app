// Dream Atlas data layer: every read and write the MCP server does goes through here.
// No deletes on purpose: deleting happens only in the app.
import { existsSync } from 'node:fs';
import { createDatabase, syncVocabulary, migrate } from './create.mjs';

export class UserError extends Error {}

const TAG_LISTS = ['theme', 'motif', 'feeling', 'hvdc_setting_location', 'hvdc_setting_familiarity',
  'hvdc_activity', 'hvdc_striving', 'hvdc_emotion', 'hvdc_object'];
const DREAM_FIELDS = ['woke_at', 'title', 'raw_text', 'summary', 'dream_type', 'lucidity', 'mood',
  'vividness', 'recall', 'last_of_night', 'associations', 'date_note', 'recurring', 'logged_later'];
const WHEN_FIELDS = ['dreamed_on', 'date_precision', 'era'];
const PRECISIONS = ['day', 'month', 'year', 'era'];
const RECURRING = ['few', 'often', 'years'];
const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
const iso = t => new Date(t).toISOString().slice(0, 10);

const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s-]+/g, '_').slice(0, 40);
const bool = v => (v ? 1 : 0);
// A clock time 'HH:MM' (also '9:30' or '21.30'); empty -> null.
const clock = (v, name) => {
  if (v === undefined || v === null || v === '') return null;
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(v).trim());
  if (!m || +m[1] > 23 || +m[2] > 59) throw new UserError(`${name} must be a time like 22:30.`);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
};

export class Store {
  constructor(dbPath, dbDir, driver) {
    this.dbPath = dbPath;
    this.driver = driver.name;
    this.created = false;
    if (!existsSync(dbPath)) {
      const { db } = createDatabase(dbPath, dbDir, driver.open, { wal: driver.wal });
      db.close();
      this.created = true;
    }
    this.db = driver.open(dbPath);
    if (driver.wal) { try { this.db.exec('PRAGMA journal_mode = WAL;'); } catch { /* ignore */ } }
    this.db.exec('PRAGMA foreign_keys = ON;');
    try { this.db.exec('PRAGMA busy_timeout = 5000;'); } catch { /* ignore */ }
    // Keep the vocabulary in step with the files shipped in this version (adds and updates, never deletes).
    this.vocabAdded = this.created ? 0 : syncVocabulary(this.db, dbDir).added;
    // Older databases get the new columns (never loses data).
    this.migration = this.created ? { migrated: false } : migrate(this.db);
  }

  close() { this.db.close(); }
  all(sql, ...p) { return this.db.prepare(sql).all(...p); }
  get(sql, ...p) { return this.db.prepare(sql).get(...p); }
  run(sql, ...p) { return this.db.prepare(sql).run(...p); }

  // nested calls join the outer transaction
  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTx = true;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
    finally { this.inTx = false; }
  }

  // ---- lookups ------------------------------------------------------------

  term(list, value) {
    const rows = this.all('SELECT id, code, label, status FROM vocab_term WHERE list_id = ?', list);
    if (!rows.length) throw new UserError(`Unknown vocabulary list '${list}'. Call list_vocabulary to see the lists.`);
    const v = String(value).trim().toLowerCase();
    const hit = rows.find(r => r.code.toLowerCase() === v) ?? rows.find(r => r.label.toLowerCase() === v);
    if (!hit) {
      const close = rows.filter(r => r.status === 'active' &&
        (r.label.toLowerCase().includes(v) || v.includes(r.label.toLowerCase()) || r.code.toLowerCase().includes(v)))
        .slice(0, 6).map(r => `${r.label} (${r.code})`);
      throw new UserError(`'${value}' is not in the ${list} list.` +
        (close.length ? ` Close matches: ${close.join(', ')}.` : '') +
        ' Pick an existing term (list_vocabulary) or ask the user and use propose_term.');
    }
    if (hit.status !== 'active') {
      throw new UserError(`'${hit.label}' in ${list} is ${hit.status}. It can only be used after the user approves it (approve_term).`);
    }
    return hit.id;
  }

  // ---- names of stamps inside regions ----------------------------------------------------------
  // A stamp that still has the name the app gave it ("Shopping mall 7") is called after its region instead:
  // "Old Town · Shopping mall", or "Old Town · Shopping mall 2" when the region has more than one.
  // Names you typed yourself are kept as they are. Worked out on the fly, so it follows the region as it changes.
  // Every region each place stands in (smallest region first), worked out here rather than with the
  // v_place_region view: joining cells to places by position in SQL took ~40 ms on a full map, this ~2 ms.
  placeRegions() {
    const regions = new Map(this.all(`SELECT r.id, r.name, r.depth, COUNT(c.region_id) AS n FROM region r
                                        LEFT JOIN region_cell c ON c.region_id = r.id GROUP BY r.id`).map(r => [r.id, r]));
    const at = new Map();
    for (const c of this.all('SELECT region_id, x, y FROM region_cell')) {
      const k = c.x * 1000 + c.y;
      (at.get(k) ?? at.set(k, []).get(k)).push(c.region_id);
    }
    const out = [];
    for (const p of this.all('SELECT id, depth, x, y FROM place ORDER BY id')) {
      const ids = (at.get(Math.trunc(p.x) * 1000 + Math.trunc(p.y)) ?? []).filter(id => regions.get(id)?.depth === p.depth);
      ids.sort((a, b) => regions.get(a).n - regions.get(b).n || a - b);
      for (const id of ids) out.push({ place_id: p.id, region_id: id, name: regions.get(id).name, region_cells: regions.get(id).n });
    }
    return out;
  }

  placeDirectory() {
    const rows = this.all(`SELECT p.id, p.name, p.depth, p.x, p.y, p.region_id, r.name AS region, k.code AS kind, k.label AS kind_label,
                                  CASE WHEN abs(p.x - o.ox) <= 2 AND abs(p.y - o.oy) <= 2 THEN 'C'
                                       WHEN p.y < o.oy AND p.x < o.ox THEN 'NW' WHEN p.y < o.oy THEN 'NE'
                                       WHEN p.x < o.ox THEN 'SW' ELSE 'SE' END AS quadrant
                             FROM place p JOIN vocab_term k ON k.id = p.kind_term_id LEFT JOIN region r ON r.id = p.region_id
                             CROSS JOIN v_origin o ORDER BY p.id`);
    const isDefault = p => {
      const k = (p.kind_label ?? '').trim().toLowerCase(), n = (p.name ?? '').trim().toLowerCase();
      return !n || n === k || (n.startsWith(k + ' ') && /^\d+$/.test(n.slice(k.length + 1)));
    };
    const groups = new Map();
    for (const p of rows) {
      p.auto_name = isDefault(p) && p.kind !== 'birth_house';
      if (p.auto_name && p.region_id) {
        const key = `${p.region_id}|${p.kind}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(p);
      }
    }
    const member = new Map();
    for (const r of this.placeRegions()) {
      if (!member.has(r.place_id)) member.set(r.place_id, []);
      member.get(r.place_id).push({ id: r.region_id, name: r.name });
    }
    const floors = this.floorsByPlace();
    for (const p of rows) { p.display_name = p.name; p.regions = member.get(p.id) ?? []; p.floors = floors.get(p.id) ?? []; }
    for (const list of groups.values()) {
      list.forEach((p, i) => { p.display_name = `${p.region} · ${p.kind_label}${list.length > 1 ? ' ' + (i + 1) : ''}`; });
    }
    return rows;
  }

  // ---- floors inside a place -------------------------------------------------------------
  // 0 is the ground floor (the place itself), 1..10 go up, -1..-10 go down.

  floorsByPlace() {
    const m = new Map();
    for (const f of this.all('SELECT place_id, level, name, note FROM place_floor ORDER BY place_id, level DESC')) {
      if (!m.has(f.place_id)) m.set(f.place_id, []);
      m.get(f.place_id).push({ level: f.level, name: f.name, note: f.note });
    }
    return m;
  }

  floorLabel(level, name) {
    if (level === null || level === undefined) return null;
    const base = level === 0 ? 'ground floor' : level > 0 ? `floor ${level}` : `level ${level}`;
    return name ? `${base} (${name})` : base;
  }

  // A location or link on a floor that is not listed yet adds it, so "the second basement" can be logged right away.
  ensureFloor(placeId, level, name) {
    if (level === null || level === undefined || level === 0) return;
    if (!Number.isInteger(level) || level < -10 || level > 10) throw new UserError('A floor goes from -10 (deepest) to 10 (highest); 0 is the ground floor.');
    const have = this.get('SELECT id, name FROM place_floor WHERE place_id = ? AND level = ?', placeId, level);
    if (!have) this.run('INSERT INTO place_floor(place_id, level, name) VALUES (?, ?, ?)', placeId, level, name?.trim() || null);
    else if (name?.trim() && !have.name) this.run('UPDATE place_floor SET name = ? WHERE id = ?', name.trim(), have.id);
  }

  // "-1", "basement", "attic"... as said in a dream, matched to a floor of that place.
  resolveFloor(placeId, floor, floorName) {
    if (floor === null || floor === undefined) {
      if (!floorName) return null;
      const hit = this.get('SELECT level FROM place_floor WHERE place_id = ? AND lower(name) = lower(?)', placeId, floorName.trim());
      if (hit) return hit.level;
      throw new UserError(`This place has no floor called '${floorName}'. Give its number (1..10 up, -1..-10 down) and the name, and it is added.`);
    }
    this.ensureFloor(placeId, floor, floorName);
    return floor;
  }

  // Regions with the quadrant their middle sits in, so a long list can be narrowed by quadrant first.
  regionDirectory() {
    return this.all(`SELECT r.id, r.name, r.depth, COUNT(rc.x) AS cells,
                            CASE WHEN abs(AVG(rc.x) + 0.5 - o.ox) <= 2 AND abs(AVG(rc.y) + 0.5 - o.oy) <= 2 THEN 'C'
                                 WHEN AVG(rc.y) + 0.5 < o.oy AND AVG(rc.x) + 0.5 < o.ox THEN 'NW' WHEN AVG(rc.y) + 0.5 < o.oy THEN 'NE'
                                 WHEN AVG(rc.x) + 0.5 < o.ox THEN 'SW' ELSE 'SE' END AS quadrant
                       FROM region r LEFT JOIN region_cell rc ON rc.region_id = r.id CROSS JOIN v_origin o
                      GROUP BY r.id ORDER BY r.name`);
  }

  byName(table, name, depth) {
    if (table === 'place') {
      // the name you see may be the region-based one ("Old Town · Shopping mall 2")
      const wanted = String(name).trim().toLowerCase();
      const viaDisplay = this.placeDirectory().filter(p => p.display_name.toLowerCase() === wanted && p.display_name !== p.name);
      const hitD = depth ? viaDisplay.find(r => r.depth === depth) : viaDisplay[0];
      if (hitD) return { id: hitD.id, name: hitD.display_name, depth: hitD.depth };
    }
    const rows = this.all(`SELECT id, name, depth FROM ${table} WHERE lower(name) = lower(?)`, String(name).trim());
    const hit = depth ? rows.find(r => r.depth === depth) ?? (rows.length === 1 ? rows[0] : null) : rows[0];
    if (!hit) {
      const close = this.all(`SELECT name, depth FROM ${table} WHERE name LIKE ? LIMIT 6`, `%${String(name).trim()}%`)
        .map(r => `${r.name} (${r.depth})`);
      const what = table === 'region' ? 'region' : 'place';
      throw new UserError(`No ${what} called '${name}'${depth ? ` at ${depth}` : ''}.` +
        (close.length ? ` Close: ${close.join(', ')}.` : '') +
        ` Don't invent map names: log the location as a quadrant with a note, and the user places it later in the app.`);
    }
    return hit;
  }

  // When a dream happened. Fresh dreams have a day; old dreams remembered later can have only a month,
  // a year, or a life period (a life event). The span goes in date_from/date_to, and dreamed_on holds its middle,
  // so sorting and time ranges keep working.
  when({ dreamed_on, date_precision = 'day', era } = {}) {
    if (!PRECISIONS.includes(date_precision)) throw new UserError(`date_precision must be one of ${PRECISIONS.join(', ')}.`);
    const out = { date_precision, date_from: null, date_to: null, era_event_id: null };
    const s = String(dreamed_on ?? '').trim();
    if (date_precision === 'day') {
      if (!isDay(s)) throw new UserError('dreamed_on must be a date like 2026-12-01. For an old dream without an exact day, set date_precision to month, year or era.');
      return { ...out, dreamed_on: s };
    }
    if (date_precision === 'month') {
      const m = s.match(/^(\d{4})-(\d{2})/);
      if (!m || +m[2] < 1 || +m[2] > 12) throw new UserError('For date_precision month, give dreamed_on as YYYY-MM.');
      const last = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
      return { ...out, dreamed_on: `${m[1]}-${m[2]}-15`, date_from: `${m[1]}-${m[2]}-01`, date_to: `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}` };
    }
    if (date_precision === 'year') {
      const m = s.match(/^(\d{4})/);
      if (!m) throw new UserError('For date_precision year, give dreamed_on as YYYY.');
      return { ...out, dreamed_on: `${m[1]}-07-01`, date_from: `${m[1]}-01-01`, date_to: `${m[1]}-12-31` };
    }
    // era: a life event stands for the period
    if (era === undefined || era === null || era === '') throw new UserError('For date_precision era, name the life period (era): a life event id or title. list_life_events shows them.');
    const ev = typeof era === 'number' || /^\d+$/.test(String(era))
      ? this.get('SELECT * FROM life_event WHERE id = ?', +era)
      : this.get('SELECT * FROM life_event WHERE lower(title) = lower(?)', String(era).trim());
    if (!ev) {
      const titles = this.all('SELECT title FROM life_event ORDER BY starts_on').map(e => e.title);
      throw new UserError(`No life period '${era}'.` + (titles.length ? ` Known: ${titles.join(', ')}.` : ' Add it first with add_life_event.'));
    }
    const a = Date.parse(ev.starts_on + 'T12:00:00Z'), b = Date.parse((ev.ends_on ?? ev.starts_on) + 'T12:00:00Z');
    return { ...out, dreamed_on: iso((a + b) / 2), date_from: ev.starts_on, date_to: ev.ends_on ?? ev.starts_on, era_event_id: ev.id };
  }

  checkRecurring(v) {
    if (v !== undefined && v !== null && !RECURRING.includes(v)) throw new UserError(`recurring must be one of ${RECURRING.join(', ')}.`);
  }

  // ---- morning check-in: recall over time ----------------------------------------------------

  saveNight(n) {
    if (!isDay(n.morning)) throw new UserError('morning must be a date like 2026-12-01 (the morning you woke up).');
    const int = (v, name, max = 50) => {
      if (v === undefined || v === null || v === '') return null;
      const x = Number(v);
      if (!Number.isInteger(x) || x < 0 || x > max) throw new UserError(`${name} must be a whole number from 0 to ${max}.`);
      return x;
    };
    const fragments = int(n.fragments, 'fragments') ?? 0, recalled = Math.max(int(n.recalled, 'recalled') ?? 0, fragments);
    const quality = int(n.sleep_quality, 'sleep_quality', 5);
    if (quality === 0) throw new UserError('sleep_quality goes from 1 (bad) to 5 (great).');
    const hours = n.hours === undefined || n.hours === null || n.hours === '' ? null : Number(n.hours);
    if (hours !== null && (Number.isNaN(hours) || hours < 0 || hours > 24)) throw new UserError('hours must be between 0 and 24.');
    const bedtime = n.bedtime === undefined ? undefined : clock(n.bedtime, 'bedtime');
    const habits = n.habits === undefined || n.habits === null ? undefined : this.checkHabits(n.habits);
    this.tx(() => {
      this.run(`INSERT INTO night_log(morning, recalled, fragments, sleep_quality, hours, intention, note, morning_done) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
                ON CONFLICT(morning) DO UPDATE SET recalled = excluded.recalled, fragments = excluded.fragments,
                  sleep_quality = excluded.sleep_quality, hours = excluded.hours, intention = excluded.intention,
                  note = excluded.note, morning_done = 1, updated_at = datetime('now')`,
        n.morning, recalled, fragments, quality, hours, bool(n.intention), n.note?.trim() || null);
      const id = this.get('SELECT id FROM night_log WHERE morning = ?', n.morning).id;
      // bedtime and the evening are only touched when given, so a later check-in without them keeps them
      if (bedtime !== undefined) this.run('UPDATE night_log SET bedtime = ? WHERE id = ?', bedtime, id);
      if (habits !== undefined) {
        this.run('DELETE FROM night_habit WHERE night_id = ?', id);
        for (const h of habits) {
          this.run('INSERT INTO night_habit(night_id, habit_term_id, item_term_id, at, minutes, note) VALUES (?, ?, ?, ?, ?, ?)',
            id, h.habit_id, h.item_id, h.at, h.minutes, h.note);
        }
        this.run('UPDATE night_log SET habits_logged = 1 WHERE id = ?', id);
      }
    });
    return this.nights({ from: n.morning, to: n.morning })[0];
  }

  // ---- the evening before a night: bedtime and habits -----------------------------------------
  // The evening on its own, logged that evening or later: { evening: '2026-12-02', bedtime, habits }. It belongs to the
  // night that ends on the next morning. Until the morning check-in comes, that night does not count for recall.
  saveEvening(e) {
    const evening = e.evening ?? (isDay(e.morning) ? iso(Date.parse(e.morning + 'T12:00:00Z') - 86400000) : null);
    if (!isDay(evening)) throw new UserError('evening must be a date like 2026-12-02 (the evening before the night).');
    const morning = iso(Date.parse(evening + 'T12:00:00Z') + 86400000);
    const bedtime = clock(e.bedtime, 'bedtime');
    const habits = this.checkHabits(e.habits ?? []);
    this.tx(() => {
      this.run(`INSERT INTO night_log(morning, recalled, morning_done) VALUES (?, 0, 0) ON CONFLICT(morning) DO NOTHING`, morning);
      const id = this.get('SELECT id FROM night_log WHERE morning = ?', morning).id;
      this.run(`UPDATE night_log SET bedtime = ?, habits_logged = 1, updated_at = datetime('now') WHERE id = ?`, bedtime, id);
      this.run('DELETE FROM night_habit WHERE night_id = ?', id);
      for (const h of habits) {
        this.run('INSERT INTO night_habit(night_id, habit_term_id, item_term_id, at, minutes, note) VALUES (?, ?, ?, ?, ?, ?)',
          id, h.habit_id, h.item_id, h.at, h.minutes, h.note);
      }
    });
    return this.evenings({ from: evening, to: evening })[0];
  }

  // Logged evenings, newest first, each with what came of the night (once the morning is in).
  evenings({ from = null, to = null, limit = 400 } = {}) {
    const shift = (d, days) => (d ? iso(Date.parse(d + 'T12:00:00Z') + days * 86400000) : null);
    const rows = this.all(`SELECT id, morning, bedtime, morning_done FROM night_log
                            WHERE habits_logged = 1 AND morning >= COALESCE(?, morning) AND morning <= COALESCE(?, morning)
                            ORDER BY morning DESC LIMIT ?`, shift(from, 1), shift(to, 1), limit);
    const habits = this.habitsOf(rows.map(r => r.id));
    const nights = new Map(rows.length ? this.nights({ from: rows.at(-1).morning, to: rows[0].morning }).map(n => [n.morning, n]) : []);
    return rows.map(r => {
      const n = nights.get(r.morning);
      return { evening: shift(r.morning, -1), morning: r.morning, bedtime: r.bedtime, habits: habits.get(r.id) ?? [],
               morning_done: !!r.morning_done || !!n?.logged, remembered: n?.remembered ?? null, logged: n?.logged ?? 0 };
    });
  }

  // habits: [{ habit: 'tea', item: 'mugwort', at: '21:30' }, { habit: 'pillow_stone', item: 'amethyst' },
  //          { habit: 'dinner', item: 'light', at: '19:00', note: 'salad and eggs' }, { habit: 'meditation', at: '21:00', minutes: 15 }]
  // An empty list is a real answer: nothing special that evening.
  habitKinds() {
    return this.all(`SELECT id, code, label, attrs FROM vocab_term WHERE list_id = 'habit' AND status = 'active' ORDER BY sort, id`)
      .map(t => ({ ...t, attrs: t.attrs ? JSON.parse(t.attrs) : {} }));
  }

  checkHabits(list) {
    if (!Array.isArray(list)) throw new UserError('habits must be a list.');
    const kinds = this.habitKinds();
    const seen = new Set();
    return list.map((h, i) => {
      const where = `habits[${i}]`;
      if (!h || typeof h !== 'object' || !h.habit) throw new UserError(`${where} needs a habit: ${kinds.map(k => k.code).join(', ')}.`);
      const v = String(h.habit).trim().toLowerCase();
      const kind = kinds.find(k => k.code === v || k.label.toLowerCase() === v);
      if (!kind) throw new UserError(`'${h.habit}' is not an evening habit. Use one of: ${kinds.map(k => k.code).join(', ')}.`);
      const a = kind.attrs;
      let item_id = null;
      if (h.item !== undefined && h.item !== null && h.item !== '') {
        if (!a.items) throw new UserError(`${kind.label} has no kinds to pick from; leave item out.`);
        item_id = this.term(a.items, h.item);
      }
      const key = `${kind.id}:${item_id}`;
      if (!a.many && seen.has(kind.id)) throw new UserError(`${kind.label} can only be listed once per evening.`);
      if (seen.has(key)) throw new UserError(`${kind.label} is listed twice with the same kind.`);
      seen.add(kind.id); seen.add(key);
      let minutes = null;
      if (h.minutes !== undefined && h.minutes !== null && h.minutes !== '') {
        minutes = Number(h.minutes);
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 600) throw new UserError(`${where}: minutes must be a whole number from 0 to 600.`);
      }
      return { habit_id: kind.id, item_id, at: clock(h.at, `${where}.at`), minutes, note: h.note?.toString().trim() || null };
    });
  }

  habitsOf(nightIds) {
    if (!nightIds.length) return new Map();
    const rows = this.all(`SELECT h.night_id, k.code AS habit, k.label AS habit_label, i.code AS item, i.label AS item_label, i.list_id AS item_list,
                                  h.at, h.minutes, h.note
                             FROM night_habit h JOIN vocab_term k ON k.id = h.habit_term_id LEFT JOIN vocab_term i ON i.id = h.item_term_id
                            WHERE h.night_id IN (${nightIds.map(() => '?').join(',')}) ORDER BY k.sort, h.at, h.id`, ...nightIds);
    const out = new Map();
    for (const { night_id, ...r } of rows) { if (!out.has(night_id)) out.set(night_id, []); out.get(night_id).push(r); }
    return out;
  }

  // Nights with the evening filled in, compared: with and without each habit and each kind (mugwort tea, amethyst),
  // by bedtime and by how long before bed dinner was. For each group: dreams per night, share of nights with a dream,
  // share of dreams that were lucid, nightmares, positive and negative dreams, and the most common themes.
  // Small groups are marked: under 10 nights a difference is mostly chance.
  habitStats({ from = null, to = null } = {}) {
    const nights = this.nights({ from, to }).filter(n => n.habits_logged);
    const dreams = this.all(`SELECT d.id, d.dreamed_on, d.lucidity, d.mood,
                                    (SELECT group_concat(t.code) FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                                      WHERE dt.dream_id = d.id AND t.list_id = 'theme') AS themes
                               FROM dream d WHERE d.date_precision = 'day'
                                AND d.dreamed_on >= COALESCE(?, d.dreamed_on) AND d.dreamed_on <= COALESCE(?, d.dreamed_on)`, from, to);
    const byMorning = new Map();
    for (const d of dreams) { if (!byMorning.has(d.dreamed_on)) byMorning.set(d.dreamed_on, []); byMorning.get(d.dreamed_on).push({ ...d, themes: d.themes ? d.themes.split(',') : [] }); }
    const themeLabel = new Map(this.all("SELECT code, label FROM vocab_term WHERE list_id = 'theme'").map(t => [t.code, t.label]));
    const MIN = 10;
    const summarize = list => {
      const n = list.length, ds = list.flatMap(x => byMorning.get(x.morning) ?? []);
      const remembered = list.reduce((a, x) => a + x.remembered, 0);
      const pct = (k, of) => (of ? Math.round(k / of * 100) : null);
      const themes = new Map();
      for (const d of ds) for (const t of d.themes) themes.set(t, (themes.get(t) ?? 0) + 1);
      return {
        nights: n, enough: n >= MIN,
        dreams_per_night: n ? Math.round(remembered / n * 10) / 10 : null,
        nights_with_recall: pct(list.filter(x => x.remembered > 0).length, n),
        logged_dreams: ds.length,
        lucid: pct(ds.filter(d => d.lucidity && d.lucidity !== 'none').length, ds.length),
        nightmares: pct(ds.filter(d => d.themes.includes('nightmare')).length, ds.length),
        positive: pct(ds.filter(d => d.mood === 'positive').length, ds.length),
        negative: pct(ds.filter(d => d.mood === 'negative').length, ds.length),
        top_themes: [...themes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, k]) => ({ theme: themeLabel.get(code) ?? code, dreams: k })),
      };
    };
    const compare = (key, label, has) => {
      const yes = nights.filter(has), no = nights.filter(x => !has(x));
      return yes.length ? { key, label, with: summarize(yes), without: summarize(no) } : null;
    };
    const habits = [], items = [];
    for (const k of this.habitKinds()) {
      const g = compare(k.code, k.label, x => x.habits.some(h => h.habit === k.code));
      if (g) habits.push(g);
      if (k.attrs.items) {
        const seen = new Map();
        for (const x of nights) for (const h of x.habits) if (h.habit === k.code && h.item) seen.set(h.item, h.item_label);
        for (const [code, lab] of seen) {
          const gi = compare(`${k.code}:${code}`, `${k.label}: ${lab}`, x => x.habits.some(h => h.habit === k.code && h.item === code));
          if (gi) items.push(gi);
        }
      }
    }
    const mins = t => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    // the evening runs from 12:00 to the next noon: 00:30 is later than 23:30
    const evening = t => { const v = mins(t); return v === null ? null : v < 12 * 60 ? v + 24 * 60 : v; };
    const bedBuckets = [['before_22', 'In bed before 22:00', 0, 22 * 60], ['22_23', '22:00 to 23:00', 22 * 60, 23 * 60],
      ['23_24', '23:00 to midnight', 23 * 60, 24 * 60], ['after_24', 'After midnight', 24 * 60, 36 * 60]];
    const bedtime = bedBuckets.map(([key, label, a, b]) => {
      const list = nights.filter(x => { const v = evening(x.bedtime); return v !== null && v >= a && v < b; });
      return list.length ? { key, label, ...summarize(list) } : null;
    }).filter(Boolean);
    const gapBuckets = [['under_2h', 'Dinner less than 2 hours before bed', 0, 120], ['2_3h', '2 to 3 hours before bed', 120, 180], ['3h_plus', '3 hours or more', 180, 24 * 60]];
    const dinnerGap = gapBuckets.map(([key, label, a, b]) => {
      const list = nights.filter(x => {
        const d = x.habits.find(h => h.habit === 'dinner'), bed = evening(x.bedtime), at = evening(d?.at);
        return bed !== null && at !== null && bed - at >= a && bed - at < b;
      });
      return list.length ? { key, label, ...summarize(list) } : null;
    }).filter(Boolean);
    return {
      nights: nights.length, all: summarize(nights), habits, items, bedtime, dinner_gap: dinnerGap,
      note: nights.length < MIN
        ? `Only ${nights.length} night${nights.length === 1 ? '' : 's'} with the evening filled in. Differences start to mean something after about ${MIN} nights in each group.`
        : 'Groups under 10 nights are marked as not enough yet. A difference is a hint, not proof: expectation and the intention to remember play a part too.',
    };
  }

  // Every morning with a check-in or a logged dream. "remembered" is the larger of what you said in the check-in
  // and the dreams actually logged for that morning.
  nights({ from = null, to = null } = {}) {
    const rows = this.all(`WITH m AS (
                       SELECT morning FROM night_log WHERE morning_done = 1
                       UNION SELECT dreamed_on FROM dream WHERE date_precision = 'day')
                     SELECT m.morning, n.id AS night_id, n.recalled, n.fragments, n.sleep_quality, n.hours, n.intention, n.note,
                            n.bedtime, COALESCE(n.habits_logged, 0) AS habits_logged,
                            (SELECT COUNT(*) FROM dream d WHERE d.date_precision = 'day' AND d.dreamed_on = m.morning) AS logged,
                            MAX(CASE WHEN n.morning_done = 1 THEN n.recalled ELSE 0 END, (SELECT COUNT(*) FROM dream d WHERE d.date_precision = 'day' AND d.dreamed_on = m.morning)) AS remembered,
                            COALESCE(n.morning_done, 0) = 1 AS checked_in
                       FROM m LEFT JOIN night_log n ON n.morning = m.morning
                      WHERE m.morning >= COALESCE(?, m.morning) AND m.morning <= COALESCE(?, m.morning)
                      ORDER BY m.morning DESC`, from, to);
    const habits = this.habitsOf(rows.map(r => r.night_id).filter(Boolean));
    return rows.map(({ night_id, ...r }) => ({ ...r, intention: !!r.intention, checked_in: !!r.checked_in,
      habits_logged: !!r.habits_logged, habits: night_id ? habits.get(night_id) ?? [] : [] }));
  }

  recallStats(today = new Date().toISOString().slice(0, 10)) {
    const back = d => new Date(Date.parse(today + 'T12:00:00Z') - d * 86400000).toISOString().slice(0, 10);
    const sum = days => {
      const list = this.nights({ from: back(days - 1), to: today });
      const n = list.length, total = list.reduce((a, r) => a + r.remembered, 0);
      return { nights: n, dreams: total, per_night: n ? Math.round(total / n * 10) / 10 : null,
               with_recall: n ? Math.round(list.filter(r => r.remembered > 0).length / n * 100) : null };
    };
    const best = this.get(`SELECT morning, remembered FROM (SELECT m.morning, MAX(CASE WHEN n.morning_done = 1 THEN n.recalled ELSE 0 END,
                             (SELECT COUNT(*) FROM dream d WHERE d.date_precision = 'day' AND d.dreamed_on = m.morning)) AS remembered
                             FROM (SELECT morning FROM night_log WHERE morning_done = 1 UNION SELECT dreamed_on FROM dream WHERE date_precision = 'day') m
                             LEFT JOIN night_log n ON n.morning = m.morning) ORDER BY remembered DESC, morning DESC LIMIT 1`);
    let streak = 0;
    const byDay = new Map(this.nights({ from: back(400), to: today }).map(r => [r.morning, r]));
    for (let i = 0; i < 400 && byDay.has(back(i)); i++) streak++;
    return { last_7: sum(7), last_30: sum(30), best_night: best ?? null, check_in_streak: streak };
  }

  // ---- order of old dreams within their period --------------------------------------------
  // Old dreams that share a span (the same life period, year or month) can be put in order; their dates are then
  // spread evenly across the span in that order, so the lane and the journal show them in sequence.

  periodDreams(key) {
    let from, to;
    if (typeof key === 'object' && key) ({ from, to } = key);
    else if (typeof key === 'number' || /^#?\d+$/.test(String(key))) {
      const d = this.dream(Number(String(key).replace('#', '')));
      if (d.date_precision === 'day') throw new UserError(`#${d.number} has an exact date; only old dreams in a period are put in order.`);
      from = d.date_from; to = d.date_to;
    } else {
      const ev = this.get('SELECT * FROM life_event WHERE lower(title) = lower(?)', String(key).trim());
      if (!ev) throw new UserError(`No life period '${key}'.`);
      from = ev.starts_on; to = ev.ends_on ?? ev.starts_on;
    }
    return this.all(`SELECT number, title, mood, period_seq, dreamed_on, date_precision, substr(raw_text, 1, 120) AS start_of_text
                       FROM dream WHERE date_precision <> 'day' AND date_from = ? AND date_to = ?
                      ORDER BY period_seq IS NULL, period_seq, number`, from, to);
  }

  respread(from, to) {
    const list = this.all(`SELECT id, period_seq FROM dream WHERE date_precision <> 'day' AND date_from = ? AND date_to = ?
                            ORDER BY period_seq IS NULL, period_seq, number`, from, to);
    const a = Date.parse(from + 'T12:00:00Z'), b = Date.parse(to + 'T12:00:00Z');
    const ordered = list.filter(r => r.period_seq !== null);
    ordered.forEach((r, i) => this.run('UPDATE dream SET period_seq = ?, dreamed_on = ? WHERE id = ?',
      i + 1, iso(a + (i + 1) / (ordered.length + 1) * (b - a)), r.id));
    for (const r of list.filter(r => r.period_seq === null)) this.run('UPDATE dream SET dreamed_on = ? WHERE id = ?', iso((a + b) / 2), r.id);
  }

  // Put a dream before or after another one in the same period, or first or last.
  orderDream(number, { after, before, position } = {}) {
    const d = this.dream(number);
    if (d.date_precision === 'day') throw new UserError(`#${d.number} has an exact date; ordering is for old dreams in a period.`);
    const span = { from: d.date_from, to: d.date_to };
    const ids = this.periodDreams(span).filter(r => r.period_seq !== null && r.number !== d.number).map(r => r.number);
    const refNo = after ?? before;
    if (refNo !== undefined && refNo !== null) {
      const ref = this.dream(Number(refNo));
      if (ref.number === d.number) throw new UserError('A dream cannot be before or after itself.');
      if (ref.date_precision === 'day' || ref.date_from !== d.date_from || ref.date_to !== d.date_to) {
        throw new UserError(`#${ref.number} is not in the same period as #${d.number}, so they can't be ordered against each other.`);
      }
      if (!ids.includes(ref.number)) ids.push(ref.number); // the reference had no place yet: it goes at the end
      const at = ids.indexOf(ref.number) + (after !== undefined && after !== null ? 1 : 0);
      ids.splice(at, 0, d.number);
    } else if (position === 'first') ids.unshift(d.number);
    else ids.push(d.number);
    ids.forEach((n, i) => this.run('UPDATE dream SET period_seq = ? WHERE number = ?', i + 1, n));
    this.respread(span.from, span.to);
    return this.periodOrder(this.dream(number));
  }

  periodOrder(d) {
    if (!d || d.date_precision === 'day') return null;
    const list = this.periodDreams({ from: d.date_from, to: d.date_to });
    const known = list.filter(r => r.period_seq !== null);
    const i = known.findIndex(r => r.number === d.number);
    return {
      in_period: list.length, ordered: known.length, position: i >= 0 ? i + 1 : null,
      before_it: i > 0 ? known[i - 1].title : null, after_it: i >= 0 && i < known.length - 1 ? known[i + 1].title : null,
    };
  }

  peopleList() {
    return this.all(`SELECT p.id, p.name, p.relation, i.label AS identity, p.note, p.interpretation,
                            COUNT(DISTINCT c.dream_id) AS dreams, MAX(d.dreamed_on) AS last_dream
                       FROM person p LEFT JOIN vocab_term i ON i.id = p.identity_term_id
                       LEFT JOIN dream_character c ON c.person_id = p.id LEFT JOIN dream d ON d.id = c.dream_id
                      GROUP BY p.id ORDER BY dreams DESC, p.name`);
  }

  lifeEventsList() {
    return this.all(`SELECT id, title, kind, starts_on, ends_on, note,
                            (SELECT COUNT(*) FROM v_dream_life_event v WHERE v.life_event_id = le.id) AS dreams
                       FROM life_event le ORDER BY starts_on`);
  }

  dream(number) {
    const d = this.get('SELECT * FROM dream WHERE number = ?', number);
    if (!d) throw new UserError(`No dream #${number}.`);
    return d;
  }

  // ---- writers for the parts of a dream -----------------------------------

  addLocation(dreamId, l) {
    const depth = l.depth ?? 'surface';
    const region = l.region ? this.byName('region', l.region, depth) : null;
    const place = l.place ? this.byName('place', l.place, depth) : null;
    if (!l.quadrant && !region && !place && !l.cell) {
      throw new UserError('A location needs at least a quadrant (NW, NE, SE, SW or C), a region, a place or a cell.');
    }
    if ((l.floor !== undefined && l.floor !== null) || l.floor_name) {
      if (!place) throw new UserError('A floor needs a place: give the place (building) the floor is in.');
    }
    const floor = place ? this.resolveFloor(place.id, l.floor, l.floor_name) : null;
    const r = this.run(`INSERT INTO dream_location(dream_id, depth, quadrant, region_id, place_id, cell_x, cell_y,
                          placed_at, is_primary, assigned_by, note, floor)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      dreamId, depth, l.quadrant ?? null, region?.id ?? null, place?.id ?? null, l.cell?.x ?? null, l.cell?.y ?? null,
      region || place || l.cell ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null,
      bool(l.primary), l.by ?? 'claude', l.note ?? null, floor);
    return Number(r.lastInsertRowid);
  }

  addTag(dreamId, t) {
    if (!TAG_LISTS.includes(t.list)) throw new UserError(`'${t.list}' can't be used as a tag. Tag lists: ${TAG_LISTS.join(', ')}.`);
    const id = this.term(t.list, t.value);
    this.run(`INSERT INTO dream_tag(dream_id, term_id, assigned_by, note) VALUES (?, ?, ?, ?)
              ON CONFLICT(dream_id, term_id) DO UPDATE SET assigned_by = excluded.assigned_by`,
      dreamId, id, t.by ?? 'claude', t.note ?? null);
  }

  addTriplet(owner, t) {
    const r = this.run(`INSERT INTO triplet(dream_id, life_event_id, area_term_id, quality_term_id, feeling_term_id, assigned_by)
                        VALUES (?, ?, ?, ?, ?, ?)`,
      owner.dreamId ?? null, owner.lifeEventId ?? null,
      this.term('life_area', t.area), this.term('quality', t.quality), this.term('feeling', t.feeling), t.by ?? 'claude');
    return Number(r.lastInsertRowid);
  }

  addCharacter(dreamId, c) {
    let personId = null;
    if (c.person) {
      const p = this.get('SELECT id FROM person WHERE lower(name) = lower(?)', c.person);
      personId = p ? p.id : Number(this.run('INSERT INTO person(name, relation, identity_term_id) VALUES (?, ?, ?)',
        c.person, c.label && c.label.trim().toLowerCase() !== c.person.trim().toLowerCase() ? c.label : null,
        this.term('hvdc_character_identity', c.identity)).lastInsertRowid);
    }
    const r = this.run(`INSERT INTO dream_character(dream_id, label, person_id, identity_term_id, gender, age,
                          is_group, is_dead, is_imaginary, metamorphosis, assigned_by)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      dreamId, c.label ?? null, personId, this.term('hvdc_character_identity', c.identity), c.gender ?? null,
      c.age ?? 'A', bool(c.group), bool(c.dead), bool(c.imaginary), c.metamorphosis ?? null, c.by ?? 'claude');
    return Number(r.lastInsertRowid);
  }

  addInteraction(dreamId, i, characterIds) {
    const charId = i.with ? characterIds[i.with.toLowerCase()] ??
      this.get('SELECT id FROM dream_character WHERE dream_id = ? AND lower(label) = lower(?)', dreamId, i.with)?.id : null;
    if (i.with && !charId) throw new UserError(`Interaction refers to character '${i.with}', which isn't in this dream's characters.`);
    this.run(`INSERT INTO dream_interaction(dream_id, type_term_id, dreamer_role, character_id, note, assigned_by)
              VALUES (?, ?, ?, ?, ?, ?)`,
      dreamId, this.term('hvdc_interaction', i.type), i.role, charId ?? null, i.note ?? null, i.by ?? 'claude');
  }

  addPlaceChange(dreamId, pc) {
    const place = this.byName('place', pc.place, pc.depth);
    this.run(`INSERT INTO place_version(place_id, dream_id, description, is_change) VALUES (?, ?, ?, ?)
              ON CONFLICT(place_id, dream_id) DO UPDATE SET description = excluded.description, is_change = excluded.is_change`,
      place.id, dreamId, pc.description, bool(pc.is_change ?? true));
  }

  // ---- tools ----------------------------------------------------------------

  status() {
    const c = sql => this.get(sql).n;
    const warnings = [];
    if (/onedrive|dropbox|google drive|icloud/i.test(this.dbPath)) {
      warnings.push('The database is inside a synced folder. Move it to a local folder; sync tools can corrupt a database that is being written.');
    }
    return {
      database: this.dbPath,
      driver: this.driver,
      created_now: this.created,
      vocabulary_terms_added_on_start: this.vocabAdded,
      dreams: c('SELECT COUNT(*) n FROM dream'),
      last_dream: this.get('SELECT number, dreamed_on, title FROM dream ORDER BY number DESC LIMIT 1') ?? null,
      waiting_to_place: c('SELECT COUNT(*) n FROM v_to_place'),
      life_events: c('SELECT COUNT(*) n FROM life_event'),
      regions: c('SELECT COUNT(*) n FROM region'),
      places: c('SELECT COUNT(*) n FROM place'),
      proposed_terms: c("SELECT COUNT(*) n FROM vocab_term WHERE status = 'proposed'"),
      origin: this.get('SELECT ox AS x, oy AS y FROM v_origin'),
      warnings,
    };
  }

  listVocabulary({ list, include_proposed }) {
    if (!list) {
      return this.all(`SELECT l.id AS list, l.name, l.description, l.allow_user_terms AS open, l.source,
                              COUNT(t.id) AS terms
                         FROM vocab_list l LEFT JOIN vocab_term t ON t.list_id = l.id AND t.status = 'active'
                        GROUP BY l.id ORDER BY l.id`);
    }
    const rows = this.all(`SELECT t.code, t.label, p.code AS parent, t.description, t.status
                             FROM vocab_term t LEFT JOIN vocab_term p ON p.id = t.parent_id
                            WHERE t.list_id = ? AND (t.status = 'active' OR (? AND t.status = 'proposed'))
                            ORDER BY t.sort, t.id`, list, include_proposed ? 1 : 0);
    if (!rows.length) throw new UserError(`Unknown or empty list '${list}'.`);
    return rows.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && !(v === 'active'))));
  }

  findPlaces({ query, depth }) {
    const q = `%${query ?? ''}%`;
    const places = this.all(`SELECT p.name, p.depth, k.label AS kind, round(p.x, 1) AS x, round(p.y, 1) AS y,
                                    CASE WHEN abs(p.x - o.ox) <= 2 AND abs(p.y - o.oy) <= 2 THEN 'C'
                                         WHEN p.y < o.oy AND p.x < o.ox THEN 'NW' WHEN p.y < o.oy THEN 'NE'
                                         WHEN p.x < o.ox THEN 'SW' ELSE 'SE' END AS quadrant,
                                    (SELECT group_concat(to_depth) FROM place_door WHERE place_id = p.id) AS doors_to,
                                    (SELECT group_concat(CASE WHEN (CASE WHEN l.a_place_id = p.id THEN l.a_floor ELSE l.b_floor END) IS NOT NULL
                                                              THEN 'from floor ' || (CASE WHEN l.a_place_id = p.id THEN l.a_floor ELSE l.b_floor END) || ': ' ELSE '' END
                                                         || CASE l.kind WHEN 'tunnel' THEN 'tunnel to ' ELSE 'same place as ' END || o2.name
                                                         || CASE WHEN (CASE WHEN l.a_place_id = p.id THEN l.b_floor ELSE l.a_floor END) IS NOT NULL
                                                              THEN ' floor ' || (CASE WHEN l.a_place_id = p.id THEN l.b_floor ELSE l.a_floor END) ELSE '' END
                                                         || ' (' || o2.depth || ')', '; ')
                                       FROM place_link l JOIN place o2 ON o2.id = CASE WHEN l.a_place_id = p.id THEN l.b_place_id ELSE l.a_place_id END
                                      WHERE l.a_place_id = p.id OR l.b_place_id = p.id) AS linked
                                    , p.id
                               FROM place p JOIN vocab_term k ON k.id = p.kind_term_id CROSS JOIN v_origin o
                              WHERE (? IS NULL OR p.depth = ?) ORDER BY p.name`, depth ?? null, depth ?? null);
    const dir = new Map(this.placeDirectory().map(p => [p.id, p]));
    const needle = (query ?? '').trim().toLowerCase();
    const placesOut = places
      .map(({ id, name, ...p }) => {
        const d = dir.get(id);
        const floors = d.floors.length ? d.floors.map(f => `${f.level > 0 ? '+' : ''}${f.level}${f.name ? ' ' + f.name : ''}`).join(', ') : undefined;
        return { name: d.display_name, ...(d.display_name !== name ? { stored_name: name } : {}), region: d.regions.map(r => r.name).join(', ') || null, ...p, ...(floors ? { floors } : {}) };
      })
      .filter(p => !needle || p.name.toLowerCase().includes(needle) || (p.stored_name ?? '').toLowerCase().includes(needle) || (p.region ?? '').toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name));
    const regions = this.all(`SELECT r.name, r.depth, r.description, COUNT(rc.x) AS cells
                                FROM region r LEFT JOIN region_cell rc ON rc.region_id = r.id
                               WHERE r.name LIKE ? AND (? IS NULL OR r.depth = ?) GROUP BY r.id ORDER BY r.name`,
      q, depth ?? null, depth ?? null);
    return { regions, places: placesOut };
  }

  logDream(input) {
    const w = this.when(input);
    this.checkRecurring(input.recurring);
    input = { ...input, dreamed_on: w.dreamed_on };
    return this.tx(() => {
      const dup = this.get('SELECT number FROM dream WHERE dreamed_on = ? AND lower(title) = lower(?)', input.dreamed_on, input.title);
      if (dup && !input.allow_duplicate) {
        throw new UserError(`Dream #${dup.number} on ${input.dreamed_on} already has this title. Use update_dream, or set allow_duplicate if it really is a second dream.`);
      }
      // Numbers are never reused after the app deletes a dream (the app keeps a copy of deleted dreams in the audit log).
      const nextNumber = this.get(`SELECT MAX(COALESCE((SELECT MAX(number) FROM dream), 0),
                                          COALESCE((SELECT MAX(json_extract(details, '$.number')) FROM audit_log WHERE table_name = 'dream_text'), 0)) + 1 AS n`).n;
      const r = this.run(`INSERT INTO dream(number, date_precision, date_from, date_to, era_event_id, date_note, recurring, logged_later,
                            dreamed_on, woke_at, title, raw_text, summary, dream_type, lucidity, mood,
                            vividness, recall, last_of_night, associations, created_by, updated_by)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'claude', 'claude')`,
        nextNumber, w.date_precision, w.date_from, w.date_to, w.era_event_id, input.date_note ?? null, input.recurring ?? null,
        bool(input.logged_later ?? w.date_precision !== 'day'),
        input.dreamed_on, input.woke_at ?? null, input.title, input.raw_text, input.summary ?? null,
        input.dream_type ?? null, input.lucidity ?? 'none', input.mood ?? null, input.vividness ?? null,
        input.recall ?? null, bool(input.last_of_night), input.associations ?? null);
      const id = Number(r.lastInsertRowid);
      for (const l of input.locations ?? []) this.addLocation(id, l);
      for (const t of input.tags ?? []) this.addTag(id, t);
      for (const t of input.triplets ?? []) this.addTriplet({ dreamId: id }, t);
      const charIds = {};
      for (const c of input.characters ?? []) {
        const cid = this.addCharacter(id, c);
        if (c.label) charIds[c.label.toLowerCase()] = cid;
      }
      for (const i of input.interactions ?? []) this.addInteraction(id, i, charIds);
      for (const pc of input.place_changes ?? []) this.addPlaceChange(id, pc);
      const number = this.get('SELECT number FROM dream WHERE id = ?', id).number;
      if (input.after || input.before || input.position) this.orderDream(number, input);
      return { logged: `#${String(number).padStart(3, '0')}`, ...this.getDream(number) };
    });
  }

  getDream(number) {
    const d = this.dream(number);
    const locations = this.all(`SELECT dl.id AS location_id, dl.depth, dl.quadrant AS said_quadrant, lq.placed_quadrant,
                                       r.name AS region, p.name AS place, dl.floor, pf.name AS floor_name, dl.cell_x, dl.cell_y, dl.note, dl.assigned_by,
                                       (dl.region_id IS NULL AND dl.place_id IS NULL AND dl.cell_x IS NULL) AS waiting_to_place
                                  FROM dream_location dl
                                  LEFT JOIN region r ON r.id = dl.region_id
                                  LEFT JOIN place p ON p.id = dl.place_id
                                  LEFT JOIN place_floor pf ON pf.place_id = dl.place_id AND pf.level = dl.floor
                                  LEFT JOIN v_location_quadrant lq ON lq.location_id = dl.id
                                 WHERE dl.dream_id = ?`, d.id)
      .map(l => ({ ...l, floor: l.floor ?? undefined, floor_name: l.floor_name ?? undefined, floor_label: l.floor === null ? undefined : this.floorLabel(l.floor, l.floor_name) }));
    const tags = this.all(`SELECT t.list_id AS list, t.label, t.code, dt.assigned_by AS by
                             FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                            WHERE dt.dream_id = ? ORDER BY t.list_id, t.sort`, d.id);
    const triplets = this.all('SELECT id, triplet, assigned_by AS by FROM v_triplet WHERE dream_id = ?', d.id);
    const characters = this.all(`SELECT c.label, i.label AS identity, c.gender, c.age, c.is_group, c.is_dead, c.is_imaginary,
                                        pe.name AS person, c.metamorphosis, c.assigned_by AS by
                                   FROM dream_character c JOIN vocab_term i ON i.id = c.identity_term_id
                                   LEFT JOIN person pe ON pe.id = c.person_id WHERE c.dream_id = ?`, d.id);
    const interactions = this.all(`SELECT t.label AS type, x.dreamer_role, c.label AS with_character, x.note
                                     FROM dream_interaction x JOIN vocab_term t ON t.id = x.type_term_id
                                     LEFT JOIN dream_character c ON c.id = x.character_id WHERE x.dream_id = ?`, d.id);
    const place_changes = this.all(`SELECT p.name AS place, pv.description, pv.is_change
                                      FROM place_version pv JOIN place p ON p.id = pv.place_id WHERE pv.dream_id = ?`, d.id);
    const life_events = this.all(`SELECT le.title, le.starts_on, le.ends_on FROM v_dream_life_event v
                                    JOIN life_event le ON le.id = v.life_event_id WHERE v.dream_id = ?`, d.id);
    const { id, created_at, updated_at, ...dream } = d;
    return { dream, period_order: this.periodOrder(d), locations, tags, triplets, characters, interactions, place_changes, life_events };
  }

  updateDream(input) {
    return this.tx(() => {
      const d = this.dream(input.number);
      const set = input.set ?? {};
      this.checkRecurring(set.recurring);
      const keys = Object.keys(set).filter(k => DREAM_FIELDS.includes(k));
      if (keys.length) {
        this.run(`UPDATE dream SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_by = 'claude' WHERE id = ?`,
          ...keys.map(k => (k === 'last_of_night' || k === 'logged_later' ? bool(set[k]) : set[k])), d.id);
      }
      if (WHEN_FIELDS.some(k => k in set)) {
        const era = 'era' in set ? set.era : d.era_event_id;
        const prec = set.date_precision ?? d.date_precision;
        const w = this.when({ dreamed_on: set.dreamed_on ?? (prec === 'day' ? d.dreamed_on : d.date_from ?? d.dreamed_on), date_precision: prec, era });
        const moved = w.date_from !== d.date_from || w.date_to !== d.date_to;
        this.run(`UPDATE dream SET dreamed_on = ?, date_precision = ?, date_from = ?, date_to = ?, era_event_id = ?,
                    period_seq = CASE WHEN ? THEN NULL ELSE period_seq END, updated_by = 'claude' WHERE id = ?`,
          w.dreamed_on, w.date_precision, w.date_from, w.date_to, w.era_event_id, moved ? 1 : 0, d.id);
        if (moved && d.date_from) this.respread(d.date_from, d.date_to); // close the gap it left
      }
      if (set.after || set.before || set.position) this.orderDream(d.number, set);
      for (const t of input.remove_tags ?? []) {
        this.run('DELETE FROM dream_tag WHERE dream_id = ? AND term_id = ?', d.id, this.term(t.list, t.value));
      }
      for (const t of input.add_tags ?? []) this.addTag(d.id, t);
      for (const t of input.mark_mine ?? []) {
        this.run("UPDATE dream_tag SET assigned_by = 'me' WHERE dream_id = ? AND term_id = ?", d.id, this.term(t.list, t.value));
      }
      for (const tid of input.remove_triplet_ids ?? []) {
        this.run('DELETE FROM triplet WHERE id = ? AND dream_id = ?', tid, d.id);
      }
      for (const t of input.add_triplets ?? []) this.addTriplet({ dreamId: d.id }, t);
      for (const l of input.add_locations ?? []) this.addLocation(d.id, l);
      const charIds = {};
      for (const c of input.add_characters ?? []) {
        const cid = this.addCharacter(d.id, c);
        if (c.label) charIds[c.label.toLowerCase()] = cid;
      }
      for (const i of input.add_interactions ?? []) this.addInteraction(d.id, i, charIds);
      for (const pc of input.add_place_changes ?? []) this.addPlaceChange(d.id, pc);
      return { updated: `#${String(d.number).padStart(3, '0')}`, ...this.getDream(d.number) };
    });
  }

  placeLocation(input) {
    return this.tx(() => {
      const loc = this.get('SELECT * FROM dream_location WHERE id = ?', input.location_id);
      if (!loc) throw new UserError(`No location ${input.location_id}. Call list_to_place to see the ids.`);
      const depth = input.depth ?? loc.depth;
      const region = input.region ? this.byName('region', input.region, depth) : null;
      const place = input.place ? this.byName('place', input.place, depth) : null;
      if (!region && !place && !input.cell) throw new UserError('Give a region, a place or a cell to place this location.');
      const placeId = place?.id ?? loc.place_id;
      if ((input.floor !== undefined || input.floor_name) && !placeId) throw new UserError('A floor needs a place: give the place (building) the floor is in.');
      const floor = placeId && (input.floor !== undefined || input.floor_name) ? this.resolveFloor(placeId, input.floor, input.floor_name) : place ? null : loc.floor;
      this.run(`UPDATE dream_location SET depth = ?, region_id = ?, place_id = ?, cell_x = ?, cell_y = ?, floor = ? WHERE id = ?`,
        depth, region?.id ?? loc.region_id, placeId, input.cell?.x ?? loc.cell_x, input.cell?.y ?? loc.cell_y, floor, loc.id);
      const q = this.get('SELECT said_quadrant, placed_quadrant FROM v_location_quadrant WHERE location_id = ?', loc.id);
      const dream = this.get('SELECT number FROM dream WHERE id = ?', loc.dream_id).number;
      return {
        placed: `dream #${dream}, location ${loc.id}`,
        ...q,
        note: q.said_quadrant && q.placed_quadrant && q.said_quadrant !== q.placed_quadrant
          ? `In the morning you said ${q.said_quadrant}, but this is ${q.placed_quadrant}. Worth a second look.` : undefined,
        still_waiting: this.get('SELECT COUNT(*) n FROM v_to_place').n,
      };
    });
  }

  listToPlace() {
    return this.all('SELECT location_id, number, dreamed_on, title, depth, quadrant, note FROM v_to_place');
  }

  recentDreams({ limit, from, to }) {
    return this.all(`SELECT d.number, d.dreamed_on, d.date_precision, d.date_from, d.date_to, d.recurring, d.title, d.mood, d.dream_type, d.lucidity,
                            (SELECT group_concat(t.label, ', ') FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                              WHERE dt.dream_id = d.id AND t.list_id = 'theme') AS themes,
                            (SELECT group_concat(COALESCE(r.name, p.name, dl.quadrant, dl.cell_x || ',' || dl.cell_y), '; ')
                               FROM dream_location dl LEFT JOIN region r ON r.id = dl.region_id
                               LEFT JOIN place p ON p.id = dl.place_id WHERE dl.dream_id = d.id) AS where_
                       FROM dream d
                      WHERE (? IS NULL OR d.dreamed_on >= ?) AND (? IS NULL OR d.dreamed_on <= ?)
                      ORDER BY d.dreamed_on DESC, d.number DESC LIMIT ?`,
      from ?? null, from ?? null, to ?? null, to ?? null, limit ?? 10)
      .map(({ where_, ...r }) => ({ ...r, where: where_ }));
  }

  addLifeEvent(input) {
    return this.tx(() => {
      const r = this.run(`INSERT INTO life_event(kind, starts_on, ends_on, title, note, created_by)
                          VALUES (?, ?, ?, ?, ?, 'claude')`,
        input.kind ?? 'period', input.starts_on, input.ends_on ?? null, input.title, input.note ?? null);
      const id = Number(r.lastInsertRowid);
      for (const t of input.triplets ?? []) this.addTriplet({ lifeEventId: id }, t);
      return {
        life_event: id,
        triplets: this.all('SELECT triplet FROM v_triplet WHERE life_event_id = ?', id).map(t => t.triplet),
        dreams_in_range: this.all(`SELECT d.number, d.title FROM v_dream_life_event v JOIN dream d ON d.id = v.dream_id
                                    WHERE v.life_event_id = ?`, id),
      };
    });
  }

  // Edit a life event: its title, kind, dates and note, and add or take off triplets. The event itself is never deleted.
  updateLifeEvent(input) {
    return this.tx(() => {
      const key = input.event;
      const ev = typeof key === 'number' || /^\d+$/.test(String(key))
        ? this.get('SELECT * FROM life_event WHERE id = ?', +key)
        : this.get('SELECT * FROM life_event WHERE lower(title) = lower(?)', String(key).trim());
      if (!ev) throw new UserError(`No life event '${key}'. list_life_events shows them.`);
      const set = { ...ev, ...(input.set ?? {}) };
      if (set.ends_on && set.ends_on < set.starts_on) throw new UserError('The end date has to be on or after the start date.');
      this.run(`UPDATE life_event SET kind = ?, starts_on = ?, ends_on = ?, title = ?, note = ? WHERE id = ?`,
        set.kind, set.starts_on, set.ends_on ?? null, set.title, set.note ?? null, ev.id);
      const removed = [];
      for (const t of input.remove_triplets ?? []) {
        const want = [t.area, t.quality, t.feeling].map(x => String(x).toLowerCase());
        const row = this.all('SELECT id, area, quality, feeling, triplet FROM v_triplet WHERE life_event_id = ?', ev.id)
          .find(r => [r.area, r.quality, r.feeling].map(x => String(x).toLowerCase()).join('|') === want.join('|')
            || r.triplet.toLowerCase() === want.join(' - '));
        if (!row) throw new UserError(`'${t.area} - ${t.quality} - ${t.feeling}' is not on ${ev.title}.`);
        this.run('DELETE FROM triplet WHERE id = ?', row.id);
        removed.push(row.triplet);
      }
      for (const t of input.add_triplets ?? []) this.addTriplet({ lifeEventId: ev.id }, t);
      const now = this.get('SELECT * FROM life_event WHERE id = ?', ev.id);
      return {
        life_event: ev.id, title: now.title, starts_on: now.starts_on, ends_on: now.ends_on,
        removed_triplets: removed,
        triplets: this.all('SELECT triplet FROM v_triplet WHERE life_event_id = ?', ev.id).map(t => t.triplet),
      };
    });
  }

  proposeTerm({ list, label, code, parent, description }) {
    const l = this.get('SELECT allow_user_terms FROM vocab_list WHERE id = ?', list);
    if (!l) throw new UserError(`Unknown list '${list}'.`);
    if (!l.allow_user_terms) throw new UserError(`The ${list} list comes from research and is closed. Use the nearest existing term.`);
    const c = code ? slug(code) : slug(label);
    const exists = this.get('SELECT label, status FROM vocab_term WHERE list_id = ? AND (code = ? OR lower(label) = lower(?))', list, c, label);
    if (exists) throw new UserError(`'${exists.label}' already exists in ${list} (${exists.status}).`);
    const parentId = parent ? this.get('SELECT id FROM vocab_term WHERE list_id = ? AND (code = ? OR lower(label) = lower(?))', list, parent, parent)?.id : null;
    if (parent && !parentId) throw new UserError(`Parent '${parent}' not found in ${list}.`);
    this.run(`INSERT INTO vocab_term(list_id, code, label, parent_id, description, status, origin)
              VALUES (?, ?, ?, ?, ?, 'proposed', 'claude')`, list, c, label, parentId ?? null, description ?? null);
    return { proposed: `${label} (${list}/${c})`, next: 'Ask the user to approve it; after approve_term it can be used.' };
  }

  approveTerm({ list, value }) {
    const v = String(value).toLowerCase();
    const t = this.get(`SELECT id, label, status FROM vocab_term WHERE list_id = ? AND (lower(code) = ? OR lower(label) = ?)`, list, v, v);
    if (!t) throw new UserError(`No term '${value}' in ${list}.`);
    if (t.status === 'active') return { approved: t.label, note: 'Already active.' };
    this.run("UPDATE vocab_term SET status = 'active', origin = CASE origin WHEN 'claude' THEN 'claude' ELSE 'me' END WHERE id = ?", t.id);
    return { approved: `${t.label} (${list})` };
  }

  mapSummary({ region, depth }) {
    if (region) {
      const r = this.byName('region', region, depth);
      const summary = this.get('SELECT * FROM v_region_summary WHERE region_id = ?', r.id);
      const themes = this.all(`SELECT t.label, COUNT(*) n FROM dream_location dl
                                 JOIN dream_tag dt ON dt.dream_id = dl.dream_id
                                 JOIN vocab_term t ON t.id = dt.term_id AND t.list_id = 'theme'
                                WHERE dl.region_id = ? GROUP BY t.id ORDER BY n DESC LIMIT 8`, r.id);
      const feelings = this.all(`SELECT COALESCE(p.label, t.label) AS core_feeling, COUNT(*) n FROM dream_location dl
                                   JOIN dream_tag dt ON dt.dream_id = dl.dream_id
                                   JOIN vocab_term t ON t.id = dt.term_id AND t.list_id = 'feeling'
                                   LEFT JOIN vocab_term p ON p.id = t.parent_id
                                  WHERE dl.region_id = ? GROUP BY 1 ORDER BY n DESC`, r.id);
      const interpretation = this.get('SELECT interpretation FROM region WHERE id = ?', r.id).interpretation;
      return { ...summary, themes, feelings, interpretation };
    }
    return { quadrants: this.all('SELECT * FROM v_quadrant_summary WHERE (? IS NULL OR depth = ?) ORDER BY depth, quadrant', depth ?? null, depth ?? null) };
  }
}
