// Checks the journal, morning capture and life-event API: node --no-warnings test/journal.test.mjs
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'atlas-j-'));
const s = new AtlasStore(join(dir, 'a.db'), join(here, '..', 'db'), await loadDriver());
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };
const throws = (fn, re, name) => { try { fn(); ok(false, name); } catch (e) { ok(re.test(e.message), name + ' -> ' + e.message); } };

const v = s.journalVocab();
ok(v.theme.length >= 10 && v.feeling.some(f => f.parent) && v.places.length === 1, 'vocab for the forms');

// morning capture: quadrant only
const a = s.saveDream({ dream: { dreamed_on: '2026-12-01', woke_at: '06:40', raw_text: 'I was on a ferry going north and the river turned into a street full of lanterns', mood: 'positive' },
  locations: [{ depth: 'surface', quadrant: 'SW', note: 'past the river' }], tags: [{ list: 'theme', code: 'adventure' }] });
ok(a.number === 1 && a.unplaced === 1, 'quick capture lands in To place');
let e = s.dreamEdit(1);
ok(e.dream.title === 'I was on a ferry going north...', 'title from the first words: ' + e.dream.title);
ok(e.dream.created_by === 'app' && e.tags[0].by === 'me' && e.locations[0].by === 'me', 'app writes are mine');
ok(s.journal({}).dreams[0].where === 'SW', 'journal shows the quadrant');

// a Claude-assigned tag survives an app edit that does not touch it
s.run(`INSERT INTO dream_tag(dream_id, term_id, assigned_by) VALUES ((SELECT id FROM dream WHERE number = 1), (SELECT id FROM vocab_term WHERE list_id = 'theme' AND code = 'lucid'), 'claude')`);
const region = s.createRegion({ name: 'Lantern street', depth: 'surface', color: '#ECE9FB' });
s.paintCells(region, [[190, 210], [191, 210]]);
s.saveDream({ number: 1, dream: { ...e.dream, title: 'Ferry of lanterns', dream_type: 'vivid', vividness: 4 },
  tags: [{ list: 'theme', code: 'adventure' }, { list: 'theme', code: 'lucid' }, { list: 'motif', code: e.tags.length ? v.motif[0].code : 'x' }],
  locations: [{ id: e.locations[0].id, depth: 'surface', quadrant: 'SW', region_id: region, note: 'past the river' }],
  triplets: [{ area: v.life_area[1].code, quality: 'hard', feeling: 'hopeful' }] });
e = s.dreamEdit(1);
ok(e.tags.find(t => t.code === 'lucid').by === 'claude', 'untouched Claude tag stays Claude');
ok(e.tags.length === 3 && e.triplets.length === 1 && e.dream.vividness === 4, 'tags, triplet and fields saved');
ok(e.locations[0].region === 'Lantern street' && e.locations[0].quadrant === 'SW', 'placed in a region, morning quadrant kept');
ok(s.journal({ unplaced: true }).dreams.length === 0, 'no longer waiting to be placed');
ok(s.journal({ region_id: region }).dreams.length === 1 && s.journal({ theme: 'nightmare' }).dreams.length === 0, 'region and theme filters');
ok(s.journal({ q: 'lantern' }).dreams.length === 1 && s.journal({ mood: 'negative' }).dreams.length === 0, 'text and mood filters');

// triplet edit, removal; tag removal
s.saveDream({ number: 1, dream: e.dream, triplets: [{ id: e.triplets[0].id, area: e.triplets[0].area, quality: 'light', feeling: 'hopeful' }], tags: [{ list: 'theme', code: 'adventure' }] });
e = s.dreamEdit(1);
ok(e.triplets.length === 1 && e.triplets[0].quality === 'light' && e.tags.length === 1, 'triplet changed, tags removed');
throws(() => s.saveDream({ number: 1, dream: e.dream, triplets: [{ area: 'work', quality: 'hard' }] }), /needs a life area, a quality and a feeling/, 'half triplet refused');
throws(() => s.saveDream({ dream: { dreamed_on: '2026-12-02', raw_text: 'x' }, tags: [{ list: 'theme', code: 'not-a-theme' }] }), /not in the theme list/, 'unknown term refused');
ok(s.journal({}).total === 1, 'refused saves wrote nothing');
throws(() => s.saveDream({ dream: { dreamed_on: 'tomorrow', raw_text: 'x' } }), /Pick the date/, 'bad date refused');

