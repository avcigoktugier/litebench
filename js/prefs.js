/* prefs.js - settings that this browser remembers, and SQL functions written by the user. */
const Prefs = {
  defaults: { theme: '', nullText: 'NULL', symbolLimit: 300, pageSize: 200, filterDelay: 250, wrapCells: false, images: false, gridSize: 14, editorSize: 14, tabSize: 4, spaces: false,
    complete: true, upperKeywords: true, foreignKeys: true, sqlOnOpen: '', functions: [],
    language: 'en', recentFiles: 10, fieldType: 'TEXT', wrapSql: false, sqlBeside: false, blobText: '',
    nullColor: '', nullBack: '', blobColor: '', blobBack: '', textColor: '', textBack: '', keywordColor: '', stringColor: '', numberColor: '', commentColor: '' },
  /** The colors that can be changed: the setting, its name, and the variable in style.css. */
  COLORS: [['nullColor', T('NULL, text'), '--null-color'], ['nullBack', T('NULL, background'), '--null-back'], ['blobColor', T('BLOB, text'), '--blob-color'], ['blobBack', T('BLOB, background'), '--blob-back'], ['textColor', T('Other values, text'), '--cell-color'], ['textBack', T('Other values, background'), '--cell-back'],
    ['keywordColor', T('SQL keywords'), '--tok-keyword'], ['stringColor', T('SQL text'), '--tok-string'], ['numberColor', T('SQL numbers'), '--tok-number'], ['commentColor', T('SQL comments'), '--tok-comment']],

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
    root.classList.toggle('wrap-cells', Prefs.wrapCells); root.classList.toggle('wrap-sql', Prefs.wrapSql); root.classList.toggle('sql-beside', Prefs.sqlBeside);
    for (const [key, , name] of Prefs.COLORS) if (/^#[0-9a-f]{6}$/i.test(Prefs[key])) root.style.setProperty(name, Prefs[key]); else root.style.removeProperty(name);
  },

  /** Prepares a database that was just opened. */
  setUp(db) {
    if (!Prefs.foreignKeys) db.db.run('PRAGMA foreign_keys = OFF');
    for (const f of Prefs.functions) attempt(() => Prefs.addFunction(db, f));
    if (Prefs.sqlOnOpen.trim()) attempt(() => SqlText.splitStatements(Prefs.sqlOnOpen).forEach(s => db.execute(s)));
  },
  addFunction(db, { name, code }) {
    const fn = new Function(`"use strict"; return (${code});`)();
    if (typeof fn !== 'function') throw new Error(T`${name} is not a function. Write for example: (a, b) => a + b`);
    db.db.create_function(name, fn);
    db.functions[name] = code;
  },

  /** A color with a tick: without the tick the color of the theme is used. */
  color(label, value) {
    const use = el('input', { type: 'checkbox', checked: !!value, 'aria-label': T`Use ${label}` }), pick = el('input', { type: 'color', value: value || '#1b1b1b', 'aria-label': label, oninput: () => { use.checked = true; } });
    return { use, pick, node: el('label', { class: 'check' }, use, label, pick), get: () => use.checked ? pick.value : '' };
  },

  /** The words on the screen are chosen while the program starts, so another language needs a new start. */
  async setLanguage(language) {
    if (language === Lang.current) return;
    if (App.dirty && !await confirmDialog(T('Restart LiteBench?'), T('The language changes when LiteBench starts again. The open database and its pending changes are restored, but save your work first if it is important.'), T('Restart'), false)) return;
    Prefs.language = language; Prefs.save();
    Execute.keep(); Session.save();
    App.restarting = true;
    location.reload();
  },

  async dialog() {
    const language = Prefs.language, colors = Object.fromEntries(Prefs.COLORS.map(([key, label]) => [key, Prefs.color(label, Prefs[key])]));
    const text = (key, props = {}) => el('input', { type: 'text', id: 'pref-' + key, value: Prefs[key], ...props });
    const number = (key, min, max) => el('input', { type: 'number', id: 'pref-' + key, value: Prefs[key], min, max, required: true });
    const tick = (key, label) => check(label, Prefs[key], { id: 'pref-' + key });
    const inputs = {
      language: select(Lang.LIST, Lang.current, null, { id: 'pref-language' }), recentFiles: number('recentFiles', 1, 50), fieldType: text('fieldType', { list: 'pref-types' }), blobText: text('blobText', { placeholder: T('BLOB, n bytes') }),
      theme: select([['', T('Same as system')], ['light', T('Light')], ['dark', T('Dark')]], Prefs.theme, null, { id: 'pref-theme' }), nullText: text('nullText'), symbolLimit: number('symbolLimit', 10, 100000),
      pageSize: number('pageSize', 10, 5000), filterDelay: number('filterDelay', 0, 5000), gridSize: number('gridSize', 9, 24), editorSize: number('editorSize', 9, 28), tabSize: number('tabSize', 1, 8),
      sqlOnOpen: el('textarea', { id: 'pref-sqlOnOpen', class: 'mono', value: Prefs.sqlOnOpen, rows: 2 })
    };
    const ticks = { wrapSql: tick('wrapSql', T('Wrap long lines')), sqlBeside: tick('sqlBeside', T('Show the result beside the SQL')), wrapCells: tick('wrapCells', T('Wrap long text in cells')), images: tick('images', T('Show pictures in cells')), spaces: tick('spaces', T('Indent with spaces')), complete: tick('complete', T('Suggest words while typing')), upperKeywords: tick('upperKeywords', T('Suggest keywords in capitals')), foreignKeys: tick('foreignKeys', T('Check foreign keys in opened files')) };
    const done = await dialog(T('Preferences'), [
      el('h3', {}, T('General')), el('div', { class: 'fields' }, field(T('Language'), inputs.language), field(T('Theme'), inputs.theme), field(T('Recent files in the list'), inputs.recentFiles), field(T('Type of a new column'), inputs.fieldType)), el('datalist', { id: 'pref-types' }, ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'].map(v => el('option', { value: v }))), ticks.foreignKeys.node, field(T('SQL to run after opening a file'), inputs.sqlOnOpen),
      el('h3', {}, T('Browse Data')), el('div', { class: 'fields' }, field(T('Text for NULL'), inputs.nullText), field(T('Text for BLOB'), inputs.blobText), field(T('Rows per page'), inputs.pageSize), field(T('Characters per cell'), inputs.symbolLimit), field(T('Filter delay (ms)'), inputs.filterDelay), field(T('Font size'), inputs.gridSize)),
      el('div', { class: 'row wide-gap' }, ticks.wrapCells.node, ticks.images.node),
      el('h3', {}, T('Execute SQL')), el('div', { class: 'fields' }, field(T('Font size'), inputs.editorSize), field(T('Tab size'), inputs.tabSize)), el('div', { class: 'row wide-gap' }, ticks.spaces.node, ticks.complete.node, ticks.upperKeywords.node, ticks.wrapSql.node, ticks.sqlBeside.node),
      el('h3', {}, T('Colors')), el('p', { class: 'hint' }, T('Without a tick the color of the theme is used.')), el('div', { class: 'column-list colors-list' }, Object.values(colors).map(c => c.node)),
      el('div', { class: 'row' }, button(T('Export settings'), () => Files.save('litebench-settings.json', JSON.stringify(Prefs.values(), null, 2)).catch(e => toast(e.message, true))),
        button(T('Import settings'), async () => {
          const f = await Files.pick('.json');
          if (f) attempt(() => { const v = JSON.parse(new TextDecoder().decode(f.bytes)); delete v.functions; for (const k in v) if (typeof v[k] === typeof Prefs.defaults[k]) Prefs[k] = v[k]; Prefs.save(); toast(T('Settings imported.')); $('dialog')?.close(); App.changed(true); });
        }), button(T('Restore defaults'), () => { const { functions } = Prefs; Object.assign(Prefs, Prefs.defaults, { functions }); Prefs.save(); $('dialog').close(); App.changed(true); }))
    ], { ok: T('Save'), wide: true, onOk: () => {
      for (const [k, i] of Object.entries(inputs)) Prefs[k] = i.type === 'number' ? Number(i.value) : i.value;
      for (const [k, t] of Object.entries(ticks)) Prefs[k] = t.input.checked;
      for (const [k, c] of Object.entries(colors)) Prefs[k] = c.get();
      Prefs.language = language;
      Prefs.save();
    } });
    if (done) { App.changed(true); await Prefs.setLanguage(inputs.language.value); }
  }
};
