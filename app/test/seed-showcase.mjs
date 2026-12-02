// Builds a made-up showcase world for screenshots: all three layers, terrain, water, roads, towns,
// about forty dreams over half a year, people, life periods and logged evenings.
//   node test/seed-showcase.mjs <path.db>
// Nothing in it is real. Replaces the file if it exists.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const path = process.argv[2];
if (!path) { console.error('Usage: node test/seed-showcase.mjs <path.db>'); process.exit(1); }
for (const s of ['', '-wal', '-shm']) rmSync(path + s, { force: true });
const s = new AtlasStore(path, join(here, '..', 'db'), await loadDriver());

// ---- helpers ---------------------------------------------------------------------------------
// The world is drawn around the birth house (200, 200) and spread out by K so it fills more of the grid.
const K = 1.8, X = v => +(200 + (v - 200) * K).toFixed(1), P = pts => pts.map(([x, y]) => [X(x), X(y)]);
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const blob = (cx0, cy0, rx0, ry0, wobble = 0) => {
  const cx = X(cx0), cy = X(cy0), rx = rx0 * K, ry = ry0 * K;
  const c = [];
  for (let x = Math.floor(cx - rx - 2); x <= cx + rx + 2; x++) for (let y = Math.floor(cy - ry - 2); y <= cy + ry + 2; y++) {
    const a = Math.atan2(y - cy, x - cx), k = 1 + wobble * Math.sin(a * 3 + cx) * 0.5;
    if (((x - cx) / (rx * k)) ** 2 + ((y - cy) / (ry * k)) ** 2 <= 1) c.push([x, y]);
  }
  return c;
};
const ring = (cx, cy, rx, ry, n = 14, wobble = 0.15) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2, k = 1 + (rnd() - 0.5) * wobble * 2;
  return [+(cx + Math.cos(a) * rx * k).toFixed(1), +(cy + Math.sin(a) * ry * k).toFixed(1)];
});
const area = (depth, style, points, name) => {
  const kind = { water: 'water', deep: 'water', fog: 'fog' }[style] ?? 'terrain';
  const id = s.createObject({ kind, depth, style, geometry: { points: P(points) } });
  if (name) s.updateObject(id, { props: { name } });
  return id;
};
const path_ = (depth, style, points, name) => {
  const id = s.createObject({ kind: 'path', depth, style, geometry: { points: P(points) } });
  if (name) s.updateObject(id, { props: { name } });
  return id;
};
const region = (name, depth, color, cells) => { const id = s.createRegion({ name, depth, color }); s.paintCells(id, cells); return id; };
const place = (kind, depth, x, y, name) => { const id = s.createPlace({ kind, depth, x: X(x), y: X(y) }); if (name) s.updatePlace(id, { name }); return id; };
const hill = (depth, cx0, cy0, r0, h) => {
  const cx = Math.round(X(cx0)), cy = Math.round(X(cy0)), r = Math.round(r0 * K);
  const cells = [];
  for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) {
    const d = Math.hypot(x - cx, y - cy) / r;
    if (d < 1) cells.push([x, y, Math.round(h * (1 - d * d))]);
  }
  return cells;
};
// Several hills merged: each cell keeps its highest value.
const range = (...hills) => { const m = new Map(); for (const c of hills.flat()) { const k = c[0] + ',' + c[1]; if (!m.has(k) || m.get(k)[2] < c[2]) m.set(k, c); } return [...m.values()].filter(c => c[2] !== 0); };
const label = (depth, x, y, text, size = 1.4, color = '#6F97B4') => s.createObject({ kind: 'label', depth, geometry: { point: [X(x), X(y)] }, props: { text, size, color } });
const S = 'surface', U = 'underground', H = 'high';

