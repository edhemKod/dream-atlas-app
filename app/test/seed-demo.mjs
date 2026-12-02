// Builds a demo database for screenshots and manual testing: node test/seed-demo.mjs <path.db>
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';
import { MapStore } from '../main/mapstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const path = process.argv[2];
for (const s of ['', '-wal', '-shm']) rmSync(path + s, { force: true });
const s = new MapStore(path, join(here, '..', 'db'), await loadDriver());
const D = 'surface';
const rect = (x0, y0, x1, y1) => { const c = []; for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) c.push([x, y]); return c; };
const blob = (cx, cy, rx, ry) => { const c = []; for (let x = cx - rx; x <= cx + rx; x++) for (let y = cy - ry; y <= cy + ry; y++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) c.push([x, y]); return c; };

s.createObject({ kind: 'water', depth: D, style: 'water', geometry: { points: [[150, 236], [175, 232], [200, 238], [222, 231], [250, 236], [252, 260], [150, 260]] } });
s.createObject({ kind: 'fog', depth: D, style: 'fog', geometry: { points: [[150, 150], [166, 150], [166, 236], [150, 236]] } });
s.createObject({ kind: 'fog', depth: D, style: 'fog', geometry: { points: [[232, 150], [252, 150], [252, 232], [236, 233], [234, 200]] } });
const river = s.createObject({ kind: 'path', depth: D, style: 'river', geometry: { points: [[171, 150], [168, 172], [173, 195], [169, 215], [172, 234]] } });
s.updateObject(river, { props: { name: 'The river' } });
s.createObject({ kind: 'path', depth: D, style: 'street', geometry: { points: [[200, 200], [212, 197], [226, 196]] } });
s.createObject({ kind: 'path', depth: D, style: 'street', geometry: { points: [[200, 200], [186, 200], [172, 199]] } });
s.createObject({ kind: 'path', depth: D, style: 'street', geometry: { points: [[212, 197], [214, 188]] } });
s.createObject({ kind: 'path', depth: D, style: 'railway', geometry: { points: [[200, 200], [196, 190], [194, 180]] } });
s.createObject({ kind: 'path', depth: D, style: 'bridge', geometry: { points: [[168.5, 199], [175.5, 199.2]] } });
s.createObject({ kind: 'terrain', depth: D, style: 'woods', geometry: { points: [[176, 170], [186, 166], [190, 176], [182, 184], [175, 180]] } });

const city = s.createRegion({ name: 'The City', depth: D, color: '#ECE9FB' }); s.paintCells(city, blob(216, 192, 8, 6));
const night = s.createRegion({ name: 'Nightmare land', depth: D, color: '#FBE4E8' }); s.paintCells(night, blob(186, 216, 7, 5));
const lucid = s.createRegion({ name: 'Lucid heights', depth: D, color: '#E3EEFB' }); s.paintCells(lucid, blob(194, 178, 5, 4));

const st = s.createPlace({ kind: 'station', depth: D, x: 194, y: 178.5 }); s.updatePlace(st, { name: 'Stadium Station' }); s.setDoors(st, ['high', 'underground']);
const castle = s.createPlace({ kind: 'castle', depth: D, x: 207, y: 168 }); s.updatePlace(castle, { name: 'Hill castle' }); s.setDoors(castle, ['high']);
s.createPlace({ kind: 'market', depth: D, x: 214, y: 195 });
s.createPlace({ kind: 'block', depth: D, x: 218, y: 189 });
s.createPlace({ kind: 'toll', depth: D, x: 226, y: 196 });
s.createPlace({ kind: 'cave', depth: D, x: 182, y: 212 });
const lab = s.createPlace({ kind: 'labyrinth', depth: D, x: 189, y: 218 }); s.updatePlace(lab, { name: 'Green-door labyrinth' });
s.createPlace({ kind: 'forest', depth: D, x: 182, y: 174 });
s.createPlace({ kind: 'pin_lucidity', depth: D, x: 196, y: 175 });
s.createObject({ kind: 'label', depth: D, geometry: { point: [201, 248] }, props: { text: 'The sea', size: 1.6, color: '#6F97B4' } });

s.logDream({ dreamed_on: '2026-11-29', title: 'Train under the stadium', raw_text: 'There was a train under the stands...', mood: 'positive', lucidity: 'flicker',
  locations: [{ place: 'Stadium Station' }], tags: [{ list: 'theme', value: 'adventure' }, { list: 'theme', value: 'lucid' }] });
s.logDream({ dreamed_on: '2026-11-30', title: 'Green doors again', raw_text: 'Corridors with green doors, no exit.', mood: 'negative',
  locations: [{ region: 'Nightmare land' }], tags: [{ list: 'theme', value: 'nightmare' }] });
s.logDream({ dreamed_on: '2026-12-01', title: 'Ferry from the pit', raw_text: 'A ferry going north on the river.', mood: 'neutral',
  locations: [{ quadrant: 'SW', note: 'near the river, south' }], tags: [{ list: 'theme', value: 'exploration' }] });
s.close();
console.log('demo seeded', path);
