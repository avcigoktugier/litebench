/* main.js - LiteBench as a desktop program. It shows the same page as the web version (app/index.html, made by prepare.js)
   and adds what a browser cannot do: open a database by double-click, write back to any file, a real program window. */
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs'), path = require('node:path');

const FILTERS = [{ name: 'SQLite databases', extensions: ['db', 'sqlite', 'sqlite3', 'db3', 's3db', 'sl3'] }, { name: 'All files', extensions: ['*'] }];
let win = null, pageReady = false, turkish = false;
const waiting = [];                   // files to open as soon as the page is ready

/**
 * The page may read and write only files that the user chose here: in a dialog, by double-click, or earlier (recent files).
 * So a mistake in the page, or in a function the user wrote, cannot reach other files.
 */
const allowedFile = () => path.join(app.getPath('userData'), 'allowed-files.json');
let allowed = new Set();
const loadAllowed = () => { try { allowed = new Set(JSON.parse(fs.readFileSync(allowedFile(), 'utf8'))); } catch { /* first start */ } };
function allow(file) {
  file = path.resolve(file);
  allowed.delete(file); allowed.add(file);                              // the newest last
  try { fs.writeFileSync(allowedFile(), JSON.stringify([...allowed].slice(-50))); } catch { /* remembered for this run only */ }
  return file;
}
const check = file => { if (!allowed.has(path.resolve(file))) throw new Error('This file was not chosen in LiteBench.'); return path.resolve(file); };

/** Files given on the command line: this is how Windows passes a double-clicked database. */
const filesIn = argv => argv.slice(1).filter(a => !a.startsWith('-') && /\.(db|sqlite3?|db3|s3db|sl3|lbproj|lbset)$/i.test(a) && fs.existsSync(a));

function openPath(file) {
  file = allow(file);
  if (pageReady) win.webContents.send('open', file); else waiting.push(file);
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 420, minHeight: 500, backgroundColor: nativeTheme.shouldUseDarkColors ? '#171513' : '#e7e4df', icon: path.join(__dirname, 'icon.ico'),
    // No frame of Windows: the black bar of the page is the title bar, and only the three window buttons are drawn over it.
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f6f3ee', height: 50 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  win.on('closed', () => { win = null; });
  // The page asks "leave?" when changes are not saved to a file. Electron would silently refuse to close; ask the user instead.
  win.webContents.on('will-prevent-unload', event => {
    const answer = dialog.showMessageBoxSync(win, { type: 'question', defaultId: 1, cancelId: 1, ...(turkish
      ? { buttons: ['Yine de kapat', 'Vazgeç'], message: 'Kaydetmeden kapatılsın mı?', detail: 'Bir dosyaya kaydedilmemiş değişiklikler var.' }
      : { buttons: ['Close anyway', 'Cancel'], message: 'Close without saving?', detail: 'There are changes that are not saved to a file.' }) });
    if (answer === 0) event.preventDefault();
  });
  // The page never leaves the program: no navigation, no new windows. Links to the web open in the browser.
  win.webContents.on('will-navigate', (event, url) => { if (url !== win.webContents.getURL()) event.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('did-start-loading', () => { pageReady = false; });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
}

/** With the frame hidden this menu is not visible on Windows. It is kept for its keys: Ctrl+O, zoom, F11. */
function menu() {
  const send = command => () => win?.webContents.send('menu', command);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '&File', submenu: [
      { label: 'Open database…', accelerator: 'CmdOrCtrl+O', click: send('open') },
      { label: 'Save as…', accelerator: 'CmdOrCtrl+Shift+S', click: send('saveAs') },
      { type: 'separator' }, { role: 'quit', label: 'Exit' }] },
    { label: '&View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'togglefullscreen' },
      { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] },
    { label: '&Help', submenu: [
      { label: 'Welcome', click: send('welcome') }, { label: 'Take the tour', click: send('tour') }, { label: 'Keyboard shortcuts', click: send('help') },
      { type: 'separator' },
      { label: 'About LiteBench', click: () => dialog.showMessageBox(win, { type: 'info', message: `LiteBench ${app.getVersion()}`,
        detail: `A clone of DB Browser for SQLite. A student project, not affiliated with DB Browser for SQLite.\n\nElectron ${process.versions.electron}, Chromium ${process.versions.chrome}` }) }] }
  ]));
}

ipcMain.handle('pick-open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS });
  return r.canceled ? null : allow(r.filePaths[0]);
});
ipcMain.handle('pick-save', async (_, name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.basename(name) || 'database.db', filters: FILTERS });
  return r.canceled ? null : allow(r.filePath);
});
ipcMain.handle('read', (_, file) => fs.promises.readFile(check(file)));
ipcMain.handle('write', async (_, file, bytes) => {
  file = check(file);
  // Write next to the file and rename: a crash in the middle then leaves the old database, not half of the new one.
  const temp = `${file}.litebench-${process.pid}.tmp`;
  try { await fs.promises.writeFile(temp, Buffer.from(bytes)); await fs.promises.rename(temp, file); }
  catch (e) { await fs.promises.rm(temp, { force: true }); throw e; }
});
/**
 * One value of a database, opened in the program that the system uses for such files. It is written to a folder of its own.
 * Only kinds of files that cannot run as a program are allowed: a database from somebody else could contain anything.
 */
const CELL_TYPES = ['txt', 'json', 'xml', 'png', 'jpeg', 'gif', 'webp', 'bmp', 'pdf'];
const cells = new Set();
ipcMain.handle('open-cell', async (_, name, bytes) => {
  const type = path.extname(name).slice(1).toLowerCase();
  if (!CELL_TYPES.includes(type)) throw new Error('This kind of value cannot be opened in another program. Save it as a file instead.');
  const file = path.join(await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'litebench-')), `value.${type}`);
  await fs.promises.writeFile(file, Buffer.from(bytes));
  cells.add(file);
  const problem = await shell.openPath(file);
  if (problem) throw new Error(problem);
  return file;
});
ipcMain.handle('read-cell', (_, file) => { if (!cells.has(file)) throw new Error('This file was not chosen in LiteBench.'); return fs.promises.readFile(file); });
app.on('quit', () => { for (const file of cells) try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* still open in the other program */ } });

ipcMain.on('language', (_, name) => { turkish = name === 'tr'; });
ipcMain.on('ready', () => { pageReady = true; waiting.splice(0).forEach(f => win.webContents.send('open', f)); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_, argv) => { const files = filesIn(argv); if (files.length) files.forEach(openPath); else if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('open-file', (event, file) => { event.preventDefault(); if (app.isReady()) openPath(file); else waiting.push(file); });      // macOS
  app.on('window-all-closed', () => app.quit());
  module.exports.started = app.whenReady().then(() => {
    loadAllowed();
    [...waiting.splice(0), ...filesIn(process.argv)].forEach(f => waiting.push(allow(f)));
    menu(); createWindow();
    return win;
  });
}
module.exports.openPath = openPath;
