// Builds a throwaway test database, fills it with sample data and checks the rules.
// Usage: node scripts/test-db.mjs   (never touches data/dream-atlas.db)

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'dream-atlas-test-'));
const dbPath = join(dir, 'test.db');
execFileSync(process.execPath, ['--no-warnings', join(root, 'scripts', 'init-db.mjs'), dbPath], { stdio: 'ignore' });

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON;');

let passed = 0, failed = 0;
const ok = (name, cond) => { if (cond) { passed++; console.log(`  ok    ${name}`); } else { failed++; console.log(`  FAIL  ${name}`); } };
const rejects = (name, fn, msg) => {
  try { fn(); failed++; console.log(`  FAIL  ${name} (was accepted)`); }
  catch (e) { const good = !msg || e.message.includes(msg); good ? passed++ : failed++; console.log(`  ${good ? 'ok  ' : 'FAIL'}  ${name}${good ? '' : ' -> ' + e.message}`); }
};
const term = (list, code) => {
  const r = db.prepare('SELECT id FROM vocab_term WHERE list_id = ? AND code = ?').get(list, code);
  if (!r) throw new Error(`missing term ${list}/${code}`);
  return r.id;
};
const run = (sql, ...p) => db.prepare(sql).run(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);

console.log('Vocabulary');
ok('feelings: 6 core + 36 secondary', get("SELECT COUNT(*) n FROM vocab_term WHERE list_id='feeling' AND parent_id IS NULL").n === 6
  && get("SELECT COUNT(*) n FROM vocab_term WHERE list_id='feeling' AND parent_id IS NOT NULL").n === 36);
ok('TDQ: 55 motifs', get("SELECT COUNT(*) n FROM vocab_term WHERE list_id='motif'").n === 55);
ok('life areas roll up to 4 WHOQOL domains', get("SELECT COUNT(*) n FROM vocab_term WHERE list_id='life_area' AND parent_id IS NULL").n === 4);

console.log('Map');
const kind = c => term('place_kind', c);
const nightmare = run("INSERT INTO region(name, depth, color) VALUES ('Nightmare land', 'surface', '#6B1F2A')").lastInsertRowid;
for (let x = 8; x <= 11; x++) for (let y = 10; y <= 13; y++) run('INSERT INTO region_cell VALUES (?, ?, ?)', nightmare, x, y);
const city = run("INSERT INTO region(name, depth) VALUES ('The City', 'surface')").lastInsertRowid;
for (let x = 14; x <= 18; x++) for (let y = 5; y <= 8; y++) run('INSERT INTO region_cell VALUES (?, ?, ?)', city, x, y);
const station = run("INSERT INTO place(name, kind_term_id, depth, x, y, region_id) VALUES ('Stadium Station', ?, 'surface', 11.2, 4.1, NULL)", kind('station')).lastInsertRowid;
const platform = run("INSERT INTO place(name, kind_term_id, depth, x, y) VALUES ('Platform -2', ?, 'underground', 11.2, 4.1)", kind('room')).lastInsertRowid;
run("INSERT INTO place_door VALUES (?, 'underground', ?, 'stairs behind the stands')", station, platform);
run("INSERT INTO place_door VALUES (?, 'high', NULL, 'roof of the stands')", station);
const pit = run("INSERT INTO place(name, kind_term_id, depth, x, y, region_id) VALUES ('Industrial pit', ?, 'surface', 9.5, 12.5, ?)", kind('warehouse'), nightmare).lastInsertRowid;
run(`INSERT INTO map_object(kind, depth, style, geometry) VALUES ('path', 'surface', 'river', ?)`,
    JSON.stringify({ type: 'bezier', points: [[4.4, 0], [3.5, 2.7, 5.1, 4.7, 4.1, 7.2]] }));
ok('station has 2 doors', get('SELECT COUNT(*) n FROM place_door WHERE place_id = ?', station).n === 2);
rejects('door to the same depth is refused', () => run("INSERT INTO place_door VALUES (?, 'surface', NULL, NULL)", pit), 'different depth');
rejects('cell outside the 400 grid is refused', () => run('INSERT INTO region_cell VALUES (?, 400, 1)', city));
rejects('place kind from another list is refused', () => run("INSERT INTO place(name, kind_term_id, depth, x, y) VALUES ('X', ?, 'surface', 1, 1)", term('theme', 'nightmare')), 'place_kind');
rejects('bad geometry JSON is refused', () => run("INSERT INTO map_object(kind, depth, geometry) VALUES ('stamp', 'surface', 'not json')"));

