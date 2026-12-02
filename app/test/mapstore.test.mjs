// Tests the map editing layer on a throwaway database.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapStore } from '../main/mapstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'atlas-app-'));
const s = new MapStore(join(dir, 'a.db'), join(here, '..', 'db'), await loadDriver());
let passed = 0, failed = 0;
const ok = (n, c, x = '') => { c ? passed++ : failed++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : ' ' + x}`); };
const throws = (n, f, m) => { try { f(); ok(n, false, '(accepted)'); } catch (e) { ok(n, !m || e.message.includes(m), e.message); } };

let m = s.getMap('surface');
ok('fresh map has the birth house at the origin', m.places.length === 1 && m.places[0].kind === 'birth_house' && m.origin.x === 200);
ok('Market is back as a core marker', s.vocab('place_kind').find(k => k.code === 'market')?.attrs.core === true);
ok('21+1 core markers', s.vocab('place_kind').filter(k => k.attrs.core).length === 22);

const st = s.createPlace({ kind: 'station', depth: 'surface', x: 190.5, y: 170.25 });
const st2 = s.createPlace({ kind: 'station', depth: 'surface', x: 195, y: 172 });
m = s.getMap('surface');
ok('stamps get unique default names', m.places.find(p => p.id === st2).name === 'Train station 2');
s.updatePlace(st, { name: 'Stadium Station', description: 'hub' });
throws('duplicate names refused', () => s.updatePlace(st2, { name: 'Stadium Station' }), 'already');
throws('outside the map refused', () => s.createPlace({ kind: 'house', depth: 'surface', x: 400, y: 1 }), 'Outside');
throws('unknown marker refused', () => s.createPlace({ kind: 'spaceship', depth: 'surface', x: 1, y: 1 }), 'Unknown');
s.setDoors(st, ['high', 'underground', 'surface']);
ok('doors saved, own depth ignored', s.getMap('surface').places.find(p => p.id === st).doors.sort().join() === 'high,underground');
throws('birth house cannot be deleted', () => s.deletePlace(m.places[0].id), 'origin');
s.updatePlace(m.places[0].id, { x: 210, y: 205, origin: true });
ok('moving the birth house moves the origin', s.getMap('surface').origin.x === 210);
s.updatePlace(m.places[0].id, { x: 200, y: 200, origin: true });

const city = s.createRegion({ name: 'The City', depth: 'surface', color: '#ECE9FB' });
const cells = []; for (let x = 188; x < 194; x++) for (let y = 168; y < 173; y++) cells.push([x, y]);
ok('painted 30 cells', s.paintCells(city, cells) === 30);
ok('station inside the region is linked to it', s.getMap('surface').places.find(p => p.id === st).region_id === city);
const woods = s.createRegion({ name: 'Old woods', depth: 'surface' });
s.paintCells(woods, [[190, 170], [191, 170]]);
m = s.getMap('surface');
ok('regions overlap: painting keeps the other region whole', m.regions.find(r => r.id === city).cells.length === 30 && m.regions.find(r => r.id === woods).cells.length === 2);
ok('station takes the smaller region (Old woods) as its own', m.places.find(p => p.id === st).region_id === woods);
s.paintCells(woods, [[190, 170]], true);
ok('erasing removes cells', s.getMap('surface').regions.find(r => r.id === woods).cells.length === 1);
ok('underground is separate', s.getMap('underground').regions.length === 0);

// moving a whole region: its markers go along, the birth house never does, the edge of the map stops it
const shop = s.createPlace({ kind: 'house', depth: 'surface', x: 189.5, y: 169.5 });
let mv = s.moveRegion(city, 10, -3);
m = s.getMap('surface');
ok('region moved by whole cells', mv.dx === 10 && mv.dy === -3 && m.regions.find(r => r.id === city).cells.some(c => c[0] === 198 && c[1] === 165));
ok('markers inside moved with it', m.places.find(p => p.id === shop).x === 199.5 && m.places.find(p => p.id === shop).y === 166.5 && m.places.find(p => p.id === st).x === 200.5);
ok('the overlapping region stayed put', m.regions.find(r => r.id === woods).cells[0][0] === 191);
ok('moved markers keep the right region', m.places.find(p => p.id === shop).region_id === city);
mv = s.moveRegion(city, 1000, 0, false);
m = s.getMap('surface');
ok('the map edge stops a move', Math.max(...m.regions.find(r => r.id === city).cells.map(c => c[0])) === 399 && mv.dx === 399 - 203);
ok('markers can stay behind', m.places.find(p => p.id === shop).x === 199.5 && m.places.find(p => p.id === shop).region_id === null);
s.moveRegion(city, -(399 - 203) - 10, 3, false);
s.deletePlace(shop); s.updatePlace(st, { x: 190.5, y: 170.25 });
const bhRegion = s.createRegion({ name: 'Home turf', depth: 'surface' });
s.paintCells(bhRegion, [[200, 200], [201, 200]]);
s.moveRegion(bhRegion, 5, 5);
ok('the birth house never moves with a region', s.getMap('surface').origin.x === 200 && s.getMap('surface').places.find(p => p.kind === 'birth_house').x === 200);
s.deleteRegion(bhRegion);

const river = s.createObject({ kind: 'path', depth: 'surface', style: 'river', geometry: { points: [[150, 100], [148, 160], [152, 230]] } });
const sea = s.createObject({ kind: 'water', depth: 'surface', style: 'water', geometry: { points: [[0, 380], [400, 380], [400, 400], [0, 400]] } });
s.updateObject(river, { geometry: { points: [[150, 100], [146, 160], [152, 230]] }, props: { name: 'The river' } });
m = s.getMap('surface');
ok('paths and areas saved with geometry', m.objects.length === 2 && m.objects.find(o => o.id === river).geometry.points[1][0] === 146 && m.objects.find(o => o.id === river).props.name === 'The river');
s.deleteObject(sea);
ok('objects can be deleted', s.getMap('surface').objects.length === 1);

// a dream logged by Claude in the morning, placed in the app later
const d = s.logDream({ dreamed_on: '2026-12-01', title: 'Train', raw_text: 'x', mood: 'positive',
  locations: [{ quadrant: 'NW', note: 'near the stadium' }], tags: [{ list: 'theme', value: 'adventure' }] });
const inbox = s.inbox();
ok('inbox shows the rough location', inbox.length === 1 && inbox[0].quadrant === 'NW');
const q = s.assignLocation(inbox[0].location_id, { place_id: st, depth: 'surface' });
ok('assigning a place empties the inbox and keeps the quadrant check', s.inbox().length === 0 && q.placed_quadrant === 'NW');
const at = s.dreamsAt({ place_id: st });
ok('place shows its dreams, mood and themes', at.dreams.length === 1 && at.mood.positive === 1 && at.themes[0].label === 'Adventure');
ok('place dream count on the map', s.getMap('surface').places.find(p => p.id === st).dreams === 1);
s.deletePlace(st);
ok('deleting a place keeps the dream (back in the inbox)', s.get('SELECT COUNT(*) n FROM dream').n === 1 && s.inbox().length === 1);

s.close();
rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
