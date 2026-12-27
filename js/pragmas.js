/* pragmas.js - the Edit Pragmas tab: settings of the database file, facts about it, and checks. */
const Pragmas = {
  title: 'Edit Pragmas',
  onOff: [['0', 'Off'], ['1', 'On']],

  build() { this.node = el('div', { class: 'pragmas' }); },

  show() {
    const db = App.db, locked = db.pending || db.readOnly, s = name => String(db.pragma(name) ?? '').toLowerCase();
    const set = name => v => {
      if (attempt(() => db.setPragma(name, v))) {
        const now = s(name);
        if (now && now !== String(v).toLowerCase() && !(name === 'mmap_size')) toast(`SQLite keeps ${name} at ${now}.`); else toast(`${name} is now ${v}.`);
      }
      App.changed();
    };
    const choice = (name, options) => select(options, s(name), set(name), { id: 'p-' + name, disabled: locked });
    const number = (name, min = -2147483648, max = 2147483647) => el('input', { type: 'number', id: 'p-' + name, value: s(name), min, max, step: 1, disabled: locked,
      onchange: e => e.target.checkValidity() && e.target.value !== '' ? set(name)(e.target.value) : toast(`Enter a whole number from ${min} to ${max}.`, true) });
    const like = select(this.onOff, this.likeState ? '1' : '0', v => { this.likeState = v === '1'; set('case_sensitive_like')(v); }, { id: 'p-case_sensitive_like', disabled: locked });      // this PRAGMA cannot be read
    const groups = [
      ['Rules', [
        ['foreign_keys', choice('foreign_keys', this.onOff), 'Check foreign keys. Applies while the file is open here.'],
        ['ignore_check_constraints', choice('ignore_check_constraints', this.onOff), 'Skip CHECK rules when rows are written.'],
        ['recursive_triggers', choice('recursive_triggers', this.onOff), 'Let a trigger start itself again.'],
        ['case_sensitive_like', like, 'Make LIKE tell a from A.'],
        ['automatic_index', choice('automatic_index', this.onOff), 'Let SQLite build temporary indexes for slow queries.']]],
      ['File', [
        ['page_size', choice('page_size', ['512', '1024', '2048', '4096', '8192', '16384', '32768', '65536']), 'Bytes per page. Changing it rebuilds the file.'],
        ['auto_vacuum', choice('auto_vacuum', [['0', 'None'], ['1', 'Full'], ['2', 'Incremental']]), 'Give free pages back. Changing it rebuilds the file.'],
        ['max_page_count', number('max_page_count', 1, 4294967294), 'Largest number of pages the file may have.'],
        ['user_version', number('user_version'), 'A number for your own program, stored in the file.'],
        ['application_id', number('application_id'), 'Identifies the program the file belongs to.'],
        ['secure_delete', choice('secure_delete', [['0', 'Off'], ['1', 'On'], ['2', 'Fast']]), 'Overwrite deleted content with zeros.']]],
      ['Writing', [
        ['journal_mode', choice('journal_mode', ['delete', 'truncate', 'persist', 'memory', 'wal', 'off']), 'How SQLite protects a write. WAL is stored in the file.'],
        ['journal_size_limit', number('journal_size_limit', -1), 'Largest journal in bytes, -1 for no limit.'],
        ['wal_autocheckpoint', number('wal_autocheckpoint', 0), 'Pages in the WAL before they are moved to the file.'],
        ['synchronous', choice('synchronous', [['0', 'Off'], ['1', 'Normal'], ['2', 'Full'], ['3', 'Extra']]), 'How carefully SQLite waits for the disk.'],
        ['fullfsync', choice('fullfsync', this.onOff), 'Stronger waiting on macOS.'],
        ['checkpoint_fullfsync', choice('checkpoint_fullfsync', this.onOff), 'The same during WAL checkpoints.'],
        ['locking_mode', choice('locking_mode', ['normal', 'exclusive']), 'Keep the file locked between writes.'],
        ['temp_store', choice('temp_store', [['0', 'Default'], ['1', 'File'], ['2', 'Memory']]), 'Where temporary tables live.']]]
    ];
    const pages = Number(db.pragma('page_count')), size = Number(db.pragma('page_size'));
    const facts = [['File size', `${(pages * size / 1024).toLocaleString('en')} KiB`], ['Pages', `${pages} of ${size} bytes`], ['Free pages', s('freelist_count')],
      ['Text encoding', s('encoding').toUpperCase()], ['Encryption', App.password ? `SQLCipher ${App.cipher.version}` : 'none'], ['SQLite version', db.value('SELECT sqlite_version()')]];
    const run = (sql, good) => () => attempt(() => {
      const { columns, rows } = db.query(sql);
      const ok = !rows.length || (rows.length === 1 && rows[0][0] === 'ok');
      const grid = new Grid();
      if (!ok) { grid.setColumns(columns.map(name => ({ name }))); grid.setRows(rows.slice(0, 200)); }
      this.result.replaceChildren(el('p', { class: ok ? 'good' : 'dialog-error' }, ok ? good : `${rows.length} problems found.`), ...(ok ? [] : [grid.node]));
    });
    const work = (keyword, done) => () => { if (attempt(() => db.execute({ sql: keyword, keyword }))) { toast(done); App.changed(); } };
    this.result = el('div', { class: 'check-result', role: 'status' });
    this.node.replaceChildren(
      el('div', {}, el('h2', {}, 'This file'), el('dl', {}, facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        el('h2', {}, 'Maintenance'), el('div', { class: 'row' },
          button('Integrity Check', run('PRAGMA integrity_check', 'Integrity check: ok.')),
          button('Quick Check', run('PRAGMA quick_check', 'Quick check: ok.')),
          button('Foreign-Key Check', run('PRAGMA foreign_key_check', 'Every foreign key points to an existing row.')),
          button('Analyze', work('ANALYZE', 'Statistics for the query planner were collected.'), { disabled: db.readOnly }),
          button('Optimize', run('PRAGMA optimize', 'SQLite optimized what it found useful.'), { disabled: db.readOnly }),
          button('Compact Database', () => this.compact(), { disabled: locked })), this.result),
      ...groups.map(([title, list], i) => el('div', {}, el('h2', {}, title),
        !i && db.pending ? el('p', { class: 'notice' }, 'Write or revert the pending changes to edit these settings.') : null,
        list.map(([name, input, help]) => el('label', { class: 'pragma' }, el('code', {}, name), input, el('small', {}, help))))));
  },

  compact() {
    const size = () => Number(App.db.pragma('page_count') * App.db.pragma('page_size'));
    const before = size();
    if (!attempt(() => App.db.execute({ sql: 'VACUUM', keyword: 'VACUUM' }))) return;
    toast(`Compacted from ${before / 1024} to ${size() / 1024} KiB.`);
    App.changed();
  }
};
