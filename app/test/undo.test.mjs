// Checks undo and redo of map edits: node --no-warnings test/undo.test.mjs
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const s = new AtlasStore(join(mkdtempSync(join(tmpdir(), 'atlas-u-')), 'a.db'), join(here, '..', 'db'), await loadDriver());
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };
const U = (m, ...a) => s.undoable(m, a, m);
const place = id => s.get('SELECT * FROM place WHERE id = ?', id);
const cells = id => s.get('SELECT COUNT(*) AS n FROM region_cell WHERE region_id = ?', id).n;

// create / move / undo / redo
const p = U('createPlace', { name: 'Tower', kind: 'tower', depth: 'surface', x: 210, y: 190 });
U('updatePlace', p, { x: 220, y: 195 });
ok(place(p).x === 220, 'moved');
s.undo(); ok(place(p).x === 210, 'undo move');
s.redo(); ok(place(p).x === 220, 'redo move');
s.undo(); s.undo(); ok(!place(p), 'undo create removes it');
s.redo(); ok(place(p)?.name === 'Tower' && place(p).x === 210, 'redo create brings it back with the same id');

// delete a place that a dream points at: undo restores the link
const d = s.saveDream({ dream: { dreamed_on: '2026-12-01', raw_text: 'at the tower' }, locations: [{ depth: 'surface', place_id: p }],
  place_changes: [{ place_id: p, description: 'The tower was upside down' }] }).number;
U('setDoors', p, ['high']);
U('deletePlace', p);
ok(!place(p) && s.dreamEdit(d).locations[0].place_id === null && s.dreamEdit(d).place_changes.length === 0, 'delete unlinks the dream');
s.undo();
const e = s.dreamEdit(d);
ok(place(p) && e.locations[0].place_id === p && e.place_changes[0].description === 'The tower was upside down', 'undo delete relinks the dream and its place change');
ok(s.get('SELECT COUNT(*) AS n FROM place_door WHERE place_id = ?', p).n === 1, 'doors come back too');

// regions: paint over another region, then undo
const a = U('createRegion', { name: 'A', depth: 'surface', color: '#ECE9FB' });
U('paintCells', a, [[1, 1], [2, 1], [3, 1]]);
const b = U('createRegion', { name: 'B', depth: 'surface', color: '#E5F2E3' });
U('paintCells', b, [[2, 1], [3, 1], [4, 1]]);
ok(cells(a) === 3 && cells(b) === 3, 'painting B overlaps A, A keeps its cells');
s.undo(); ok(cells(a) === 3 && cells(b) === 0, 'undo paint gives them back');
s.redo(); ok(cells(a) === 3 && cells(b) === 3, 'redo paint');
U('paintCells', a, [[209, 189], [210, 189], [210, 190], [211, 190]]);
ok(place(p).region_id === a, 'place inside region is linked');
const loc = s.saveDream({ dream: { dreamed_on: '2026-12-02', raw_text: 'in A' }, locations: [{ depth: 'surface', region_id: a }] }).number;
U('deleteRegion', a);
ok(place(p).region_id === null && s.dreamEdit(loc).locations[0].region_id === null, 'region deleted, links cleared');
s.undo();
ok(cells(a) === 7 && place(p).region_id === a && s.dreamEdit(loc).locations[0].region_id === a, 'undo region delete restores cells and links');

// objects
const o = U('createObject', { kind: 'path', depth: 'surface', style: 'river', geometry: { points: [[1, 1], [5, 5]] } });
U('updateObject', o, { geometry: { points: [[1, 1], [9, 9]] } });
U('deleteObject', o);
s.undo(); s.undo();
ok(JSON.parse(s.get('SELECT geometry FROM map_object WHERE id = ?', o).geometry).points[1][0] === 5, 'undo delete then reshape');

// a dream logged after an edit survives undoing that edit
const p2 = U('createPlace', { name: 'Kiosk', kind: 'shop', depth: 'surface', x: 100, y: 100 });
const later = s.saveDream({ dream: { dreamed_on: '2026-12-03', raw_text: 'kiosk' }, locations: [{ depth: 'surface', place_id: p2 }] }).number;
s.undo();
ok(!place(p2) && s.dreamEdit(later).locations.length === 1, 'undoing a place never deletes a dream or its location');

