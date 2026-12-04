// Journal, morning capture and life events for the desktop app, on top of the map store.
// Same rules as the Claude extension: vocabulary terms only, raw text kept as written, and every tag, triplet and
// location remembers who assigned it. Whatever you add or change in the app becomes yours ('me'); things Claude
// assigned that you leave alone stay marked as Claude's.
import { readFileSync, mkdirSync, copyFileSync, existsSync, unlinkSync, readdirSync } from 'node:fs';
import { join, dirname, extname, basename } from 'node:path';
import { MapStore } from './mapstore.js';
import { UserError } from '../core/store.js';

const check = (cond, msg) => { if (!cond) throw new UserError(msg); };
const DEPTHS = ['surface', 'high', 'underground'];
const QUADRANTS = ['NW', 'NE', 'SE', 'SW', 'C'];
const EDIT_TAG_LISTS = ['theme', 'motif', 'feeling'];
const MOODS = ['positive', 'neutral', 'negative'];
const TYPES = ['loop', 'chat', 'vivid', 'transparent'];
const LUCIDITY = ['none', 'flicker', 'sustained', 'control'];
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const blank = v => v === undefined || v === null || String(v).trim() === '';
const nz = v => (blank(v) ? null : String(v).trim());
const pad = n => `#${String(n).padStart(3, '0')}`;

// A time window keeps a dream only if it surely happened inside it: old dreams remembered with only a month,
// a year or a life period count when their whole span fits, so they never show up as recent.
const RANGE = `COALESCE(d.date_from, d.dreamed_on) >= COALESCE(?, COALESCE(d.date_from, d.dreamed_on))
           AND COALESCE(d.date_to, d.dreamed_on) <= COALESCE(?, date('now', 'localtime', '+1 day'))`;

export class AtlasStore extends MapStore {
  // ---- undo and redo for map edits ------------------------------------------------------------
  //
  // Before an edit, the rows it can touch are copied; undo puts those rows back exactly (same ids), and
  // the state it replaced becomes the redo step. Dreams are never removed by an undo: rows that belong to
  // dreams (their locations, place versions) are only ever updated or put back, never deleted.