// duplicate titles on the same morning get a suffix
const b = s.saveDream({ dream: { dreamed_on: '2026-12-01', title: 'Ferry of lanterns', raw_text: 'Again the ferry.' } });
ok(s.dreamEdit(b.number).dream.title === 'Ferry of lanterns (2)', 'duplicate title gets a suffix');

// place changes
const pid = s.createPlace({ name: 'The pit', kind: 'cave', depth: 'surface', x: 195, y: 215 });
s.saveDream({ number: 1, dream: e.dream, place_changes: [{ place_id: pid, description: 'The pit had water instead of machines', is_change: true }] });
ok(s.dreamEdit(1).place_changes[0].place === 'The pit', 'place change saved');
s.saveDream({ number: 1, dream: e.dream, place_changes: [] });
ok(s.dreamEdit(1).place_changes.length === 0, 'place change removed');

// sketches
const sk = s.saveDrawing({ number: 1, vector: { w: 400, h: 300, strokes: [{ c: '#333', w: 2, p: [[1, 2], [30, 40]] }] } });
const img = join(dir, 'paper.png');
writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const ph = s.addPhoto(1, img);
e = s.dreamEdit(1);
ok(e.sketches.length === 2 && e.sketches[0].vector.strokes.length === 1 && e.sketches[1].src.startsWith('data:image/png;base64,'), 'drawing and photo stored');
ok(readdirSync(join(dir, 'sketches')).length === 1, 'photo copied next to the database');
s.deleteSketch(ph);
ok(readdirSync(join(dir, 'sketches')).length === 0 && s.dreamEdit(1).sketches.length === 1, 'photo removed with its file');

// life events
const le = s.saveLifeEvent({ kind: 'period', starts_on: '2026-11-25', ends_on: '2026-12-05', title: 'Big release at work',
  triplets: [{ area: v.life_area[1].code, quality: 'hard', feeling: 'hopeful' }] });
let evs = s.lifeEvents();
ok(evs.length === 1 && evs[0].dreams === 2 && evs[0].triplets.length === 1, 'life event with triplet and dreams in range');
throws(() => s.saveLifeEvent({ title: 'x', starts_on: '2026-12-05', ends_on: '2026-12-01' }), /on or after/, 'end before start refused');
s.saveLifeEvent({ id: le, kind: 'event', starts_on: '2026-12-01', title: 'Release day', triplets: [] });
evs = s.lifeEvents();
ok(evs[0].kind === 'event' && evs[0].triplets.length === 0 && s.lifeEventDreams(le).length === 2, 'life event edited');
ok(s.dreamEdit(1).life_events.length === 1, 'dream sees the life event');