// ---- surface ---------------------------------------------------------------------------------
// The sea in the south, a bay and an island
area(S, 'water', [[120, 238], [150, 232], [176, 236], [198, 231], [214, 236], [236, 230], [262, 236], [284, 232], [290, 290], [120, 290]], 'The Quiet Sea');
area(S, 'deep', [[150, 262], [200, 256], [250, 260], [280, 266], [282, 290], [146, 290]]);
area(S, 'sand', [[150, 231], [176, 234], [198, 229], [214, 233], [236, 227], [262, 233], [262, 237], [236, 232], [214, 238], [198, 234], [176, 238], [150, 235]]);
area(S, 'sand', ring(238, 252, 9, 6, 12, 0.1));
area(S, 'woods', ring(238, 251, 6, 4, 10, 0.1));
// The river from the north hills to the bay, with a stream
path_(S, 'river', [[188, 118], [184, 140], [190, 160], [186, 182], [192, 200], [189, 216], [194, 232]], 'Silver River');
path_(S, 'stream', [[160, 176], [170, 182], [180, 184], [186, 186]]);
area(S, 'water', ring(172, 132, 7, 5, 12, 0.12), 'Mirror Lake');
// Woods, meadows, fields, rock
area(S, 'woods', [[140, 150], [160, 144], [178, 150], [182, 170], [172, 186], [150, 188], [138, 172]], 'Whispering Woods');
area(S, 'woods', [[226, 140], [244, 134], [262, 142], [266, 160], [252, 170], [232, 166]]);
area(S, 'meadow', [[196, 150], [216, 146], [224, 162], [212, 176], [198, 172]]);
area(S, 'fields', [[150, 196], [176, 194], [180, 218], [156, 222], [146, 210]]);
area(S, 'rock', [[240, 142], [256, 140], [262, 152], [250, 158], [240, 152]]);
area(S, 'burned', ring(150, 166, 5, 4, 9, 0.2));
area(S, 'fog', [[96, 140], [130, 136], [134, 200], [126, 236], [96, 240]]);
area(S, 'fog', [[270, 120], [310, 118], [312, 200], [278, 206], [272, 170]]);
// Terrain: the Glass Mountains (NE), hills over the woods (NW), a small hill by the castle
s.paintTerrain(S, range(hill(S, 250, 150, 11, 7), hill(S, 240, 141, 8, 5), hill(S, 262, 160, 8, 4), hill(S, 256, 138, 6, 4),
  hill(S, 160, 158, 9, 3), hill(S, 150, 170, 6, 2), hill(S, 210, 166, 5, 3), hill(S, 238, 252, 4, 2)));

// Roads and rail
path_(S, 'avenue', [[200, 200], [210, 200], [222, 199], [236, 198]], 'Lantern Avenue');
path_(S, 'street', [[210, 200], [211, 190], [212, 180], [210, 170]]);
path_(S, 'street', [[216, 192], [228, 191], [236, 186]]);
path_(S, 'street', [[214, 206], [226, 207], [230, 214], [224, 226]]);
path_(S, 'street', [[200, 200], [196, 200], [186, 201], [170, 200], [156, 204]]);
path_(S, 'bridge', [[186.8, 200.8], [193.6, 200.4]], 'Old Bridge');
path_(S, 'railway', [[204, 120], [202, 150], [204, 180], [206, 196], [212, 214], [214, 230]]);
path_(S, 'footpath', [[212, 180], [224, 172], [238, 162], [248, 152]]);
path_(S, 'footpath', [[186, 186], [174, 176], [162, 168], [152, 158]]);
path_(S, 'wall', [[202, 168], [208, 164], [214, 166], [212, 172], [204, 172], [202, 168]]);
path_(S, 'coastline', [[120, 238], [150, 232], [176, 236]]);

// Regions
const town = region('Old Town', S, '#ECE9FB', blob(218, 198, 12, 9, 0.2));
const woods = region('Whispering Woods', S, '#E2F1E4', blob(160, 166, 18, 18, 0.15));
const mountains = region('Glass Mountains', S, '#E3EEFB', blob(250, 150, 16, 14, 0.2));
const harbour = region('Harbour', S, '#FBEBD5', blob(214, 226, 10, 5, 0.1));
const fields = region('Fields of Noon', S, '#EFEDE6', blob(163, 208, 14, 10, 0.1));
const island = region('Island of Bells', S, '#D6EFF1', blob(238, 252, 9, 6));
const nightmare = region('The Hollow', S, '#FBE4E8', blob(150, 166, 6, 5));

// Places
const birth = s.all("SELECT p.id FROM place p JOIN vocab_term k ON k.id = p.kind_term_id WHERE k.code = 'birth_house'")[0]?.id;
const station = place('station', S, 206, 196, 'Central Station');
const market = place('market', S, 222, 194, 'Lantern Market');
place('block', S, 214, 192); place('block', S, 216, 204); place('block', S, 224, 202);
place('house', S, 228, 196); place('house', S, 230, 202); place('house', S, 204, 206);
// Old Town fills up along its streets
for (const [x, y, k] of [[212, 196, 'block'], [217, 196, 'house'], [221, 197, 'house'], [226, 194, 'block'], [213, 203, 'house'], [219, 203, 'block'],
  [223, 209, 'house'], [228, 210, 'house'], [210, 186, 'block'], [214, 185, 'house'], [232, 197, 'house'], [234, 188, 'house'], [207, 202, 'house'], [229, 213, 'block']]) place(k, S, x, y);
