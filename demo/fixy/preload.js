const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fixy', {
  call: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (cb) => {
    const fn = (_e, ev) => cb(ev);
    ipcRenderer.on('fixy:event', fn);
    return () => ipcRenderer.removeListener('fixy:event', fn);
  },
  platform: process.platform,
});
