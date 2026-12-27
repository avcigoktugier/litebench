/* pragmas.js - the Edit Pragmas tab: settings of the database file, facts about it, and checks. */
const Pragmas = {
  title: 'Edit Pragmas',
  onOff: [['0', 'Off'], ['1', 'On']],

  build() { this.node = el('div', { class: 'pragmas' }); },

  show() {
    const db = App.db, s = name => String(db.pragma(name));
    const set = name => v => { if (attempt(() => db.setPragma(name, v))) toast(`${name} is now ${v}.`); App.changed(); };
    const choice = (name, options) => select(options, s(name), set(name), { id: 'p-' + name, disabled: db.pending });
    const number = name => el('input', { type: 'number', id: 'p-' + name, value: s(name), min: -2147483648, max: 2147483647, step: 1, disabled: db.pending,
      onchange: e => e.target.checkValidity() && e.target.value !== '' ? set(name)(e.target.value) : toast('Enter a whole number of at most 32 bits.', true) });
    const settings = [
      ['foreign_keys', choice('foreign_keys', this.onOff), 'Check foreign keys. Applies while the file is open here.'],
      ['recursive_triggers', choice('recursive_triggers', this.onOff), 'Let a trigger start itself again.'],
      ['ignore_check_constraints', choice('ignore_check_constraints', this.onOff), 'Skip CHECK rules when rows are written.'],
      ['secure_delete', choice('secure_delete', this.onOff), 'Overwrite deleted content with zeros.'],
      ['auto_vacuum', choice('auto_vacuum', [['0', 'None'], ['1', 'Full'], ['2', 'Incremental']]), 'Give free pages back. Changing it rebuilds the file.'],
      ['user_version', number('user_version'), 'A number for your own program, stored in the file.'],
      ['application_id', number('application_id'), 'Identifies the program the file belongs to.']
    ];
    const pages = Number(db.pragma('page_count')), size = Number(db.pragma('page_size'));
    const facts = [['File size', `${(pages * size / 1024).toLocaleString('en')} KiB`], ['Pages', `${pages} of ${size} bytes`], ['Free pages', s('freelist_count')],
      ['Text encoding', s('encoding')], ['SQLite version', db.value('SELECT sqlite_version()')]];
    const run = (sql, good) => () => attempt(() => {
      const { columns, rows } = db.query(sql);
      const ok = !rows.length || (rows.length === 1 && rows[0][0] === 'ok');
      const grid = new Grid();
      if (!ok) { grid.setColumns(columns.map(name => ({ name }))); grid.setRows(rows.slice(0, 200)); }
      this.result.replaceChildren(el('p', { class: ok ? 'good' : 'dialog-error' }, ok ? good : `${rows.length} problems found.`), ...(ok ? [] : [grid.node]));
    });
    this.result = el('div', { class: 'check-result', role: 'status' });
    this.node.replaceChildren(
      el('div', {}, el('h2', {}, 'Settings'),
        db.pending ? el('p', { class: 'notice' }, 'Write or revert the pending changes to edit these settings.') : null,
        settings.map(([name, input, help]) => el('label', { class: 'pragma' }, el('code', {}, name), input, el('small', {}, help)))),
      el('div', {}, el('h2', {}, 'This file'), el('dl', {}, facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        el('h2', {}, 'Maintenance'), el('div', { class: 'row' },
          button('Integrity Check', run('PRAGMA integrity_check', 'Integrity check: ok.')),
          button('Foreign-Key Check', run('PRAGMA foreign_key_check', 'Every foreign key points to an existing row.')),
          button('Compact Database', () => this.compact(), { disabled: db.pending })), this.result));
  },

  compact() {
    const pages = () => Number(App.db.pragma('page_count') * App.db.pragma('page_size'));
    const before = pages();
    if (!attempt(() => App.db.execute({ sql: 'VACUUM', keyword: 'VACUUM' }))) return;
    toast(`Compacted from ${before / 1024} to ${pages() / 1024} KiB.`);
    App.changed();
  }
};
