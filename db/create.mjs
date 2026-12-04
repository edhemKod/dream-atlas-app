// Shared database creation and vocabulary sync. Used by scripts/init-db.mjs and the MCP server.
// `open(path)` returns a database with exec / prepare().run/get/all / close (node:sqlite or the wasm adapter).
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Brings the vocabulary in the database up to date with the JSON files: adds missing lists and terms,
// refreshes labels, descriptions and attributes of research and project terms. Never deletes anything,
// and never touches terms you or Claude added.
export function syncVocabulary(db, dbDir) {
  const upList = db.prepare(`INSERT INTO vocab_list(id, name, description, source, source_url, allow_user_terms)
                             VALUES (?, ?, ?, ?, ?, ?)
                             ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
                               source = excluded.source, source_url = excluded.source_url,
                               allow_user_terms = excluded.allow_user_terms`);
  const findTerm = db.prepare('SELECT id, origin FROM vocab_term WHERE list_id = ? AND code = ?');
  const insTerm = db.prepare(`INSERT INTO vocab_term(list_id, code, label, parent_id, description, origin, attrs, sort)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const updTerm = db.prepare(`UPDATE vocab_term SET label = ?, parent_id = ?, description = ?, attrs = ?, sort = ?
                              WHERE id = ? AND origin IN ('research', 'project')`);
  const counts = {};
  let added = 0;
  db.exec('BEGIN');
  try {
    for (const file of readdirSync(join(dbDir, 'vocab')).filter(f => f.endsWith('.json')).sort()) {
      const doc = JSON.parse(readFileSync(join(dbDir, 'vocab', file), 'utf8'));
      const origin = file === 'project.json' ? 'project' : 'research';
      for (const list of doc.lists) {
        upList.run(list.id, list.name, list.description ?? null, doc.source ?? null,
                   list.source_url ?? doc.source_url ?? null, list.allow_user_terms ? 1 : 0);
        list.terms.forEach((t, i) => {
          const parent = t.parent ? findTerm.get(list.id, t.parent) : null;
          if (t.parent && !parent) throw new Error(`${file}: parent '${t.parent}' of '${t.code}' not found`);
          const attrs = t.attrs ? JSON.stringify(t.attrs) : null;
          const existing = findTerm.get(list.id, t.code);
          if (existing) {
            updTerm.run(t.label, parent ? parent.id : null, t.description ?? null, attrs, i, existing.id);
          } else {
            insTerm.run(list.id, t.code, t.label, parent ? parent.id : null, t.description ?? null, origin, attrs, i);
            added++;
          }
        });
        counts[list.id] = list.terms.length;
      }
    }
    db.prepare(`INSERT INTO meta(key, value) VALUES ('vocab_synced_at', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(new Date().toISOString());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { counts, added };
}

export function createDatabase(dbPath, dbDir, open, { wal = true } = {}) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = open(dbPath);
  if (wal) { try { db.exec('PRAGMA journal_mode = WAL;'); } catch { /* driver without WAL support */ } }
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    db.exec(readFileSync(join(dbDir, 'schema.sql'), 'utf8'));
    const setMeta = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)');
    setMeta.run('schema_version', '13');
    setMeta.run('grid_size', '400');
    setMeta.run('created_at', new Date().toISOString());
    const { counts } = syncVocabulary(db, dbDir);
    // The birth house: the origin of the map and of the quadrants.
    db.prepare(`INSERT INTO place(name, kind_term_id, depth, x, y, description)
                VALUES ('Birth house', (SELECT id FROM vocab_term WHERE list_id = 'place_kind' AND code = 'birth_house'),
                        'surface', 200, 200, 'Origin of the map. NW, NE, SE and SW quadrants are measured from here.')`).run();
    return { db, counts };
  } catch (e) {
    db.close();
    throw e;
  }
}

// Brings an older database up to the current schema. Only adds things; never removes data.
// v3: old dreams remembered later (approximate dates, life periods, recurring dreams).
const V3_COLUMNS = [
  ["date_precision", "TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN ('day', 'month', 'year', 'era'))"],
  ['date_from', 'TEXT CHECK (date_from IS NULL OR date_from = date(date_from))'],
  ['date_to', 'TEXT CHECK (date_to IS NULL OR date_to = date(date_to))'],
  ['era_event_id', 'INTEGER REFERENCES life_event(id) ON DELETE SET NULL'],
  ['date_note', 'TEXT'],
  ['recurring', "TEXT CHECK (recurring IS NULL OR recurring IN ('few', 'often', 'years'))"],
  ['logged_later', 'INTEGER NOT NULL DEFAULT 0 CHECK (logged_later IN (0, 1))'],
];
const V3_VIEW = `CREATE VIEW v_dream_life_event AS
SELECT d.id AS dream_id, le.id AS life_event_id
  FROM dream d
  JOIN life_event le
    ON (d.era_event_id = le.id)
    OR (d.era_event_id IS NULL
        AND COALESCE(d.date_from, d.dreamed_on) <= COALESCE(le.ends_on, le.starts_on)
        AND COALESCE(d.date_to, d.dreamed_on) >= le.starts_on);`;

