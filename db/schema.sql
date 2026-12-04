-- Dream Atlas database schema
-- SQLite 3.38+. Run with foreign keys on: PRAGMA foreign_keys = ON;
-- Grid: 400 x 400 cells per depth, coordinates 0..399, x to the east, y to the south (north up).

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Meta
-- ---------------------------------------------------------------------------

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Vocabularies
-- ---------------------------------------------------------------------------

CREATE TABLE vocab_list (
  id               TEXT PRIMARY KEY,               -- e.g. 'feeling', 'hvdc_object'
  name             TEXT NOT NULL,
  description      TEXT,
  source           TEXT,                           -- citation
  source_url       TEXT,
  allow_user_terms INTEGER NOT NULL DEFAULT 0 CHECK (allow_user_terms IN (0, 1))
);

CREATE TABLE vocab_term (
  id          INTEGER PRIMARY KEY,
  list_id     TEXT NOT NULL REFERENCES vocab_list(id),
  code        TEXT NOT NULL,
  label       TEXT NOT NULL,
  parent_id   INTEGER REFERENCES vocab_term(id),
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'proposed', 'retired')),
  origin      TEXT NOT NULL DEFAULT 'research' CHECK (origin IN ('research', 'project', 'me', 'claude')),
  attrs       TEXT CHECK (attrs IS NULL OR json_valid(attrs)),
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (list_id, code)
);
CREATE INDEX ix_vocab_term_list ON vocab_term(list_id, status);

-- A parent must be in the same list.
CREATE TRIGGER trg_vocab_parent_same_list
BEFORE INSERT ON vocab_term
WHEN NEW.parent_id IS NOT NULL
 AND (SELECT list_id FROM vocab_term WHERE id = NEW.parent_id) IS NOT NEW.list_id
BEGIN
  SELECT RAISE(ABORT, 'vocab_term parent must be in the same list');
END;

-- Proposed terms can only be added to lists that allow new terms.
CREATE TRIGGER trg_vocab_user_terms
BEFORE INSERT ON vocab_term
WHEN NEW.origin IN ('me', 'claude')
 AND (SELECT allow_user_terms FROM vocab_list WHERE id = NEW.list_id) = 0
BEGIN
  SELECT RAISE(ABORT, 'this vocabulary list is closed to new terms');
END;

-- Terms Claude adds always start as proposed.
CREATE TRIGGER trg_vocab_claude_proposed
BEFORE INSERT ON vocab_term
WHEN NEW.origin = 'claude' AND NEW.status <> 'proposed'
BEGIN
  SELECT RAISE(ABORT, 'terms added by Claude must start as proposed');
END;

-- ---------------------------------------------------------------------------
-- People (recurring characters you know)
-- ---------------------------------------------------------------------------

