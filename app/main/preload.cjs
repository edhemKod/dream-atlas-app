// Exposes only the whitelisted database API to the map UI.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('atlas', {
  call: async (method, args) => {
    const r = await ipcRenderer.invoke('atlas', method, args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  savePng: async (bytes, name) => {
    const r = await ipcRenderer.invoke('atlas:savePng', bytes, name);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  pickPhoto: async number => {
    const r = await ipcRenderer.invoke('atlas:photo', number);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
});