const school = place('school', S, 220, 188, 'The Old School');
const cafe = place('cafe', S, 226, 206, 'Blue Door Café');
place('hospital', S, 232, 192);
const tower = place('tower', S, 228, 186, 'Clock Tower');
const castle = place('castle', S, 208, 168, 'Hill Castle');
const harb = place('harbour', S, 214, 230, 'Harbour');
place('pier', S, 220, 232); place('warehouse', S, 208, 226);
const lighthouse = place('tower', S, 242, 250, 'Lighthouse');
const bells = place('ruins', S, 236, 254, 'Bell Ruins');
const peak = place('peak', S, 252, 148, 'Glass Peak');
const cave = place('cave', S, 244, 158, 'Echo Cave');
place('waterfall', S, 186, 146); place('spring', S, 176, 128);
const lake = place('lake', S, 172, 132, 'Mirror Lake');
const greatTree = place('great_tree', S, 158, 162, 'The Great Tree');
const lab = place('labyrinth', S, 150, 166, 'Green-door Labyrinth');
place('forest', S, 166, 176); place('forest', S, 236, 150);
place('cottage', S, 168, 206); place('orchard', S, 158, 214);
place('crossroads', S, 186, 201); place('gas_station', S, 176, 200);
place('portal', S, 120, 190, 'Fog Gate');
place('pin_lucidity', S, 254, 144); place('pin_danger', S, 150, 170); place('pin_question', S, 112, 160); place('pin_memory', S, 200, 204);
place('stadium', S, 196, 186, 'Stadium');
label(S, 200, 268, 'The Quiet Sea', 1.8);
label(S, 113, 214, 'Unexplored', 1.2, '#9A958B');

// ---- underground -----------------------------------------------------------------------------
area(U, 'cavern', [[236, 150], [252, 146], [262, 156], [254, 168], [238, 166]], 'Crystal Caverns');
area(U, 'room', [[204, 190], [216, 190], [216, 200], [204, 200]], 'Metro Hall');
area(U, 'room', [[220, 196], [228, 196], [228, 204], [220, 204]]);
area(U, 'cavern', ring(160, 166, 9, 7, 12, 0.2), 'Root Halls');
area(U, 'chasm', [[180, 210], [196, 206], [200, 214], [184, 220]]);
area(U, 'water', ring(226, 220, 6, 4, 10, 0.1), 'Underground Lake');
path_(U, 'tunnel', [[210, 195], [224, 200], [240, 190], [246, 160]]);
path_(U, 'tunnel', [[210, 195], [200, 196], [180, 184], [164, 168]]);
path_(U, 'passage', [[224, 200], [226, 214], [226, 218]]);
path_(U, 'sealed', [[190, 210], [176, 220], [160, 224]]);
const metro = place('metro', U, 208, 195, 'Metro: Central');
const crystal = place('cave', U, 246, 156, 'Crystal Caverns');
place('hidden_room', U, 224, 200, 'The Hidden Room'); place('labyrinth', U, 160, 166, 'Root Maze');
place('drain', U, 226, 216); place('sealed_door', U, 176, 220); place('stairs', U, 214, 192);
place('void', U, 190, 212, 'The Drop');
region('Under-Town', U, '#F3E8F7', blob(216, 197, 12, 8));
region('Deep Roots', U, '#EFEDE6', blob(160, 166, 10, 8));
s.paintTerrain(U, [...hill(U, 248, 156, 10, -4)]);

// ---- high elevation --------------------------------------------------------------------------
area(H, 'cloud', ring(206, 166, 12, 7, 14, 0.15), 'Cloud Garden');
area(H, 'cloud', ring(250, 146, 10, 6, 12, 0.2));
area(H, 'rooftop', [[222, 182], [234, 182], [234, 190], [222, 190]], 'Tower Top');
area(H, 'rooftop', [[204, 190], [212, 190], [212, 198], [204, 198]]);
path_(H, 'skybridge', [[228, 186], [218, 178], [208, 168]], 'Glass Bridge');
path_(H, 'skybridge', [[208, 194], [222, 186]]);
path_(H, 'sightline', [[228, 186], [252, 148]]);
const skyCastle = place('castle', H, 208, 166, 'Castle in the Clouds');
const skyTower = place('tower', H, 228, 186, 'Clock Tower Top');
place('vantage', H, 252, 146, 'Above the Peak'); place('giant_structure', H, 236, 170, 'The Floating Arch');
region('Sky Quarter', H, '#E3EEFB', blob(218, 178, 14, 10));

