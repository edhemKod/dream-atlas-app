// Checks the backup on app start: node --no-warnings test/backup.test.mjs
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AtlasStore } from '../main/atlasstore.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'atlas-b-'));
const driver = await loadDriver();
const s = new AtlasStore(join(dir, 'a.db'), join(here, '..', 'db'), driver);
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL', n); } };

s.saveDream({ dream: { dreamed_on: '2026-12-01', raw_text: 'kept safe' } });
const t0 = Date.parse('2026-12-01T08:00:00');
let r = s.backup({ now: t0 });
ok(!r.skipped && readdirSync(join(dir, 'backups')).length === 1, 'first backup written');
r = s.backup({ now: t0 + 60_000 });
ok(r.skipped, 'restart within the hour is skipped');
for (let i = 1; i <= 12; i++) s.backup({ now: t0 + i * 3 * 3600_000, minAgeMs: 0 });
const files = readdirSync(join(dir, 'backups')).sort();
ok(files.length === 10, 'only the newest 10 are kept: ' + files.length);
const copy = new AtlasStore(join(dir, 'backups', files.at(-1)), join(here, '..', 'db'), driver);
ok(copy.journal({}).dreams[0].excerpt === 'kept safe', 'backup opens and has the data');
copy.close(); s.close();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
