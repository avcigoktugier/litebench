/* app.js - starts the program and connects the parts: toolbar, tabs, status line. */
const App = {
  db: null, tab: null, browse: Browse,
  views: [Structure, Browse, Pragmas, Execute],

  async start() {
    try { App.SQL = await initSqlJs(); }
    catch (e) { $('#view').replaceChildren(el('p', { class: 'empty' }, 'SQLite could not be started in this browser: ' + e.message)); return; }
    App.db = App.sample();
    App.views.forEach(v => v.build());
    Dock.init();
    $('#toolbar').append(
      menu('New', [['Empty database', () => App.replace(() => new Database(App.SQL))], ['Sample library database', () => App.replace(App.sample)]]),
      button('Open', () => App.openDialog()),
      App.writeButton = button('Write Changes', () => App.write(), { title: 'Ctrl+S' }),
      App.revertButton = button('Revert Changes', () => App.revert()),
      menu('Import', [['CSV file', () => Files.importCsv()], ['SQL file', () => Files.importSql()]]),
      menu('Export', [['Database file (.db)', () => App.exportDatabase()], ['Database as SQL', () => attempt(() => { Files.save(App.db.name.replace(/\.\w+$/, '') + '.sql', App.db.dump()).catch(e => toast(e.message, true)); })],
        ['Table as CSV', () => Files.exportTable('csv')], ['Table as JSON', () => Files.exportTable('json')]]));
    $('#tabs').append(...App.views.map(v => v.tabButton = button(v.title, () => App.show(v), { role: 'tab' })));

    addEventListener('beforeunload', e => { if (App.dirty) e.preventDefault(); });
    addEventListener('keydown', e => { if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (App.dirty) App.write(); } });
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', async e => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file) App.openFile({ ...await Files.read(file), handle: null });
    });
    App.attach();
    App.show(Structure);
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
    if (view !== Browse && view !== Execute) Dock.setCell(null);
    view.show();
  },

  openTable(name) { Browse.reset(name); App.show(Browse); },

  /** Called after every change: updates the buttons, the status line and the visible tab. */
  changed(schema = false) {
    App.status();
    if (App.tab === Browse && !schema) Browse.load(); else App.tab.show();
  },

  status() {
    const { db } = App, objects = db.objects();
    App.writeButton.disabled = !App.dirty;
    App.writeButton.className = App.dirty ? 'accent' : '';
    App.revertButton.disabled = !db.pending;
    $('#fileName').textContent = db.name;
    document.title = `${App.dirty ? '• ' : ''}${db.name} - LiteBench`;
    $('#status').replaceChildren(...[
      db.pending ? 'Changes pending' : db.unsaved ? 'Not saved to a file yet' : 'No pending changes',
      `${objects.filter(o => o.type === 'table' && o.kind !== 'shadow').length} tables`,
      `Foreign keys ${db.pragma('foreign_keys') ? 'on' : 'off'}`, db.pragma('encoding'), `SQLite ${db.value('SELECT sqlite_version()')}`
    ].map(t => el('span', {}, String(t))));
  },

  // ---------------------------------------------------------------- database files

  attach() { App.db.onLog = Dock.addLog; App.status(); },

  /** Opens another database. make() may throw, in which case the current one stays open. */
  async replace(make, handle = null) {
    if (App.dirty && !await confirmDialog('Discard changes?', `${App.db.name} has changes that are not saved to a file.`, 'Discard')) return;
    attempt(() => {
      const next = make();
      App.db.close();
      App.db = next; Files.handle = handle;
      Structure.selected = null; Structure.open.clear(); Browse.reset(null);
      Execute.editors.forEach(e => { e.result = e.message = null; });
      Dock.setCell(null); Dock.setData([], []);
      App.attach();
      App.show(App.tab);
    });
  },
  openFile: f => App.replace(() => new Database(App.SQL, f.bytes, f.name), f.handle),
  async openDialog() { const f = await Files.pickDatabase(); if (f) App.openFile(f); },

  async write() {
    if (!attempt(() => App.db.commit())) return;
    App.changed(true);
    try {
      const message = await Files.saveDatabase(App.db);
      App.db.unsaved = false;
      toast(message);
    } catch (e) { toast('The changes are kept here, but the file was not saved: ' + e.message, true); }
    App.status();
  },

  async revert() {
    if (!await confirmDialog('Revert changes?', 'Everything since the last Write Changes is undone.', 'Revert')) return;
    attempt(() => App.db.revert());
    App.changed(true);
  },

  exportDatabase() { attempt(() => { Files.save(App.db.name, App.db.toBytes()).catch(e => toast(e.message, true)); }); }
};
App.start();