// v5: links between places (the same place in two spots, or a dream tunnel between them).
const V5_LINK = `CREATE TABLE IF NOT EXISTS place_link (
  id          INTEGER PRIMARY KEY,
  a_place_id  INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  b_place_id  INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'same' CHECK (kind IN ('same', 'tunnel')),
  note        TEXT,
  a_floor     INTEGER CHECK (a_floor IS NULL OR a_floor BETWEEN -10 AND 10),
  b_floor     INTEGER CHECK (b_floor IS NULL OR b_floor BETWEEN -10 AND 10),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (a_place_id < b_place_id),
  UNIQUE (a_place_id, b_place_id)
);`;

// v8: regions may overlap; all regions a place sits in.
const V8_VIEW = `CREATE VIEW IF NOT EXISTS v_place_region AS
SELECT p.id AS place_id, rc.region_id,
       (SELECT COUNT(*) FROM region_cell c2 WHERE c2.region_id = rc.region_id) AS region_cells
  FROM place p
  JOIN region_cell rc ON rc.x = CAST(p.x AS INTEGER) AND rc.y = CAST(p.y AS INTEGER)
  JOIN region r ON r.id = rc.region_id AND r.depth = p.depth;`;

// v6: the morning check-in (how many dreams you remembered each night).
const V9_FLOOR = `CREATE TABLE IF NOT EXISTS place_floor (
  id         INTEGER PRIMARY KEY,
  place_id   INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  level      INTEGER NOT NULL CHECK (level BETWEEN -10 AND 10 AND level <> 0),
  name       TEXT,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (place_id, level)
);`;

const V10_TERRAIN = `CREATE TABLE IF NOT EXISTS terrain_cell (
  depth TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  x     INTEGER NOT NULL CHECK (x BETWEEN 0 AND 399),
  y     INTEGER NOT NULL CHECK (y BETWEEN 0 AND 399),
  h     INTEGER NOT NULL CHECK (h BETWEEN -10 AND 10 AND h <> 0),
  PRIMARY KEY (depth, x, y)
);`;

const V6_NIGHT = `CREATE TABLE IF NOT EXISTS night_log (
  id             INTEGER PRIMARY KEY,
  morning        TEXT NOT NULL UNIQUE CHECK (morning = date(morning)),  -- the morning you woke up
  recalled       INTEGER NOT NULL DEFAULT 0 CHECK (recalled >= 0),        -- dreams remembered (whole or partly)
  fragments      INTEGER NOT NULL DEFAULT 0 CHECK (fragments >= 0),       -- of those, only a fragment or a feeling
  sleep_quality  INTEGER CHECK (sleep_quality IS NULL OR sleep_quality BETWEEN 1 AND 5),
  hours          REAL CHECK (hours IS NULL OR (hours >= 0 AND hours <= 24)),
  intention      INTEGER NOT NULL DEFAULT 0 CHECK (intention IN (0, 1)),  -- set the intention to remember last night
  note           TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);`;

// v11: the evening before a night (bedtime and habits such as dinner, tea, a stone under the pillow).
const V11_NIGHT_COLUMNS = [
  ['bedtime', "TEXT CHECK (bedtime IS NULL OR bedtime GLOB '[0-2][0-9]:[0-5][0-9]')"],
  ['habits_logged', 'INTEGER NOT NULL DEFAULT 0 CHECK (habits_logged IN (0, 1))'],
  // v12: an evening can be logged before its morning check-in
  ['morning_done', 'INTEGER NOT NULL DEFAULT 1 CHECK (morning_done IN (0, 1))'],
];
const V11_HABIT = `CREATE TABLE IF NOT EXISTS night_habit (
  id            INTEGER PRIMARY KEY,
  night_id      INTEGER NOT NULL REFERENCES night_log(id) ON DELETE CASCADE,
  habit_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  item_term_id  INTEGER REFERENCES vocab_term(id),
  at            TEXT CHECK (at IS NULL OR at GLOB '[0-2][0-9]:[0-5][0-9]'),
  minutes       INTEGER CHECK (minutes IS NULL OR minutes BETWEEN 0 AND 600),
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_night_habit_night ON night_habit(night_id);`;