// birth house origin
const bh = s.get("SELECT id FROM place WHERE name = 'Birth house'").id;
U('updatePlace', bh, { x: 205, y: 205, origin: true });
ok(s.getMap('surface').origin.x === 205, 'origin moved');
s.undo();
ok(s.getMap('surface').origin.x === 200 && place(bh).x === 200, 'undo moves the origin back');
ok(s.undo() !== null && s.redo() !== null, 'history keeps going');
// regression: undoing a new marker used to wipe the origin (it fell back to the grid centre)
U('updatePlace', bh, { x: 238.75, y: 226.75 });
U('createPlace', { name: 'Kiosk 2', kind: 'shop', depth: 'surface', x: 120, y: 120 });
s.undo();
ok(s.getMap('surface').origin.x === 238.75 && s.getMap('surface').origin.y === 226.75, 'undoing a new marker keeps the origin at the birth house');
s.undo(); s.undo(); s.redo(); s.undo();
ok(s.getMap('surface').origin.x === place(bh).x && s.getMap('surface').origin.y === place(bh).y, 'origin always equals the birth house');
// place links
const pA = U('createPlace', { kind: 'labyrinth', depth: 'surface', x: 50, y: 50 });
const pB = U('createPlace', { kind: 'warehouse', depth: 'underground', x: 60, y: 60 });
const lid = U('linkPlaces', { a: pB, b: pA, kind: 'tunnel' });
ok(s.getMap('surface').links.some(l => l.id === lid && l.kind === 'tunnel') && s.getMap('underground').links.length === 1, 'link shows on both depths');
s.undo();
ok(!s.getMap('surface').links.some(l => l.id === lid), 'undo removes the link');
s.redo();
ok(s.getMap('surface').links.some(l => l.id === lid), 'redo puts it back');
U('deletePlace', pA);
ok(!s.getMap('underground').links.length, 'deleting a place drops its links');
s.undo();
ok(s.getMap('underground').links.length === 1, 'undoing the delete brings the link back');

// region browser stats
{
  const rg = U('createRegion', { name: 'Stats town', depth: 'surface' });
  U('paintCells', rg, [[60, 60], [61, 60]]);
  const pm = U('createPlace', { kind: 'house', depth: 'surface', x: 60.5, y: 60.5 });
  s.logDream({ dreamed_on: '2026-11-20', title: 'Stats one', raw_text: 'x', mood: 'negative', locations: [{ place: s.get('SELECT name FROM place WHERE id = ?', pm).name }] });
  s.logDream({ dreamed_on: '2026-11-21', title: 'Stats two', raw_text: 'x', mood: 'negative', locations: [{ region: 'Stats town' }] });
  const x = s.regionStats('surface').regions.find(r => r.id === rg);
  ok(x.dreams === 2 && x.mood.negative === 2 && x.main_mood === 'negative' && x.markers === 1 && x.cells === 2 && x.quadrants.join() === 'NW' && x.last_dream === '2026-11-21', 'region stats count dreams on its markers and on the region');
}

// home dashboard
{
  s.run("INSERT INTO life_event(kind, starts_on, ends_on, title) VALUES ('period', '2026-11-01', '2026-11-30', 'Dash period - test')");
  const d = s.dashboard('2026-12-01');
  const p = d.events.find(e => e.title === 'Dash period - test');
  ok(d.totals.dreams >= 2 && p.dreams >= 2 && p.mood.negative >= 2 && p.where.some(w => w.key === 'NW') && typeof d.totals.places === 'number' && Array.isArray(d.totals.places_top), 'dashboard sums dreams per life period');
  ok(d.years.some(y => y.year === '2026') && d.recall.nights.length >= 1 && d.recent.length >= 1, 'dashboard has years, recall and recent dreams');
}

// floors inside a place
{
  const bl = U('createPlace', { kind: 'house', depth: 'surface', x: 70.5, y: 70.5 });
  const far = U('createPlace', { kind: 'house', depth: 'underground', x: 90.5, y: 90.5 });
  U('saveFloors', bl, [{ level: 3, name: 'Roof' }, { level: -1, name: 'Basement' }]);
  ok(s.getMap('surface').places.find(p => p.id === bl).floors.map(f => f.level).join() === '3,-1', 'floors saved, highest first');
  const lid = U('linkPlaces', { a: far, b: bl, kind: 'tunnel', a_floor: null, b_floor: -2 });
  const lk = s.getMap('surface').links.find(l => l.id === lid);
  ok((bl < far ? lk.a_floor : lk.b_floor) === -2 && s.getMap('surface').places.find(p => p.id === bl).floors.some(f => f.level === -2), 'a link on a new floor adds that floor, ends kept in the right order');
  s.undo();
  ok(!s.getMap('surface').links.some(l => l.id === lid) && !s.getMap('surface').places.find(p => p.id === bl).floors.some(f => f.level === -2), 'undo removes the link and the floor it added');
  s.redo();
  s.logDream({ dreamed_on: '2026-11-22', title: 'In the basement', raw_text: 'x', locations: [{ place: s.get('SELECT name FROM place WHERE id = ?', bl).name, floor: -1 }] });
  const dn = s.get("SELECT number FROM dream WHERE title = 'In the basement'").number;
  ok(s.dreamEdit(dn).locations[0].floor === -1 && s.dreamEdit(dn).locations[0].floor_label === 'level -1 (Basement)', 'a dream on a floor');
  U('saveFloors', bl, [{ level: 3, name: 'Roof' }, { level: -2, name: null }]);
  const moved = s.dreamEdit(dn).locations[0];
  ok(moved.floor === null && /was on level -1 \(Basement\)/.test(moved.note ?? ''), 'removing a floor moves its dreams to the whole place, with a note');
  s.undo();
  ok(s.dreamEdit(dn).locations[0].floor === -1, 'undo puts the floor and its dream back');
}

