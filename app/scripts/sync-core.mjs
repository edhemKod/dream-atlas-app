// Copies the shared database code and vocabularies from the repo into the app, so the app and the
// Claude extension always run the same rules.
import { cpSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(app, '..');
mkdirSync(join(app, 'core'), { recursive: true });
for (const f of ['store.js', 'sqlite.js']) cpSync(join(repo, 'mcp', 'server', f), join(app, 'core', f));
cpSync(join(repo, 'db', 'create.mjs'), join(app, 'core', 'create.mjs'));
cpSync(join(repo, 'db', 'schema.sql'), join(app, 'db', 'schema.sql'), { recursive: true });
cpSync(join(repo, 'db', 'vocab'), join(app, 'db', 'vocab'), { recursive: true });
console.log('core synced');
