/* prefs.js - settings that this browser remembers, and SQL functions written by the user. */
const Prefs = {
  defaults: { theme: '', nullText: 'NULL', symbolLimit: 300, pageSize: 200, filterDelay: 250, wrapCells: false, images: false, gridSize: 14, editorSize: 14, tabSize: 4, spaces: false,
    complete: true, upperKeywords: true, foreignKeys: true, sqlOnOpen: '', functions: [] },

  load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('litebench')) || {}; } catch { /* storage is blocked or empty */ }
    Object.assign(Prefs, Prefs.defaults, saved);
    Prefs.apply();
  },
  values() { return Object.fromEntries(Object.keys(Prefs.defaults).map(k => [k, Prefs[k]])); },
  save() { try { localStorage.setItem('litebench', JSON.stringify(Prefs.values())); } catch { /* works for this visit only */ } Prefs.apply(); },
  apply() {
    const root = document.documentElement;
    if (Prefs.theme) root.dataset.theme = Prefs.theme; else delete root.dataset.theme;
    Look.update();
    root.style.setProperty('--grid-size', Prefs.gridSize + 'px');
    root.style.setProperty('--editor-size', Prefs.editorSize + 'px');
    root.style.setProperty('--tab-size', Prefs.tabSize);
    root.classList.toggle('wrap-cells', Prefs.wrapCells);
  },

  /** Prepares a database that was just opened. */
  setUp(db) {
    if (!Prefs.foreignKeys) db.db.run('PRAGMA foreign_keys = OFF');
    for (const f of Prefs.functions) attempt(() => Prefs.addFunction(db, f));
    if (Prefs.sqlOnOpen.trim()) attempt(() => SqlText.splitStatements(Prefs.sqlOnOpen).forEach(s => db.execute(s)));
  },
  addFunction(db, { name, code }) {
    const fn = new Function(`"use strict"; return (${code});`)();
    if (typeof fn !== 'function') throw new Error(`${name} is not a function. Write for example: (a, b) => a + b`);
    db.db.create_function(name, fn);
    db.functions[name] = code;
  },

  async dialog() {
    const text = (key, props = {}) => el('input', { type: 'text', id: 'pref-' + key, value: Prefs[key], ...props });
    const number = (key, min, max) => el('input', { type: 'number', id: 'pref-' + key, value: Prefs[key], min, max, required: true });
    const tick = (key, label) => check(label, Prefs[key], { id: 'pref-' + key });
    const inputs = {
      theme: select([['', 'Same as system'], ['light', 'Light'], ['dark', 'Dark']], Prefs.theme, null, { id: 'pref-theme' }), nullText: text('nullText'), symbolLimit: number('symbolLimit', 10, 100000),
      pageSize: number('pageSize', 10, 5000), filterDelay: number('filterDelay', 0, 5000), gridSize: number('gridSize', 9, 24), editorSize: number('editorSize', 9, 28), tabSize: number('tabSize', 1, 8),
      sqlOnOpen: el('textarea', { id: 'pref-sqlOnOpen', class: 'mono', value: Prefs.sqlOnOpen, rows: 2 })
    };
    const ticks = { wrapCells: tick('wrapCells', 'Wrap long text in cells'), images: tick('images', 'Show pictures in cells'), spaces: tick('spaces', 'Indent with spaces'), complete: tick('complete', 'Suggest words while typing'), upperKeywords: tick('upperKeywords', 'Suggest keywords in capitals'), foreignKeys: tick('foreignKeys', 'Check foreign keys in opened files') };
    const done = await dialog('Preferences', [
      el('h3', {}, 'General'), el('div', { class: 'fields' }, field('Theme', inputs.theme)), ticks.foreignKeys.node, field('SQL to run after opening a file', inputs.sqlOnOpen),
      el('h3', {}, 'Browse Data'), el('div', { class: 'fields' }, field('Text for NULL', inputs.nullText), field('Rows per page', inputs.pageSize), field('Characters per cell', inputs.symbolLimit), field('Filter delay (ms)', inputs.filterDelay), field('Font size', inputs.gridSize)),
      el('div', { class: 'row wide-gap' }, ticks.wrapCells.node, ticks.images.node),
      el('h3', {}, 'Execute SQL'), el('div', { class: 'fields' }, field('Font size', inputs.editorSize), field('Tab size', inputs.tabSize)), el('div', { class: 'row wide-gap' }, ticks.spaces.node, ticks.complete.node, ticks.upperKeywords.node),
      el('div', { class: 'row' }, button('Export settings', () => Files.save('litebench-settings.json', JSON.stringify(Prefs.values(), null, 2)).catch(e => toast(e.message, true))),
        button('Import settings', async () => {
          const f = await Files.pick('.json');
          if (f) attempt(() => { const v = JSON.parse(new TextDecoder().decode(f.bytes)); delete v.functions; for (const k in v) if (typeof v[k] === typeof Prefs.defaults[k]) Prefs[k] = v[k]; Prefs.save(); toast('Settings imported.'); $('dialog')?.close(); App.changed(true); });
        }), button('Restore defaults', () => { const { functions } = Prefs; Object.assign(Prefs, Prefs.defaults, { functions }); Prefs.save(); $('dialog').close(); App.changed(true); }))
    ], { ok: 'Save', wide: true, onOk: () => {
      for (const [k, i] of Object.entries(inputs)) Prefs[k] = i.type === 'number' ? Number(i.value) : i.value;
      for (const [k, t] of Object.entries(ticks)) Prefs[k] = t.input.checked;
      Prefs.save();
    } });
    if (done) App.changed(true);
  }
};