CREATE TABLE person (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  relation   TEXT,                                  -- free text: "grandmother", "old teacher"
  identity_term_id INTEGER REFERENCES vocab_term(id), -- HVdC identity
  note       TEXT,
  interpretation TEXT,                              -- "What does this person stand for in me?"
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------------
-- Map: regions, places, map objects
-- ---------------------------------------------------------------------------

CREATE TABLE region (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  depth          TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  color          TEXT,
  description    TEXT,
  interpretation TEXT,                              -- "What part of me is this?"
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (name, depth)
);

CREATE TABLE region_cell (
  region_id INTEGER NOT NULL REFERENCES region(id) ON DELETE CASCADE,
  x         INTEGER NOT NULL CHECK (x BETWEEN 0 AND 399),
  y         INTEGER NOT NULL CHECK (y BETWEEN 0 AND 399),
  PRIMARY KEY (region_id, x, y)
);
CREATE INDEX ix_region_cell_xy ON region_cell(x, y);

CREATE TABLE place (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  kind_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  depth        TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  x            REAL NOT NULL CHECK (x >= 0 AND x < 400),  -- world position in cell units
  y            REAL NOT NULL CHECK (y >= 0 AND y < 400),
  region_id    INTEGER REFERENCES region(id) ON DELETE SET NULL,
  description  TEXT,
  interpretation TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (name, depth)
);

CREATE TRIGGER trg_place_kind_list
BEFORE INSERT ON place
WHEN (SELECT list_id FROM vocab_term WHERE id = NEW.kind_term_id) IS NOT 'place_kind'
BEGIN
  SELECT RAISE(ABORT, 'place.kind_term_id must be a place_kind term');
END;

-- A door connects a place to another depth (station -> underground platform).
CREATE TABLE place_door (
  place_id    INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  to_depth    TEXT NOT NULL CHECK (to_depth IN ('surface', 'high', 'underground')),
  to_place_id INTEGER REFERENCES place(id) ON DELETE SET NULL,
  note        TEXT,
  PRIMARY KEY (place_id, to_depth)
);

-- Morning check-in: how many dreams you remembered after a night, even none, so recall can be followed over time.
CREATE TABLE IF NOT EXISTS night_log (
  id             INTEGER PRIMARY KEY,
  morning        TEXT NOT NULL UNIQUE CHECK (morning = date(morning)),  -- the morning you woke up
  recalled       INTEGER NOT NULL DEFAULT 0 CHECK (recalled >= 0),        -- dreams remembered (whole or partly)
  fragments      INTEGER NOT NULL DEFAULT 0 CHECK (fragments >= 0),       -- of those, only a fragment or a feeling
  sleep_quality  INTEGER CHECK (sleep_quality IS NULL OR sleep_quality BETWEEN 1 AND 5),
  hours          REAL CHECK (hours IS NULL OR (hours >= 0 AND hours <= 24)),
  intention      INTEGER NOT NULL DEFAULT 0 CHECK (intention IN (0, 1)),  -- set the intention to remember last night
  note           TEXT,
  bedtime        TEXT CHECK (bedtime IS NULL OR bedtime GLOB '[0-2][0-9]:[0-5][0-9]'),  -- when you went to bed (v11)
  habits_logged  INTEGER NOT NULL DEFAULT 0 CHECK (habits_logged IN (0, 1)),  -- the evening was filled in, so a habit not listed means "not done"
  morning_done   INTEGER NOT NULL DEFAULT 1 CHECK (morning_done IN (0, 1)),  -- 0: only the evening is in so far, the morning check-in is still to come (v12)
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The evening before a night (v11): dinner, tea, a herb or a stone under the pillow, meditation, alcohol...
-- habit is a term of the 'habit' list; item a term of the list that habit names (tea, meal, pillow_herb, stone).
CREATE TABLE IF NOT EXISTS night_habit (
  id            INTEGER PRIMARY KEY,
  night_id      INTEGER NOT NULL REFERENCES night_log(id) ON DELETE CASCADE,
  habit_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  item_term_id  INTEGER REFERENCES vocab_term(id),
  at            TEXT CHECK (at IS NULL OR at GLOB '[0-2][0-9]:[0-5][0-9]'),  -- the time, the evening before
  minutes       INTEGER CHECK (minutes IS NULL OR minutes BETWEEN 0 AND 600),
  note          TEXT,                                                       -- in your words: what you ate
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_night_habit_night ON night_habit(night_id);

-- Places that belong together although they sit apart on the map: the same place showing up in different spots
-- in different dreams ('same'), or a dream passage that leads from one straight to the other ('tunnel').
CREATE TABLE IF NOT EXISTS place_link (
  id          INTEGER PRIMARY KEY,
  a_place_id  INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  b_place_id  INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'same' CHECK (kind IN ('same', 'tunnel')),
  note        TEXT,
  a_floor     INTEGER CHECK (a_floor IS NULL OR a_floor BETWEEN -10 AND 10),  -- the floor of a it starts from (NULL = the place as a whole)
  b_floor     INTEGER CHECK (b_floor IS NULL OR b_floor BETWEEN -10 AND 10),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (a_place_id < b_place_id),
  UNIQUE (a_place_id, b_place_id)
);

-- Terrain height for the all-layers view only (the 2D map stays flat): whole blocks of one cell, 1..10 up or
-- -1..-10 down (an abyss), per depth. Flat cells are not stored.
CREATE TABLE IF NOT EXISTS terrain_cell (
  depth TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  x     INTEGER NOT NULL CHECK (x BETWEEN 0 AND 399),
  y     INTEGER NOT NULL CHECK (y BETWEEN 0 AND 399),
  h     INTEGER NOT NULL CHECK (h BETWEEN -10 AND 10 AND h <> 0),
  PRIMARY KEY (depth, x, y)
);

-- Floors inside a place: storeys above the ground floor (1..10) and below it (-1..-10). The ground floor (0) is
-- the place itself. A dream location or a link can point at one floor.
CREATE TABLE IF NOT EXISTS place_floor (
  id         INTEGER PRIMARY KEY,
  place_id   INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  level      INTEGER NOT NULL CHECK (level BETWEEN -10 AND 10 AND level <> 0),
  name       TEXT,                                   -- "Attic", "Basement", "The flooded level"
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (place_id, level)
);

CREATE TRIGGER trg_place_door_other_depth
BEFORE INSERT ON place_door
WHEN NEW.to_depth = (SELECT depth FROM place WHERE id = NEW.place_id)
BEGIN
  SELECT RAISE(ABORT, 'a door must lead to a different depth');
END;

-- Drawn map content: stamps, vector paths, land and water, terrain paint, labels, fog, zones.
CREATE TABLE map_object (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('stamp', 'path', 'land', 'water', 'terrain', 'label', 'fog', 'zone')),
  depth      TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  style      TEXT,                                  -- 'forest', 'river', 'street', 'coastline', ...
  geometry   TEXT NOT NULL CHECK (json_valid(geometry)),  -- points, beziers, polygons in cell units
  props      TEXT CHECK (props IS NULL OR json_valid(props)),
  layer      TEXT NOT NULL DEFAULT 'default',
  z          INTEGER NOT NULL DEFAULT 0,
  place_id   INTEGER REFERENCES place(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_map_object_depth ON map_object(depth, layer, z);

-- ---------------------------------------------------------------------------
-- Dreams
-- ---------------------------------------------------------------------------

CREATE TABLE dream (
  id            INTEGER PRIMARY KEY,
  number        INTEGER UNIQUE,                     -- filled in automatically: #001, #002 ...
  dreamed_on    TEXT NOT NULL CHECK (dreamed_on = date(dreamed_on)),  -- the morning you woke up
  woke_at       TEXT CHECK (woke_at IS NULL OR (time(woke_at) IS NOT NULL AND length(woke_at) IN (5, 8))),  -- HH:MM or HH:MM:SS
  title         TEXT NOT NULL,
  raw_text      TEXT NOT NULL,                      -- your words, never rewritten
  summary       TEXT,
  dream_type    TEXT CHECK (dream_type IN ('loop', 'chat', 'vivid', 'transparent')),
  lucidity      TEXT NOT NULL DEFAULT 'none' CHECK (lucidity IN ('none', 'flicker', 'sustained', 'control')),
  mood          TEXT CHECK (mood IN ('positive', 'neutral', 'negative')),
  vividness     INTEGER CHECK (vividness BETWEEN 1 AND 5),
  recall        INTEGER CHECK (recall BETWEEN 1 AND 5),
  last_of_night INTEGER NOT NULL DEFAULT 0 CHECK (last_of_night IN (0, 1)),
  associations  TEXT,                               -- your associations and waking thoughts
  -- Old dreams remembered later: how exact the date is, the span it could fall in, and the life period it belongs to.
  date_precision TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN ('day', 'month', 'year', 'era')),
  date_from     TEXT CHECK (date_from IS NULL OR date_from = date(date_from)),
  date_to       TEXT CHECK (date_to IS NULL OR date_to = date(date_to)),
  era_event_id  INTEGER REFERENCES life_event(id) ON DELETE SET NULL,
  date_note     TEXT,                               -- "the summer before Colombia", "around age 12"
  recurring     TEXT CHECK (recurring IS NULL OR recurring IN ('few', 'often', 'years')),
  logged_later  INTEGER NOT NULL DEFAULT 0 CHECK (logged_later IN (0, 1)),
  period_seq    INTEGER,                   -- order among old dreams sharing the same span (1 = earliest); NULL = order unknown
  created_by    TEXT NOT NULL DEFAULT 'app' CHECK (created_by IN ('app', 'claude', 'import')),
  updated_by    TEXT NOT NULL DEFAULT 'app' CHECK (updated_by IN ('app', 'claude', 'import')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_dream_date ON dream(dreamed_on);

CREATE TRIGGER trg_dream_number
AFTER INSERT ON dream
WHEN NEW.number IS NULL
BEGIN
  UPDATE dream SET number = (SELECT COALESCE(MAX(number), 0) + 1 FROM dream) WHERE id = NEW.id;
END;

CREATE TRIGGER trg_dream_touch
AFTER UPDATE OF title, raw_text, summary, dream_type, lucidity, mood, vividness, recall,
                last_of_night, associations, dreamed_on, woke_at ON dream
BEGIN
  UPDATE dream SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Where a dream happened. Either rough (just a quadrant around the birth house, logged in the
-- morning) or exact (a region, a place or a cell, placed later). A dream can have several.
-- Quadrants: NW, NE, SE, SW around the origin; C = at or right around the birth house.
CREATE TABLE dream_location (
  id          INTEGER PRIMARY KEY,
  dream_id    INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  depth       TEXT NOT NULL CHECK (depth IN ('surface', 'high', 'underground')),
  quadrant    TEXT CHECK (quadrant IN ('NW', 'NE', 'SE', 'SW', 'C')),  -- what you said in the morning; kept after placing
  region_id   INTEGER REFERENCES region(id) ON DELETE SET NULL,
  place_id    INTEGER REFERENCES place(id) ON DELETE SET NULL,
  cell_x      INTEGER CHECK (cell_x BETWEEN 0 AND 399),
  cell_y      INTEGER CHECK (cell_y BETWEEN 0 AND 399),
  placed_at   TEXT,                                  -- when it was refined from rough to exact
  is_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  assigned_by TEXT NOT NULL DEFAULT 'me' CHECK (assigned_by IN ('me', 'claude')),
  note        TEXT,                                  -- rough hints: "far, past the river"
  floor       INTEGER CHECK (floor IS NULL OR floor BETWEEN -10 AND 10),  -- inside a place: 0 ground, 1.. up, -1.. down
  CHECK (quadrant IS NOT NULL OR region_id IS NOT NULL OR place_id IS NOT NULL OR (cell_x IS NOT NULL AND cell_y IS NOT NULL)),
  CHECK ((cell_x IS NULL) = (cell_y IS NULL))
);

-- Stamp placed_at when a rough location gets an exact position.
CREATE TRIGGER trg_dream_location_placed
AFTER UPDATE OF region_id, place_id, cell_x, cell_y ON dream_location
WHEN NEW.placed_at IS NULL
 AND (NEW.region_id IS NOT NULL OR NEW.place_id IS NOT NULL OR NEW.cell_x IS NOT NULL)
BEGIN
  UPDATE dream_location SET placed_at = datetime('now') WHERE id = NEW.id;
END;
CREATE INDEX ix_dream_location_dream ON dream_location(dream_id);
CREATE INDEX ix_dream_location_region ON dream_location(region_id);
CREATE INDEX ix_dream_location_place ON dream_location(place_id);
CREATE INDEX ix_dream_location_cell ON dream_location(depth, cell_x, cell_y);

-- Tags from the vocabularies: themes, motifs, feelings, HVdC settings, activities, objects, emotions, striving.
CREATE TABLE dream_tag (
  dream_id    INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  term_id     INTEGER NOT NULL REFERENCES vocab_term(id),
  assigned_by TEXT NOT NULL DEFAULT 'me' CHECK (assigned_by IN ('me', 'claude')),
  note        TEXT,
  PRIMARY KEY (dream_id, term_id)
);
CREATE INDEX ix_dream_tag_term ON dream_tag(term_id);

CREATE TRIGGER trg_dream_tag_valid
BEFORE INSERT ON dream_tag
BEGIN
  SELECT RAISE(ABORT, 'dream_tag term must be an active term')
  WHERE (SELECT status FROM vocab_term WHERE id = NEW.term_id) IS NOT 'active';
  SELECT RAISE(ABORT, 'dream_tag term is from a list that cannot be used as a tag')
  WHERE (SELECT list_id FROM vocab_term WHERE id = NEW.term_id) NOT IN
        ('theme', 'motif', 'feeling', 'hvdc_setting_location', 'hvdc_setting_familiarity',
         'hvdc_activity', 'hvdc_striving', 'hvdc_emotion', 'hvdc_object');
END;

-- Characters in a dream (HVdC: number, gender, identity, age).
CREATE TABLE dream_character (
  id               INTEGER PRIMARY KEY,
  dream_id         INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  label            TEXT,                            -- "the ferryman", "my old teacher"
  person_id        INTEGER REFERENCES person(id) ON DELETE SET NULL,
  identity_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  gender           TEXT CHECK (gender IN ('M', 'F', 'I', 'J')),
  age              TEXT NOT NULL DEFAULT 'A' CHECK (age IN ('A', 'T', 'C', 'B')),
  is_group         INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1)),
  is_dead          INTEGER NOT NULL DEFAULT 0 CHECK (is_dead IN (0, 1)),
  is_imaginary     INTEGER NOT NULL DEFAULT 0 CHECK (is_imaginary IN (0, 1)),
  metamorphosis    TEXT,                            -- "turned into a dog"
  assigned_by      TEXT NOT NULL DEFAULT 'me' CHECK (assigned_by IN ('me', 'claude'))
);
CREATE INDEX ix_dream_character_dream ON dream_character(dream_id);

CREATE TRIGGER trg_dream_character_identity
BEFORE INSERT ON dream_character
WHEN (SELECT list_id FROM vocab_term WHERE id = NEW.identity_term_id) IS NOT 'hvdc_character_identity'
BEGIN
  SELECT RAISE(ABORT, 'identity_term_id must be an hvdc_character_identity term');
END;

-- Social interactions (HVdC aggression, friendliness, sexuality) with the dreamer's role.
CREATE TABLE dream_interaction (
  id           INTEGER PRIMARY KEY,
  dream_id     INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  type_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  dreamer_role TEXT NOT NULL CHECK (dreamer_role IN ('initiator', 'recipient', 'mutual', 'witness')),
  character_id INTEGER REFERENCES dream_character(id) ON DELETE SET NULL,
  note         TEXT,
  assigned_by  TEXT NOT NULL DEFAULT 'me' CHECK (assigned_by IN ('me', 'claude'))
);

CREATE TRIGGER trg_dream_interaction_type
BEFORE INSERT ON dream_interaction
WHEN (SELECT list_id FROM vocab_term WHERE id = NEW.type_term_id) IS NOT 'hvdc_interaction'
BEGIN
  SELECT RAISE(ABORT, 'type_term_id must be an hvdc_interaction term');
END;

-- How a place looked in a given dream ("the pit had water instead of machines").
CREATE TABLE place_version (
  id          INTEGER PRIMARY KEY,
  place_id    INTEGER NOT NULL REFERENCES place(id) ON DELETE CASCADE,
  dream_id    INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  is_change   INTEGER NOT NULL DEFAULT 0 CHECK (is_change IN (0, 1)),
  UNIQUE (place_id, dream_id)
);

CREATE TABLE sketch (
  id         INTEGER PRIMARY KEY,
  dream_id   INTEGER NOT NULL REFERENCES dream(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('drawing', 'photo')),
  file_path  TEXT,                                  -- relative to the data folder
  vector     TEXT CHECK (vector IS NULL OR json_valid(vector)),  -- strokes drawn in the app
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (file_path IS NOT NULL OR vector IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- Life events
-- ---------------------------------------------------------------------------

CREATE TABLE life_event (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL DEFAULT 'period' CHECK (kind IN ('period', 'event', 'change')),
  starts_on  TEXT NOT NULL CHECK (starts_on = date(starts_on)),
  ends_on    TEXT CHECK (ends_on IS NULL OR (ends_on = date(ends_on) AND ends_on >= starts_on)),
  title      TEXT NOT NULL,
  note       TEXT,
  created_by TEXT NOT NULL DEFAULT 'app' CHECK (created_by IN ('app', 'claude', 'import')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_life_event_dates ON life_event(starts_on, ends_on);

-- ---------------------------------------------------------------------------
-- Triplets: life area - quality - feeling, for a dream or a life event
-- ---------------------------------------------------------------------------

CREATE TABLE triplet (
  id              INTEGER PRIMARY KEY,
  dream_id        INTEGER REFERENCES dream(id) ON DELETE CASCADE,
  life_event_id   INTEGER REFERENCES life_event(id) ON DELETE CASCADE,
  area_term_id    INTEGER NOT NULL REFERENCES vocab_term(id),
  quality_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  feeling_term_id INTEGER NOT NULL REFERENCES vocab_term(id),
  assigned_by     TEXT NOT NULL DEFAULT 'me' CHECK (assigned_by IN ('me', 'claude')),
  CHECK ((dream_id IS NULL) <> (life_event_id IS NULL))
);
CREATE INDEX ix_triplet_dream ON triplet(dream_id);
CREATE INDEX ix_triplet_life ON triplet(life_event_id);
CREATE INDEX ix_triplet_area ON triplet(area_term_id);

CREATE TRIGGER trg_triplet_valid
BEFORE INSERT ON triplet
BEGIN
  SELECT RAISE(ABORT, 'triplet area must be an active life_area term')
  WHERE (SELECT list_id || '/' || status FROM vocab_term WHERE id = NEW.area_term_id) IS NOT 'life_area/active';
  SELECT RAISE(ABORT, 'triplet quality must be an active quality term')
  WHERE (SELECT list_id || '/' || status FROM vocab_term WHERE id = NEW.quality_term_id) IS NOT 'quality/active';
  SELECT RAISE(ABORT, 'triplet feeling must be an active feeling term')
  WHERE (SELECT list_id || '/' || status FROM vocab_term WHERE id = NEW.feeling_term_id) IS NOT 'feeling/active';
END;

-- ---------------------------------------------------------------------------
-- Audit log: every change to dreams and life events, and who made it
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id        INTEGER PRIMARY KEY,
  at        TEXT NOT NULL DEFAULT (datetime('now')),
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  table_name TEXT NOT NULL,
  row_id    INTEGER,
  details   TEXT
);

CREATE TRIGGER trg_audit_dream_insert AFTER INSERT ON dream
BEGIN
  INSERT INTO audit_log(actor, action, table_name, row_id, details)
  VALUES (NEW.created_by, 'insert', 'dream', NEW.id, NEW.title);
END;
CREATE TRIGGER trg_audit_dream_update AFTER UPDATE OF raw_text, title, mood, dream_type, lucidity ON dream
BEGIN
  INSERT INTO audit_log(actor, action, table_name, row_id, details)
  VALUES (NEW.updated_by, 'update', 'dream', NEW.id, NEW.title);
END;
CREATE TRIGGER trg_audit_dream_delete AFTER DELETE ON dream
BEGIN
  INSERT INTO audit_log(actor, action, table_name, row_id, details)
  VALUES ('app', 'delete', 'dream', OLD.id, OLD.title);
END;
CREATE TRIGGER trg_audit_life_insert AFTER INSERT ON life_event
BEGIN
  INSERT INTO audit_log(actor, action, table_name, row_id, details)
  VALUES (NEW.created_by, 'insert', 'life_event', NEW.id, NEW.title);
END;

-- ---------------------------------------------------------------------------
-- Views for the map modes
-- ---------------------------------------------------------------------------

-- The origin: the house you were born in. Read straight from the birth house marker, so the quadrants
-- always follow the house (an older version kept a copy in meta, which an undo could wipe). Grid centre if missing.
CREATE VIEW v_origin AS
SELECT COALESCE((SELECT p.x FROM place p JOIN vocab_term k ON k.id = p.kind_term_id
                  WHERE k.list_id = 'place_kind' AND k.code = 'birth_house' ORDER BY p.id LIMIT 1), 200.0) AS ox,
       COALESCE((SELECT p.y FROM place p JOIN vocab_term k ON k.id = p.kind_term_id
                  WHERE k.list_id = 'place_kind' AND k.code = 'birth_house' ORDER BY p.id LIMIT 1), 200.0) AS oy;

-- Quadrant of any cell around the origin (north up: smaller y is north). Within 2 cells = C.
-- Regions may overlap, so a place can sit in several. place.region_id keeps the smallest (most specific) one;
-- this view lists all of them.
CREATE VIEW IF NOT EXISTS v_place_region AS
SELECT p.id AS place_id, rc.region_id,
       (SELECT COUNT(*) FROM region_cell c2 WHERE c2.region_id = rc.region_id) AS region_cells
  FROM place p
  JOIN region_cell rc ON rc.x = CAST(p.x AS INTEGER) AND rc.y = CAST(p.y AS INTEGER)
  JOIN region r ON r.id = rc.region_id AND r.depth = p.depth;

CREATE VIEW v_location_quadrant AS
SELECT dl.id AS location_id, dl.dream_id, dl.quadrant AS said_quadrant,
       CASE
         WHEN pos.x IS NULL THEN NULL
         WHEN abs(pos.x - o.ox) <= 2 AND abs(pos.y - o.oy) <= 2 THEN 'C'
         WHEN pos.y < o.oy AND pos.x < o.ox THEN 'NW'
         WHEN pos.y < o.oy THEN 'NE'
         WHEN pos.x < o.ox THEN 'SW'
         ELSE 'SE'
       END AS placed_quadrant
  FROM dream_location dl
  CROSS JOIN v_origin o
  LEFT JOIN (
    SELECT dl2.id,
           COALESCE(dl2.cell_x + 0.5, p.x, (SELECT AVG(x) + 0.5 FROM region_cell WHERE region_id = dl2.region_id)) AS x,
           COALESCE(dl2.cell_y + 0.5, p.y, (SELECT AVG(y) + 0.5 FROM region_cell WHERE region_id = dl2.region_id)) AS y
      FROM dream_location dl2 LEFT JOIN place p ON p.id = dl2.place_id
  ) pos ON pos.id = dl.id;

-- The "to place" inbox: rough locations still waiting for an exact position.
CREATE VIEW v_to_place AS
SELECT d.id AS dream_id, d.number, d.dreamed_on, d.title, dl.id AS location_id,
       dl.depth, dl.quadrant, dl.note
  FROM dream_location dl JOIN dream d ON d.id = dl.dream_id
 WHERE dl.region_id IS NULL AND dl.place_id IS NULL AND dl.cell_x IS NULL
 ORDER BY d.dreamed_on DESC;

-- Placed somewhere other than the quadrant you said in the morning (worth a second look).
CREATE VIEW v_quadrant_mismatch AS
SELECT * FROM v_location_quadrant
 WHERE said_quadrant IS NOT NULL AND placed_quadrant IS NOT NULL AND said_quadrant <> placed_quadrant;

-- Quadrant mode: works from day one, before anything is placed exactly.
CREATE VIEW v_quadrant_summary AS
SELECT dl.depth, COALESCE(lq.placed_quadrant, dl.quadrant) AS quadrant,
       COUNT(DISTINCT d.id) AS dreams,
       SUM(d.mood = 'positive') AS positive,
       SUM(d.mood = 'neutral')  AS neutral,
       SUM(d.mood = 'negative') AS negative,
       SUM(d.lucidity <> 'none') AS lucid
  FROM dream_location dl
  JOIN dream d ON d.id = dl.dream_id
  JOIN v_location_quadrant lq ON lq.location_id = dl.id
 WHERE COALESCE(lq.placed_quadrant, dl.quadrant) IS NOT NULL
 GROUP BY dl.depth, COALESCE(lq.placed_quadrant, dl.quadrant);

-- Every cell each dream touches, at its depth (region -> its cells, place -> its cell, cell -> itself).
CREATE VIEW v_dream_cell AS
SELECT DISTINCT dream_id, depth, x, y FROM (
  SELECT dl.dream_id, dl.depth, dl.cell_x AS x, dl.cell_y AS y
    FROM dream_location dl WHERE dl.cell_x IS NOT NULL
  UNION ALL
  SELECT dl.dream_id, dl.depth, rc.x, rc.y
    FROM dream_location dl JOIN region_cell rc ON rc.region_id = dl.region_id
  UNION ALL
  SELECT dl.dream_id, dl.depth, CAST(p.x AS INTEGER), CAST(p.y AS INTEGER)
    FROM dream_location dl JOIN place p ON p.id = dl.place_id
);

-- Mood mode: dream counts per cell.
CREATE VIEW v_cell_mood AS
SELECT c.depth, c.x, c.y,
       COUNT(*) AS dreams,
       SUM(d.mood = 'positive') AS positive,
       SUM(d.mood = 'neutral')  AS neutral,
       SUM(d.mood = 'negative') AS negative
  FROM v_dream_cell c JOIN dream d ON d.id = c.dream_id
 GROUP BY c.depth, c.x, c.y;

-- Themes mode: how often each theme appears per cell.
CREATE VIEW v_cell_theme AS
SELECT c.depth, c.x, c.y, t.code AS theme, t.label, COUNT(*) AS dreams
  FROM v_dream_cell c
  JOIN dream_tag dt ON dt.dream_id = c.dream_id
  JOIN vocab_term t ON t.id = dt.term_id AND t.list_id = 'theme'
 GROUP BY c.depth, c.x, c.y, t.code;

-- Feelings mode: core feeling per cell (secondary feelings roll up to their core feeling).
CREATE VIEW v_cell_core_feeling AS
SELECT c.depth, c.x, c.y, COALESCE(p.code, t.code) AS core_feeling, COUNT(*) AS mentions
  FROM v_dream_cell c
  JOIN dream_tag dt ON dt.dream_id = c.dream_id
  JOIN vocab_term t ON t.id = dt.term_id AND t.list_id = 'feeling'
  LEFT JOIN vocab_term p ON p.id = t.parent_id
 GROUP BY c.depth, c.x, c.y, COALESCE(p.code, t.code);

-- Lucidity mode.
CREATE VIEW v_cell_lucidity AS
SELECT c.depth, c.x, c.y,
       COUNT(*) AS dreams,
       SUM(d.lucidity <> 'none') AS lucid_dreams
  FROM v_dream_cell c JOIN dream d ON d.id = c.dream_id
 GROUP BY c.depth, c.x, c.y;

-- Region summary for the inspector panel.
CREATE VIEW v_region_summary AS
SELECT r.id AS region_id, r.name, r.depth,
       COUNT(DISTINCT dl.dream_id) AS dreams,
       SUM(d.mood = 'positive') AS positive,
       SUM(d.mood = 'neutral')  AS neutral,
       SUM(d.mood = 'negative') AS negative,
       MIN(d.dreamed_on) AS first_dream,
       MAX(d.dreamed_on) AS last_dream
  FROM region r
  LEFT JOIN dream_location dl ON dl.region_id = r.id
  LEFT JOIN dream d ON d.id = dl.dream_id
 GROUP BY r.id;

-- Life overlay: which life events overlap each dream's date.
CREATE VIEW v_dream_life_event AS
SELECT d.id AS dream_id, le.id AS life_event_id
  FROM dream d
  JOIN life_event le
    ON (d.era_event_id = le.id)
    OR (d.era_event_id IS NULL
        AND COALESCE(d.date_from, d.dreamed_on) <= COALESCE(le.ends_on, le.starts_on)
        AND COALESCE(d.date_to, d.dreamed_on) >= le.starts_on);

-- Readable triplets.
CREATE VIEW v_triplet AS
SELECT tr.id, tr.dream_id, tr.life_event_id,
       a.label || ' - ' || q.label || ' - ' || f.label AS triplet,
       a.code AS area, q.code AS quality, f.code AS feeling,
       COALESCE(fp.code, f.code) AS core_feeling,
       tr.assigned_by
  FROM triplet tr
  JOIN vocab_term a ON a.id = tr.area_term_id
  JOIN vocab_term q ON q.id = tr.quality_term_id
  JOIN vocab_term f ON f.id = tr.feeling_term_id
  LEFT JOIN vocab_term fp ON fp.id = f.parent_id;
