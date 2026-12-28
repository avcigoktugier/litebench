/* app.js - starts the program and connects the parts: toolbar, tabs, status line, opening and saving. */
const App = {
  db: null, tab: null, password: '', cipher: { version: 4 },
  views: [Structure, Browse, Pragmas, Execute, Diagram, Tools],

  async start() {
    Prefs.load();
    try { App.SQL = await initSqlJs({ useOldExtensionFunctions: false }); }
    catch (e) { $('#view').replaceChildren(el('p', { class: 'empty' }, 'SQLite could not be started in this browser: ' + e.message)); return; }
    App.db = App.sample();
    Prefs.setUp(App.db);
    App.views.forEach(v => v.build());
    Dock.init();
    $('#toolbar').append(
<<<<<<< HEAD
      menu('Database', [['New database', () => Templates.dialog()], ['Sample library database', () => App.replace(App.sample)], ['Open read-only', async () => { const f = await Files.pickDatabase(); if (f) App.openFile(f, true); }], ['Recent files', () => Recent.dialog()], ['Save As', () => App.saveAs()],
        ['Attach database', () => App.attachDialog()], ['Detach database', () => App.detachDialog()], ['Encryption', () => App.encryptionDialog()], ['Compact', () => Pragmas.compact()], ['Open project', () => Files.openProject()], ['Save project', () => Files.saveProject()], ['Preferences', () => Prefs.dialog()], ['Keyboard shortcuts', () => App.help()]]),
=======
      menu('Database', [['New database', () => App.replace(() => new Database(App.SQL))], ['Sample library database', () => App.replace(App.sample)], ['Open read-only', async () => { const f = await Files.pickDatabase(); if (f) App.openFile(f, true); }], ['Recent files', () => Recent.dialog()], ['Save As', () => App.saveAs()],
        ['Attach database', () => App.attachDialog()], ['Detach database', () => App.detachDialog()], ['Encryption', () => App.encryptionDialog()], ['Compact', () => Pragmas.compact()], ['Open project', () => Files.openProject()], ['Save project', () => Files.saveProject()], ['Preferences', () => Prefs.dialog()], ['Keyboard shortcuts', () => App.help()], ['Welcome', () => Welcome.dialog()], ['Take the tour', () => Welcome.tour()]]),
>>>>>>> feat-welcome
      button('Open', () => App.openDialog()),
      App.writeButton = button('Write Changes', () => App.write(), { title: 'Ctrl+S' }),
      App.revertButton = button('Revert Changes', () => App.revert()),
      App.undoButton = button('Undo', () => App.undo()), App.redoButton = button('Redo', () => App.redo()),
      menu('Import', [['CSV, Excel or JSON file', () => Files.importTable()], ['Rows from clipboard', () => Files.importClipboard()], ['SQL file', () => Files.importSql()]]),
      menu('Export', [['Database file (.db)', () => App.exportDatabase()], ['Database as SQL', () => Files.exportSql()], ['Tables as CSV', () => Files.exportTables('csv')], ['Tables as Excel', () => Files.exportTables('xlsx')], ['Tables as JSON', () => Files.exportTables('json')]]));
    $('#tabs').append(...App.views.map(v => v.tabButton = button(v.title, () => App.show(v), { role: 'tab' })));

    addEventListener('beforeunload', e => { if (App.dirty) e.preventDefault(); });
    addEventListener('keydown', e => {
      const ctrl = e.ctrlKey || e.metaKey, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || $('dialog');
      if (ctrl && e.key === 's') { e.preventDefault(); if (App.dirty && !$('dialog')) App.write(); }
      else if (ctrl && !typing && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); App.redo(); }
      else if (ctrl && !typing && e.key === 'z') { e.preventDefault(); App.undo(); }
      else if (e.altKey && /^[1-6]$/.test(e.key) && !$('dialog')) { e.preventDefault(); App.show(App.views[e.key - 1]); }
    });
    addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    addEventListener('drop', async e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      for (const file of e.dataTransfer.files) {
        const f = await Files.read(file);
        if (/\.(csv|tsv|xlsx|json)$/i.test(f.name)) await Files.importFile(f);
        else if (/\.sql$/i.test(f.name)) await Files.runSqlFile(f);
        else if (/\.lbproj$/i.test(f.name)) await Files.openProject(f);
        else await App.openFile({ ...f, handle: null });
      }
    });
    App.attached();
    Structure.selected = { type: 'table', name: 'books' };       // the first table of the sample, activity, is empty
    App.show(Structure);
    Welcome.maybeShow();
  },

  sample() {
    const db = new Database(App.SQL, null, Sample.name);
    db.importSql(Sample.sql);
    db.commit();
    db.unsaved = false; db.log.length = 0;
    return db;
  },

  get dirty() { return App.db.pending || App.db.unsaved; },

  show(view) {
    App.tab = view;
    for (const v of App.views) v.tabButton.setAttribute('aria-selected', String(v === view));
    $('#view').replaceChildren(view.node);
    document.body.classList.toggle('no-dock', view === Diagram || view === Tools);       // these two need the room
    if (view !== Browse && view !== Execute) Dock.setCell(null);
    view.show();
  },

  openTable(name, filters = {}) {
    Browse.open(name);
    if (Object.keys(filters).length) Object.assign(Browse.s, { filters, anywhere: '' });
    App.show(Browse);
  },

  /** Called after every change: updates the buttons, the status line and the visible tab. */
  changed(schema = false) {
    App.status();
    if (App.tab === Browse && !schema) Browse.load(); else App.tab.show();
    if (['schema', 'history'].includes(Dock.current)) Dock.show(Dock.current);
  },

  status() {
    const { db } = App, objects = db.objects();
    App.writeButton.disabled = !App.dirty || db.readOnly;
    App.writeButton.className = App.dirty ? 'accent' : '';
    App.revertButton.disabled = !db.pending;
    App.undoButton.disabled = !db.steps.length; App.undoButton.title = db.steps.length ? `Undo: ${db.steps.at(-1).label}` : 'Ctrl+Z';
    App.redoButton.disabled = !db.undone.length; App.redoButton.title = db.undone.length ? `Redo: ${db.undone.at(-1).label}` : 'Ctrl+Y';
    $('#fileName').textContent = db.name + (db.readOnly ? ' (read-only)' : '');
    document.title = `${App.dirty ? '• ' : ''}${db.name} - LiteBench`;
    $('#status').replaceChildren(...[
      db.pending ? `Changes pending (${db.merged ? 'more than ' : ''}${db.steps.length})` : db.unsaved ? 'Not saved to a file yet' : 'No pending changes',
      `${objects.filter(o => o.type === 'table' && o.kind !== 'shadow').length} tables`, ...(db.attached.length ? [`Attached: ${db.attached.map(a => a.schema).join(', ')}`] : []), ...(App.password ? ['Encrypted'] : []),
      `Foreign keys ${db.pragma('foreign_keys') ? 'on' : 'off'}`, db.pragma('encoding'), `SQLite ${db.value('SELECT sqlite_version()')}`
    ].map(t => el('span', {}, String(t))));
  },

  undo(n = 1) { if (n && attempt(() => App.db.undo(n))) App.changed(true); },
  redo(n = 1) { attempt(() => { for (let i = 0; i < n; i++) App.db.redo(); }); App.changed(true); },

  // ---------------------------------------------------------------- database files

  attached() { App.db.onLog = Dock.addLog; App.status(); },

  /** Opens another database. make() may throw, in which case the current one stays open. Resolves to true when it worked. */
  async replace(make, handle = null, { password = '', cipher = { version: 4 } } = {}) {
    if (App.dirty && !await confirmDialog('Discard changes?', `${App.db.name} has changes that are not saved to a file.`, 'Discard')) return false;
    return attempt(() => {
      const next = make();
      App.db.close();
      App.db = next; Files.handle = handle; App.password = password; App.cipher = cipher;
      Prefs.setUp(next);
      Structure.selected = null; Structure.open.clear(); Structure.search = ''; Browse.reset(); Diagram.places = {}; Tools.query = null; Tools.searched = ''; Pragmas.likeState = false;
      Execute.editors.forEach(e => { e.result = e.message = null; });
      Dock.setCell(null); Dock.setData([], []);
      App.attached();
      App.show(App.tab);
    });
  },

  /** Turns a file into a Database. Asks for the password when the file is encrypted. Returns null after Cancel. */
  async make(f, readOnly = false, found = {}) {
    let { bytes } = f;
    if (!Cipher.isPlain(bytes)) {
      if (bytes.length < 512 || bytes.length % 512) throw new Error(`${f.name} is not an SQLite database.`);
      const input = el('input', { type: 'password', id: 'password', autocomplete: 'off' });
      const ok = await dialog(`Open ${f.name}`, [el('p', {}, 'This file is not a plain SQLite database. If it was encrypted with SQLCipher, enter its password.'), field('Password', input)], { ok: 'Open', onOk: async () => {
        const r = await Cipher.decrypt(f.bytes, input.value);
        bytes = r.bytes; Object.assign(found, { password: input.value, cipher: r.options });
      } });
      if (!ok) return null;
    }
    return new Database(App.SQL, bytes, f.name, { readOnly });
  },
  async openFile(f, readOnly = false) {
    try {
      const found = {}, db = await App.make(f, readOnly, found);
      if (db && await App.replace(() => db, readOnly ? null : f.handle, found)) Recent.add(f.handle);
    } catch (e) { toast(e.message, true); }
  },
  async openDialog() { const f = await Files.pickDatabase(); if (f) App.openFile(f); },

  async write() {
    if (App.db.readOnly || !attempt(() => App.db.commit())) return;
    App.changed(true);
    try {
      const message = await Files.saveDatabase(App.db);
      App.db.unsaved = false;
      toast(message);
      for (const a of App.db.attached) {                       // attached files are saved only if they really changed
        const bytes = a.source.db.export();
        if (a.saved.length !== bytes.length || a.saved.some((b, i) => b !== bytes[i])) { await Files.save(a.name, bytes); a.saved = bytes; toast(`${a.name} was saved as a download.`); }
      }
    } catch (e) { toast('The changes are kept here, but the file was not saved: ' + e.message, true); }
    App.status();
  },
  async saveAs() {
    try { App.db.commit(); const message = await Files.saveDatabase(App.db, true); if (message) { App.db.unsaved = false; toast(message); } }
    catch (e) { toast(e.message, true); }
    App.changed(true);
  },

  async revert() {
    if (!await confirmDialog('Revert changes?', 'Everything since the last Write Changes is undone.', 'Revert')) return;
    attempt(() => App.db.revert());
    App.changed(true);
  },

  async exportDatabase() {
    try { const bytes = App.db.toBytes(); await Files.save(App.db.name, App.password ? await Cipher.encrypt(bytes, App.password, App.cipher) : bytes); }
    catch (e) { toast(e.message, true); }
  },

  // ---------------------------------------------------------------- attach, encryption, help

  async attachDialog() {
    if (App.db.pending) { toast('Write or revert the pending changes first.', true); return; }
    const f = await Files.pick(Files.DB);
    if (!f) return;
    try {
      const other = await App.make(f);
      if (!other) return;
      const name = el('input', { type: 'text', id: 'schemaName', value: f.name.replace(/\.\w+$/, '').replace(/\W/g, '_').replace(/^(\d)/, '_$1') || 'other' });
      const bytes = other.toBytes();
      other.close();
      const ok = await dialog(`Attach ${f.name}`, field('Short name', name, 'Its tables are then written as name.table in SQL.'), { ok: 'Attach', onOk: () => { App.db.attach(name.value.trim(), f.name, bytes); App.db.attached.at(-1).saved = bytes; } });
      if (ok) { App.changed(true); toast(`Attached as ${name.value.trim()}.`); }
    } catch (e) { toast(e.message, true); }
  },
  async detachDialog() {
    if (!App.db.attached.length) { toast('No database is attached.'); return; }
    const list = select(App.db.attached.map(a => [a.schema, `${a.schema} (${a.name})`]), App.db.attached[0].schema, null, { id: 'detach' });
    if (await dialog('Detach database', field('Database', list), { ok: 'Detach', onOk: () => App.db.detach(list.value) })) App.changed(true);
  },

  async encryptionDialog() {
    if (App.db.pending) { toast('Write or revert the pending changes first.', true); return; }
    const a = el('input', { type: 'password', id: 'newPassword', autocomplete: 'new-password' }), b = el('input', { type: 'password', id: 'repeatPassword', autocomplete: 'new-password' });
    const version = select([['4', 'SQLCipher 4 (recommended)'], ['3', 'SQLCipher 3']], String(App.cipher.version), null, { id: 'cipherVersion' });
    const ok = await dialog('Encryption', [el('p', {}, App.password ? 'This database is encrypted. Enter a new password to change it, or leave both fields empty to remove the encryption.' : 'The file is encrypted when it is saved, in the format of SQLCipher. Without the password nobody can open it, not even you.'), field('Password', a), field('Repeat password', b), field('Format', version)], { ok: 'Set', onOk: () => {
      if (a.value !== b.value) throw new Error('The passwords differ.');
      if (!a.value && !App.password) throw new Error('Enter a password.');
      if (a.value) {
        const v = Cipher.VERSIONS[version.value], db = App.db, ready = db.withReserve(v.reserve, v.pageSize);
        if (ready !== db) { if (db.attached.length) { ready.close(); throw new Error('Detach the attached databases first.'); } Prefs.setUp(ready); db.close(); App.db = ready; App.attached(); }
        App.cipher = { version: Number(version.value) };
      }
      App.password = a.value;
      App.db.unsaved = true;
    } });
    if (ok) { App.changed(true); toast(App.password ? 'The next Write Changes saves an encrypted file.' : 'The next Write Changes saves a plain file.'); }
  },

  help() {
    dialog('Keyboard shortcuts', plainTable(['Keys', 'Action'], [['Ctrl+S', 'Write changes'], ['Ctrl+Z, Ctrl+Y', 'Undo, redo (outside text fields)'], ['Alt+1 to Alt+6', 'Change tab'], ['Ctrl+Enter or F5', 'Execute SQL'], ['Shift+F5', 'Execute the current statement'], ['Ctrl+Space', 'Suggest words'], ['Ctrl+/', 'Comment or uncomment lines'], ['Ctrl+F, F3', 'Find, find next'],
      ['Arrows, Shift+arrows', 'Move, select cells'], ['Enter or typing', 'Edit the cell'], ['Delete', 'Set cells to NULL'], ['Ctrl+C, Ctrl+V', 'Copy and paste cells, also from Excel'], ['Ctrl+click on a foreign key', 'Go to the row it refers to'], ['Ctrl+click on a title', 'Sort by several columns']]), { ok: 'Done' });
  }
};
App.start();