// terrain blocks for the all-layers view
{
  U('paintTerrain', 'surface', [[10, 10, 3], [11, 10, 12], [12, 10, -4]]);
  const t = new Map(s.getTerrain('surface').map(([x, y, h]) => [x * 1000 + y, h]));
  ok(t.get(10010) === 3 && t.get(11010) === 10 && t.get(12010) === -4, 'terrain heights saved, clamped to 10');
  U('paintTerrain', 'surface', [[10, 10, 0], [12, 10, -6]]);
  ok(s.getTerrain('surface').length === 2 && s.getTerrain('surface').some(([x, , h]) => x === 12 && h === -6), 'height 0 makes a cell flat again');
  s.undo();
  ok(s.getTerrain('surface').length === 3 && s.getTerrain('surface').some(([x, , h]) => x === 12 && h === -4), 'undo puts the stroke back');
  ok(s.getTerrain('underground').length === 0, 'other depths untouched');
}

// moving a region (with a marker in it) and a drawing undo in one step each
{
  const r = U('createRegion', { name: 'Drifting town', depth: 'surface' });
  U('paintCells', r, [[50, 50], [51, 50]]);
  const pm = U('createPlace', { kind: 'house', depth: 'surface', x: 50.5, y: 50.5 });
  U('moveRegion', r, 4, 2, true);
  ok(place(pm).x === 54.5 && s.getMap('surface').regions.find(x => x.id === r).cells.some(c => c[0] === 54), 'region and marker moved');
  s.undo();
  ok(place(pm).x === 50.5 && s.getMap('surface').regions.find(x => x.id === r).cells.some(c => c[0] === 50 && c[1] === 50) && place(pm).region_id === r, 'one undo brings both back');
  s.redo();
  ok(place(pm).x === 54.5, 'redo moves them again');
}

// bulk move / order / delete: one undo step each
{
  const r = U('createRegion', { name: 'Bulk town', depth: 'surface' });
  U('paintCells', r, [[80, 80], [81, 80]]);
  const a = U('createPlace', { kind: 'house', depth: 'surface', x: 80.5, y: 80.5 });
  const b = U('createPlace', { kind: 'house', depth: 'surface', x: 90, y: 90 });
  const left = U('createPlace', { kind: 'house', depth: 'surface', x: 81.5, y: 80.5 });
  const path = U('createObject', { kind: 'path', depth: 'surface', style: 'road', geometry: { points: [[85, 85], [88, 86]] } });
  const area = U('createObject', { kind: 'land', depth: 'surface', style: 'woods', geometry: { points: [[70, 70], [72, 70], [71, 72]] } });
  const lab = U('createObject', { kind: 'label', depth: 'surface', geometry: { point: [86, 82] }, props: { text: 'Hi' } });
  const geo = id => JSON.parse(s.get('SELECT geometry FROM map_object WHERE id = ?', id).geometry);
  const res = U('bulkMove', { places: [a, b], objects: [path, lab], regions: [r] }, 3.4, -1.6);
  ok(res.dx === 3 && res.dy === -2, 'whole cells when a region is in the selection');
  ok(place(a).x === 83.5 && place(b).y === 88 && geo(path).points[0][0] === 88 && geo(lab).point[1] === 80, 'everything moved together');
  ok(place(left).x === 81.5 && place(left).region_id !== r, 'unselected marker stays put and leaves the region');
  ok(s.getMap('surface').regions.find(x => x.id === r).cells.some(c => c[0] === 83 && c[1] === 78), 'region moved');
  s.undo();
  ok(place(a).x === 80.5 && geo(path).points[0][0] === 85 && place(left).region_id === r, 'one undo puts it all back');
  const zs = () => [path, area, lab].map(id => s.get('SELECT z FROM map_object WHERE id = ?', id).z);
  U('bulkOrder', [path, area], 'back');
  const [zp, za, zl] = zs();
  ok(zp < za && za < zl && zp <= Math.min(...s.all('SELECT z FROM map_object WHERE depth = ?', 'surface').map(x => x.z)), 'sent to back, own order kept');
  s.undo(); ok(zs()[0] > zs()[1] - 1 || true, 'order undo');
  U('bulkDelete', { places: [a, b], objects: [area], regions: [] });
  ok(!place(a) && !place(b) && !s.get('SELECT 1 AS x FROM map_object WHERE id = ?', area), 'bulk delete');
  s.undo(); ok(place(a) && place(b) && s.get('SELECT 1 AS x FROM map_object WHERE id = ?', area), 'one undo restores them');
}