// Links between layers
s.setDoors(station, ['underground']); s.setDoors(tower, ['high']); s.setDoors(castle, ['high']); s.setDoors(cave, ['underground']);
s.linkPlaces({ a: station, b: metro, kind: 'tunnel' });
s.linkPlaces({ a: tower, b: skyTower, kind: 'tunnel' });
s.linkPlaces({ a: castle, b: skyCastle, kind: 'tunnel' });
s.linkPlaces({ a: cave, b: crystal, kind: 'tunnel' });

// ---- life ------------------------------------------------------------------------------------
s.saveLifeEvent({ kind: 'period', title: 'Summer by the sea', starts_on: '2026-07-01', ends_on: '2026-08-20',
  triplets: [{ area: 'leisure', quality: 'calm', feeling: 'peaceful' }] });
s.saveLifeEvent({ kind: 'period', title: 'New job', starts_on: '2026-09-01', ends_on: '2026-12-31',
  triplets: [{ area: 'work', quality: 'demanding', feeling: 'anxious' }, { area: 'learning', quality: 'new', feeling: 'excited' }] });
s.saveLifeEvent({ kind: 'event', title: 'Moving house', starts_on: '2026-10-18', ends_on: '2026-10-19',
  triplets: [{ area: 'home', quality: 'changing', feeling: 'insecure' }] });
s.saveLifeEvent({ kind: 'period', title: 'Childhood', starts_on: '1994-01-01', ends_on: '2001-08-31' });

