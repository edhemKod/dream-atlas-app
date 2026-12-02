// Dream Atlas desktop app: main process. Opens the same database the Claude extension uses and
// exposes a small whitelisted API to the map UI.
import { app, BrowserWindow, ipcMain, Menu, shell, dialog } from 'electron';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { AtlasStore } from './atlasstore.js';
import { UserError } from '../core/store.js';
import { loadDriver } from '../core/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const configPath = () => join(app.getPath('userData'), 'config.json');
const readConfig = () => { try { return JSON.parse(readFileSync(configPath(), 'utf8')); } catch { return {}; } };
const writeConfig = c => { mkdirSync(dirname(configPath()), { recursive: true }); writeFileSync(configPath(), JSON.stringify(c, null, 2)); };
const defaultDb = () => join(homedir(), 'DreamAtlas', 'dream-atlas.db');

let store = null;
let win = null;

async function openStore(dbPath) {
  store?.close();
  store = new AtlasStore(dbPath, join(here, '..', 'db'), await loadDriver());
  writeConfig({ ...readConfig(), dbPath });
  try { store.backup(); } catch (e) { console.error('Backup failed:', e.message); }
}

const API = [
  'status', 'vocab', 'getMap', 'dreamsAt', 'inbox', 'recentDreams', 'getDream',
  'createPlace', 'updatePlace', 'setDoors', 'deletePlace',
  'createRegion', 'updateRegion', 'paintCells', 'moveRegion', 'deleteRegion',
  'createObject', 'updateObject', 'deleteObject', 'assignLocation', 'linkPlaces', 'unlinkPlaces', 'saveFloors', 'getTerrain', 'paintTerrain', 'bulkMove', 'bulkOrder', 'bulkDelete',
  'journalVocab', 'journal', 'dreamEdit', 'saveDream', 'deleteDream', 'saveDrawing', 'deleteSketch',
  'lifeEvents', 'lifeEventDreams', 'saveLifeEvent', 'deleteLifeEvent', 'modeData', 'areaSummary', 'regionStats', 'stackDreams', 'dashboard',
  'people', 'personDreams', 'savePerson', 'deletePerson', 'saveNight', 'nights', 'recallStats', 'habitStats', 'saveEvening', 'evenings', 'periodDreamsOf', 'moveInPeriod',
  'undo', 'redo',
];

// Map edits that Ctrl Z can take back, with the words shown in the undo toast.
const UNDO_LABEL = {
  createPlace: 'add marker', updatePlace: 'edit marker', setDoors: 'change doors', deletePlace: 'delete marker',
  createRegion: 'add region', updateRegion: 'edit region', paintCells: 'paint region', moveRegion: 'move region', deleteRegion: 'delete region',
  createObject: 'draw', updateObject: 'edit drawing', deleteObject: 'delete drawing',
  linkPlaces: 'link places', unlinkPlaces: 'unlink places', saveFloors: 'change floors', paintTerrain: 'shape terrain', bulkMove: 'move selection', bulkOrder: 'reorder selection', bulkDelete: 'delete selection',
};
const undoLabel = (method, args) => {
  if (method === 'updatePlace' && args[1] && ('x' in args[1] || 'y' in args[1])) return 'move marker';
  if (method === 'updateObject' && args[1]?.geometry) return args[1].moved ? 'move drawing' : 'reshape drawing';
  if (method === 'updateObject' && args[1]?.order) return args[1].order === 'front' ? 'bring to front' : 'send to back';
  if (method === 'paintCells' && args[2]) return 'erase region cells';
  return UNDO_LABEL[method];
};

// Saving an exported map picture: the renderer sends the PNG bytes, the user picks where they go.
ipcMain.handle('atlas:savePng', async (_e, bytes, name) => {
  try {
    const r = process.env.DREAM_ATLAS_EXPORT_TO ? { filePath: process.env.DREAM_ATLAS_EXPORT_TO } : await dialog.showSaveDialog(win, {
      title: 'Export map as PNG', defaultPath: join(app.getPath('pictures'), name),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return { ok: true, data: null };
    writeFileSync(r.filePath, Buffer.from(bytes));
    if (!process.env.DREAM_ATLAS_EXPORT_TO) shell.showItemInFolder(r.filePath);
    return { ok: true, data: r.filePath };
  } catch (e) {
    return { ok: false, error: `Could not save the picture: ${e.message}` };
  }
});

// Picking a photo needs the file dialog, so it lives here rather than in the store.
ipcMain.handle('atlas:photo', async (_e, number) => {
  try {
    const r = await dialog.showOpenDialog(win, {
      title: 'Add a photo of a sketch', properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: true, data: null };
    return { ok: true, data: store.addPhoto(number, r.filePaths[0]) };
  } catch (e) {
    return { ok: false, error: e instanceof UserError ? e.message : `Could not add the photo: ${e.message}` };
  }
});

ipcMain.handle('atlas', (_e, method, args) => {
  if (!API.includes(method)) return { ok: false, error: `Unknown method ${method}` };
  try {
    const list = Array.isArray(args) ? args : [args];
    const data = UNDO_LABEL[method] ? store.undoable(method, list, undoLabel(method, list)) : store[method](...list);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e instanceof UserError ? e.message : `Database error: ${e.message}` };
  }
});

async function chooseDatabase() {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open a Dream Atlas database', properties: ['openFile'],
    filters: [{ name: 'Dream Atlas database', extensions: ['db'] }],
  });
  if (r.canceled || !r.filePaths[0]) return;
  await openStore(r.filePaths[0]);
  win.webContents.reload();
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Open database...', click: chooseDatabase },
      { label: 'Show database folder', click: () => shell.showItemInFolder(store.dbPath) },
      { label: 'Show backups', click: () => shell.openPath(join(dirname(store.dbPath), 'backups')) },
      { label: 'Back up now', click: () => {
        try { const r = store.backup({ minAgeMs: 0 }); dialog.showMessageBox(win, { message: `Backup saved: ${r.file}`, detail: `The newest ${r.kept} copies are kept in the backups folder next to the database.` }); }
        catch (e) { dialog.showErrorBox('Backup failed', e.message); }
      } },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
  ]));
}

app.whenReady().then(async () => {
  const cfg = readConfig();
  const dbPath = cfg.dbPath && existsSync(cfg.dbPath) ? cfg.dbPath : defaultDb();
  try {
    await openStore(dbPath);
  } catch (e) {
    dialog.showErrorBox('Dream Atlas', `Could not open the database at\n${dbPath}\n\n${e.message}`);
    app.quit();
    return;
  }
  buildMenu();
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 640,
    backgroundColor: '#F7F7F8', title: 'Dream Atlas', show: false,
    icon: join(here, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(join(here, '..', 'renderer', 'index.html'));
  if (process.env.DREAM_ATLAS_SCREENSHOT) {
    // Test hook: render, run an optional scripted scenario, save a PNG, quit.
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      try {
        if (process.env.DREAM_ATLAS_SCENARIO) await win.webContents.executeJavaScript(readFileSync(process.env.DREAM_ATLAS_SCENARIO, 'utf8'));
        await new Promise(r => setTimeout(r, 700));
        const img = await win.webContents.capturePage();
        writeFileSync(process.env.DREAM_ATLAS_SCREENSHOT, img.toPNG());
      } catch (e) { console.error(e); }
      app.quit();
    }, 1200));
  }
});

app.on('window-all-closed', () => { store?.close(); app.quit(); });