console.log('Dreams');
const addDream = (date, title, mood, type, lucidity = 'none', by = 'claude') =>
  run(`INSERT INTO dream(dreamed_on, title, raw_text, mood, dream_type, lucidity, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, date, title, `Sample text for ${title}`, mood, type, lucidity, by, by).lastInsertRowid;

const d1 = addDream('2026-11-27', 'Green doors again', 'negative', 'loop');
run("INSERT INTO dream_location(dream_id, depth, region_id, is_primary, assigned_by) VALUES (?, 'surface', ?, 1, 'claude')", d1, nightmare);
for (const [l, c] of [['theme', 'nightmare'], ['motif', 'tdq08'], ['feeling', 'anxious'], ['hvdc_setting_location', 'I'], ['hvdc_setting_familiarity', 'D']])
  run("INSERT INTO dream_tag(dream_id, term_id, assigned_by) VALUES (?, ?, 'claude')", d1, term(l, c));
run('INSERT INTO triplet(dream_id, area_term_id, quality_term_id, feeling_term_id, assigned_by) VALUES (?, ?, ?, ?, ?)',
    d1, term('life_area', 'work'), term('quality', 'stuck'), term('feeling', 'helpless'), 'claude');

const d2 = addDream('2026-11-29', 'Train under the stadium', 'positive', 'vivid', 'flicker', 'app');
run("INSERT INTO dream_location(dream_id, depth, place_id, is_primary) VALUES (?, 'surface', ?, 1)", d2, station);
run("INSERT INTO dream_location(dream_id, depth, place_id) VALUES (?, 'underground', ?)", d2, platform);
for (const [l, c] of [['theme', 'adventure'], ['theme', 'lucid'], ['feeling', 'excited']])
  run('INSERT INTO dream_tag(dream_id, term_id) VALUES (?, ?)', d2, term(l, c));
const ferryman = run("INSERT INTO dream_character(dream_id, label, identity_term_id, gender) VALUES (?, 'the conductor', ?, 'M')", d2, term('hvdc_character_identity', 'O')).lastInsertRowid;
run("INSERT INTO dream_interaction(dream_id, type_term_id, dreamer_role, character_id) VALUES (?, ?, 'recipient', ?)", d2, term('hvdc_interaction', 'FRD'), ferryman);
run('INSERT INTO triplet(dream_id, area_term_id, quality_term_id, feeling_term_id) VALUES (?, ?, ?, ?)',
    d2, term('life_area', 'learning'), term('quality', 'new'), term('feeling', 'hopeful'));

const d3 = addDream('2026-11-30', 'Ferry from the pit', 'positive', 'vivid');
run("INSERT INTO dream_location(dream_id, depth, place_id) VALUES (?, 'surface', ?)", d3, pit);
run("INSERT INTO dream_location(dream_id, depth, cell_x, cell_y) VALUES (?, 'surface', 9, 14)", d3);
run("INSERT INTO place_version(place_id, dream_id, description, is_change) VALUES (?, ?, 'water instead of machines', 1)", pit, d3);
run('INSERT INTO dream_tag(dream_id, term_id) VALUES (?, ?)', d3, term('theme', 'exploration'));

ok('dream numbers assigned 1, 2, 3', all('SELECT number FROM dream ORDER BY id').map(r => r.number).join() === '1,2,3');
ok('raw text kept', get('SELECT raw_text FROM dream WHERE id = ?', d1).raw_text.startsWith('Sample text'));
rejects('location with nothing set is refused', () => run("INSERT INTO dream_location(dream_id, depth) VALUES (?, 'surface')", d1));
rejects('half a cell (x without y) is refused', () => run("INSERT INTO dream_location(dream_id, depth, cell_x) VALUES (?, 'surface', 3)", d1));
rejects('mood outside positive/neutral/negative is refused', () => addDream('2026-11-30', 'x', 'great', 'vivid'));
rejects('impossible date is refused', () => addDream('2026-02-30', 'x', 'neutral', 'vivid'));
rejects('tag from a non-tag list is refused', () => run('INSERT INTO dream_tag(dream_id, term_id) VALUES (?, ?)', d1, term('life_area', 'work')), 'cannot be used as a tag');
rejects('triplet with lists swapped is refused', () => run('INSERT INTO triplet(dream_id, area_term_id, quality_term_id, feeling_term_id) VALUES (?, ?, ?, ?)',
    d1, term('quality', 'hard'), term('life_area', 'work'), term('feeling', 'hopeful')), 'life_area');
rejects('triplet on both a dream and a life event is refused', () => {
  const le = run("INSERT INTO life_event(starts_on, title) VALUES ('2026-11-01', 'x')").lastInsertRowid;
  run('INSERT INTO triplet(dream_id, life_event_id, area_term_id, quality_term_id, feeling_term_id) VALUES (?, ?, ?, ?, ?)',
      d1, le, term('life_area', 'work'), term('quality', 'hard'), term('feeling', 'hopeful'));
});
rejects('character identity from another list is refused', () => run('INSERT INTO dream_character(dream_id, identity_term_id) VALUES (?, ?)', d1, term('feeling', 'sad')), 'hvdc_character_identity');

console.log('Quadrants and the to-place inbox');
ok('birth house sits at the origin', get("SELECT x, y FROM place WHERE name = 'Birth house'").x === 200);
const q1 = addDream('2026-11-30', 'Quick morning log', 'neutral', 'vivid');
const loc1 = run("INSERT INTO dream_location(dream_id, depth, quadrant, note, assigned_by) VALUES (?, 'surface', 'NE', 'far, near the coast', 'claude')", q1).lastInsertRowid;
const q2 = addDream('2026-11-30', 'Second quick log', 'positive', 'chat');
const loc2 = run("INSERT INTO dream_location(dream_id, depth, quadrant) VALUES (?, 'surface', 'SW')", q2).lastInsertRowid;
const q3 = addDream('2026-11-30', 'At the old house', 'positive', 'vivid');
run("INSERT INTO dream_location(dream_id, depth, quadrant) VALUES (?, 'surface', 'C')", q3);
ok('a quadrant alone is enough to log a dream', get('SELECT COUNT(*) n FROM dream_location WHERE id = ?', loc1).n === 1);
ok('rough dreams land in the to-place inbox', all('SELECT dream_id FROM v_to_place').length === 3);
ok('quadrant mode works before placing', get("SELECT dreams FROM v_quadrant_summary WHERE depth = 'surface' AND quadrant = 'NE'").dreams === 1);
rejects('an unknown quadrant is refused', () => run("INSERT INTO dream_location(dream_id, depth, quadrant) VALUES (?, 'surface', 'N')", q1));
run('UPDATE dream_location SET cell_x = 250, cell_y = 150 WHERE id = ?', loc1);
ok('placing it later stamps placed_at and keeps the morning quadrant',
   get('SELECT placed_at IS NOT NULL p, quadrant FROM dream_location WHERE id = ?', loc1).p === 1
   && get('SELECT quadrant FROM dream_location WHERE id = ?', loc1).quadrant === 'NE');
ok('placed dream leaves the inbox', all('SELECT dream_id FROM v_to_place').length === 2);
ok('cell (250,150) computes as NE', get('SELECT placed_quadrant FROM v_location_quadrant WHERE location_id = ?', loc1).placed_quadrant === 'NE');
run('UPDATE dream_location SET cell_x = 260, cell_y = 120 WHERE id = ?', loc2);
ok('placed in a different quadrant than said is flagged', get('SELECT COUNT(*) n FROM v_quadrant_mismatch WHERE location_id = ?', loc2).n === 1);
ok('existing sample places in the north-west count as NW', get("SELECT placed_quadrant FROM v_location_quadrant WHERE dream_id = ? AND placed_quadrant IS NOT NULL LIMIT 1", d1).placed_quadrant === 'NW');

console.log('Vocabulary rules');
rejects('Claude cannot add an active term', () => run("INSERT INTO vocab_term(list_id, code, label, origin, status) VALUES ('theme', 'heist', 'Heist', 'claude', 'active')"), 'proposed');
const proposed = run("INSERT INTO vocab_term(list_id, code, label, origin, status) VALUES ('theme', 'heist', 'Heist', 'claude', 'proposed')").lastInsertRowid;
rejects('a proposed term cannot be used as a tag', () => run('INSERT INTO dream_tag(dream_id, term_id) VALUES (?, ?)', d1, proposed), 'active');
run("UPDATE vocab_term SET status = 'active' WHERE id = ?", proposed);
run('INSERT INTO dream_tag(dream_id, term_id) VALUES (?, ?)', d3, proposed);
ok('after approval the term works', get('SELECT COUNT(*) n FROM dream_tag WHERE term_id = ?', proposed).n === 1);
rejects('closed lists refuse new terms', () => run("INSERT INTO vocab_term(list_id, code, label, origin, status) VALUES ('hvdc_emotion', 'xx', 'X', 'me', 'active')"), 'closed');

console.log('Life events');
const crunch = run("INSERT INTO life_event(kind, starts_on, ends_on, title, created_by) VALUES ('period', '2026-11-20', '2026-11-29', 'Deadline crunch', 'claude')").lastInsertRowid;
run('INSERT INTO triplet(life_event_id, area_term_id, quality_term_id, feeling_term_id) VALUES (?, ?, ?, ?)',
    crunch, term('life_area', 'work'), term('quality', 'hard'), term('feeling', 'hopeful'));
rejects('end before start is refused', () => run("INSERT INTO life_event(starts_on, ends_on, title) VALUES ('2026-11-10', '2026-11-01', 'x')"));
ok('life overlay links the crunch to dreams #1 and #2',
   all('SELECT dream_id FROM v_dream_life_event WHERE life_event_id = ? ORDER BY dream_id', crunch).map(r => r.dream_id).join() === `${d1},${d2}`);

console.log('Map modes');
const cell = get("SELECT * FROM v_cell_mood WHERE depth = 'surface' AND x = 9 AND y = 12");
ok('mood mode: cell J13 has 1 negative (region) + 1 positive (pit place)', cell && cell.negative === 1 && cell.positive === 1);
ok('themes mode: nightmare covers all 16 region cells', get("SELECT COUNT(*) n FROM v_cell_theme WHERE theme = 'nightmare'").n === 16);
ok('feelings roll up: anxious -> scared', get("SELECT core_feeling FROM v_cell_core_feeling WHERE x = 8 AND y = 10").core_feeling === 'scared');
ok('lucidity mode counts the station dream', get("SELECT lucid_dreams FROM v_cell_lucidity WHERE depth = 'surface' AND x = 11 AND y = 4").lucid_dreams === 1);
ok('underground is counted separately', get("SELECT COUNT(*) n FROM v_dream_cell WHERE depth = 'underground'").n === 1);
const reg = get("SELECT * FROM v_region_summary WHERE name = 'Nightmare land'");
ok('region summary: 1 dream, negative', reg.dreams === 1 && reg.negative === 1);
console.log('  sample triplets:', all('SELECT triplet, assigned_by FROM v_triplet').map(r => `${r.triplet} (${r.assigned_by})`).join(' | '));

console.log('Audit');
ok('audit log records who created each dream', all("SELECT actor FROM audit_log WHERE table_name = 'dream' AND action = 'insert' ORDER BY row_id LIMIT 3").map(r => r.actor).join() === 'claude,app,claude');
run("UPDATE dream SET mood = 'neutral', updated_by = 'app' WHERE id = ?", d1);
ok('edits are logged', get("SELECT COUNT(*) n FROM audit_log WHERE action = 'update'").n === 1);
run('DELETE FROM dream WHERE id = ?', d3);
ok('deleting a dream removes its tags and locations', get('SELECT COUNT(*) n FROM dream_tag WHERE dream_id = ?', d3).n === 0
   && get('SELECT COUNT(*) n FROM dream_location WHERE dream_id = ?', d3).n === 0);

db.close();
rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