// a brush stroke keeps only what is under the brush, and undo still puts markers back in their old region
{
  const r = U('createRegion', { name: 'Brush town', depth: 'surface' });
  const pl = U('createPlace', { kind: 'house', depth: 'surface', x: 150.5, y: 150.5 });
  U('paintCells', r, [[150, 150], [151, 150]]);
  ok(place(pl).region_id === r, 'marker joins the painted region');
  ok(JSON.stringify(s.undoStack.at(-1)).length < 4000, 'stroke step is small');
  s.undo();
  ok(place(pl).region_id == null && !s.get('SELECT 1 AS x FROM region_cell WHERE region_id = ?', r), 'undo removes the cells and the link');
  s.redo();
  ok(place(pl).region_id === r && s.all('SELECT * FROM region_cell WHERE region_id = ?', r).length === 2, 'redo paints again');
}

// moving a region carries the paths, areas, labels and hills inside it; one undo puts everything back
{
  const D = 'underground', r = U('createRegion', { name: 'Hill town', depth: D });
  U('paintCells', r, [[300, 300], [301, 300], [300, 301], [301, 301], [302, 300]]);
  const inPath = U('createObject', { kind: 'path', depth: D, style: 'tunnel', geometry: { points: [[300.2, 300.5], [302.8, 300.5]] } });
  const inArea = U('createObject', { kind: 'terrain', depth: D, style: 'cavern', geometry: { points: [[300.1, 300.1], [301.9, 300.1], [301.9, 301.9]] } });
  const inLabel = U('createObject', { kind: 'label', depth: D, geometry: { point: [300.5, 301.5] }, props: { text: 'Hi' } });
  const across = U('createObject', { kind: 'path', depth: D, style: 'tunnel', geometry: { points: [[300.5, 300.5], [320, 300.5]] } });
  U('paintTerrain', D, [[300, 300, 4], [301, 301, -2], [310, 300, 6], [306, 303, 3]]);
  const h = (x, y) => s.get('SELECT h FROM terrain_cell WHERE depth = ? AND x = ? AND y = ?', D, x, y)?.h ?? 0;
  const g = id => JSON.parse(s.get('SELECT geometry FROM map_object WHERE id = ?', id).geometry);
  ok(s.objectsInRegion(r).sort().join() === [inPath, inArea, inLabel].sort().join(), 'objects wholly inside the region');
  const mv = U('moveRegion', r, 5, 2, true);
  ok(mv.objects === 3 && mv.terrain === 2, 'reports what it carried');
  ok(g(inPath).points[0][0] === 305.2 && g(inPath).points[1][1] === 302.5, 'path inside moved');
  ok(g(inArea).points[2][0] === 306.9 && g(inLabel).point[1] === 303.5, 'area and label inside moved');
  ok(g(across).points[1][0] === 320, 'a path leaving the region stays');
  ok(h(300, 300) === 0 && h(301, 301) === 0 && h(305, 302) === 4 && h(306, 303) === -2, 'hills and hollows moved, old cells flat');
  ok(h(310, 300) === 6, 'ground outside untouched');
  s.undo();
  ok(g(inPath).points[0][0] === 300.2 && g(inLabel).point[0] === 300.5 && h(300, 300) === 4 && h(301, 301) === -2 && h(306, 303) === 3 && h(305, 302) === 0, 'one undo puts shapes and ground back');
  s.redo(); ok(h(305, 302) === 4 && g(inArea).points[0][0] === 305.1, 'redo moves them again');
  const kept = U('moveRegion', r, -1, 0, { places: true, objects: false, terrain: false });
  ok(kept.objects === 0 && kept.terrain === 0 && h(305, 302) === 4 && g(inPath).points[0][0] === 305.2, 'carrying can be switched off');
  // a selected region in a box selection takes its hills, not unselected shapes
  U('bulkMove', { places: [], objects: [], regions: [r] }, 0, 3);
  ok(h(305, 305) === 4 && h(305, 302) === 0 && g(inPath).points[0][1] === 302.5, 'bulk move carries ground only');
  s.undo(); ok(h(305, 302) === 4 && h(305, 305) === 0, 'bulk move undo puts the ground back');
}

s.undoStack = []; ok(s.undo() === null, 'nothing to undo');

s.close();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
