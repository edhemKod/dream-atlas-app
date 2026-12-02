// Copies the schema and vocabularies from db/ into the extension (mcp/db/), which carries its own copy
// so the packed .mcpb is self-contained. Run automatically by the extension's tests and build.
import { cpSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'mcp', 'db'), { recursive: true });
cpSync(join(root, 'db', 'schema.sql'), join(root, 'mcp', 'db', 'schema.sql'));
cpSync(join(root, 'db', 'vocab'), join(root, 'mcp', 'db', 'vocab'), { recursive: true });
cpSync(join(root, 'db', 'create.mjs'), join(root, 'mcp', 'server', 'create.mjs'));
console.log('extension db synced');
