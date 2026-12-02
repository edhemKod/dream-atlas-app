// Picks a SQLite driver: Node's built-in node:sqlite when the runtime has it, otherwise
// node-sqlite3-wasm (pure WebAssembly, works in any Node or Electron runtime).
// Both are exposed through the same small interface: exec, prepare().run/get/all, close.

class WasmDb {
  constructor(Database, path) { this.db = new Database(path); }
  exec(sql) { this.db.exec(sql); }
  prepare(sql) {
    const db = this.db;
    const args = p => (p.length ? p.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)) : undefined);
    return {
      run: (...p) => { const r = db.run(sql, args(p)); return { changes: r.changes, lastInsertRowid: r.lastInsertRowid }; },
      get: (...p) => db.get(sql, args(p)) ?? undefined,
      all: (...p) => db.all(sql, args(p)),
    };
  }
  close() { this.db.close(); }
}

export async function loadDriver() {
  const forced = process.env.DREAM_ATLAS_DRIVER;
  if (forced !== 'wasm') {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      return { name: 'node:sqlite', wal: true, open: path => new DatabaseSync(path) };
    } catch (e) {
      if (forced === 'node') throw e;
    }
  }
  const mod = await import('node-sqlite3-wasm');
  const Database = mod.default?.Database ?? mod.Database;
  return { name: 'wasm', wal: false, open: path => new WasmDb(Database, path) };
}
