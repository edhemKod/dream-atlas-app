// Checks the evening before a night (bedtime and habits) and the habit comparison: node --no-warnings test/habits.test.mjs
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';
import { migrate } from '../core/create.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const driver = await loadDriver();
const dir = mkdtempSync(join(tmpdir(), 'atlas-h-'));
const s = new AtlasStore(join(dir, 'a.db'), join(here, '..', 'db'), driver);
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };
const throws = (fn, re, name) => { try { fn(); ok(false, name); } catch (e) { ok(re.test(e.message), name + ' -> ' + e.message); } };

ok(s.vocab('habit').length === 8 && s.vocab('tea').some(t => t.code === 'mugwort') && s.vocab('stone').some(t => t.code === 'amethyst'), 'habit vocabularies loaded');
ok(s.vocab('habit').find(h => h.code === 'tea').attrs.items === 'tea', 'tea habit knows its list');

// a full evening
let n = s.saveNight({ morning: '2026-12-02', recalled: 2, bedtime: '23:40', habits: [
  { habit: 'dinner', item: 'light', at: '19:30', note: 'salata i jaja' },
  { habit: 'tea', item: 'mugwort', at: '21:00' }, { habit: 'tea', item: 'Chamomile', at: '22.15' },
  { habit: 'pillow_stone', item: 'amethyst' }, { habit: 'meditation', at: '21:30', minutes: 15 }, { habit: 'screens' }] });
ok(n.bedtime === '23:40' && n.habits_logged && n.habits.length === 6, 'evening saved with the night');
ok(n.habits.find(h => h.item === 'chamomile').at === '22:15', 'time 22.15 becomes 22:15');
ok(n.habits.find(h => h.habit === 'dinner').note === 'salata i jaja' && n.habits.find(h => h.habit === 'meditation').minutes === 15, 'note and minutes kept');

// a later check-in without the evening keeps it
n = s.saveNight({ morning: '2026-12-02', recalled: 3 });
ok(n.recalled === 3 && n.bedtime === '23:40' && n.habits.length === 6, 'later check-in keeps bedtime and habits');

// wrong input changes nothing
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, habits: [{ habit: 'yoga' }] }), /not an evening habit/, 'unknown habit');
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, habits: [{ habit: 'tea', item: 'amethyst' }] }), /not in the tea list/, 'item from the wrong list');
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, habits: [{ habit: 'alcohol', item: 'wine' }] }), /no kinds/, 'item on a habit without kinds');
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, bedtime: '25:00' }), /time like/, 'bad bedtime');
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, habits: [{ habit: 'pillow_stone', item: 'amethyst' }, { habit: 'pillow_stone', item: 'obsidian' }] }), /once per evening/, 'one stone per evening');
throws(() => s.saveNight({ morning: '2026-12-02', recalled: 1, habits: [{ habit: 'tea', item: 'mint' }, { habit: 'tea', item: 'mint' }] }), /twice/, 'same tea twice');
n = s.nights({ from: '2026-12-02', to: '2026-12-02' })[0];
ok(n.recalled === 3 && n.habits.length === 6, 'refused saves left the night as it was');

// an empty evening is a real answer
n = s.saveNight({ morning: '2026-12-01', recalled: 0, habits: [] });
ok(n.habits_logged && n.habits.length === 0, 'nothing special that evening still counts');
ok(!s.saveNight({ morning: '2026-11-30', recalled: 1 }).habits_logged, 'a night without the evening is not compared');

// the comparison
const day = i => new Date(Date.parse('2026-09-01T12:00:00Z') + i * 86400000).toISOString().slice(0, 10);
for (let i = 0; i < 24; i++) {
  const mug = i % 2 === 0;
  const habits = mug ? [{ habit: 'tea', item: 'mugwort', at: '21:00' }, { habit: 'dinner', at: '22:30' }] : [{ habit: 'dinner', at: '18:00' }];
  s.saveNight({ morning: day(i), recalled: mug ? 2 : 0, bedtime: mug ? '00:30' : '22:15', habits });
  if (mug) s.saveDream({ dream: { dreamed_on: day(i), raw_text: 'Tea dream number ' + i, mood: 'positive', lucidity: i % 4 === 0 ? 'sustained' : 'none' },
    locations: [{ depth: 'surface', quadrant: 'SE' }], tags: [{ list: 'theme', code: 'adventure' }] });
}
const st = s.habitStats({ from: day(0), to: day(23) });
ok(st.nights === 24, 'only nights with the evening filled in: ' + st.nights);
const tea = st.habits.find(h => h.key === 'tea');
ok(tea.with.nights === 12 && tea.without.nights === 12 && tea.with.enough, 'tea: 12 with, 12 without');
ok(tea.with.dreams_per_night === 2 && tea.without.dreams_per_night === 0 && tea.with.nights_with_recall === 100, 'dreams per night with and without');
ok(tea.with.lucid === 50 && tea.with.positive === 100 && tea.with.top_themes[0].theme === 'Adventure', 'lucid share, mood and themes: ' + JSON.stringify(tea.with));
ok(st.items.some(i => i.key === 'tea:mugwort' && i.label === 'Tea: Mugwort'), 'each kind compared on its own');
ok(!st.habits.some(h => h.key === 'alcohol'), 'habits never done are left out');
ok(st.bedtime.find(b => b.key === 'after_24').nights === 12 && st.bedtime.find(b => b.key === '22_23').nights === 12, 'bedtime after midnight counts as late');
ok(st.dinner_gap.find(b => b.key === '2_3h').nights === 12 && st.dinner_gap.find(b => b.key === '3h_plus').nights === 12, 'dinner to bed across midnight');
const few = s.habitStats({ from: day(0), to: day(3) });
ok(!few.habits[0].with.enough && /Only 4 nights/.test(few.note), 'small groups are marked: ' + few.note);

