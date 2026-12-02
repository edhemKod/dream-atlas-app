// End-to-end test: a real MCP client talks to the server over stdio, on a throwaway database.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'dream-atlas-mcp-'));
const dbPath = join(dir, 'atlas.db');

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['--no-warnings', join(here, '..', 'server', 'index.js')],
  env: { ...process.env, DREAM_ATLAS_DB: dbPath },
  stderr: 'ignore',
});
const client = new Client({ name: 'e2e', version: '1' });
await client.connect(transport);

let passed = 0, failed = 0;
const ok = (name, cond, extra = '') => { cond ? passed++ : failed++; console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${cond ? '' : ' ' + extra}`); };
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  let data = null; try { data = JSON.parse(text); } catch {}
  return { error: !!r.isError, text, data };
};

const tools = (await client.listTools()).tools.map(t => t.name);
ok('21 tools, none of them delete anything', tools.length === 21 && !tools.some(t => /delete|remove_dream|drop/.test(t)), tools.join(','));

let r = await call('status');
ok('status: database created on first run', r.data?.created_now === true && r.data?.dreams === 0, r.text);
r = await call('list_vocabulary');
ok('list_vocabulary lists the 22 vocabularies', r.data?.length === 22, r.text.slice(0, 200));
r = await call('list_vocabulary', { list: 'feeling' });
ok('feelings come back with their core feeling as parent', r.data?.find(t => t.code === 'anxious')?.parent === 'scared');

console.log('Quick morning log');
r = await call('log_dream', {
  dreamed_on: '2026-12-01', title: 'Train under the stadium', raw_text: 'I was at the stadium and there was a train below the stands...',
  mood: 'positive', dream_type: 'vivid', lucidity: 'flicker',
  locations: [{ quadrant: 'NE', note: 'near the stadium, north of home', by: 'me' }],
  tags: [{ list: 'theme', value: 'adventure' }, { list: 'feeling', value: 'Excited', by: 'me' }, { list: 'motif', value: 'flying' }],
  triplets: [{ area: 'work', quality: 'new', feeling: 'hopeful' }],
  user_confirmed: true,
});
ok('quick log with only a quadrant is accepted as #001', r.data?.logged === '#001', r.text);
ok('motif matched by label ("flying" -> Flying)', r.data?.tags?.some(t => t.code === 'tdq11'));
ok('who-assigned is recorded per tag', r.data?.tags?.find(t => t.code === 'excited')?.by === 'me' && r.data?.tags?.find(t => t.code === 'adventure')?.by === 'claude');
ok('it waits to be placed', r.data?.locations?.[0]?.waiting_to_place === 1);

r = await call('log_dream', { dreamed_on: '2026-12-01', title: 'x', raw_text: 'x' });
ok('refused without user_confirmed', r.error, r.text);
r = await call('log_dream', { dreamed_on: '2026-12-01', title: 'Bad tag', raw_text: 'x', tags: [{ list: 'theme', value: 'heist' }], user_confirmed: true });
ok('unknown tag refused with guidance', r.error && /propose_term/.test(r.text), r.text);
ok('a refused log writes nothing (transaction)', (await call('status')).data.dreams === 1);
r = await call('log_dream', { dreamed_on: '2026-12-01', title: 'Bad place', raw_text: 'x', locations: [{ place: 'Old school' }], user_confirmed: true });
ok('unknown place refused: no invented map names', r.error && /quadrant/.test(r.text), r.text);
r = await call('log_dream', { dreamed_on: '2026-12-01', title: 'Train under the stadium', raw_text: 'again', user_confirmed: true });
ok('same date + title refused as a duplicate', r.error && /already/.test(r.text), r.text);
r = await call('log_dream', { dreamed_on: '2026-12-01', title: 'Lists swapped', raw_text: 'x', triplets: [{ area: 'hard', quality: 'work', feeling: 'hopeful' }], user_confirmed: true });
ok('triplet in the wrong order refused', r.error, r.text);

console.log('Proposing and approving a term');
r = await call('propose_term', { list: 'theme', label: 'Heist' });
ok('Heist proposed', !r.error, r.text);
r = await call('update_dream', { number: 1, add_tags: [{ list: 'theme', value: 'Heist' }], user_confirmed: true });
ok('proposed term cannot be used yet', r.error && /approve/.test(r.text), r.text);
r = await call('propose_term', { list: 'hvdc_emotion', label: 'Awe' });
ok('research lists stay closed', r.error && /closed/.test(r.text), r.text);
r = await call('approve_term', { list: 'theme', value: 'heist', user_confirmed: true });
r = await call('update_dream', { number: 1, add_tags: [{ list: 'theme', value: 'Heist' }], mark_mine: [{ list: 'theme', value: 'adventure' }], user_confirmed: true });
ok('after approval it works; corrected tag becomes mine', r.data?.tags?.some(t => t.code === 'heist') && r.data?.tags?.find(t => t.code === 'adventure')?.by === 'me', r.text);

console.log('Placing later');
const side = new DatabaseSync(dbPath);
side.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
const reg = side.prepare("INSERT INTO region(name, depth) VALUES ('Stadium district', 'surface')").run().lastInsertRowid;
for (let x = 210; x < 215; x++) for (let y = 180; y < 185; y++) side.prepare('INSERT INTO region_cell VALUES (?, ?, ?)').run(reg, x, y);
side.close();
r = await call('list_to_place');
ok('to-place inbox shows the morning log', r.data?.length === 1 && r.data[0].quadrant === 'NE', r.text);
const locId = r.data?.[0]?.location_id;
r = await call('place_dream_location', { location_id: locId, region: 'stadium district', user_confirmed: true });
ok('placed into a region (name matched case-insensitively), quadrant NE confirmed', r.data?.placed_quadrant === 'NE' && !r.data?.note && r.data?.still_waiting === 0, r.text);
r = await call('find_places', { query: 'birth' });
ok('find_places finds the birth house at the centre', r.data?.places?.[0]?.quadrant === 'C', r.text);


console.log('A full dream');
r = await call('log_dream', {
  dreamed_on: '2026-12-02', woke_at: '06:40', title: 'Grandmother in the old house', last_of_night: true,
  raw_text: 'Grandma was in the kitchen of the house I was born in, but the hallway kept getting longer.',
  mood: 'neutral', dream_type: 'vivid', vividness: 4, recall: 3,
  locations: [{ place: 'Birth house', primary: true, by: 'me' }, { quadrant: 'SW', note: 'the long hallway felt like it went south-west' }],
  tags: [{ list: 'hvdc_setting_location', value: 'I' }, { list: 'hvdc_setting_familiarity', value: 'Distorted' },
         { list: 'hvdc_emotion', value: 'confusion' }, { list: 'feeling', value: 'thoughtful' }, { list: 'theme', value: 'reunion' },
         { list: 'hvdc_object', value: 'AD' }],
  characters: [{ label: 'grandma', identity: 'R', person: 'Grandmother', gender: 'F', dead: true, by: 'me' }],
  interactions: [{ type: 'Friendliness', role: 'recipient', with: 'grandma' }],
  place_changes: [{ place: 'Birth house', description: 'hallway endlessly long' }],
  triplets: [{ area: 'family', quality: 'distant', feeling: 'loving' }],
  user_confirmed: true,
});
ok('full dream logged as #002 with character, interaction and place change',
   r.data?.logged === '#002' && r.data?.characters?.[0]?.person === 'Grandmother' && r.data?.interactions?.[0]?.with_character === 'grandma' && r.data?.place_changes?.length === 1, r.text);

console.log('Life events and summaries');
r = await call('add_life_event', { kind: 'period', starts_on: '2026-11-28', ends_on: '2026-12-05', title: 'Release week',
  triplets: [{ area: 'work', quality: 'demanding', feeling: 'anxious', by: 'me' }], user_confirmed: true });
ok('life event links to both dreams in its range', r.data?.dreams_in_range?.length === 2, r.text);
r = await call('recent_dreams', { limit: 5 });
ok('recent dreams newest first, with where', r.data?.[0]?.number === 2 && /Birth house/.test(r.data?.[0]?.where), r.text);
r = await call('map_summary');
ok('quadrant summary covers NE, C and SW', ['NE', 'C', 'SW'].every(q => r.data?.quadrants?.some(x => x.quadrant === q)), r.text);
r = await call('map_summary', { region: 'Stadium district' });
ok('region summary with themes', r.data?.dreams === 1 && r.data?.themes?.length >= 2, r.text);
r = await call('get_dream', { number: 2 });
ok('get_dream shows the overlapping life event', r.data?.life_events?.[0]?.title === 'Release week', r.text);

console.log('Old remembered dreams');
r = await call('log_dream', { date_precision: 'year', dreamed_on: '1998', title: 'The flooded school', raw_text: 'Water up to the windows.', recurring: 'years', user_confirmed: true });
ok('year-only dream gets the whole year as its span', r.data?.logged === '#003', r.text);
r = await call('get_dream', { number: 3 });
ok('span, midpoint and logged_later stored', r.data?.dream?.date_from === '1998-01-01' && r.data?.dream?.date_to === '1998-12-31' && r.data?.dream?.dreamed_on === '1998-07-01' && r.data?.dream?.logged_later === 1 && r.data?.dream?.recurring === 'years', r.text);
r = await call('log_dream', { date_precision: 'month', dreamed_on: '2004-02', title: 'Snow train', raw_text: 'A train through snow.', user_confirmed: true });
r = await call('get_dream', { number: 4 });
ok('month dream spans February 2004', r.data?.dream?.date_from === '2004-02-01' && r.data?.dream?.date_to === '2004-02-29', r.text);
r = await call('add_life_event', { kind: 'period', starts_on: '1994-01-01', ends_on: '2001-08-31', title: 'Childhood by the river', user_confirmed: true });
ok('the life period picks up the old dream in its range', r.data?.dreams_in_range?.some(d => d.number === 3), r.text);
r = await call('log_dream', { date_precision: 'era', era: 'childhood by the river', title: 'The tall neighbour', raw_text: 'He reached the roofs.', recurring: 'often', date_note: 'around age 7', user_confirmed: true });
ok('era dream logged by life period title', r.data?.logged === '#005', r.text);
r = await call('get_dream', { number: 5 });
ok('era dream links to its period', r.data?.dream?.era_event_id && r.data?.life_events?.length === 1 && r.data?.life_events[0].title === 'Childhood by the river', r.text);
r = await call('log_dream', { date_precision: 'era', era: 'Nowhere', title: 'x', raw_text: 'x', user_confirmed: true });
ok('unknown era is refused with the known periods', r.error && /Childhood by the river/.test(r.text), r.text);
r = await call('log_dream', { title: 'x', raw_text: 'x', user_confirmed: true });
ok('a day dream still needs its date', r.error && /dreamed_on/.test(r.text), r.text);
r = await call('update_dream', { number: 4, set: { date_precision: 'year' }, user_confirmed: true });
r = await call('get_dream', { number: 4 });
ok('precision can be loosened later', r.data?.dream?.date_from === '2004-01-01' && r.data?.dream?.date_to === '2004-12-31', r.text);
r = await call('list_life_events');
ok('life periods list counts their dreams', r.data?.find(e => e.title === 'Childhood by the river')?.dreams === 2, r.text);
r = await call('add_life_event', { kind: 'period', starts_on: '2017-12-01', ends_on: '2019-11-30', title: 'Second city', triplets: [{ area: 'family', quality: 'hard', feeling: 'scared' }], user_confirmed: true });
r = await call('update_life_event', { event: 'second city', set: { note: 'grinding' }, remove_triplets: [{ area: 'family', quality: 'hard', feeling: 'scared' }],
  add_triplets: [{ area: 'family', quality: 'hard', feeling: 'helpless' }, { area: 'money', quality: 'hard', feeling: 'anxious' }], user_confirmed: true });
ok('life event edited: triplet swapped, note set', r.data?.removed_triplets?.length === 1 && r.data?.triplets?.length === 2 && !r.data.triplets.some(t => /Scared/.test(t)), r.text);
r = await call('update_life_event', { event: 'Second city', set: { starts_on: '2020-01-01', ends_on: '2019-01-01' }, user_confirmed: true });
ok('backwards dates refused', r.error, r.text);
r = await call('log_night', { morning: '2026-11-20', recalled: 0, sleep_quality: 3, hours: 6.5, intention: true, user_confirmed: true });
ok('a night with no recall is recorded', r.data?.night?.checked_in && r.data.night.remembered === 0, r.text);
r = await call('log_night', { morning: '2026-11-21', recalled: 3, fragments: 2, user_confirmed: true });
ok('check-in updates stats', r.data?.night?.remembered === 3 && r.data?.stats?.best_night, r.text);
r = await call('recall_stats', { days: 30 });
ok('recall stats list nights, logged dreams count too', Array.isArray(r.data?.nights) && r.data.last_30 !== undefined, r.text);
r = await call('log_night', { morning: '2026-11-22', recalled: -1, user_confirmed: true });
ok('negative recall refused', r.error, r.text);
r = await call('log_night', { morning: '2026-11-21', recalled: 3, bedtime: '23:30', habits: [{ habit: 'tea', item: 'mugwort', at: '21:00' }, { habit: 'pillow_stone', item: 'Amethyst' }], user_confirmed: true });
ok('the evening before is stored with the night', r.data?.night?.bedtime === '23:30' && r.data.night.habits.length === 2 && r.data.night.remembered === 3, r.text);
r = await call('log_night', { morning: '2026-11-21', recalled: 3, user_confirmed: true });
ok('a later check-in keeps the evening', r.data?.night?.habits?.length === 2, r.text);
r = await call('log_night', { morning: '2026-11-21', recalled: 3, habits: [{ habit: 'pillow_stone', item: 'kryptonite' }], user_confirmed: true });
ok('unknown stone refused with guidance', r.error && /stone list/.test(r.text), r.text);
r = await call('log_evening', { evening: '2026-11-25', bedtime: '22:45', habits: [{ habit: 'meditation', at: '21:00', minutes: 10 }], user_confirmed: true });
ok('an evening on its own waits for its morning', r.data?.morning === '2026-11-26' && !r.data.morning_done && r.data.habits.length === 1, r.text);
r = await call('habit_stats', {});
ok('habit stats compare nights with and without', r.data?.nights === 1 && r.data.habits.some(h => h.key === 'tea') && /Only 1 night/.test(r.data.note), r.text);
// order within a period
r = await call('log_dream', { date_precision: 'era', era: 'Childhood by the river', title: 'The river of glass', raw_text: 'Glass river.', user_confirmed: true });
const glass = Number(r.data.logged.slice(1));
r = await call('log_dream', { date_precision: 'era', era: 'Childhood by the river', title: 'The paper house', raw_text: 'Paper house.', after: glass, user_confirmed: true });
const paper = Number(r.data.logged.slice(1));
ok('second old dream placed after the first', r.data?.period_order?.position === 2 && r.data.period_order.before_it === 'The river of glass', r.text);
r = await call('update_dream', { number: 5, set: { before: glass }, user_confirmed: true });
r = await call('period_dreams', { of: 'Childhood by the river' });
ok('period lists dreams in order', r.data?.[0]?.number === 5 && r.data[1].number === glass && r.data[2].number === paper, r.text);
ok('dates spread across the period in that order', r.data[0].dreamed_on < r.data[1].dreamed_on && r.data[1].dreamed_on < r.data[2].dreamed_on, r.text);
r = await call('update_dream', { number: paper, set: { after: 3 }, user_confirmed: true });
ok('ordering against a dream from another period is refused', r.error && /same period/.test(r.text), r.text);
r = await call('list_people');
ok('people listed with their dream count', Array.isArray(r.data) && r.data.every(p => typeof p.dreams === 'number'), r.text);
r = await call('recent_dreams', { limit: 2 });
ok('recent dreams still lead with fresh ones', r.data?.[0]?.number === 2, r.text);

console.log('Vocabulary sync on restart');
console.log('Floors inside a place');
{
  const side2 = new DatabaseSync(dbPath);
  side2.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const kid = side2.prepare("SELECT id FROM vocab_term WHERE list_id = 'place_kind' AND code = 'shop'").get().id;
  const pid = side2.prepare("INSERT INTO place(name, kind_term_id, depth, x, y) VALUES ('Old mall', ?, 'surface', 215.5, 182.5)").run(kid).lastInsertRowid;
  side2.prepare("INSERT INTO place_floor(place_id, level, name) VALUES (?, -1, 'Basement')").run(pid);
  side2.close();
  r = await call('log_dream', { dreamed_on: '2026-11-03', title: 'Lost in the basement', raw_text: 'x', user_confirmed: true,
    locations: [{ place: 'old mall', floor_name: 'basement' }] });
  ok('a dream goes on a floor picked by its name', r.data?.locations?.[0]?.floor === -1 && r.data.locations[0].floor_label === 'level -1 (Basement)', r.text);
  r = await call('log_dream', { dreamed_on: '2026-11-04', title: 'The flooded garage', raw_text: 'x', user_confirmed: true,
    locations: [{ place: 'Old mall', floor: -2, floor_name: 'Garage' }] });
  ok('a new floor is added when a dream is logged on it', r.data?.locations?.[0]?.floor === -2, r.text);
  r = await call('find_places', { query: 'old mall' });
  ok('find_places lists the floors', r.data?.places?.[0]?.floors === '-1 Basement, -2 Garage', r.text);
  r = await call('log_dream', { dreamed_on: '2026-11-05', title: 'Floor without a place', raw_text: 'x', user_confirmed: true, locations: [{ quadrant: 'NE', floor: 2 }] });
  ok('a floor without a place is refused', r.error && /needs a place/.test(r.text), r.text);
}
await client.close();
const old = new DatabaseSync(dbPath);
old.exec(`PRAGMA busy_timeout = 5000;
  DELETE FROM vocab_term WHERE list_id = 'place_kind' AND code = 'glacier';
  UPDATE vocab_term SET label = 'Old label' WHERE list_id = 'place_kind' AND code = 'stadium';
  INSERT INTO vocab_term(list_id, code, label, origin, status) VALUES ('place_kind', 'my_spot', 'My own spot', 'me', 'active');`);
old.close();
const client2 = new Client({ name: 'e2e2', version: '1' });
await client2.connect(new StdioClientTransport({
  command: process.execPath, args: ['--no-warnings', join(here, '..', 'server', 'index.js')],
  env: { ...process.env, DREAM_ATLAS_DB: dbPath }, stderr: 'ignore',
}));
const s2 = JSON.parse((await client2.callTool({ name: 'status', arguments: {} })).content[0].text);
ok('missing term re-added on start', s2.vocabulary_terms_added_on_start === 1, JSON.stringify(s2));
const kinds = JSON.parse((await client2.callTool({ name: 'list_vocabulary', arguments: { list: 'place_kind' } })).content[0].text);
ok('research/project labels refreshed', kinds.find(k => k.code === 'stadium')?.label === 'Stadium');
ok('your own terms are left alone', kinds.find(k => k.code === 'my_spot')?.label === 'My own spot');
ok('97 bundled markers + yours', kinds.length === 98, String(kinds.length));
ok('dreams survive a restart', JSON.parse((await client2.callTool({ name: 'status', arguments: {} })).content[0].text).dreams === 9);
await client2.close();
rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
