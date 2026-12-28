/* preload.js - the only things the page may ask the desktop program to do. The page itself has no access to Node. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  pickOpen: () => ipcRenderer.invoke('pick-open'),                    // resolves to a path, or null after Cancel
  pickSave: name => ipcRenderer.invoke('pick-save', String(name || '')),
  read: path => ipcRenderer.invoke('read', String(path)),              // only paths the user chose are allowed, see main.js
  write: (path, bytes) => ipcRenderer.invoke('write', String(path), bytes),
  openCell: (name, bytes) => ipcRenderer.invoke('open-cell', String(name), bytes),   // a copy of one value in another program
  readCell: file => ipcRenderer.invoke('read-cell', String(file)),
  language: name => ipcRenderer.send('language', String(name)),
  ready: () => ipcRenderer.send('ready'),                              // the page can now take files to open
  onOpen: fn => ipcRenderer.on('open', (_, path) => fn(path)),
  onMenu: fn => ipcRenderer.on('menu', (_, command) => fn(command))
});