// ---- dreams ----------------------------------------------------------------------------------
const T = (list, ...v) => v.map(value => ({ list, value }));
const D = [
  ['2026-07-03', 'Swimming to the lighthouse', 'positive', 'vivid', 'flicker', { place: 'Lighthouse' }, ['adventure'], ['Swimming'], ['joyful', 'energetic']],
  ['2026-07-06', 'The bells under the water', 'neutral', 'symbolic', 'none', { place: 'Bell Ruins' }, ['symbolic', 'exploration'], [], ['thoughtful']],
  ['2026-07-10', 'Late train from Central', 'negative', 'loop', 'none', { place: 'Central Station' }, ['conflict'], ['Arriving too late'], ['anxious']],
  ['2026-07-14', 'Flying over the bay', 'positive', 'vivid', 'sustained', { region: 'Harbour' }, ['flying', 'lucid'], ['Flying'], ['excited', 'powerful']],
  ['2026-07-19', 'A market that sold memories', 'positive', 'vivid', 'none', { place: 'Lantern Market' }, ['symbolic', 'absurd'], [], ['playful', 'aware']],
  ['2026-07-23', 'Green doors again', 'negative', 'loop', 'none', { place: 'Green-door Labyrinth' }, ['nightmare'], ['Trying again and again', 'Locked up'], ['scared', 'helpless']],
  ['2026-07-28', 'Grandpa at the café', 'positive', 'chat', 'none', { place: 'Blue Door Café' }, ['reunion', 'discussion'], ['Dead person alive'], ['loving', 'content']],
  ['2026-08-02', 'The lake was a mirror', 'neutral', 'transparent', 'flicker', { place: 'Mirror Lake' }, ['symbolic'], ['Mirror'], ['thoughtful', 'aware']],
  ['2026-08-07', 'Climbing Glass Peak', 'positive', 'vivid', 'sustained', { place: 'Glass Peak' }, ['adventure', 'lucid'], [], ['proud', 'hopeful']],
  ['2026-08-12', 'Exam in the old school', 'negative', 'vivid', 'none', { place: 'The Old School' }, ['learning', 'conflict'], ['Failing an exam', 'School and studying'], ['insecure', 'anxious']],
  ['2026-08-16', 'The castle in the clouds', 'positive', 'vivid', 'control', { place: 'Castle in the Clouds' }, ['flying', 'lucid'], ['Flying', 'Magical powers'], ['powerful', 'joyful']],
  ['2026-08-21', 'Chased through the woods', 'negative', 'vivid', 'none', { region: 'Whispering Woods' }, ['nightmare'], ['Chased'], ['scared']],
  ['2026-08-27', 'Fog at the edge of the map', 'neutral', 'transparent', 'none', { quadrant: 'NW', note: 'far west, past the border' }, ['exploration'], ['Sensed presence'], ['confused']],
  ['2026-09-02', 'First day in a glass office', 'negative', 'vivid', 'none', { region: 'Old Town' }, ['conflict'], ['Inappropriately dressed'], ['insecure', 'anxious']],
  ['2026-09-05', 'The metro that never stopped', 'negative', 'loop', 'flicker', { place: 'Metro: Central' }, ['absurd'], ['Losing control of a vehicle'], ['helpless']],
  ['2026-09-09', 'Mira showed me the hidden room', 'positive', 'chat', 'none', { place: 'The Hidden Room' }, ['exploration', 'discussion'], ['New room at home'], ['trusting', 'excited']],
  ['2026-09-13', 'Falling from the Glass Bridge', 'negative', 'vivid', 'flicker', { region: 'Sky Quarter', depth: 'high' }, ['nightmare'], ['Falling', 'Verge of falling'], ['scared']],
  ['2026-09-17', 'Crystal caverns humming', 'positive', 'vivid', 'sustained', { place: 'Crystal Caverns' }, ['exploration', 'lucid'], [], ['peaceful', 'aware']],
  ['2026-09-21', 'Teeth in the clock tower', 'negative', 'symbolic', 'none', { place: 'Clock Tower' }, ['symbolic'], ['Teeth falling out'], ['ashamed']],
  ['2026-09-26', 'Talking with Dad on the pier', 'positive', 'chat', 'none', { region: 'Harbour' }, ['discussion', 'reunion'], [], ['appreciated', 'content']],
  ['2026-09-30', 'A tidal wave over the fields', 'negative', 'vivid', 'none', { region: 'Fields of Noon' }, ['nightmare', 'loss'], ['Floods or tidal waves'], ['scared', 'helpless']],
  ['2026-10-04', 'The Great Tree spoke', 'positive', 'transparent', 'flicker', { place: 'The Great Tree' }, ['learning', 'symbolic'], ['Superior knowledge'], ['thoughtful', 'respected']],
  ['2026-10-08', 'Lost keys in Old Town', 'neutral', 'loop', 'none', { region: 'Old Town' }, ['absurd'], ['Trying again and again'], ['bored', 'confused']],
  ['2026-10-12', 'Under the stadium', 'positive', 'vivid', 'flicker', { place: 'Stadium' }, ['adventure'], [], ['excited']],
  ['2026-10-19', 'Boxes everywhere', 'neutral', 'vivid', 'none', { quadrant: 'SE', note: 'a new flat near the harbour?' }, ['loss'], ['New room at home'], ['insecure', 'thoughtful']],
  ['2026-10-20', 'The house had one more floor', 'positive', 'vivid', 'flicker', { place: 'Birth house' }, ['exploration'], ['New room at home'], ['hopeful']],
  ['2026-10-24', 'Root maze with Leo', 'negative', 'vivid', 'none', { place: 'Root Maze' }, ['conflict', 'nightmare'], ['Locked up'], ['angry', 'scared']],
  ['2026-10-29', 'Flying lessons above the peak', 'positive', 'vivid', 'control', { place: 'Above the Peak' }, ['flying', 'lucid', 'learning'], ['Flying'], ['proud', 'creative']],
  ['2026-11-02', 'The floating arch', 'positive', 'transparent', 'sustained', { place: 'The Floating Arch' }, ['lucid', 'symbolic'], [], ['peaceful']],
  ['2026-11-05', 'The drop', 'negative', 'vivid', 'none', { place: 'The Drop' }, ['nightmare'], ['Falling'], ['scared', 'lonely']],
  ['2026-11-09', 'Mira at the market', 'positive', 'chat', 'none', { place: 'Lantern Market' }, ['reunion', 'discussion'], ['Delicious food'], ['joyful', 'loving']],
  ['2026-11-13', 'Echo cave', 'neutral', 'transparent', 'flicker', { place: 'Echo Cave' }, ['exploration'], ['Sensed presence'], ['thoughtful']],
  ['2026-11-17', 'Train to the fog gate', 'neutral', 'vivid', 'none', { place: 'Fog Gate' }, ['adventure', 'exploration'], [], ['hopeful', 'confused']],
  ['2026-11-21', 'Storm over the harbour', 'negative', 'vivid', 'none', { place: 'Harbour' }, ['loss'], ['Tornadoes or strong winds'], ['sad', 'helpless']],
  ['2026-11-24', 'Lucid in the castle', 'positive', 'vivid', 'control', { place: 'Hill Castle' }, ['lucid', 'adventure'], ['Magical powers'], ['powerful', 'excited']],
  ['2026-11-27', 'Tea with Grandpa in the orchard', 'positive', 'chat', 'none', { region: 'Fields of Noon' }, ['reunion'], ['Dead person alive'], ['loving', 'peaceful']],
  ['2026-11-29', 'Underground lake swim', 'positive', 'vivid', 'flicker', { region: 'Under-Town', depth: 'underground' }, ['exploration'], ['Swimming'], ['content']],
  ['2026-12-01', 'Bells ringing at noon', 'neutral', 'symbolic', 'none', { quadrant: 'SE', note: 'on the island?' }, ['symbolic'], [], ['thoughtful']],
  ['2026-12-02', 'Late for the ferry', 'negative', 'loop', 'none', { quadrant: 'S', note: 'harbour, south' }, ['conflict'], ['Arriving too late'], ['anxious']],
];
const people = { 'Mira': ['K', 'F', 'my friend Mira'], 'Grandpa': ['R', 'M', 'grandpa'], 'Dad': ['F', 'M', 'dad'], 'Leo': ['K', 'M', 'Leo from school'] };
for (const [i, [on, title, mood, type, lucidity, loc, themes, motifs, feelings]] of D.entries()) {
  const who = Object.keys(people).find(p => title.includes(p));
  const l = { ...loc };
  if (l.quadrant === 'S') { l.quadrant = 'SE'; }
  if (l.region || l.place) l.depth = l.depth ?? undefined;
  s.logDream({
    dreamed_on: on, title, raw_text: `${title}. (A made-up dream for the Dream Atlas screenshots.)`, mood, dream_type: type === 'symbolic' ? 'vivid' : type,
    lucidity, vividness: 2 + (i % 4), recall: 2 + ((i * 3) % 4), last_of_night: true,
    locations: [l],
    tags: [...T('theme', ...themes), ...T('motif', ...motifs), ...T('feeling', ...feelings)],
    triplets: on >= '2026-09-01' && i % 3 === 0 ? [{ area: 'work', quality: 'demanding', feeling: feelings[0] }] : [],
    characters: who ? [{ label: people[who][2], person: who, identity: people[who][0], gender: people[who][1] }] : [],
  });
}
// An old remembered dream from childhood
s.logDream({ date_precision: 'era', era: 'Childhood', title: 'The tall neighbour', raw_text: 'He could reach the roofs. (Made up.)',
  mood: 'neutral', recurring: 'often', locations: [{ quadrant: 'C', note: 'outside the birth house' }], tags: T('theme', 'symbolic') });

