// Packs the Claude desktop extension into dist/dream-atlas.mcpb:
//   npm run build:mcpb
// Installs the extension's production dependencies first, so the bundle carries everything it needs.
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mcp = join(root, 'mcp');
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit' });

mkdirSync(join(root, 'dist'), { recursive: true });
run('node scripts/sync-mcp.mjs');
run("npm ci --omit=dev", mcp);
run(`npx mcpb validate "${join(mcp, 'manifest.json')}"`);
run(`npx mcpb pack "${mcp}" "${join(root, 'dist', 'dream-atlas.mcpb')}"`);
