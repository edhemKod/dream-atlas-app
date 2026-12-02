// Checks the data behind the map modes: node --no-warnings test/modes.test.mjs
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const s = new AtlasStore(join(mkdtempSync(join(tmpdir(), 'atlas-m-')), 'a.db'), join(here, '..', 'db'), await loadDriver());
let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };

const reg = s.createRegion({ name: 'The City', depth: 'surface', color: '#ECE9FB' });
s.paintCells(reg, [[210, 190], [211, 190], [212, 190]]);
const tower = s.createPlace({ name: 'Old tower', kind: 'tower', depth: 'surface', x: 211.5, y: 190.5 }); // inside the region
const cave = s.createPlace({ name: 'Cave', kind: 'cave', depth: 'underground', x: 190, y: 220 });

s.saveDream({ dream: { dreamed_on: '2026-06-01', raw_text: 'old one', mood: 'negative' }, locations: [{ depth: 'surface', region_id: reg }], tags: [{ list: 'theme', code: 'nightmare' }, { list: 'feeling', code: 'scared' }] });
s.saveDream({ dream: { dreamed_on: '2026-11-20', raw_text: 'tower', mood: 'positive', lucidity: 'flicker' }, locations: [{ depth: 'surface', place_id: tower }], tags: [{ list: 'theme', code: 'adventure' }], triplets: [{ area: 'work', quality: 'hard', feeling: 'hopeful' }] });
s.saveDream({ dream: { dreamed_on: '2026-11-25', raw_text: 'cell', mood: 'neutral' }, locations: [{ depth: 'surface', cell: { x: 150, y: 250 } }] });
s.saveDream({ dream: { dreamed_on: '2026-11-26', raw_text: 'rough', mood: 'positive' }, locations: [{ depth: 'surface', quadrant: 'NW' }] });
s.saveDream({ dream: { dreamed_on: '2026-11-27', raw_text: 'below', mood: 'negative' }, locations: [{ depth: 'underground', place_id: cave }] });

let m = s.modeData({ depth: 'surface' });
const cellsOf = n => { const id = m.dreams.find(d => d[1] === n)[0]; const out = []; for (let i = 0; i < m.cells.length; i += 3) if (m.cells[i] === id) out.push(m.cells[i + 1] + ',' + m.cells[i + 2]); return out; };
ok(m.dreams.length === 5 && m.total === 5, 'all dreams in range');
ok(cellsOf(1).length === 3, 'region dream covers its cells');
ok(cellsOf(2).join() === '211,190', 'place dream covers its cell');
ok(cellsOf(3).join() === '150,250' && cellsOf(5).length === 0, 'cell dream; underground dream not on the surface');
ok(m.dreams.find(d => d[1] === 1)[4].join() === 'nightmare' && m.dreams.find(d => d[1] === 1)[5].join() === 'scared', 'themes and core feelings');
ok(m.dreams.find(d => d[1] === 2)[5].join() === 'powerful', 'triplet feeling rolls up to its core feeling');
const q = Object.fromEntries(m.quadrants.map(([id, qq]) => [m.dreams.find(d => d[0] === id)[1], qq]));
ok(q[1] === 'NE' && q[3] === 'SW' && q[4] === 'NW', 'quadrants: placed position wins, rough quadrant otherwise');

m = s.modeData({ depth: 'surface', from: '2026-09-01' });
ok(m.dreams.length === 4 && cellsOf(2).length === 1 && !m.dreams.some(d => d[1] === 1), 'time range filters dreams and cells');

let a = s.areaSummary({ region_id: reg });
ok(a.dreams.length === 2 && a.mood.positive === 1 && a.mood.negative === 1 && a.lucid === 1, 'region summary includes places inside it');
a = s.areaSummary({ region_id: reg, from: '2026-09-01' });
ok(a.dreams.length === 1 && a.themes[0].label === 'Adventure', 'region summary in a time range');
a = s.areaSummary({ depth: 'surface', cell: { x: 210, y: 190 } });
ok(a.dreams.length === 1 && a.feelings[0].code === 'scared', 'cell summary');
ok(s.areaSummary({ place_id: tower }).dreams.length === 1, 'place summary');
ok(s.modeData({ depth: 'underground' }).cells.length === 3, 'underground has its own cells');

s.saveLifeEvent({ kind: 'period', starts_on: '2026-11-19', ends_on: '2026-11-21', title: 'Crunch', triplets: [{ area: 'work', quality: 'hard', feeling: 'hopeful' }] });
m = s.modeData({ depth: 'surface' });
const two = m.dreams.find(d => d[1] === 2);
ok(two[6] === '2026-11-20' && two[7].join() === 'work', 'dream date and life areas of overlapping life events');
ok(m.dreams.find(d => d[1] === 3)[7].length === 0, 'no life event, no life area');
// old remembered dreams never count as recent; they count where their whole span fits
const yearNow = new Date().getFullYear();
const oldN = s.saveDream({ dream: { date_precision: 'year', dreamed_on: String(yearNow), raw_text: 'old one from this year', mood: 'positive' }, locations: [{ depth: 'surface', quadrant: 'C' }] }).number;
const old98 = s.saveDream({ dream: { date_precision: 'year', dreamed_on: '1998', raw_text: 'flooded school' }, locations: [{ depth: 'surface', quadrant: 'C' }] }).number;
const recentFrom = new Date(Date.now() - 91 * 86400000).toISOString().slice(0, 10);
m = s.modeData({ depth: 'surface', from: recentFrom });
ok(!m.dreams.some(d => d[1] === oldN || d[1] === old98), 'old dreams stay out of the recent window');
m = s.modeData({ depth: 'surface', from: '1998-01-01', to: '1998-12-31' });
ok(m.dreams.length === 1 && m.dreams[0][1] === old98, 'a window over the whole year shows the old dream');
ok(s.modeData({ depth: 'surface', from: '1998-03-01', to: '1998-05-31' }).dreams.length === 0, 'a narrower window does not claim it');
s.close();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
