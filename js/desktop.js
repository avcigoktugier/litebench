/* desktop.js - used only inside the desktop program (see desktop/). There a file is known by its path, so LiteBench can
   write back to any file, also one that was opened by double-click. In a browser this file does nothing. */
const Desktop = window.desktop ? {
  KEYS: [['Ctrl+O', T('Open a database')], ['Ctrl+Shift+S', T('Save as')], ['Ctrl++, Ctrl+-, Ctrl+0', T('Zoom in, out, normal size')], ['F11', T('Full screen')]],
  /** Stands in for the browser's file handle: the same methods, backed by the file's path. Only path and name are stored with recent files. */
  Handle: class {
    constructor(path) { this.path = path; this.name = path.split(/[\\/]/).pop(); this.kind = 'file'; }
    async getFile() { return new File([await window.desktop.read(this.path)], this.name); }
    async createWritable() { let data = null; return { write: async d => { data = d; }, close: () => window.desktop.write(this.path, data) }; }
    async requestPermission() { return 'granted'; }
  },
  /** A handle read back from the list of recent files has lost its methods. */
  revive: h => h && h.path && typeof h.getFile !== 'function' ? new Desktop.Handle(h.path) : h,

  async open(path) {
    const handle = new Desktop.Handle(path);
    $('dialog.welcome')?.close();                        // the user came for this file, not for an introduction
    try {
      const f = { ...await Files.read(await handle.getFile()), handle };
      if (/\.lbproj$/i.test(f.name)) await Files.openProject(f);
      else if (/\.lbset$/i.test(f.name)) await PracticeDesk.load(f);
      else await App.openFile(f);
    } catch (e) { toast(T`${handle.name} cannot be opened: ${e.message}`, true); }
  },

  /** Opens a value in the program that Windows uses for this kind of file. A change saved there can be taken over. */
  async openCell(cell, name, value) {
    try {
      const file = await window.desktop.openCell(name, value instanceof Uint8Array ? value : new TextEncoder().encode(value));
      if (!cell.apply) { toast(T('The value was opened in another program. It is read-only here.')); return; }
      await dialog(T('Opened in another program'), el('p', {}, T('Change the value there and save it there. Then come back and take over the change.')), { ok: T('Use the changed value'), onOk: async () => {
        const bytes = await window.desktop.readCell(file);
        cell.apply(value instanceof Uint8Array ? bytes : new TextDecoder().decode(bytes));
      } });
    } catch (e) { toast(e.message.replace(/^.*Error: /, ''), true); }
  },

  start() {
    window.desktop.language(Lang.current);                   // for the question that Windows asks when the program is closed
    document.documentElement.classList.add('desktop');       // the header becomes the title bar, see style.css
    Files.pickDatabase = async () => {
      const path = await window.desktop.pickOpen();
      if (!path) return null;
      const handle = new Desktop.Handle(path);
      return { ...await Files.read(await handle.getFile()), handle };
    };
    window.showSaveFilePicker = async ({ suggestedName } = {}) => {
      const path = await window.desktop.pickSave(suggestedName);
      if (!path) throw Object.assign(new Error(T('Cancelled.')), { name: 'AbortError' });
      return new Desktop.Handle(path);
    };
    const store = Recent.store;
    Recent.store = (mode, action) => store(mode, action).then(r => Array.isArray(r) ? r.map(x => ({ ...x, handle: Desktop.revive(x.handle) })) : r);
    window.desktop.onOpen(path => Desktop.open(path));
    window.desktop.onMenu(command => { if (!$('dialog')) ({ open: () => App.openDialog(), saveAs: () => App.saveAs(), welcome: () => Welcome.dialog(), tour: () => Welcome.tour(), help: () => App.help() })[command]?.(); });
    // Files to open arrive only after the program has started completely (the tabs exist).
    const wait = setInterval(() => { if (typeof App !== 'undefined' && App.tab) { clearInterval(wait); window.desktop.ready(); } }, 50);
  }
} : null;
Desktop?.start();
