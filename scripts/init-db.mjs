// Creates a fresh Dream Atlas database and loads the vocabularies.
// Usage: node scripts/init-db.mjs [path/to/dream-atlas.db] [--force]
// Needs Node 22.13+ (built-in node:sqlite, no npm install).

import { existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../db/create.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const force = args.includes('--force');
const dbPath = resolve(args.find(a => !a.startsWith('--')) ?? join(root, 'data', 'dream-atlas.db'));

if (existsSync(dbPath)) {
  if (!force) {
    console.error(`Database already exists: ${dbPath}\nRun with --force to replace it (this deletes all data in it).`);
    process.exit(1);
  }
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
}

const { db, counts } = createDatabase(dbPath, join(root, 'db'), p => new DatabaseSync(p));
db.close();
console.log(`Created ${dbPath}`);
console.table(counts);