// delete
s.deleteDream(b.number);
ok(s.journal({}).total === 1 && s.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'delete' AND table_name = 'dream_text'").n === 1, 'dream deleted and logged');
s.deleteLifeEvent(le);
ok(s.lifeEvents().length === 0, 'life event deleted');
const n = s.saveDream({ dream: { dreamed_on: '2026-12-03', raw_text: 'short' } }).number;
ok(n === 3, 'numbers keep counting after a delete');

// old remembered dreams
const yearOld = s.saveDream({ dream: { date_precision: 'year', dreamed_on: '1998', raw_text: 'The school was flooded up to the windows', recurring: 'years' } }).number;
e = s.dreamEdit(yearOld);
ok(e.dream.date_from === '1998-01-01' && e.dream.date_to === '1998-12-31' && e.dream.dreamed_on === '1998-07-01' && e.dream.logged_later === true && e.dream.recurring === 'years', 'year-only dream gets its span');
const era = s.saveLifeEvent({ kind: 'period', title: 'Childhood by the river', starts_on: '1994-01-01', ends_on: '2001-08-31' });
const eraId = typeof era === 'object' ? era.id : era;
const eraDream = s.saveDream({ dream: { date_precision: 'era', era: eraId, raw_text: 'A tall neighbour reaching the roofs', date_note: 'around age 7' } }).number;
e = s.dreamEdit(eraDream);
ok(e.dream.era_event_id === eraId && e.dream.date_from === '1994-01-01' && e.life_events.length === 1 && e.life_periods.length >= 1, 'era dream tied to its life period');
const jl = s.journal({}).dreams;
ok(jl.find(d => d.number === eraDream)?.era === 'Childhood by the river' && jl.find(d => d.number === yearOld)?.date_precision === 'year', 'journal list carries precision and era');
throws(() => s.saveDream({ dream: { date_precision: 'month', dreamed_on: '', raw_text: 'x' } }), /YYYY-MM/, 'month needs a month');
s.saveDream({ number: yearOld, dream: { ...s.dreamEdit(yearOld).dream, date_precision: 'month', dreamed_on: '1998-03' } });
ok(s.dreamEdit(yearOld).dream.date_to === '1998-03-31' && s.dreamEdit(yearOld).dream.logged_later === true, 'edit narrows to a month and keeps logged later');

// characters and people
const withChars = s.saveDream({ dream: { dreamed_on: '2026-11-20', raw_text: 'Milan and a dog on the bridge' },
  characters: [{ label: 'my brother', identity: 'B', person: 'Milan', gender: 'M' }, { label: 'a black dog', identity: 'ANI' }] }).number;
e = s.dreamEdit(withChars);
ok(e.characters.length === 2 && e.characters[0].person === 'Milan' && e.characters[0].identity === 'B', 'characters saved, person created');
const milan = s.people().find(p => p.name === 'Milan');
ok(milan && milan.dreams === 1, 'Milan listed under people with one dream');
s.saveDream({ number: withChars, dream: e.dream, characters: [{ ...e.characters[0], metamorphosis: 'turned into a bird' }] });
e = s.dreamEdit(withChars);
ok(e.characters.length === 1 && e.characters[0].metamorphosis === 'turned into a bird' && e.characters[0].id, 'character edited in place, other removed');
s.saveDream({ dream: { dreamed_on: '2026-11-21', raw_text: 'Milan again' }, characters: [{ identity: 'B', person: 'milan' }] });
ok(s.people().find(p => p.name === 'Milan').dreams === 2 && s.personDreams(milan.id).length === 2, 'same person matched by name, case-insensitive');
s.savePerson({ id: milan.id, name: 'Milan', relation: 'brother', interpretation: 'the part of me that keeps going' });
ok(s.people().find(p => p.id === milan.id).interpretation === 'the part of me that keeps going', 'person edited');
throws(() => s.savePerson({ name: 'milan' }), /already/, 'duplicate person name refused');
s.deletePerson(milan.id);
ok(s.dreamEdit(withChars).characters.length === 1 && !s.dreamEdit(withChars).characters[0].person, 'deleting a person keeps the characters');

// morning check-in
s.saveNight({ morning: '2026-11-25', recalled: 0, sleep_quality: 2, hours: 5.5, intention: true });
s.saveNight({ morning: '2026-11-26', recalled: 2, fragments: 3 });
let nn = s.nights({ from: '2026-11-25', to: '2026-11-26' });
ok(nn.length === 2 && nn.find(n => n.morning === '2026-11-26').recalled === 3, 'fragments never exceed recalled');
ok(nn.find(n => n.morning === '2026-11-25').remembered === 0 && nn.find(n => n.morning === '2026-11-25').checked_in, 'a night with nothing still counts');
s.saveNight({ morning: '2026-11-25', recalled: 1 });
ok(s.nights({ from: '2026-11-25', to: '2026-11-25' })[0].recalled === 1, 'same morning updates, no duplicate');
const st30 = s.recallStats('2026-11-26');
ok(st30.last_7.nights >= 2 && st30.best_night, 'recall stats');
throws(() => s.saveNight({ morning: '2026-11-27', recalled: 1, sleep_quality: 7 }), /0 to 5|1 \(bad\)/, 'bad sleep quality refused');

// order of old dreams within a period
const ev2 = s.saveLifeEvent({ kind: 'period', title: 'Years abroad', starts_on: '2015-09-01', ends_on: '2016-05-05' });
const ev2id = typeof ev2 === 'object' ? ev2.id : ev2;
const o1 = s.saveDream({ dream: { date_precision: 'era', era: ev2id, raw_text: 'crocodile on two legs' } }).number;
const o2 = s.saveDream({ dream: { date_precision: 'era', era: ev2id, raw_text: 'junction by the stadium' } }).number;
const o3 = s.saveDream({ dream: { date_precision: 'era', era: ev2id, raw_text: 'third one' } }).number;
s.moveInPeriod(o3, -1);
let pd = s.periodDreamsOf(ev2id);
ok(pd.map(d => d.number).join() === [o1, o3, o2].join() && pd.every(d => d.period_seq), 'moving once orders the whole period');
ok(pd[0].dreamed_on < pd[1].dreamed_on && pd[1].dreamed_on < pd[2].dreamed_on, 'dates follow the order');
ok(s.dreamEdit(o3).period_order.position === 2, 'dream knows its place in the period');

s.close();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
