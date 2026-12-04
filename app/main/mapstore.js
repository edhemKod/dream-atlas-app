// Map editing for the desktop app, on top of the shared Store (same database and rules as the Claude extension).
// The app may delete map things (places, regions, drawn objects); dreams are never deleted here either.
import { Store, UserError } from '../core/store.js';

const DEPTHS = ['surface', 'high', 'underground'];
const OBJECT_KINDS = ['path', 'land', 'water', 'terrain', 'label', 'fog', 'zone'];
const parse = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const check = (cond, msg) => { if (!cond) throw new UserError(msg); };

export class MapStore extends Store {
  // ---- reading -----------------------------------------------------------

  vocab(list) {
    return this.all(`SELECT t.code, t.label, t.description, t.attrs, p.code AS parent
                       FROM vocab_term t LEFT JOIN vocab_term p ON p.id = t.parent_id
                      WHERE t.list_id = ? AND t.status = 'active' ORDER BY t.sort, t.id`, list)
      .map(t => ({ ...t, attrs: parse(t.attrs) ?? {} }));
  }

  getMap(depth) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    const places = this.all(`SELECT p.id, p.name, k.code AS kind, k.label AS kind_label, k.attrs AS kind_attrs,
                                    p.x, p.y, p.depth, p.region_id, p.description, p.interpretation,
                                    (SELECT group_concat(to_depth) FROM place_door WHERE place_id = p.id) AS doors,
                                    (SELECT COUNT(DISTINCT dream_id) FROM dream_location WHERE place_id = p.id) AS dreams
                               FROM place p JOIN vocab_term k ON k.id = p.kind_term_id
                              WHERE p.depth = ? ORDER BY p.id`, depth)
      .map(p => ({ ...p, kind_attrs: parse(p.kind_attrs) ?? {}, doors: p.doors ? p.doors.split(',') : [] }));
    const dir = new Map(this.placeDirectory().map(p => [p.id, p]));
    for (const p of places) { const d = dir.get(p.id); p.display_name = d?.display_name ?? p.name; p.regions = d?.regions ?? []; p.floors = d?.floors ?? []; }
    const regions = this.all(`SELECT r.id, r.name, r.color, r.depth, r.description, r.interpretation,
                                     (SELECT COUNT(DISTINCT dream_id) FROM dream_location WHERE region_id = r.id) AS dreams,
                                     (SELECT COUNT(DISTINCT dream_id) FROM dream_location WHERE region_id = r.id AND place_id IS NULL) AS region_dreams
                                FROM region r WHERE r.depth = ? ORDER BY r.id`, depth);
    const cells = this.all(`SELECT rc.region_id, rc.x, rc.y FROM region_cell rc JOIN region r ON r.id = rc.region_id
                             WHERE r.depth = ?`, depth);
    const byRegion = new Map(regions.map(r => [r.id, []]));
    for (const c of cells) byRegion.get(c.region_id)?.push([c.x, c.y]);
    const objects = this.all(`SELECT id, kind, style, geometry, props, layer, z FROM map_object
                               WHERE depth = ? ORDER BY z, id`, depth)
      .map(o => ({ ...o, geometry: parse(o.geometry), props: parse(o.props) ?? {} }));
    const loose = this.all(`SELECT dl.cell_x AS x, dl.cell_y AS y, COUNT(DISTINCT dl.dream_id) AS dreams
                              FROM dream_location dl WHERE dl.depth = ? AND dl.cell_x IS NOT NULL
                             GROUP BY dl.cell_x, dl.cell_y`, depth);
    // links that touch this depth, with both ends (the other end may be on another depth)
    const links = this.all(`SELECT l.id, l.kind, l.note, l.a_floor, l.b_floor,
                                   a.id AS a_id, a.name AS a_name, a.depth AS a_depth, a.x AS a_x, a.y AS a_y,
                                   b.id AS b_id, b.name AS b_name, b.depth AS b_depth, b.x AS b_x, b.y AS b_y
                              FROM place_link l JOIN place a ON a.id = l.a_place_id JOIN place b ON b.id = l.b_place_id
                             WHERE a.depth = ? OR b.depth = ?`, depth, depth);
    return {
      depth,
      links,
      origin: this.get('SELECT ox AS x, oy AS y FROM v_origin'),
      places,
      regions: regions.map(r => ({ ...r, cells: byRegion.get(r.id) ?? [] })),
      objects,
      dream_cells: loose,
    };
  }

  // Tie two places together: the same place in two spots ('same') or a dream tunnel between them ('tunnel').
  // a_floor / b_floor: the floor of a and of b the link starts from (null = the place as a whole). Leaving them out
  // keeps what an existing link already has.
  linkPlaces(input) {
    const { a, b, kind = 'same', note } = input;
    check(a && b && a !== b, 'Pick two different places.');
    check(['same', 'tunnel'].includes(kind), 'Unknown link kind');
    check(this.get('SELECT 1 AS x FROM place WHERE id = ?', a) && this.get('SELECT 1 AS x FROM place WHERE id = ?', b), 'Place not found');
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const fl = v => (v === null || v === undefined || v === '' ? null : Number(v));
    let fa = 'a_floor' in input ? fl(input.a_floor) : undefined, fb = 'b_floor' in input ? fl(input.b_floor) : undefined;
    if (a > b) [fa, fb] = [fb, fa]; // stored with the lower id first
    for (const [pid, f] of [[lo, fa], [hi, fb]]) if (f !== undefined && f !== null) this.ensureFloor(pid, f);
    return this.tx(() => {
      const have = this.get('SELECT id, a_floor, b_floor FROM place_link WHERE a_place_id = ? AND b_place_id = ?', lo, hi);
      if (have) {
        this.run('UPDATE place_link SET kind = ?, note = COALESCE(?, note), a_floor = ?, b_floor = ? WHERE id = ?', kind, note ?? null,
          fa === undefined ? have.a_floor : fa, fb === undefined ? have.b_floor : fb, have.id);
        return have.id;
      }
      return Number(this.run('INSERT INTO place_link(a_place_id, b_place_id, kind, note, a_floor, b_floor) VALUES (?, ?, ?, ?, ?, ?)',
        lo, hi, kind, note ?? null, fa ?? null, fb ?? null).lastInsertRowid);
    });
  }

  // The floors of one place, replaced as a whole: [{ level, name, note }]. Dreams and links on a floor that goes
  // away move to the place as a whole (their note says which floor it was).
  saveFloors(placeId, floors) {
    check(this.get('SELECT 1 AS x FROM place WHERE id = ?', placeId), 'Place not found');
    const levels = new Set();
    for (const f of floors) {
      check(Number.isInteger(f.level) && f.level >= -10 && f.level <= 10 && f.level !== 0, 'Floors go from -10 to 10; 0 is the ground floor.');
      check(!levels.has(f.level), `Floor ${f.level} is listed twice.`);
      levels.add(f.level);
    }
    return this.tx(() => {
      const old = this.all('SELECT level, name FROM place_floor WHERE place_id = ?', placeId);
      for (const o of old) {
        if (levels.has(o.level)) continue;
        const label = `was on ${this.floorLabel(o.level, o.name)}`;
        this.run(`UPDATE dream_location SET floor = NULL, note = COALESCE(note || ' · ', '') || ? WHERE place_id = ? AND floor = ?`, label, placeId, o.level);
        this.run('UPDATE place_link SET a_floor = NULL WHERE a_place_id = ? AND a_floor = ?', placeId, o.level);
        this.run('UPDATE place_link SET b_floor = NULL WHERE b_place_id = ? AND b_floor = ?', placeId, o.level);
        this.run('DELETE FROM place_floor WHERE place_id = ? AND level = ?', placeId, o.level);
      }
      for (const f of floors) {
        const name = f.name?.trim() || null, note = f.note?.trim() || null;
        this.run(`INSERT INTO place_floor(place_id, level, name, note) VALUES (?, ?, ?, ?)
                  ON CONFLICT(place_id, level) DO UPDATE SET name = excluded.name, note = excluded.note`, placeId, f.level, name, note);
      }
      return true;
    });
  }

  unlinkPlaces(id) {
    check(this.get('SELECT 1 AS x FROM place_link WHERE id = ?', id), 'Link not found');
    this.run('DELETE FROM place_link WHERE id = ?', id);
    return true;
  }

  dreamsAt({ place_id, region_id, cell, depth }) {
    let where, args;
    if (place_id) { where = 'dl.place_id = ?'; args = [place_id]; }
    else if (region_id) { where = 'dl.region_id = ?'; args = [region_id]; }
    else { where = 'dl.depth = ? AND dl.cell_x = ? AND dl.cell_y = ?'; args = [depth, cell.x, cell.y]; }
    const dreams = this.all(`SELECT DISTINCT d.number, d.dreamed_on, d.title, d.mood, d.lucidity
                               FROM dream_location dl JOIN dream d ON d.id = dl.dream_id
                              WHERE ${where} ORDER BY d.dreamed_on DESC, d.number DESC`, ...args);
    const themes = this.all(`SELECT t.label, COUNT(DISTINCT dt.dream_id) AS n
                               FROM dream_location dl JOIN dream_tag dt ON dt.dream_id = dl.dream_id
                               JOIN vocab_term t ON t.id = dt.term_id AND t.list_id = 'theme'
                              WHERE ${where} GROUP BY t.id ORDER BY n DESC LIMIT 6`, ...args);
    const mood = { positive: 0, neutral: 0, negative: 0 };
    for (const d of dreams) if (d.mood) mood[d.mood]++;
    return { dreams, themes, mood };
  }

  inbox() {
    return this.all(`SELECT v.location_id, v.number, v.dreamed_on, d.date_precision, d.date_from, d.date_to, v.title, v.depth, v.quadrant, v.note
                       FROM v_to_place v JOIN dream d ON d.number = v.number`);
  }

  // ---- places ----------------------------------------------------------------

  kindId(code) {
    const k = this.get("SELECT id FROM vocab_term WHERE list_id = 'place_kind' AND code = ? AND status = 'active'", code);
    check(k, `Unknown marker type '${code}'`);
    return k.id;
  }

  regionAt(depth, x, y) {
    // the smallest region at that cell (regions may overlap)
    return this.get(`SELECT rc.region_id AS id FROM region_cell rc JOIN region r ON r.id = rc.region_id
                      WHERE r.depth = ? AND rc.x = ? AND rc.y = ?
                      ORDER BY (SELECT COUNT(*) FROM region_cell c2 WHERE c2.region_id = rc.region_id), rc.region_id LIMIT 1`,
      depth, Math.floor(x), Math.floor(y))?.id ?? null;
  }

  uniqueName(table, base, depth) {
    let name = base, i = 2;
    while (this.get(`SELECT 1 AS x FROM ${table} WHERE name = ? AND depth = ?`, name, depth)) name = `${base} ${i++}`;
    return name;
  }

  createPlace({ name, kind, depth, x, y }) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    check(x >= 0 && x < 400 && y >= 0 && y < 400, 'Outside the map');
    const kid = this.kindId(kind);
    const label = name?.trim() || this.get('SELECT label FROM vocab_term WHERE id = ?', kid).label;
    const r = this.run(`INSERT INTO place(name, kind_term_id, depth, x, y, region_id) VALUES (?, ?, ?, ?, ?, ?)`,
      this.uniqueName('place', label, depth), kid, depth, x, y, this.regionAt(depth, x, y));
    return Number(r.lastInsertRowid);
  }

  updatePlace(id, f) {
    const p = this.get('SELECT * FROM place WHERE id = ?', id);
    check(p, 'Place not found');
    const x = f.x ?? p.x, y = f.y ?? p.y;
    check(x >= 0 && x < 400 && y >= 0 && y < 400, 'Outside the map');
    if (f.name !== undefined) {
      const n = f.name.trim();
      check(n, 'A place needs a name');
      check(!this.get('SELECT 1 AS x FROM place WHERE name = ? AND depth = ? AND id <> ?', n, p.depth, id), `There is already a place called '${n}' here`);
    }
    this.run(`UPDATE place SET name = ?, kind_term_id = ?, x = ?, y = ?, region_id = ?, description = ?, interpretation = ?,
                updated_at = datetime('now') WHERE id = ?`,
      f.name !== undefined ? f.name.trim() : p.name, f.kind ? this.kindId(f.kind) : p.kind_term_id, x, y,
      f.x !== undefined || f.y !== undefined ? this.regionAt(p.depth, x, y) : p.region_id,
      f.description !== undefined ? f.description : p.description,
      f.interpretation !== undefined ? f.interpretation : p.interpretation, id);
    if (f.origin && this.isBirthHouse(id)) this.setOrigin(x, y);
    return true;
  }

  isBirthHouse(id) {
    return this.get(`SELECT k.code FROM place p JOIN vocab_term k ON k.id = p.kind_term_id WHERE p.id = ?`, id)?.code === 'birth_house';
  }

  setOrigin(x, y) {
    this.run(`INSERT INTO meta(key, value) VALUES ('origin_x', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(x));
    this.run(`INSERT INTO meta(key, value) VALUES ('origin_y', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(y));
  }

  setDoors(id, depths) {
    const p = this.get('SELECT depth FROM place WHERE id = ?', id);
    check(p, 'Place not found');
    return this.tx(() => {
      this.run('DELETE FROM place_door WHERE place_id = ?', id);
      for (const d of depths) if (DEPTHS.includes(d) && d !== p.depth) this.run('INSERT INTO place_door(place_id, to_depth) VALUES (?, ?)', id, d);
      return true;
    });
  }

  deletePlace(id) {
    check(!this.isBirthHouse(id), "The birth house is the map's origin and can't be deleted. Move it instead.");
    const name = this.get('SELECT name FROM place WHERE id = ?', id)?.name;
    this.tx(() => {
      this.keepRoughLocation('place_id', id, name);
      this.run('DELETE FROM place WHERE id = ?', id);
    });
    return true;
  }

  // ---- regions -----------------------------------------------------------------

  createRegion({ name, depth, color }) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    const r = this.run('INSERT INTO region(name, depth, color) VALUES (?, ?, ?)',
      this.uniqueName('region', name?.trim() || 'New region', depth), depth, color ?? '#ECE9FB');
    return Number(r.lastInsertRowid);
  }

  updateRegion(id, f) {
    const r = this.get('SELECT * FROM region WHERE id = ?', id);
    check(r, 'Region not found');
    if (f.name !== undefined) {
      check(f.name.trim(), 'A region needs a name');
      check(!this.get('SELECT 1 AS x FROM region WHERE name = ? AND depth = ? AND id <> ?', f.name.trim(), r.depth, id), `There is already a region called '${f.name.trim()}' here`);
    }
    this.run(`UPDATE region SET name = ?, color = ?, description = ?, interpretation = ?, updated_at = datetime('now') WHERE id = ?`,
      f.name !== undefined ? f.name.trim() : r.name, f.color ?? r.color,
      f.description !== undefined ? f.description : r.description,
      f.interpretation !== undefined ? f.interpretation : r.interpretation, id);
    return true;
  }

  // Regions may overlap: painting a cell adds it to this region and leaves other regions alone.
  // A place keeps the smallest region it sits in as its own (v_place_region lists all of them).
  paintCells(regionId, cells, erase = false) {
    const r = this.get('SELECT depth FROM region WHERE id = ?', regionId);
    check(r, 'Region not found');
    return this.tx(() => {
      const del = this.db.prepare('DELETE FROM region_cell WHERE region_id = ? AND x = ? AND y = ?');
      const ins = this.db.prepare('INSERT OR IGNORE INTO region_cell(region_id, x, y) VALUES (?, ?, ?)');
      let n = 0;
      for (const [x, y] of cells) {
        if (!(x >= 0 && x < 400 && y >= 0 && y < 400)) continue;
        if (erase) del.run(regionId, x, y);
        else ins.run(regionId, x, y);
        n++;
      }
      // keep places' region links correct
      this.run(`UPDATE place SET region_id = (SELECT region_id FROM v_place_region v WHERE v.place_id = place.id
                                               ORDER BY v.region_cells, v.region_id LIMIT 1)
                WHERE depth = ?`, r.depth);
      return n;
    });
  }

  // Paths, areas and labels on the region's depth with every point inside its cells.
  objectsInRegion(regionId) {
    const r = this.get('SELECT depth FROM region WHERE id = ?', regionId);
    if (!r) return [];
    const set = new Set(this.all('SELECT x, y FROM region_cell WHERE region_id = ?', regionId).map(c => c.x * 1000 + c.y));
    const inside = ([x, y]) => set.has(Math.floor(x) * 1000 + Math.floor(y));
    return this.all('SELECT id, geometry FROM map_object WHERE depth = ?', r.depth).filter(o => {
      const g = JSON.parse(o.geometry ?? 'null');
      const pts = g?.points ?? (g?.point ? [g.point] : []);
      return pts.length && pts.every(inside);
    }).map(o => o.id);
  }

  // Slide a whole region by whole cells. What it carries along:
  //   places  - the markers inside it (never the birth house, the map's origin)
  //   objects - the paths, areas and labels lying wholly inside it
  //   terrain - its hills and hollows (raised or sunk cells); where it is flat, the ground it lands on stays as it was
  // carry may be a boolean (markers only, the old way) or { places, objects, terrain }; all three default to on.
  moveRegion(regionId, dx, dy, carry = true) {
    const c = typeof carry === 'object' && carry !== null
      ? { places: carry.places !== false, objects: carry.objects !== false, terrain: carry.terrain !== false }
      : { places: carry !== false, objects: true, terrain: true };
    const r = this.get('SELECT depth FROM region WHERE id = ?', regionId);
    check(r, 'Region not found');
    dx = Math.round(dx); dy = Math.round(dy);
    const cells = this.all('SELECT x, y FROM region_cell WHERE region_id = ?', regionId);
    if (!cells.length || (!dx && !dy)) return { dx: 0, dy: 0, places: 0, objects: 0, terrain: 0 };
    const xs = cells.map(c => c.x), ys = cells.map(c => c.y);
    dx = Math.max(-Math.min(...xs), Math.min(399 - Math.max(...xs), dx));
    dy = Math.max(-Math.min(...ys), Math.min(399 - Math.max(...ys), dy));
    if (!dx && !dy) return { dx: 0, dy: 0, places: 0, objects: 0, terrain: 0 };
    return this.tx(() => {
      const ids = c.places ? this.all(`SELECT v.place_id AS id FROM v_place_region v JOIN place p ON p.id = v.place_id
                                           JOIN vocab_term k ON k.id = p.kind_term_id
                                          WHERE v.region_id = ? AND k.code <> 'birth_house'`, regionId).map(x => x.id) : [];
      const objs = c.objects ? this.objectsInRegion(regionId) : [];
      // the ground under the region, read before anything moves
      let ground = [];
      if (c.terrain) {
        const h = new Map(this.all('SELECT x, y, h FROM terrain_cell WHERE depth = ?', r.depth).map(t => [t.x * 1000 + t.y, t.h]));
        ground = cells.map(({ x, y }) => [x, y, h.get(x * 1000 + y) ?? 0]);
      }
      this.run('DELETE FROM region_cell WHERE region_id = ?', regionId);
      const ins = this.db.prepare('INSERT OR IGNORE INTO region_cell(region_id, x, y) VALUES (?, ?, ?)');
      for (const cl of cells) ins.run(regionId, cl.x + dx, cl.y + dy);
      for (const id of ids) this.run(`UPDATE place SET x = MIN(399.75, MAX(0, x + ?)), y = MIN(399.75, MAX(0, y + ?)), updated_at = datetime('now') WHERE id = ?`, dx, dy, id);
      const r2 = v => Math.round(v * 100) / 100;
      for (const id of objs) {
        const g = JSON.parse(this.get('SELECT geometry FROM map_object WHERE id = ?', id).geometry);
        if (g.points) g.points = g.points.map(([x, y]) => [r2(x + dx), r2(y + dy)]);
        if (g.point) g.point = [r2(g.point[0] + dx), r2(g.point[1] + dy)];
        this.run(`UPDATE map_object SET geometry = ?, updated_at = datetime('now') WHERE id = ?`, JSON.stringify(g), id);
      }
      let raised = 0;
      if (c.terrain && ground.some(g => g[2])) {
        const del = this.db.prepare('DELETE FROM terrain_cell WHERE depth = ? AND x = ? AND y = ?');
        for (const [x, y, h] of ground) if (h) del.run(r.depth, x, y); // its hills and hollows leave their old cells
        const put = this.db.prepare(`INSERT INTO terrain_cell(depth, x, y, h) VALUES (?, ?, ?, ?)
                                     ON CONFLICT(depth, x, y) DO UPDATE SET h = excluded.h`);
        for (const [x, y, h] of ground) if (h) { put.run(r.depth, x + dx, y + dy, h); raised++; }
      }
      this.run(`UPDATE place SET region_id = (SELECT region_id FROM v_place_region v WHERE v.place_id = place.id
                                               ORDER BY v.region_cells, v.region_id LIMIT 1)
                WHERE depth = ?`, r.depth);
      return { dx, dy, places: ids.length, objects: objs.length, terrain: raised };
    });
  }

  deleteRegion(id) {
    const name = this.get('SELECT name FROM region WHERE id = ?', id)?.name;
    this.tx(() => {
      this.keepRoughLocation('region_id', id, name);
      this.run('DELETE FROM region WHERE id = ?', id);
    });
    return true;
  }

  // Dreams that were placed at a place or region about to be deleted keep a rough position:
  // the quadrant it was in and a note, so they go back to "To place" instead of losing their location.
  keepRoughLocation(col, id, name) {
    this.run(`UPDATE dream_location
                 SET quadrant = COALESCE(quadrant, (SELECT placed_quadrant FROM v_location_quadrant WHERE location_id = dream_location.id)),
                     note = COALESCE(note || ' · ', '') || ?
               WHERE ${col} = ?`, `was at ${name ?? 'a deleted ' + (col === 'place_id' ? 'place' : 'region')}`, id);
  }

  // ---- many things at once (box selection) ---------------------------------------------------
  // sel: { places: [ids], objects: [ids], regions: [ids] } on one depth. Moved together by (dx, dy); regions only
  // by whole cells, so when any region is in the selection the move is rounded to whole cells. Markers inside a
  // moved region move only if they are selected themselves. The birth house never moves this way.

  bulkMove(sel, dx, dy) {
    const places = (sel.places ?? []).filter(id => !this.isBirthHouse(id));
    const regions = sel.regions ?? [], objects = sel.objects ?? [];
    if (regions.length) { dx = Math.round(dx); dy = Math.round(dy); }
    if (!dx && !dy) return { dx: 0, dy: 0 };
    // keep everything on the map: the move is cut short at the edge
    const xs = [], ys = [];
    for (const id of places) { const p = this.get('SELECT x, y FROM place WHERE id = ?', id); if (p) { xs.push(p.x); ys.push(p.y); } }
    for (const id of objects) {
      const g = JSON.parse(this.get('SELECT geometry FROM map_object WHERE id = ?', id)?.geometry ?? 'null');
      for (const [x, y] of g?.points ?? (g?.point ? [g.point] : [])) { xs.push(x); ys.push(y); }
    }
    for (const id of regions) for (const c of this.all('SELECT x, y FROM region_cell WHERE region_id = ?', id)) { xs.push(c.x, c.x + 1); ys.push(c.y, c.y + 1); }
    if (xs.length) {
      dx = Math.max(-Math.min(...xs), Math.min(399.75 - Math.max(...xs), dx));
      dy = Math.max(-Math.min(...ys), Math.min(399.75 - Math.max(...ys), dy));
      if (regions.length) { dx = dx < 0 ? Math.ceil(dx) : Math.floor(dx); dy = dy < 0 ? Math.ceil(dy) : Math.floor(dy); }
    }
    return this.tx(() => {
      // selected regions take their ground along; markers and shapes inside them move only if selected themselves
      for (const id of regions) this.moveRegion(id, dx, dy, { places: false, objects: false, terrain: true });
      for (const id of objects) {
        const o = this.get('SELECT geometry FROM map_object WHERE id = ?', id);
        const g = JSON.parse(o?.geometry ?? 'null');
        if (!g) continue;
        const r = v => Math.round(v * 100) / 100;
        if (g.points) g.points = g.points.map(([x, y]) => [r(x + dx), r(y + dy)]);
        if (g.point) g.point = [r(g.point[0] + dx), r(g.point[1] + dy)];
        this.run(`UPDATE map_object SET geometry = ?, updated_at = datetime('now') WHERE id = ?`, JSON.stringify(g), id);
      }
      for (const id of places) {
        const p = this.get('SELECT x, y, depth FROM place WHERE id = ?', id);
        if (!p) continue;
        const x = Math.min(399.75, Math.max(0, p.x + dx)), y = Math.min(399.75, Math.max(0, p.y + dy));
        this.run(`UPDATE place SET x = ?, y = ?, region_id = ?, updated_at = datetime('now') WHERE id = ?`, x, y, this.regionAt(p.depth, x, y), id);
      }
      return { dx, dy };
    });
  }

  // paths, areas and labels to the front or back together, keeping their order among themselves
  bulkOrder(objects, order) {
    check(['front', 'back'].includes(order), 'Unknown order');
    if (!objects.length) return true;
    const rows = this.all(`SELECT id, depth, z FROM map_object WHERE id IN (${objects.map(() => '?').join(',')}) ORDER BY z, id`, ...objects);
    if (!rows.length) return true;
    const depth = rows[0].depth;
    let z = order === 'front' ? (this.get('SELECT MAX(z) AS z FROM map_object WHERE depth = ?', depth)?.z ?? 0) + 1
                              : (this.get('SELECT MIN(z) AS z FROM map_object WHERE depth = ?', depth)?.z ?? 0) - rows.length;
    return this.tx(() => { for (const r of rows) this.run('UPDATE map_object SET z = ? WHERE id = ?', z++, r.id); return true; });
  }

  bulkDelete(sel) {
    return this.tx(() => {
      let n = 0;
      for (const id of sel.places ?? []) { if (this.isBirthHouse(id)) continue; this.deletePlace(id); n++; }
      for (const id of sel.regions ?? []) { this.deleteRegion(id); n++; }
      for (const id of sel.objects ?? []) { this.deleteObject(id); n++; }
      return n;
    });
  }

  // ---- terrain height (all-layers view only) ------------------------------------------------

  getTerrain(depth) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    return this.all('SELECT x, y, h FROM terrain_cell WHERE depth = ?', depth).map(r => [r.x, r.y, r.h]);
  }

  // cells: [[x, y, h]]; h 0 makes the cell flat again
  paintTerrain(depth, cells) {
    check(DEPTHS.includes(depth), 'Unknown depth');
    return this.tx(() => {
      const del = this.db.prepare('DELETE FROM terrain_cell WHERE depth = ? AND x = ? AND y = ?');
      const put = this.db.prepare(`INSERT INTO terrain_cell(depth, x, y, h) VALUES (?, ?, ?, ?)
                                   ON CONFLICT(depth, x, y) DO UPDATE SET h = excluded.h`);
      let n = 0;
      for (const [x, y, h] of cells) {
        if (!(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < 400 && y >= 0 && y < 400)) continue;
        const v = Math.max(-10, Math.min(10, Math.round(h)));
        if (v === 0) del.run(depth, x, y); else put.run(depth, x, y, v);
        n++;
      }
      return n;
    });
  }

  // ---- drawn objects (paths, areas, labels) -------------------------------------------

  createObject({ kind, depth, style, geometry, props }) {
    check(OBJECT_KINDS.includes(kind), 'Unknown object kind');
    check(DEPTHS.includes(depth), 'Unknown depth');
    const z = (this.get('SELECT MAX(z) AS z FROM map_object WHERE depth = ?', depth)?.z ?? 0) + 1;
    const r = this.run('INSERT INTO map_object(kind, depth, style, geometry, props, z) VALUES (?, ?, ?, ?, ?, ?)',
      kind, depth, style ?? null, JSON.stringify(geometry), props ? JSON.stringify(props) : null, z);
    return Number(r.lastInsertRowid);
  }

  updateObject(id, f) {
    const o = this.get('SELECT * FROM map_object WHERE id = ?', id);
    check(o, 'Object not found');
    // order: 'front' or 'back' moves it above or below everything else drawn on this depth
    let z = o.z;
    if (f.order === 'front') z = (this.get('SELECT MAX(z) AS z FROM map_object WHERE depth = ?', o.depth)?.z ?? 0) + 1;
    if (f.order === 'back') z = (this.get('SELECT MIN(z) AS z FROM map_object WHERE depth = ?', o.depth)?.z ?? 0) - 1;
    this.run(`UPDATE map_object SET style = ?, geometry = ?, props = ?, z = ?, updated_at = datetime('now') WHERE id = ?`,
      f.style ?? o.style, f.geometry ? JSON.stringify(f.geometry) : o.geometry,
      f.props ? JSON.stringify(f.props) : o.props, z, id);
    return true;
  }

  deleteObject(id) {
    this.run('DELETE FROM map_object WHERE id = ?', id);
    return true;
  }

  // ---- placing inbox dreams --------------------------------------------------------

  assignLocation(locationId, { place_id, region_id, cell, depth }) {
    const loc = this.get('SELECT * FROM dream_location WHERE id = ?', locationId);
    check(loc, 'That dream location no longer exists');
    check(place_id || region_id || cell, 'Pick a place, region or cell');
    this.run(`UPDATE dream_location SET depth = ?, place_id = ?, region_id = ?, cell_x = ?, cell_y = ?, assigned_by = 'me'
              WHERE id = ?`, depth ?? loc.depth, place_id ?? null, region_id ?? null, cell?.x ?? null, cell?.y ?? null, locationId);
    return this.get('SELECT said_quadrant, placed_quadrant FROM v_location_quadrant WHERE location_id = ?', locationId);
  }
}