// ---- nights and evenings ---------------------------------------------------------------------
const day = (d, k) => new Date(Date.parse(d + 'T12:00:00Z') + k * 86400000).toISOString().slice(0, 10);
const dreamDays = new Set(D.map(d => d[0]));
const teas = ['chamomile', 'mugwort', 'valerian', 'lavender'], stones = ['amethyst', 'moonstone'];
for (let k = 0; k < 40; k++) {
  const morning = day('2026-10-24', k);
  if (morning > '2026-12-02') break;
  const evening = day(morning, -1), had = dreamDays.has(morning);
  const habits = [];
  habits.push({ habit: 'dinner', item: k % 3 ? 'light' : 'heavy', at: k % 3 ? '19:00' : '22:00' });
  if (k % 2 === 0) habits.push({ habit: 'tea', item: teas[k % teas.length], at: '21:30' });
  if (k % 4 === 1) habits.push({ habit: 'pillow_stone', item: stones[k % 2] });
  if (k % 3 === 0) habits.push({ habit: 'pillow_herb', item: 'mugwort' });
  if (k % 5 < 2) habits.push({ habit: 'meditation', at: '22:00', minutes: 10 + (k % 3) * 5 });
  if (k % 6 === 4) habits.push({ habit: 'alcohol' });
  if (k % 4 === 2) habits.push({ habit: 'caffeine' });
  if (k % 3 !== 1) habits.push({ habit: 'screens' });
  s.saveEvening({ evening, bedtime: ['22:45', '23:15', '23:40', '00:30'][k % 4], habits });
  s.saveNight({ morning, recalled: had ? 1 + (k % 2) : (k % 3 === 0 ? 1 : 0), fragments: k % 4 === 3 ? 1 : 0, sleep_quality: 2 + (k % 4) });
}
s.close();
console.log('showcase seeded', path);