// the evening logged on its own, before the morning
const before = s.recallStats('2026-12-11');
let ev = s.saveEvening({ evening: '2026-12-10', bedtime: '23:00', habits: [{ habit: 'tea', item: 'valerian', at: '22:00' }] });
ok(ev.evening === '2026-12-10' && ev.morning === '2026-12-11' && !ev.morning_done && ev.habits.length === 1, 'evening saved for the night ending next morning');
ok(!s.nights({ from: '2026-12-11', to: '2026-12-11' }).length, 'an evening alone is not a checked night');
ok(JSON.stringify(s.recallStats('2026-12-11')) === JSON.stringify(before), 'recall stats untouched by an evening alone');
ok(!s.habitStats({ from: '2026-12-11', to: '2026-12-11' }).nights, 'not compared before the morning is in');
n = s.saveNight({ morning: '2026-12-11', recalled: 2 });
ok(n.checked_in && n.remembered === 2 && n.bedtime === '23:00' && n.habits.length === 1, 'morning check-in joins the evening');
ok(s.habitStats({ from: '2026-12-11', to: '2026-12-11' }).nights === 1, 'compared once the morning is in');
ev = s.saveEvening({ evening: '2026-12-10', bedtime: '22:30', habits: [] });
ok(ev.morning_done && ev.remembered === 2 && ev.habits.length === 0 && s.nights({ from: '2026-12-11', to: '2026-12-11' })[0].recalled === 2, 'editing the evening keeps the morning');
ok(s.evenings({}).some(e => e.evening === '2026-12-10') && s.evenings({ from: '2026-12-10', to: '2026-12-10' }).length === 1, 'evenings listed by their date');
throws(() => s.saveEvening({ evening: 'yesterday' }), /evening must be a date/, 'bad evening date');

// an older database gets the new columns and table, without losing nights
const old = join(dir, 'old.db');
const o = new AtlasStore(old, join(here, '..', 'db'), driver);
o.saveNight({ morning: '2026-10-01', recalled: 1 });
o.db.exec(`DROP TABLE night_habit; ALTER TABLE night_log RENAME TO nl;
  CREATE TABLE night_log (id INTEGER PRIMARY KEY, morning TEXT NOT NULL UNIQUE, recalled INTEGER NOT NULL DEFAULT 0, fragments INTEGER NOT NULL DEFAULT 0,
    sleep_quality INTEGER, hours REAL, intention INTEGER NOT NULL DEFAULT 0, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  INSERT INTO night_log SELECT id, morning, recalled, fragments, sleep_quality, hours, intention, note, created_at, updated_at FROM nl; DROP TABLE nl;`);
const m = migrate(o.db);
ok(m.migrated && m.added.includes('night_log.bedtime') && m.added.includes('night_log.morning_done') && m.added.includes('night_habit'), 'older database upgraded: ' + JSON.stringify(m.added));
ok(o.nights({})[0].recalled === 1 && o.saveNight({ morning: '2026-10-01', recalled: 1, bedtime: '22:00', habits: [{ habit: 'alcohol' }] }).habits.length === 1, 'old night kept and usable');
ok(!migrate(o.db).migrated, 'second start: nothing to do');
o.close();

// v13: an older database whose origin lived in meta (wiped by an undo) gets the origin from the birth house
const old2 = join(dir, 'old2.db');
const o2 = new AtlasStore(old2, join(here, '..', 'db'), driver);
o2.db.exec(`DROP VIEW v_origin;
  CREATE VIEW v_origin AS SELECT CAST(COALESCE((SELECT value FROM meta WHERE key = 'origin_x'), '200') AS REAL) AS ox,
    CAST(COALESCE((SELECT value FROM meta WHERE key = 'origin_y'), '200') AS REAL) AS oy;
  UPDATE place SET x = 238.75, y = 226.75 WHERE name = 'Birth house';`);
ok(o2.getMap('surface').origin.x === 200, 'old view: origin stuck at the grid centre');
const m2 = migrate(o2.db);
ok(m2.migrated && m2.added.includes('v_origin from the birth house'), 'origin view upgraded: ' + JSON.stringify(m2.added));
ok(o2.getMap('surface').origin.x === 238.75 && o2.getMap('surface').origin.y === 226.75, 'origin follows the birth house after the upgrade');
ok(!migrate(o2.db).migrated, 'second start: origin view left alone');
o2.close();

s.close();
console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