// v13: the origin is read from the birth house itself. Before, a copy in meta could be wiped by an undo
// (undoing a new marker restored meta to "empty"), and the quadrants fell back to the grid centre.
const V13_ORIGIN = `CREATE VIEW v_origin AS
SELECT COALESCE((SELECT p.x FROM place p JOIN vocab_term k ON k.id = p.kind_term_id
                  WHERE k.list_id = 'place_kind' AND k.code = 'birth_house' ORDER BY p.id LIMIT 1), 200.0) AS ox,
       COALESCE((SELECT p.y FROM place p JOIN vocab_term k ON k.id = p.kind_term_id
                  WHERE k.list_id = 'place_kind' AND k.code = 'birth_house' ORDER BY p.id LIMIT 1), 200.0) AS oy;`;

// v4: people get their own "what does this person stand for" note.
const V4_PERSON_COLUMNS = [['interpretation', 'TEXT']];

export function migrate(db) {
  const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
  const haveDream = cols('dream'), havePerson = cols('person');
  const missing = [...V3_COLUMNS, ['period_seq', 'INTEGER']].filter(([name]) => !haveDream.has(name)); // period_seq: v7
  const missingPerson = V4_PERSON_COLUMNS.filter(([name]) => !havePerson.has(name));
  const hasLink = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'place_link'").get();
  const hasNight = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'night_log'").get();
  const hasPlaceRegion = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = 'v_place_region'").get();
  const hasFloor = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'place_floor'").get();
  const locFloor = cols('dream_location').has('floor');
  const linkFloor = !hasLink || cols('place_link').has('a_floor');
  const hasTerrain = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'terrain_cell'").get();
  const haveNight = hasNight ? cols('night_log') : new Set();
  const missingNight = V11_NIGHT_COLUMNS.filter(([name]) => !haveNight.has(name));
  const hasHabit = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'night_habit'").get();
  const oldOrigin = /\bmeta\b/.test(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'v_origin'").get()?.sql ?? 'meta');
  if (!missing.length && !missingPerson.length && hasLink && hasNight && hasPlaceRegion && hasFloor && locFloor && linkFloor && hasTerrain && !missingNight.length && hasHabit && !oldOrigin) return { migrated: false };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [name, def] of missing) db.exec(`ALTER TABLE dream ADD COLUMN ${name} ${def}`);
    if (missing.some(([n]) => n !== 'period_seq')) { db.exec('DROP VIEW IF EXISTS v_dream_life_event'); db.exec(V3_VIEW); }
    for (const [name, def] of missingPerson) db.exec(`ALTER TABLE person ADD COLUMN ${name} ${def}`);
    if (!hasLink) db.exec(V5_LINK);
    if (!hasNight) db.exec(V6_NIGHT);
    for (const [name, def] of missingNight) db.exec(`ALTER TABLE night_log ADD COLUMN ${name} ${def}`);
    if (!hasHabit) db.exec(V11_HABIT);
    if (!hasPlaceRegion) db.exec(V8_VIEW);
    if (!hasFloor) db.exec(V9_FLOOR);
    if (!hasTerrain) db.exec(V10_TERRAIN);
    if (oldOrigin) { db.exec('DROP VIEW IF EXISTS v_origin'); db.exec(V13_ORIGIN); }
    if (!locFloor) db.exec('ALTER TABLE dream_location ADD COLUMN floor INTEGER CHECK (floor IS NULL OR floor BETWEEN -10 AND 10)');
    if (!linkFloor) {
      db.exec('ALTER TABLE place_link ADD COLUMN a_floor INTEGER CHECK (a_floor IS NULL OR a_floor BETWEEN -10 AND 10)');
      db.exec('ALTER TABLE place_link ADD COLUMN b_floor INTEGER CHECK (b_floor IS NULL OR b_floor BETWEEN -10 AND 10)');
    }
    db.prepare(`INSERT INTO meta(key, value) VALUES ('schema_version', '13') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { migrated: true, added: [...missing, ...missingPerson.map(([n, d]) => ['person.' + n, d]), ...(hasLink ? [] : [['place_link']]), ...(hasNight ? [] : [['night_log']]), ...(hasPlaceRegion ? [] : [['v_place_region']]), ...(hasFloor ? [] : [['place_floor']]), ...(locFloor ? [] : [['dream_location.floor']]), ...(linkFloor ? [] : [['place_link floors']]), ...(hasTerrain ? [] : [['terrain_cell']]), ...missingNight.map(([n]) => ['night_log.' + n]), ...(hasHabit ? [] : [['night_habit']]), ...(oldOrigin ? [['v_origin from the birth house']] : [])].map(([n]) => n) };
}