  undoScopes(method, args, result) {
    const placeScopes = id => [
      { table: 'place', key: ['id'], where: 'id = ?', params: [id] },
      { table: 'place_door', key: ['place_id', 'to_depth'], where: 'place_id = ? OR to_place_id = ?', params: [id, id] },
      { table: 'place_link', key: ['id'], where: 'a_place_id = ? OR b_place_id = ?', params: [id, id] },
      { table: 'map_object', key: ['id'], where: 'place_id = ?', params: [id] },
      { table: 'dream_location', key: ['id'], where: 'place_id = ?', params: [id], keepRows: true },
      { table: 'place_version', key: ['id'], where: 'place_id = ?', params: [id], keepRows: true },
      { table: 'place_floor', key: ['id'], where: 'place_id = ?', params: [id] },
      { table: 'meta', key: ['key'], where: "key IN ('origin_x', 'origin_y')", params: [] },
    ];
    const regionScopes = (id, depth) => [
      { table: 'region', key: ['id'], where: 'id = ?', params: [id] },
      { table: 'region_cell', key: ['region_id', 'x', 'y'], where: 'region_id IN (SELECT id FROM region WHERE depth = ?)', params: [depth] },
      { table: 'place', key: ['id'], where: 'depth = ?', params: [depth], updateOnly: true },
      { table: 'dream_location', key: ['id'], where: 'region_id = ?', params: [id], keepRows: true },
    ];
    const regionDepth = id => this.get('SELECT depth FROM region WHERE id = ?', id)?.depth;
    switch (method) {
      case 'createPlace': return placeScopes(result);
      case 'updatePlace': case 'setDoors': case 'deletePlace': return placeScopes(args[0]);
      case 'createRegion': return regionScopes(result, args[0].depth);
      case 'paintCells': {
        // a brush stroke only touches this region's cells under the brush, and the markers standing on them:
        // keep just those (not every cell and marker of the layer, which made each step hundreds of KB)
        const [id, cells] = args, depth = regionDepth(id);
        const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
        const box = xs.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, -1, 0, -1];
        return [
          { table: 'region', key: ['id'], where: 'id = ?', params: [id] },
          { table: 'region_cell', key: ['region_id', 'x', 'y'], where: 'region_id = ? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?', params: [id, ...box] },
          { table: 'place', key: ['id'], where: 'depth = ? AND x >= ? AND x < ? AND y >= ? AND y < ?', params: [depth, box[0], box[1] + 1, box[2], box[3] + 1], updateOnly: true },
        ];
      }
      case 'updateRegion': case 'deleteRegion': return regionScopes(args[0], regionDepth(args[0]));
      case 'moveRegion': { // the region, plus the shapes and ground it may carry along
        const depth = regionDepth(args[0]);
        return [...regionScopes(args[0], depth),
          { table: 'map_object', key: ['id'], where: 'depth = ?', params: [depth], updateOnly: true },
          { table: 'terrain_cell', key: ['depth', 'x', 'y'], where: 'depth = ?', params: [depth] }];
      }
      case 'createObject': return [{ table: 'map_object', key: ['id'], where: 'id = ?', params: [result] }];
      case 'updateObject': case 'deleteObject': return [{ table: 'map_object', key: ['id'], where: 'id = ?', params: [args[0]] }];
      case 'linkPlaces': return [
        { table: 'place_floor', key: ['id'], where: 'place_id IN (?, ?)', params: [args[0].a, args[0].b] },
        { table: 'place_link', key: ['id'], where: 'a_place_id = ? AND b_place_id = ?', params: [Math.min(args[0].a, args[0].b), Math.max(args[0].a, args[0].b)] }];
      case 'saveFloors': return placeScopes(args[0]);
      case 'bulkMove': case 'bulkDelete': {
        const sel = args[0], ids = a => (a?.length ? a : [-1]), q = a => ids(a).map(() => '?').join(',');
        const depth = this.get(`SELECT depth FROM place WHERE id IN (${q(sel.places)}) UNION SELECT depth FROM map_object WHERE id IN (${q(sel.objects)})
                                UNION SELECT depth FROM region WHERE id IN (${q(sel.regions)}) LIMIT 1`, ...ids(sel.places), ...ids(sel.objects), ...ids(sel.regions))?.depth ?? 'surface';
        return [
          { table: 'region', key: ['id'], where: `id IN (${q(sel.regions)})`, params: ids(sel.regions) },
          { table: 'region_cell', key: ['region_id', 'x', 'y'], where: 'region_id IN (SELECT id FROM region WHERE depth = ?)', params: [depth] },
          { table: 'place', key: ['id'], where: `id IN (${q(sel.places)})`, params: ids(sel.places) },
          { table: 'place', key: ['id'], where: 'depth = ?', params: [depth], updateOnly: true },
          { table: 'place_door', key: ['place_id', 'to_depth'], where: `place_id IN (${q(sel.places)})`, params: ids(sel.places) },
          { table: 'place_link', key: ['id'], where: `a_place_id IN (${q(sel.places)}) OR b_place_id IN (${q(sel.places)})`, params: [...ids(sel.places), ...ids(sel.places)] },
          { table: 'place_floor', key: ['id'], where: `place_id IN (${q(sel.places)})`, params: ids(sel.places) },
          { table: 'map_object', key: ['id'], where: `id IN (${q(sel.objects)})`, params: ids(sel.objects) },
          { table: 'dream_location', key: ['id'], where: `place_id IN (${q(sel.places)}) OR region_id IN (${q(sel.regions)})`, params: [...ids(sel.places), ...ids(sel.regions)], keepRows: true },
          { table: 'place_version', key: ['id'], where: `place_id IN (${q(sel.places)})`, params: ids(sel.places), keepRows: true },
          // moved regions take their hills along
          ...(method === 'bulkMove' && sel.regions?.length ? [{ table: 'terrain_cell', key: ['depth', 'x', 'y'], where: 'depth = ?', params: [depth] }] : []),
        ];
      }
      case 'bulkOrder': return [{ table: 'map_object', key: ['id'], where: `id IN (${(args[0].length ? args[0] : [-1]).map(() => '?').join(',')})`, params: args[0].length ? args[0] : [-1] }];
      case 'paintTerrain': return [{ table: 'terrain_cell', key: ['depth', 'x', 'y'], where: 'depth = ? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?',
        params: [args[0], ...(() => { const xs = args[1].map(c => c[0]), ys = args[1].map(c => c[1]); return xs.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, -1, 0, -1]; })()] }];
      case 'unlinkPlaces': return [{ table: 'place_link', key: ['id'], where: 'id = ?', params: [args[0]] }];
      default: return null;
    }
  }

  snapScopes(scopes, like) {
    return scopes.map((sc, i) => {
      const rows = this.all(`SELECT * FROM ${sc.table} WHERE ${sc.where}`, ...sc.params);
      const seen = new Set(rows.map(r => sc.key.map(k => r[k]).join('|')));
      for (const r of like?.[i] ?? []) {
        const k = sc.key.map(c => r[c]).join('|');
        if (seen.has(k)) continue;
        const cur = this.get(`SELECT * FROM ${sc.table} WHERE ${sc.key.map(c => `${c} = ?`).join(' AND ')}`, ...sc.key.map(c => r[c]));
        if (cur) { rows.push(cur); seen.add(k); }
      }
      return rows.map(r => ({ ...r }));
    });
  }

  restoreScopes(scopes, target) {
    const current = this.snapScopes(scopes, target);
    const keyOf = (sc, r) => sc.key.map(k => r[k]).join('|');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      // deletes, children first
      for (let i = scopes.length - 1; i >= 0; i--) {
        const sc = scopes[i];
        if (sc.keepRows || sc.updateOnly) continue;
        const want = new Set(target[i].map(r => keyOf(sc, r)));
        for (const r of current[i]) {
          if (!want.has(keyOf(sc, r)) && (sc.table === 'place' || sc.table === 'region')) this.keepRoughLocation(sc.table + '_id', r.id, r.name);
          if (!want.has(keyOf(sc, r))) this.run(`DELETE FROM ${sc.table} WHERE ${sc.key.map(c => `${c} = ?`).join(' AND ')}`, ...sc.key.map(c => r[c]));
        }
      }
      // updates and inserts, parents first
      for (let i = 0; i < scopes.length; i++) {
        const sc = scopes[i];
        const cur = new Map(current[i].map(r => [keyOf(sc, r), r]));
        for (const r of target[i]) {
          const c = cur.get(keyOf(sc, r));
          const cols = Object.keys(r);
          if (c) {
            const changed = cols.filter(k => c[k] !== r[k]);
            if (changed.length) this.run(`UPDATE ${sc.table} SET ${changed.map(k => `${k} = ?`).join(', ')} WHERE ${sc.key.map(k => `${k} = ?`).join(' AND ')}`,
              ...changed.map(k => r[k]), ...sc.key.map(k => r[k]));
          } else if (!sc.updateOnly && sc.table !== 'dream_location') {
            this.run(`INSERT INTO ${sc.table}(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map(k => r[k]));
          }
        }
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // Runs a map edit and remembers how to take it back.
  undoable(method, args, label) {
    this.undoStack ??= []; this.redoStack ??= [];
    const creates = method.startsWith('create');
    let scopes = creates ? null : this.undoScopes(method, args);
    const before = scopes ? this.snapScopes(scopes) : null;
    const result = this[method](...args);
    if (creates) scopes = this.undoScopes(method, args, result);
    if (scopes) {
      this.undoStack.push({ label, scopes, before: before ?? scopes.map(() => []) });
      if (this.undoStack.length > 100) this.undoStack.shift();
      this.redoStack = [];
    }
    return result;
  }

  stepHistory(from, to) {
    const entry = from.pop();
    if (!entry) return null;
    const now = this.snapScopes(entry.scopes, entry.before);
    try { this.restoreScopes(entry.scopes, entry.before); }
    catch (e) { throw new UserError(`Can't undo "${entry.label}": ${e.message}`); }
    to.push({ ...entry, before: now });
    return { label: entry.label, undo: this.undoStack.length, redo: this.redoStack.length };
  }
  undo() { this.undoStack ??= []; this.redoStack ??= []; return this.stepHistory(this.undoStack, this.redoStack); }
  redo() { this.undoStack ??= []; this.redoStack ??= []; return this.stepHistory(this.redoStack, this.undoStack); }

  // ---- backups -----------------------------------------------------------------------------

  // A consistent copy of the whole database (VACUUM INTO is safe while the extension writes, thanks to WAL).
  // Runs when the app starts; skipped if the newest copy is less than an hour old, so restarts don't
  // push out older history. Keeps the newest `keep` copies.
  backup({ keep = 10, minAgeMs = 3600_000, now = Date.now() } = {}) {
    const dir = join(this.dataDir(), 'backups');
    mkdirSync(dir, { recursive: true });
    const mine = () => readdirSync(dir).filter(f => /^dream-atlas-\d{8}-\d{6}\.db$/.test(f)).sort();
    const existing = mine();
    const newest = existing.at(-1);
    const stamp = f => { const m = f.match(/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/); return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); };
    if (newest && now - stamp(newest) < minAgeMs && now >= stamp(newest)) return { skipped: true, file: newest, kept: existing.length };
    const d = new Date(now), p2 = n => String(n).padStart(2, '0');
    const name = `dream-atlas-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.db`;
    const target = join(dir, name);
    if (existsSync(target)) return { skipped: true, file: name, kept: existing.length };
    this.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const all = mine();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) { try { unlinkSync(join(dir, old)); } catch { /* in use */ } }
    return { skipped: false, file: name, kept: Math.min(all.length, keep) };
  }

  // ---- vocabulary for the forms ------------------------------------------------

  journalVocab() {
    const terms = list => this.all(`SELECT t.code, t.label, t.description, t.attrs, p.code AS parent
                                      FROM vocab_term t LEFT JOIN vocab_term p ON p.id = t.parent_id
                                     WHERE t.list_id = ? AND t.status = 'active' ORDER BY t.sort, t.id`, list)
      .map(t => ({ ...t, attrs: t.attrs ? JSON.parse(t.attrs) : {} }));
    const out = {};
    for (const l of ['theme', 'motif', 'feeling', 'life_area', 'quality', 'dream_type', 'lucidity', 'life_event_kind', 'hvdc_character_identity']) out[l] = terms(l);
    out.people = this.all('SELECT p.id, p.name, p.relation, i.code AS identity FROM person p LEFT JOIN vocab_term i ON i.id = p.identity_term_id ORDER BY p.name');
    // regions with their quadrant, places with the name they show (region-based) and every region they sit in,
    // so the location pickers can narrow down: quadrant -> region -> place
    out.regions = this.regionDirectory().map(({ id, name, depth, quadrant }) => ({ id, name, depth, quadrant }));
    out.places = this.placeDirectory().map(p => ({ id: p.id, name: p.display_name, stored_name: p.name, depth: p.depth, kind: p.kind,
      quadrant: p.quadrant, region_ids: p.regions.map(r => r.id), floors: p.floors })).sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  // ---- journal list ----------------------------------------------------------------

  journal(f = {}) {
    const where = [], args = [];
    if (!blank(f.q)) {
      const q = `%${String(f.q).trim()}%`;
      where.push('(d.title LIKE ? OR d.raw_text LIKE ? OR d.associations LIKE ? OR d.summary LIKE ?)'); args.push(q, q, q, q);
    }
    if (f.mood) { where.push(f.mood === 'unset' ? 'd.mood IS NULL' : 'd.mood = ?'); if (f.mood !== 'unset') args.push(f.mood); }
    if (f.type) { where.push('d.dream_type = ?'); args.push(f.type); }
    if (f.lucid) where.push("d.lucidity <> 'none'");
    if (f.theme) {
      where.push(`EXISTS (SELECT 1 FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                           WHERE dt.dream_id = d.id AND t.list_id = 'theme' AND t.code = ?)`); args.push(f.theme);
    }
    if (f.depth) { where.push('EXISTS (SELECT 1 FROM dream_location dl WHERE dl.dream_id = d.id AND dl.depth = ?)'); args.push(f.depth); }
    if (f.region_id) {
      where.push(`EXISTS (SELECT 1 FROM dream_location dl LEFT JOIN place p ON p.id = dl.place_id
                           WHERE dl.dream_id = d.id AND (dl.region_id = ? OR p.region_id = ?))`); args.push(f.region_id, f.region_id);
    }
    if (f.unplaced) where.push('EXISTS (SELECT 1 FROM v_to_place v WHERE v.number = d.number)');
    if (isDate(f.from)) { where.push('d.dreamed_on >= ?'); args.push(f.from); }
    if (isDate(f.to)) { where.push('d.dreamed_on <= ?'); args.push(f.to); }
    const rows = this.all(`SELECT d.number, d.dreamed_on, d.date_precision, d.date_from, d.date_to, d.recurring, d.logged_later,
                                  (SELECT title FROM life_event WHERE id = d.era_event_id) AS era, d.woke_at, d.title, d.mood, d.dream_type, d.lucidity,
                                  substr(d.raw_text, 1, 220) AS excerpt, d.created_by,
                                  (SELECT group_concat(t.label, ', ') FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                                    WHERE dt.dream_id = d.id AND t.list_id = 'theme') AS themes,
                                  (SELECT group_concat(COALESCE(p.name, r.name, CASE WHEN dl.cell_x IS NOT NULL THEN 'cell ' || dl.cell_x || ', ' || dl.cell_y END, dl.quadrant), '; ')
                                     FROM dream_location dl LEFT JOIN region r ON r.id = dl.region_id
                                     LEFT JOIN place p ON p.id = dl.place_id WHERE dl.dream_id = d.id) AS where_,
                                  EXISTS (SELECT 1 FROM v_to_place v WHERE v.number = d.number) AS unplaced
                             FROM dream d ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                            ORDER BY d.dreamed_on DESC, d.number DESC LIMIT ?`, ...args, Math.min(+f.limit || 500, 2000));
    const total = this.get('SELECT COUNT(*) AS n FROM dream').n;
    return { total, dreams: rows.map(({ where_, ...r }) => ({ ...r, where: where_, unplaced: !!r.unplaced })) };
  }

  // ---- one dream, in the shape the editor uses ------------------------------------------

  dreamEdit(number) {
    const d = this.dream(number);
    const tags = this.all(`SELECT t.list_id AS list, t.code, t.label, dt.assigned_by AS by
                             FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id WHERE dt.dream_id = ?
                            ORDER BY t.list_id, t.sort`, d.id);
    const triplets = this.all(`SELECT tr.id, a.code AS area, q.code AS quality, f.code AS feeling, tr.assigned_by AS by
                                 FROM triplet tr JOIN vocab_term a ON a.id = tr.area_term_id
                                 JOIN vocab_term q ON q.id = tr.quality_term_id JOIN vocab_term f ON f.id = tr.feeling_term_id
                                WHERE tr.dream_id = ? ORDER BY tr.id`, d.id);
    const locations = this.all(`SELECT dl.id, dl.depth, dl.quadrant, dl.region_id, dl.place_id, dl.cell_x, dl.cell_y, dl.note, dl.floor, pf.name AS floor_name,
                                       dl.assigned_by AS by, r.name AS region, p.name AS place, lq.placed_quadrant
                                  FROM dream_location dl LEFT JOIN region r ON r.id = dl.region_id
                                  LEFT JOIN place p ON p.id = dl.place_id
                                  LEFT JOIN place_floor pf ON pf.place_id = dl.place_id AND pf.level = dl.floor
                                  LEFT JOIN v_location_quadrant lq ON lq.location_id = dl.id
                                 WHERE dl.dream_id = ? ORDER BY dl.is_primary DESC, dl.id`, d.id)
      .map(({ cell_x, cell_y, ...l }) => ({ ...l, cell: cell_x === null ? null : { x: cell_x, y: cell_y }, floor_label: this.floorLabel(l.floor, l.floor_name) }));
    const place_changes = this.all(`SELECT pv.place_id, p.name AS place, p.depth, pv.description, pv.is_change
                                      FROM place_version pv JOIN place p ON p.id = pv.place_id WHERE pv.dream_id = ?`, d.id)
      .map(pc => ({ ...pc, is_change: !!pc.is_change }));
    const sketches = this.all('SELECT id, kind, file_path, vector, created_at FROM sketch WHERE dream_id = ? ORDER BY id', d.id)
      .map(s => this.sketchOut(s));
    const characters = this.all(`SELECT c.id, c.label, i.code AS identity, i.label AS identity_label, c.gender, c.age, c.is_group, c.is_dead,
                                        c.is_imaginary, pe.name AS person, c.metamorphosis, c.assigned_by AS by
                                   FROM dream_character c JOIN vocab_term i ON i.id = c.identity_term_id
                                   LEFT JOIN person pe ON pe.id = c.person_id WHERE c.dream_id = ? ORDER BY c.id`, d.id)
      .map(c => ({ ...c, is_group: !!c.is_group, is_dead: !!c.is_dead, is_imaginary: !!c.is_imaginary }));
    const full = this.getDream(number); // interactions, HVdC tags, life events: shown read-only
    const { id, ...dream } = d;
    return { dream: { ...dream, last_of_night: !!d.last_of_night, logged_later: !!d.logged_later }, life_periods: this.lifeEventsList(), tags, triplets, locations, place_changes, sketches,
      characters, interactions: full.interactions, life_events: full.life_events, period_order: full.period_order };
  }

  // ---- create or update a dream from the app -------------------------------------------

  saveDream(p) {
    const f = p.dream ?? {};
    const raw = String(f.raw_text ?? '').trim();
    let title = nz(f.title);
    check(raw || title, 'Write at least a few words about the dream, or give it a title.');
    if (!title) title = raw.split(/\s+/).slice(0, 7).join(' ').replace(/[.,;:!?]+$/, '') + (raw.split(/\s+/).length > 7 ? '...' : '');
    const prec = f.date_precision || 'day';
    if (prec === 'day') check(isDate(f.dreamed_on), 'Pick the date (the morning you woke up).');
    check(!f.recurring || ['few', 'often', 'years'].includes(f.recurring), 'Unknown recurring value');
    // Old remembered dreams: a month, a year or a life period instead of a day (same rules as the Claude extension).
    const w = this.when({ dreamed_on: f.dreamed_on, date_precision: prec, era: blank(f.era) ? undefined : f.era });
    const woke = nz(f.woke_at);
    check(!woke || /^\d{2}:\d{2}(:\d{2})?$/.test(woke), 'Wake time should look like 06:40.');
    check(!f.mood || MOODS.includes(f.mood), 'Unknown mood');
    check(!f.dream_type || TYPES.includes(f.dream_type), 'Unknown dream type');
    check(!f.lucidity || LUCIDITY.includes(f.lucidity), 'Unknown lucidity');
    const scale = v => (blank(v) ? null : Math.max(1, Math.min(5, Math.round(+v))));
    const fields = {
      dreamed_on: w.dreamed_on, date_precision: w.date_precision, date_from: w.date_from, date_to: w.date_to,
      era_event_id: w.era_event_id, date_note: nz(f.date_note), recurring: f.recurring || null,
      logged_later: f.logged_later === undefined ? (prec === 'day' ? 0 : 1) : (f.logged_later ? 1 : 0),
      woke_at: prec === 'day' ? woke : null, title, raw_text: raw, summary: nz(f.summary),
      dream_type: f.dream_type || null, lucidity: f.lucidity || 'none', mood: f.mood || null,
      vividness: scale(f.vividness), recall: scale(f.recall), last_of_night: f.last_of_night ? 1 : 0, associations: nz(f.associations),
    };

    return this.tx(() => {
      let d;
      if (p.number) {
        d = this.dream(p.number);
        const keys = Object.keys(fields);
        this.run(`UPDATE dream SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_by = 'app', updated_at = datetime('now') WHERE id = ?`,
          ...keys.map(k => fields[k]), d.id);
      } else {
        let t = fields.title, n = 2;
        while (this.get('SELECT 1 AS x FROM dream WHERE dreamed_on = ? AND lower(title) = lower(?)', fields.dreamed_on, t)) t = `${fields.title} (${n++})`;
        fields.title = t;
        // Numbers never come back after a delete, so #012 always means the same dream.
        fields.number = this.get(`SELECT MAX(COALESCE((SELECT MAX(number) FROM dream), 0),
                                              COALESCE((SELECT MAX(json_extract(details, '$.number')) FROM audit_log WHERE table_name = 'dream_text'), 0)) + 1 AS n`).n;
        const keys = Object.keys(fields);
        const r = this.run(`INSERT INTO dream(${keys.join(', ')}, created_by, updated_by) VALUES (${keys.map(() => '?').join(', ')}, 'app', 'app')`,
          ...keys.map(k => fields[k]));
        d = this.get('SELECT * FROM dream WHERE id = ?', Number(r.lastInsertRowid));
      }
      if (p.tags) this.syncTags(d.id, p.tags);
      if (p.triplets) this.syncTriplets({ dream_id: d.id }, p.triplets);
      if (p.locations) this.syncLocations(d.id, p.locations);
      if (p.place_changes) this.syncPlaceChanges(d.id, p.place_changes);
      if (p.characters) this.syncCharacters(d.id, p.characters);
      const number = this.get('SELECT number FROM dream WHERE id = ?', d.id).number;
      return { number, label: pad(number), unplaced: this.get('SELECT COUNT(*) AS n FROM v_to_place WHERE number = ?', number).n };
    });
  }

  // Characters edited in the app: rows with an id are updated, new ones added, ones taken out removed.
  // A character can be tied to a recurring person by name; a new name creates that person.
  syncCharacters(dreamId, list) {
    const have = new Set(this.all('SELECT id FROM dream_character WHERE dream_id = ?', dreamId).map(r => r.id));
    const keep = new Set();
    for (const c of list) {
      check(!blank(c.identity), 'Each character needs a type (stranger, known person, animal...).');
      const identity = this.term('hvdc_character_identity', c.identity);
      const person = nz(c.person);
      let personId = null;
      if (person) {
        personId = this.get('SELECT id FROM person WHERE lower(name) = lower(?)', person)?.id
          ?? Number(this.run('INSERT INTO person(name, identity_term_id) VALUES (?, ?)', person, identity).lastInsertRowid);
      }
      check(!c.gender || ['M', 'F', 'I', 'J'].includes(c.gender), 'Unknown gender');
      check(!c.age || ['A', 'T', 'C', 'B'].includes(c.age), 'Unknown age');
      const vals = [nz(c.label), personId, identity, c.gender || null, c.age || 'A', c.is_group ? 1 : 0, c.is_dead ? 1 : 0,
        c.is_imaginary ? 1 : 0, nz(c.metamorphosis)];
      if (c.id && have.has(c.id)) {
        const cur = this.get('SELECT label, person_id, identity_term_id, gender, age, is_group, is_dead, is_imaginary, metamorphosis FROM dream_character WHERE id = ?', c.id);
        const changed = Object.values(cur).some((v, i) => v !== vals[i]);
        if (changed) this.run(`UPDATE dream_character SET label = ?, person_id = ?, identity_term_id = ?, gender = ?, age = ?, is_group = ?,
                                 is_dead = ?, is_imaginary = ?, metamorphosis = ?, assigned_by = 'me' WHERE id = ?`, ...vals, c.id);
        keep.add(c.id);
      } else {
        this.run(`INSERT INTO dream_character(dream_id, label, person_id, identity_term_id, gender, age, is_group, is_dead, is_imaginary,
                                              metamorphosis, assigned_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'me')`, dreamId, ...vals);
      }
    }
    for (const id of have) if (!keep.has(id)) this.run('DELETE FROM dream_character WHERE id = ?', id);
  }

  // ---- people: recurring persons across dreams ---------------------------------------------

  people() {
    return this.all(`SELECT p.id, p.name, p.relation, p.note, p.interpretation, i.code AS identity, i.label AS identity_label,
                            COUNT(DISTINCT c.dream_id) AS dreams, MAX(d.dreamed_on) AS last_dream,
                            COUNT(DISTINCT CASE WHEN d.mood = 'positive' THEN d.id END) AS positive,
                            COUNT(DISTINCT CASE WHEN d.mood = 'neutral' THEN d.id END) AS neutral,
                            COUNT(DISTINCT CASE WHEN d.mood = 'negative' THEN d.id END) AS negative
                       FROM person p LEFT JOIN vocab_term i ON i.id = p.identity_term_id
                       LEFT JOIN dream_character c ON c.person_id = p.id LEFT JOIN dream d ON d.id = c.dream_id
                      GROUP BY p.id ORDER BY dreams DESC, p.name`);
  }

  personDreams(id) {
    return this.all(`SELECT d.number, d.dreamed_on, d.date_precision, d.date_from, d.date_to, d.title, d.mood,
                            group_concat(DISTINCT c.label) AS as_label, group_concat(DISTINCT c.metamorphosis) AS metamorphosis
                       FROM dream_character c JOIN dream d ON d.id = c.dream_id
                      WHERE c.person_id = ? GROUP BY d.id ORDER BY d.dreamed_on DESC`, id);
  }

  savePerson(p) {
    const name = nz(p.name);
    check(name, 'Give the person a name.');
    const clash = this.get('SELECT id FROM person WHERE lower(name) = lower(?)', name);
    check(!clash || clash.id === p.id, `There is already a person called ${name}.`);
    const identity = blank(p.identity) ? null : this.term('hvdc_character_identity', p.identity);
    if (p.id) {
      check(this.get('SELECT 1 AS x FROM person WHERE id = ?', p.id), 'Person not found');
      this.run('UPDATE person SET name = ?, relation = ?, identity_term_id = ?, note = ?, interpretation = ? WHERE id = ?',
        name, nz(p.relation), identity, nz(p.note), nz(p.interpretation), p.id);
      return p.id;
    }
    return Number(this.run('INSERT INTO person(name, relation, identity_term_id, note, interpretation) VALUES (?, ?, ?, ?, ?)',
      name, nz(p.relation), identity, nz(p.note), nz(p.interpretation)).lastInsertRowid);
  }

  // Removes the person only; their dream characters stay, just no longer tied to a name.
  deletePerson(id) {
    check(this.get('SELECT 1 AS x FROM person WHERE id = ?', id), 'Person not found');
    this.run('DELETE FROM person WHERE id = ?', id);
    return true;
  }

  syncTags(dreamId, tags) {
    // Only the lists the form edits; HVdC codes from Claude are left alone.
    const want = new Map();
    for (const t of tags) {
      check(EDIT_TAG_LISTS.includes(t.list), `Tags from '${t.list}' can't be edited here`);
      want.set(this.term(t.list, t.code), t);
    }
    const have = this.all(`SELECT dt.term_id FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                            WHERE dt.dream_id = ? AND t.list_id IN (${EDIT_TAG_LISTS.map(() => '?').join(',')})`, dreamId, ...EDIT_TAG_LISTS);
    for (const h of have) if (!want.has(h.term_id)) this.run('DELETE FROM dream_tag WHERE dream_id = ? AND term_id = ?', dreamId, h.term_id);
    const haveIds = new Set(have.map(h => h.term_id));
    for (const id of want.keys()) if (!haveIds.has(id)) this.run(`INSERT INTO dream_tag(dream_id, term_id, assigned_by) VALUES (?, ?, 'me')`, dreamId, id);
  }

  syncTriplets(owner, triplets) {
    const col = owner.dream_id ? 'dream_id' : 'life_event_id', ownerId = owner.dream_id ?? owner.life_event_id;
    const have = new Map(this.all(`SELECT id, area_term_id, quality_term_id, feeling_term_id FROM triplet WHERE ${col} = ?`, ownerId).map(t => [t.id, t]));
    const keep = new Set();
    for (const t of triplets) {
      if (blank(t.area) && blank(t.quality) && blank(t.feeling)) continue;
      check(!blank(t.area) && !blank(t.quality) && !blank(t.feeling), 'Each triplet needs a life area, a quality and a feeling.');
      const ids = [this.term('life_area', t.area), this.term('quality', t.quality), this.term('feeling', t.feeling)];
      const old = t.id ? have.get(t.id) : null;
      if (old) {
        keep.add(old.id);
        if (old.area_term_id !== ids[0] || old.quality_term_id !== ids[1] || old.feeling_term_id !== ids[2]) {
          this.run(`UPDATE triplet SET area_term_id = ?, quality_term_id = ?, feeling_term_id = ?, assigned_by = 'me' WHERE id = ?`, ...ids, old.id);
        }
      } else {
        this.run(`INSERT INTO triplet(${col}, area_term_id, quality_term_id, feeling_term_id, assigned_by) VALUES (?, ?, ?, ?, 'me')`, ownerId, ...ids);
      }
    }
    for (const id of have.keys()) if (!keep.has(id)) this.run('DELETE FROM triplet WHERE id = ?', id);
  }

  syncLocations(dreamId, locations) {
    const have = new Map(this.all('SELECT * FROM dream_location WHERE dream_id = ?', dreamId).map(l => [l.id, l]));
    const keep = new Set();
    let first = true;
    for (const l of locations) {
      const depth = l.depth ?? 'surface';
      check(DEPTHS.includes(depth), 'Unknown depth');
      check(!l.quadrant || QUADRANTS.includes(l.quadrant), 'Unknown quadrant');
      const place = l.place_id ? this.get('SELECT id, depth, region_id FROM place WHERE id = ?', l.place_id) : null;
      const region = l.region_id ? this.get('SELECT id, depth FROM region WHERE id = ?', l.region_id) : null;
      check(!l.place_id || place, 'That place no longer exists');
      check(!l.region_id || region, 'That region no longer exists');
      const cell = l.cell && Number.isInteger(l.cell.x) && Number.isInteger(l.cell.y) ? l.cell : null;
      if (cell) check(cell.x >= 0 && cell.x < 400 && cell.y >= 0 && cell.y < 400, 'That cell is outside the map');
      if (!l.quadrant && !place && !region && !cell) continue; // an empty row
      const floor = place && l.floor !== null && l.floor !== undefined && l.floor !== '' ? Number(l.floor) : null;
      if (floor !== null) this.ensureFloor(place.id, floor);
      const row = [depth, l.quadrant ?? null, region?.id ?? null, place?.id ?? null, cell?.x ?? null, cell?.y ?? null, nz(l.note), first ? 1 : 0];
      const old = l.id ? have.get(l.id) : null;
      if (old) {
        keep.add(old.id);
        const same = old.depth === row[0] && old.quadrant === row[1] && old.region_id === row[2] && old.place_id === row[3]
          && old.cell_x === row[4] && old.cell_y === row[5] && (old.note ?? null) === row[6] && (old.floor ?? null) === floor;
        if (!same) {
          this.run(`UPDATE dream_location SET depth = ?, quadrant = ?, region_id = ?, place_id = ?, cell_x = ?, cell_y = ?, note = ?, is_primary = ?, assigned_by = 'me', floor = ?
                     WHERE id = ?`, ...row, floor, old.id);
        } else if (old.is_primary !== row[7]) this.run('UPDATE dream_location SET is_primary = ? WHERE id = ?', row[7], old.id);
      } else {
        this.run(`INSERT INTO dream_location(dream_id, depth, quadrant, region_id, place_id, cell_x, cell_y, note, is_primary, assigned_by, floor)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'me', ?)`, dreamId, ...row, floor);
      }
      first = false;
    }
    for (const id of have.keys()) if (!keep.has(id)) this.run('DELETE FROM dream_location WHERE id = ?', id);
  }

  syncPlaceChanges(dreamId, changes) {
    const keep = new Set();
    for (const c of changes) {
      if (!c.place_id || blank(c.description)) continue;
      check(this.get('SELECT 1 AS x FROM place WHERE id = ?', c.place_id), 'That place no longer exists');
      keep.add(c.place_id);
      this.run(`INSERT INTO place_version(place_id, dream_id, description, is_change) VALUES (?, ?, ?, ?)
                ON CONFLICT(place_id, dream_id) DO UPDATE SET description = excluded.description, is_change = excluded.is_change`,
        c.place_id, dreamId, String(c.description).trim(), c.is_change === false ? 0 : 1);
    }
    for (const h of this.all('SELECT place_id FROM place_version WHERE dream_id = ?', dreamId)) {
      if (!keep.has(h.place_id)) this.run('DELETE FROM place_version WHERE dream_id = ? AND place_id = ?', dreamId, h.place_id);
    }
  }

  deleteDream(number) {
    const d = this.dream(number);
    const files = this.all('SELECT file_path FROM sketch WHERE dream_id = ? AND file_path IS NOT NULL', d.id);
    this.tx(() => {
      // A full copy of the words, so a mistaken delete can still be recovered by hand.
      this.run(`INSERT INTO audit_log(actor, action, table_name, row_id, details) VALUES ('app', 'delete', 'dream_text', ?, ?)`,
        d.id, JSON.stringify({ number: d.number, dreamed_on: d.dreamed_on, title: d.title, raw_text: d.raw_text }));
      this.run('DELETE FROM dream WHERE id = ?', d.id);
    });
    for (const f of files) { try { unlinkSync(join(this.dataDir(), f.file_path)); } catch { /* already gone */ } }
    return true;
  }

  // ---- sketches: a drawing made in the app, or a photo of a paper sketch ------------------

  dataDir() { return dirname(this.dbPath); }

  sketchOut(s) {
    const out = { id: s.id, kind: s.kind, created_at: s.created_at };
    if (s.vector) out.vector = JSON.parse(s.vector);
    if (s.file_path) {
      const full = join(this.dataDir(), s.file_path);
      const type = IMAGE_TYPES[extname(full).toLowerCase()];
      out.src = existsSync(full) && type ? `data:${type};base64,${readFileSync(full).toString('base64')}` : null;
      out.name = basename(s.file_path);
    }
    return out;
  }

  saveDrawing({ number, id, vector }) {
    const d = this.dream(number);
    check(vector && Array.isArray(vector.strokes), 'Nothing drawn yet');
    if (id) {
      check(this.get('SELECT 1 AS x FROM sketch WHERE id = ? AND dream_id = ?', id, d.id), 'Sketch not found');
      this.run('UPDATE sketch SET vector = ? WHERE id = ?', JSON.stringify(vector), id);
      return id;
    }
    return Number(this.run(`INSERT INTO sketch(dream_id, kind, vector) VALUES (?, 'drawing', ?)`, d.id, JSON.stringify(vector)).lastInsertRowid);
  }

  addPhoto(number, srcPath) {
    const d = this.dream(number);
    const ext = extname(srcPath).toLowerCase();
    check(IMAGE_TYPES[ext], 'Use a JPG, PNG, WebP or GIF image.');
    const dir = join(this.dataDir(), 'sketches');
    mkdirSync(dir, { recursive: true });
    const rel = `sketches/dream-${String(d.number).padStart(3, '0')}-${Date.now()}${ext}`;
    copyFileSync(srcPath, join(this.dataDir(), rel));
    return Number(this.run(`INSERT INTO sketch(dream_id, kind, file_path) VALUES (?, 'photo', ?)`, d.id, rel).lastInsertRowid);
  }

  deleteSketch(id) {
    const s = this.get('SELECT * FROM sketch WHERE id = ?', id);
    check(s, 'Sketch not found');
    this.run('DELETE FROM sketch WHERE id = ?', id);
    if (s.file_path) { try { unlinkSync(join(this.dataDir(), s.file_path)); } catch { /* already gone */ } }
    return true;
  }

  // ---- map modes -----------------------------------------------------------------------------

  // Everything the map modes need for one depth and time range, in one compact answer, so switching
  // between mood, themes, lucidity, feelings and quadrants needs no further calls.
  modeData({ depth, from, to } = {}) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    const range = RANGE;
    const r = [isDate(from) ? from : null, isDate(to) ? to : null];
    const dreams = this.all(`SELECT d.id, d.number, d.mood, d.lucidity, d.dreamed_on FROM dream d WHERE ${range}`, ...r);
    const ids = new Set(dreams.map(d => d.id));
    const themes = new Map(), feelings = new Map();
    for (const t of this.all(`SELECT dt.dream_id, t.code FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                               JOIN dream d ON d.id = dt.dream_id WHERE t.list_id = 'theme' AND ${range}`, ...r)) {
      if (!themes.has(t.dream_id)) themes.set(t.dream_id, []);
      themes.get(t.dream_id).push(t.code);
    }
    for (const f of this.all(`SELECT DISTINCT dt.dream_id, COALESCE(p.code, t.code) AS core FROM dream_tag dt
                               JOIN vocab_term t ON t.id = dt.term_id LEFT JOIN vocab_term p ON p.id = t.parent_id
                               JOIN dream d ON d.id = dt.dream_id WHERE t.list_id = 'feeling' AND ${range}`, ...r)) {
      if (!feelings.has(f.dream_id)) feelings.set(f.dream_id, []);
      feelings.get(f.dream_id).push(f.core);
    }
    // Triplet feelings count too: "work - hard - hopeful" says something about how the dream felt.
    for (const f of this.all(`SELECT DISTINCT tr.dream_id, COALESCE(p.code, t.code) AS core FROM triplet tr
                               JOIN vocab_term t ON t.id = tr.feeling_term_id LEFT JOIN vocab_term p ON p.id = t.parent_id
                               JOIN dream d ON d.id = tr.dream_id WHERE ${range}`, ...r)) {
      if (!feelings.has(f.dream_id)) feelings.set(f.dream_id, []);
      if (!feelings.get(f.dream_id).includes(f.core)) feelings.get(f.dream_id).push(f.core);
    }
    // Life areas of the life events going on when each dream happened (for the life overlay).
    const areas = new Map();
    for (const a of this.all(`SELECT DISTINCT v.dream_id, t.code FROM v_dream_life_event v
                               JOIN triplet tr ON tr.life_event_id = v.life_event_id JOIN vocab_term t ON t.id = tr.area_term_id
                               JOIN dream d ON d.id = v.dream_id WHERE ${range}`, ...r)) {
      if (!areas.has(a.dream_id)) areas.set(a.dream_id, []);
      areas.get(a.dream_id).push(a.code);
    }
    const cells = [];
    for (const c of this.all('SELECT dream_id, x, y FROM v_dream_cell WHERE depth = ?', depth)) {
      if (ids.has(c.dream_id)) cells.push(c.dream_id, c.x, c.y);
    }
    const quadrants = this.all(`SELECT DISTINCT dl.dream_id, COALESCE(lq.placed_quadrant, dl.quadrant) AS q
                                  FROM dream_location dl JOIN v_location_quadrant lq ON lq.location_id = dl.id
                                 WHERE dl.depth = ? AND COALESCE(lq.placed_quadrant, dl.quadrant) IS NOT NULL`, depth)
      .filter(q => ids.has(q.dream_id)).map(q => [q.dream_id, q.q]);
    return {
      dreams: dreams.map(d => [d.id, d.number, d.mood, d.lucidity, themes.get(d.id) ?? [], feelings.get(d.id) ?? [], d.dreamed_on, areas.get(d.id) ?? []]),
      cells, quadrants, total: this.get('SELECT COUNT(*) AS n FROM dream').n,
    };
  }

  // What happened at a place, a region (including places and cells inside it) or a single cell, in a time range.
  // ---- home dashboard: everything at a glance, and how it changed from one life period to the next ----------
  dashboard(today = null) {
    const day = today ?? this.get("SELECT date('now', 'localtime') AS d").d;
    const dreams = this.all(`SELECT d.id, d.number, d.title, d.mood, d.lucidity, d.vividness, d.dream_type, d.date_precision,
                                    d.dreamed_on, COALESCE(d.date_from, d.dreamed_on) AS day_from, COALESCE(d.date_to, d.dreamed_on) AS day_to
                               FROM dream d ORDER BY COALESCE(d.date_to, d.dreamed_on) DESC, d.number DESC`);
    const byDream = new Map(dreams.map(d => [d.id, { ...d, themes: [], feelings: [], people: [], quads: new Set(), depths: new Set(), places: [], regions: [], events: [] }]));
    for (const t of this.all(`SELECT dt.dream_id, t.list_id, COALESCE(p.code, t.code) AS code, COALESCE(p.label, t.label) AS label
                                FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id LEFT JOIN vocab_term p ON p.id = t.parent_id AND t.list_id = 'feeling'
                               WHERE t.list_id IN ('theme', 'feeling')`)) {
      const d = byDream.get(t.dream_id); if (!d) continue;
      const arr = t.list_id === 'theme' ? d.themes : d.feelings;
      if (!arr.some(x => x.code === t.code)) arr.push({ code: t.code, label: t.label });
    }
    for (const c of this.all(`SELECT DISTINCT dc.dream_id, p.id, p.name FROM dream_character dc JOIN person p ON p.id = dc.person_id`))
      byDream.get(c.dream_id)?.people.push({ id: c.id, name: c.name });
    for (const l of this.all(`SELECT dl.dream_id, dl.depth, COALESCE(v.placed_quadrant, v.said_quadrant) AS quadrant,
                                     p.id AS place_id, p.name AS place, p.depth AS place_depth, r.id AS region_id, r.name AS region, r.depth AS region_depth
                                FROM dream_location dl JOIN v_location_quadrant v ON v.location_id = dl.id
                                LEFT JOIN place p ON p.id = dl.place_id LEFT JOIN region r ON r.id = dl.region_id`)) {
      const d = byDream.get(l.dream_id); if (!d) continue;
      if (l.quadrant) d.quads.add(l.quadrant);
      d.depths.add(l.depth);
      if (l.place_id) d.places.push({ id: l.place_id, name: l.place, depth: l.place_depth });
      if (l.region_id) d.regions.push({ id: l.region_id, name: l.region, depth: l.region_depth });
    }
    const dir = new Map(this.placeDirectory().map(p => [p.id, p]));
    for (const d of byDream.values()) d.places = d.places.map(p => ({ ...p, name: dir.get(p.id)?.display_name ?? p.name }));
    for (const x of this.all('SELECT dream_id, life_event_id FROM v_dream_life_event')) byDream.get(x.dream_id)?.events.push(x.life_event_id);

    const summarize = list => {
      const mood = { positive: 0, neutral: 0, negative: 0 };
      const lucidity = { none: 0, flicker: 0, sustained: 0, control: 0 };
      const count = () => new Map();
      const themes = count(), feelings = count(), people = count(), where = count(), places = count(), regions = count();
      const bump = (m, k, label, extra) => { const e = m.get(k) ?? { key: k, label, n: 0, ...extra }; e.n++; m.set(k, e); };
      let viv = 0, vivN = 0;
      for (const d of list) {
        if (d.mood) mood[d.mood]++;
        lucidity[d.lucidity] = (lucidity[d.lucidity] ?? 0) + 1;
        if (d.vividness) { viv += d.vividness; vivN++; }
        for (const t of d.themes) bump(themes, t.code, t.label);
        for (const f of d.feelings) bump(feelings, f.code, f.label);
        for (const p of d.people) bump(people, p.id, p.name);
        for (const q of d.quads) bump(where, q, q);
        for (const dp of d.depths) if (dp !== 'surface') bump(where, dp, dp === 'high' ? 'High' : 'Underground');
        for (const p of new Map(d.places.map(x => [x.id, x])).values()) bump(places, p.id, p.name, { depth: p.depth });
        for (const r of new Map(d.regions.map(x => [x.id, x])).values()) bump(regions, r.id, r.name, { depth: r.depth });
      }
      const top = (m, n = 99) => [...m.values()].sort((a, b) => b.n - a.n || String(a.label).localeCompare(String(b.label))).slice(0, n);
      return { dreams: list.length, mood, lucidity, lucid: list.length - lucidity.none, vividness: vivN ? Math.round(viv / vivN * 10) / 10 : null,
        themes: top(themes), feelings: top(feelings), people: top(people), where: top(where), places: top(places), regions: top(regions) };
    };
    const all = [...byDream.values()];
    const ago = n => new Date(Date.parse(day + 'T12:00:00Z') - n * 86400000).toISOString().slice(0, 10);
    const events = this.all('SELECT id, kind, title, starts_on, ends_on FROM life_event ORDER BY starts_on, id').map(e => {
      const list = all.filter(d => d.events.includes(e.id));
      const nights = this.nights({ from: e.starts_on, to: e.ends_on ?? day });
      return { ...e, current: e.starts_on <= day && (!e.ends_on || e.ends_on >= day), ...summarize(list),
        nights: nights.filter(n => n.checked_in).length };
    });
    const loose = all.filter(d => !d.events.length);
    const years = new Map();
    for (const d of all) {
      const y = (d.date_precision === 'day' ? d.dreamed_on : d.dreamed_on).slice(0, 4);
      const e = years.get(y) ?? { year: y, n: 0, positive: 0, neutral: 0, negative: 0, none: 0 };
      e.n++; e[d.mood ?? 'none']++; years.set(y, e);
    }
    const sAll = summarize(all);
    return {
      today: day,
      totals: {
        ...sAll, places_top: sAll.places, people_top: sAll.people,
        old: all.filter(d => d.date_precision !== 'day').length,
        last_30: all.filter(d => d.date_precision === 'day' && d.dreamed_on >= ago(29)).length,
        first: all.length ? all.map(d => d.day_from).sort()[0] : null,
        places: this.get('SELECT COUNT(*) AS n FROM place').n,
        regions: this.get('SELECT COUNT(*) AS n FROM region').n,
        to_place: this.get('SELECT COUNT(*) AS n FROM v_to_place').n,
        people: this.get('SELECT COUNT(*) AS n FROM person').n,
        life_events: events.length,
      },
      recall: { ...this.recallStats(day), nights: this.nights({ from: ago(55), to: day }) },
      top_regions: DEPTHS.flatMap(dp => this.regionStats(dp).regions.map(r => ({ key: r.id, label: r.name, n: r.dreams, depth: dp })))
        .filter(r => r.n).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, 6),
      years: [...years.values()].sort((a, b) => a.year.localeCompare(b.year)),
      events,
      outside: loose.length ? summarize(loose) : null,
      recent: all.slice(0, 6).map(d => ({ number: d.number, title: d.title, mood: d.mood, lucidity: d.lucidity, dreamed_on: d.dreamed_on,
        date_precision: d.date_precision, day_from: d.day_from, day_to: d.day_to })),
    };
  }

  // Everything the region browser filters and sorts on, for every region of one depth: which quadrants it
  // touches, its dreams (anything placed in its cells, on its markers or on the region itself), their moods,
  // the life events those dreams fall in, its markers and size.
  // Every placed dream with where it is (a place, a region or a cell), for the dream points in the all-layers view.
  stackDreams() {
    return this.all(`SELECT dl.dream_id AS id, d.number, d.title, d.mood, d.lucidity, COALESCE(d.dreamed_on, d.date_from) AS date,
                            dl.depth, dl.place_id, dl.region_id, dl.cell_x, dl.cell_y, dl.floor
                       FROM dream_location dl JOIN dream d ON d.id = dl.dream_id
                      WHERE dl.place_id IS NOT NULL OR dl.region_id IS NOT NULL OR dl.cell_x IS NOT NULL
                      ORDER BY d.number`);
  }

  regionStats(depth) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    const o = this.get('SELECT ox, oy FROM v_origin');
    const regions = this.all('SELECT id, name, created_at FROM region WHERE depth = ?', depth);
    const by = new Map(regions.map(r => [r.id, { id: r.id, name: r.name, created_at: r.created_at, cells: 0, sx: 0, sy: 0,
      quads: new Set(), dreams: new Map(), events: new Set(), markers: 0 }]));
    for (const c of this.all('SELECT rc.region_id, rc.x, rc.y FROM region_cell rc JOIN region r ON r.id = rc.region_id WHERE r.depth = ?', depth)) {
      const r = by.get(c.region_id);
      r.cells++; r.sx += c.x + 0.5; r.sy += c.y + 0.5;
      r.quads.add((c.y + 0.5 < o.oy ? 'N' : 'S') + (c.x + 0.5 < o.ox ? 'W' : 'E'));
    }
    const rows = this.all(`SELECT DISTINCT rc.region_id, d.id, d.mood, d.lucidity, COALESCE(d.date_to, d.dreamed_on) AS day
                             FROM region r JOIN region_cell rc ON rc.region_id = r.id
                             JOIN v_dream_cell dc ON dc.depth = r.depth AND dc.x = rc.x AND dc.y = rc.y
                             JOIN dream d ON d.id = dc.dream_id
                            WHERE r.depth = ?
                           UNION
                           SELECT dl.region_id, d.id, d.mood, d.lucidity, COALESCE(d.date_to, d.dreamed_on)
                             FROM dream_location dl JOIN dream d ON d.id = dl.dream_id JOIN region r ON r.id = dl.region_id
                            WHERE r.depth = ?`, depth, depth);
    for (const x of rows) by.get(x.region_id)?.dreams.set(x.id, x);
    const evOf = new Map();
    for (const x of this.all('SELECT dream_id, life_event_id FROM v_dream_life_event')) {
      if (!evOf.has(x.dream_id)) evOf.set(x.dream_id, []);
      evOf.get(x.dream_id).push(x.life_event_id);
    }
    for (const x of this.placeRegions()) { const r = by.get(x.region_id); if (r) r.markers++; }
    const usedEvents = new Set();
    const list = [...by.values()].map(r => {
      const mood = { positive: 0, neutral: 0, negative: 0 };
      let lucid = 0, last = null;
      for (const d of r.dreams.values()) {
        if (d.mood) mood[d.mood]++;
        if (d.lucidity && d.lucidity !== 'none') lucid++;
        if (!last || d.day > last) last = d.day;
        for (const e of evOf.get(d.id) ?? []) { r.events.add(e); usedEvents.add(e); }
      }
      const cx = r.cells ? r.sx / r.cells : null, cy = r.cells ? r.sy / r.cells : null;
      const quadrant = cx == null ? null : Math.abs(cx - o.ox) <= 2 && Math.abs(cy - o.oy) <= 2 ? 'C' : (cy < o.oy ? 'N' : 'S') + (cx < o.ox ? 'W' : 'E');
      const sorted = Object.entries(mood).sort((a, b) => b[1] - a[1]);
      const top = sorted[0][1] && sorted[0][1] === sorted[1][1] ? ['mixed', sorted[0][1]] : sorted[0];
      return { id: r.id, name: r.name, created_at: r.created_at, cells: r.cells, quadrant, quadrants: [...r.quads].sort(),
        dreams: r.dreams.size, mood, lucid, last_dream: last, main_mood: top[1] ? top[0] : null,
        events: [...r.events], markers: r.markers };
    });
    const events = usedEvents.size ? this.all(`SELECT id, title, starts_on, ends_on FROM life_event WHERE id IN (${[...usedEvents].map(() => '?').join(',')})
                                                ORDER BY starts_on`, ...usedEvents) : [];
    return { regions: list, events };
  }

  areaSummary({ depth, place_id, region_id, cell, from, to } = {}) {
    let ids;
    if (place_id) ids = this.all('SELECT DISTINCT dream_id FROM dream_location WHERE place_id = ?', place_id);
    else if (region_id) ids = this.all(`SELECT DISTINCT dc.dream_id FROM v_dream_cell dc JOIN region r ON r.id = ? AND r.depth = dc.depth
                                         JOIN region_cell rc ON rc.region_id = r.id AND rc.x = dc.x AND rc.y = dc.y`, region_id);
    else {
      check(cell && DEPTHS.includes(depth), 'Pick a cell');
      ids = this.all('SELECT DISTINCT dream_id FROM v_dream_cell WHERE depth = ? AND x = ? AND y = ?', depth, cell.x, cell.y);
    }
    const set = ids.map(i => i.dream_id);
    if (!set.length) return { dreams: [], themes: [], feelings: [], mood: { positive: 0, neutral: 0, negative: 0 }, lucid: 0 };
    const ph = set.map(() => '?').join(',');
    const range = RANGE;
    const r = [isDate(from) ? from : null, isDate(to) ? to : null];
    const dreams = this.all(`SELECT d.number, d.dreamed_on, d.title, d.mood, d.lucidity FROM dream d
                              WHERE d.id IN (${ph}) AND ${range} ORDER BY d.dreamed_on DESC, d.number DESC`, ...set, ...r);
    const themes = this.all(`SELECT t.label, COUNT(DISTINCT dt.dream_id) AS n FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id
                              JOIN dream d ON d.id = dt.dream_id WHERE t.list_id = 'theme' AND d.id IN (${ph}) AND ${range}
                              GROUP BY t.id ORDER BY n DESC, t.sort LIMIT 8`, ...set, ...r);
    const feelings = this.all(`SELECT COALESCE(p.label, t.label) AS label, COALESCE(p.code, t.code) AS code, COUNT(DISTINCT dt.dream_id) AS n
                                FROM dream_tag dt JOIN vocab_term t ON t.id = dt.term_id LEFT JOIN vocab_term p ON p.id = t.parent_id
                                JOIN dream d ON d.id = dt.dream_id WHERE t.list_id = 'feeling' AND d.id IN (${ph}) AND ${range}
                               GROUP BY COALESCE(p.code, t.code) ORDER BY n DESC`, ...set, ...r);
    const mood = { positive: 0, neutral: 0, negative: 0 };
    let lucid = 0;
    for (const d of dreams) { if (d.mood) mood[d.mood]++; if (d.lucidity !== 'none') lucid++; }
    return { dreams, themes, feelings, mood, lucid };
  }

  // ---- life events ------------------------------------------------------------------------

  lifeEvents() {
    const events = this.all(`SELECT le.id, le.kind, le.starts_on, le.ends_on, le.title, le.note, le.created_by,
                                    (SELECT COUNT(*) FROM v_dream_life_event v WHERE v.life_event_id = le.id) AS dreams
                               FROM life_event le ORDER BY le.starts_on DESC, le.id DESC`);
    const trips = this.all(`SELECT tr.id, tr.life_event_id, a.code AS area, q.code AS quality, f.code AS feeling,
                                   a.label || ' - ' || lower(q.label) || ' - ' || lower(f.label) AS label, tr.assigned_by AS by
                              FROM triplet tr JOIN vocab_term a ON a.id = tr.area_term_id
                              JOIN vocab_term q ON q.id = tr.quality_term_id JOIN vocab_term f ON f.id = tr.feeling_term_id
                             WHERE tr.life_event_id IS NOT NULL ORDER BY tr.id`);
    for (const e of events) e.triplets = trips.filter(t => t.life_event_id === e.id);
    return events;
  }

  lifeEventDreams(id) {
    return this.all(`SELECT d.number, d.dreamed_on, d.title, d.mood FROM v_dream_life_event v JOIN dream d ON d.id = v.dream_id
                      WHERE v.life_event_id = ? ORDER BY d.dreamed_on DESC, d.number DESC`, id);
  }

  // Old dreams that belong to exactly this period (logged with it as their era), in their remembered order.
  periodDreamsOf(eventId) {
    const ev = this.get('SELECT starts_on, ends_on FROM life_event WHERE id = ?', eventId);
    check(ev, 'Life event not found');
    return this.periodDreams({ from: ev.starts_on, to: ev.ends_on ?? ev.starts_on });
  }

  // Move an old dream one step earlier (-1) or later (+1) among the dreams of its period. Doing it once puts the
  // whole period in order (dreams with no known place keep their current listing order).
  moveInPeriod(number, dir) {
    return this.tx(() => {
      const d = this.dream(number);
      check(d.date_precision !== 'day', 'Only old dreams in a period are put in order.');
      const list = this.periodDreams({ from: d.date_from, to: d.date_to }).map(r => r.number);
      const i = list.indexOf(d.number), j = i + Math.sign(dir);
      if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
      list.forEach((n, k) => this.run('UPDATE dream SET period_seq = ? WHERE number = ?', k + 1, n));
      this.respread(d.date_from, d.date_to);
      return this.periodOrder(this.dream(number));
    });
  }

  saveLifeEvent(p) {
    const title = nz(p.title);
    check(title, 'Give the life event a short title.');
    check(isDate(p.starts_on), 'Pick a start date.');
    const ends = nz(p.ends_on);
    check(!ends || (isDate(ends) && ends >= p.starts_on), 'The end date has to be on or after the start date.');
    const kind = p.kind || 'period';
    check(['period', 'event', 'change'].includes(kind), 'Unknown kind');
    return this.tx(() => {
      let id = p.id;
      if (id) {
        check(this.get('SELECT 1 AS x FROM life_event WHERE id = ?', id), 'Life event not found');
        this.run('UPDATE life_event SET kind = ?, starts_on = ?, ends_on = ?, title = ?, note = ? WHERE id = ?', kind, p.starts_on, ends, title, nz(p.note), id);
      } else {
        id = Number(this.run(`INSERT INTO life_event(kind, starts_on, ends_on, title, note, created_by) VALUES (?, ?, ?, ?, ?, 'app')`,
          kind, p.starts_on, ends, title, nz(p.note)).lastInsertRowid);
      }
      if (p.triplets) this.syncTriplets({ life_event_id: id }, p.triplets);
      return id;
    });
  }

  deleteLifeEvent(id) {
    check(this.get('SELECT 1 AS x FROM life_event WHERE id = ?', id), 'Life event not found');
    this.run('DELETE FROM life_event WHERE id = ?', id);
    return true;
  }
}
