/* app.js - starts the program and connects the parts: toolbar, tabs, status line, opening and saving. */
const App = {
  db: null, tab: null, password: '', cipher: { version: 4 },
  views: [Structure, Browse, Pragmas, Execute, Diagram, Tools],

  async start() {
    Prefs.load();
    try { App.SQL = await initSqlJs({ useOldExtensionFunctions: false }); }
    catch (e) { $('#view').replaceChildren(el('p', { class: 'empty' }, T('SQLite could not be started in this browser: ') + e.message)); return; }
    if (!await Session.restore()) { App.db = App.sample(); Prefs.setUp(App.db); }
    App.views.forEach(v => v.build());
    Dock.init();
    $('#toolbar').setAttribute('aria-label', T('File')); $('#tabs').setAttribute('aria-label', T('Views'));
    $('#toolbar').append(
      menu(T('Database'), [[T('New database'), () => Templates.dialog()], [T('Sample library database'), () => App.replace(App.sample)], [T('Open read-only'), async () => { const f = await Files.pickDatabase(); if (f) App.openFile(f, true); }], [T('Recent files'), () => Recent.dialog()], [T('Save As'), () => App.saveAs()],
        null, [T('Attach database'), () => App.attachDialog()], [T('Detach database'), () => App.detachDialog()], [T('Encryption'), () => App.encryptionDialog()], [T('Compact'), () => Pragmas.compact()], null, [T('Open project'), () => Files.openProject()], [T('Save project'), () => Files.saveProject()], [T('Load exercise set'), () => PracticeDesk.pick()], null, [T('Preferences'), () => Prefs.dialog()], [T('Forget saved session'), () => Session.forget()], null, [T('Keyboard shortcuts'), () => App.help()], [T('Welcome'), () => Welcome.dialog()], [T('Take the tour'), () => Welcome.tour()]]),
      button(T('Open'), () => App.openDialog()),
      menu(T('Import'), [[T('CSV, Excel or JSON file'), () => Files.importTable()], [T('Rows from clipboard'), () => Files.importClipboard()], [T('SQL file'), () => Files.importSql()]]),
      menu(T('Export'), [[T('Database file (.db)'), () => App.exportDatabase()], [T('Database as SQL'), () => Files.exportSql()], [T('Tables as CSV'), () => Files.exportTables('csv')], [T('Tables as Excel'), () => Files.exportTables('xlsx')], [T('Tables as JSON'), () => Files.exportTables('json')]]),
      // The changes stand together at the end, with Write Changes as the main action of the program.
      App.undoButton = button(T('Undo'), () => App.undo(), { class: 'icon undo group' }), App.redoButton = button(T('Redo'), () => App.redo(), { class: 'icon redo' }),
      App.revertButton = button(T('Revert Changes'), () => App.revert()),
      App.writeButton = button(T('Write Changes'), () => App.write(), { title: 'Ctrl+S' }));
    Palette.start();
    Look.start();
    $('#tabs').append(...App.views.map(v => v.tabButton = button(v.title, () => App.show(v), { role: 'tab' })));

    addEventListener('beforeunload', e => { if (App.dirty && !App.restarting) e.preventDefault(); });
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
        else if (/\.lb(set|result)$/i.test(f.name)) await PracticeDesk.load(f);
        else await App.openFile({ ...f, handle: null });
      }
    });
    App.attached();
    Structure.selected = { type: 'table', name: 'books' };       // the first table of the sample, activity, is empty
    App.show(Structure);
    Session.show();
    Welcome.maybeShow(!!Session.bar);
  },

  sample() {
    const db = new Database(App.SQL, null, Sample.name);
    db.importSql(Sample.sql);
    db.commit();
    db.unsaved = false; db.log.length = 0; db.untouched = db.fingerprint();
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
    if (App.tab === Browse && !schema) Browse.refresh(); else App.tab.show();
    if (['schema', 'history'].includes(Dock.current)) Dock.show(Dock.current);
  },

  status() {
    Session.touch();
    const { db } = App, objects = db.objects();
    App.writeButton.disabled = !App.dirty || db.readOnly;
    App.writeButton.className = App.dirty ? 'accent' : '';
    App.revertButton.disabled = !db.pending;
    App.undoButton.disabled = !db.steps.length; App.undoButton.title = db.steps.length ? T`Undo: ${db.steps.at(-1).label}` : 'Ctrl+Z';
    App.redoButton.disabled = !db.undone.length; App.redoButton.title = db.undone.length ? T`Redo: ${db.undone.at(-1).label}` : 'Ctrl+Y';
    $('#fileName').textContent = db.name + (db.readOnly ? T(' (read-only)') : '');
    document.title = `${App.dirty ? '• ' : ''}${db.name} - LiteBench`;
    $('#status').replaceChildren(...[
      db.pending ? T`Changes pending (${db.merged ? T('more than ') : ''}${db.steps.length})` : db.unsaved ? T('Not saved to a file yet') : T('No pending changes'),
      (n => `${n} ${n === 1 ? T('table') : T('tables')}`)(objects.filter(o => o.type === 'table' && o.kind !== 'shadow').length), ...(db.attached.length ? [T`Attached: ${db.attached.map(a => a.schema).join(', ')}`] : []), ...(App.password ? [T('Encrypted')] : []),
      T`Foreign keys ${db.pragma('foreign_keys') ? T('on') : T('off')}`, db.pragma('encoding'), `SQLite ${db.value('SELECT sqlite_version()')}`
    ].map(t => el('span', {}, String(t))));
  },

  undo(n = 1) { if (n && attempt(() => App.db.undo(n))) App.changed(true); },
  redo(n = 1) { attempt(() => { for (let i = 0; i < n; i++) App.db.redo(); }); App.changed(true); },

  // ---------------------------------------------------------------- database files

  attached() { App.db.onLog = Dock.addLog; App.status(); },

  /** Opens another database. make() may throw, in which case the current one stays open. Resolves to true when it worked. */
  async replace(make, handle = null, { password = '', cipher = { version: 4 } } = {}) {
    if (App.dirty && !await confirmDialog(T('Discard changes?'), T`${App.db.name} has changes that are not saved to a file.`, T('Discard'))) return false;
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
      if (bytes.length < 512 || bytes.length % 512) throw new Error(T`${f.name} is not an SQLite database.`);
      const input = el('input', { type: 'password', id: 'password', autocomplete: 'off' });
      const format = App.cipherFields({ version: 'auto' }, [['auto', T('Find out automatically')], ['custom', T('Custom settings')]]);
      const ok = await dialog(T`Open ${f.name}`, [el('p', {}, T('This file is not a plain SQLite database. If it was encrypted with SQLCipher, enter its password.')), field(T('Password'), input), format.node], { ok: T('Open'), onOk: async () => {
        const r = await Cipher.decrypt(f.bytes, input.value, format.get());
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
        if (a.saved.length !== bytes.length || a.saved.some((b, i) => b !== bytes[i])) { await Files.save(a.name, bytes); a.saved = bytes; toast(T`${a.name} was saved as a download.`); }
      }
    } catch (e) { toast(T('The changes are kept here, but the file was not saved: ') + e.message, true); }
    App.status();
  },
  async saveAs() {
    try { App.db.commit(); const message = await Files.saveDatabase(App.db, true); if (message) { App.db.unsaved = false; toast(message); } }
    catch (e) { toast(e.message, true); }
    App.changed(true);
  },

  async revert() {
    if (!await confirmDialog(T('Revert changes?'), T('Everything since the last Write Changes is undone.'), T('Revert'))) return;
    attempt(() => App.db.revert());
    App.changed(true);
  },

  async exportDatabase() {
    try { const bytes = App.db.toBytes(); await Files.save(App.db.name, App.password ? await Cipher.encrypt(bytes, App.password, App.cipher) : bytes); }
    catch (e) { toast(e.message, true); }
  },

  // ---------------------------------------------------------------- attach, encryption, help

  async attachDialog() {
    if (App.db.pending) { toast(T('Write or revert the pending changes first.'), true); return; }
    const f = await Files.pick(Files.DB);
    if (!f) return;
    try {
      const other = await App.make(f);
      if (!other) return;
      const name = el('input', { type: 'text', id: 'schemaName', value: f.name.replace(/\.\w+$/, '').replace(/\W/g, '_').replace(/^(\d)/, '_$1') || 'other' });
      const bytes = other.toBytes();
      other.close();
      const ok = await dialog(T`Attach ${f.name}`, field(T('Short name'), name, T('Its tables are then written as name.table in SQL.')), { ok: T('Attach'), onOk: () => { App.db.attach(name.value.trim(), f.name, bytes); App.db.attached.at(-1).saved = bytes; } });
      if (ok) { App.changed(true); toast(T`Attached as ${name.value.trim()}.`); }
    } catch (e) { toast(e.message, true); }
  },
  async detachDialog() {
    if (!App.db.attached.length) { toast(T('No database is attached.')); return; }
    const list = select(App.db.attached.map(a => [a.schema, `${a.schema} (${a.name})`]), App.db.attached[0].schema, null, { id: 'detach' });
    if (await dialog(T('Detach database'), field(T('Database'), list), { ok: T('Detach'), onOk: () => App.db.detach(list.value) })) App.changed(true);
  },

  /** The choice of the encryption format, with the fields for settings of the user. get() returns null for "automatic". */
  cipherFields(cipher, options) {
    const base = { ...Cipher.VERSIONS[4], header: 0, ...Cipher.VERSIONS[cipher.version], ...cipher }, hashes = [['SHA-512', 'SHA512'], ['SHA-256', 'SHA256'], ['SHA-1', 'SHA1']];
    const page = select(['512', '1024', '2048', '4096', '8192', '16384', '32768', '65536'], String(base.pageSize), null, { id: 'cipherPage' });
    const iterations = el('input', { type: 'number', id: 'cipherIterations', min: 1, max: 10000000, value: base.iterations });
    const mac = select(hashes, base.macHash || base.hash, null, { id: 'cipherMac' }), kdf = select(hashes, base.hash, null, { id: 'cipherKdf' });
    const header = select(['0', '16', '32', '48', '64', '80', '96'], String(base.header), null, { id: 'cipherHeader' });
    const version = select(options, String(cipher.version), v => { own.hidden = v !== 'custom'; }, { id: 'cipherVersion' });
    const own = el('div', { class: 'fields', hidden: cipher.version !== 'custom' }, field(T('Page size'), page), field(T('KDF iterations'), iterations), field(T('HMAC algorithm'), mac), field(T('KDF algorithm'), kdf), field(T('Plaintext header size'), header));
    const get = () => version.value === 'auto' ? null : version.value !== 'custom' ? { version: Number(version.value) }
      : { version: 'custom', pageSize: Number(page.value), iterations: Number(iterations.value), macHash: mac.value, hash: kdf.value, header: Number(header.value) };
    return { get, node: el('div', { class: 'cipher-fields' }, field(T('Format'), version), own) };
  },

  async encryptionDialog() {
    if (App.db.pending) { toast(T('Write or revert the pending changes first.'), true); return; }
    const a = el('input', { type: 'password', id: 'newPassword', autocomplete: 'new-password' }), b = el('input', { type: 'password', id: 'repeatPassword', autocomplete: 'new-password' });
    const format = App.cipherFields(App.cipher, [['4', T('SQLCipher 4 (recommended)')], ['3', 'SQLCipher 3'], ['2', 'SQLCipher 2'], ['custom', T('Custom settings')]]);
    const ok = await dialog(T('Encryption'), [el('p', {}, App.password ? T('This database is encrypted. Enter a new password to change it, or leave both fields empty to remove the encryption.') : T('The file is encrypted when it is saved, in the format of SQLCipher. Without the password nobody can open it, not even you.')), field(T('Password'), a), field(T('Repeat password'), b), format.node], { ok: T('Set'), onOk: () => {
      if (a.value !== b.value) throw new Error(T('The passwords differ.'));
      if (!a.value && !App.password) throw new Error(T('Enter a password.'));
      if (a.value) {
        const cipher = format.get(), v = Cipher.settings(cipher), db = App.db;
        if (v.header && !/^x'[0-9a-f]{96}'$/i.test(a.value)) throw new Error(T("With a plaintext header the file cannot store the salt. Use a key with a salt instead of a password: x'96 hex digits'."));
        const ready = db.withReserve(v.reserve, v.pageSize);
        if (ready !== db) { if (db.attached.length) { ready.close(); throw new Error(T('Detach the attached databases first.')); } Prefs.setUp(ready); db.close(); App.db = ready; App.attached(); }
        App.cipher = cipher;
      }
      App.password = a.value;
      App.db.unsaved = true;
    } });
    if (ok) { App.changed(true); toast(App.password ? T('The next Write Changes saves an encrypted file.') : T('The next Write Changes saves a plain file.')); }
  },

  help() {
    dialog(T('Keyboard shortcuts'), plainTable([T('Keys'), T('Action')], [['Ctrl+K', T('Search commands, tables and exercises')], ['Ctrl+S', T('Write changes')], ['Ctrl+Z, Ctrl+Y', T('Undo, redo (outside text fields)')], ['Alt+1 to Alt+6', T('Change tab')], ['Ctrl+Enter or F5', T('Execute SQL')], ['Shift+F5', T('Execute the current statement')], ['Ctrl+Space', T('Suggest words')], ['Ctrl+/', T('Comment or uncomment lines')], ['Ctrl+F, F3', T('Find, find next')],
      [T('Arrows, Shift+arrows'), T('Move, select cells')], [T('Enter or typing'), T('Edit the cell')], ['F4', T('Edit the record in a form')], [T('Delete'), T('Set cells to NULL')], ['Ctrl+C, Ctrl+V', T('Copy and paste cells, also from Excel')], [T('Ctrl+click on a foreign key'), T('Go to the row it refers to')], [T('Ctrl+click on a title'), T('Sort by several columns')], ...(window.desktop ? Desktop.KEYS : [])]), { ok: T('Done') });
  }
};
App.start();
