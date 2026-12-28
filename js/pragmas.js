/* pragmas.js - the Edit Pragmas tab: settings of the database file, facts about it, and checks. */
const Pragmas = {
  title: T('Edit Pragmas'),
  onOff: [['0', T('Off')], ['1', T('On')]],

  build() { this.node = el('div', { class: 'pragmas' }); },

  show() {
    const db = App.db, locked = db.pending || db.readOnly, s = name => String(db.pragma(name) ?? '').toLowerCase();
    const set = name => v => {
      if (attempt(() => db.setPragma(name, v))) {
        const now = s(name);
        if (now && now !== String(v).toLowerCase() && !(name === 'mmap_size')) toast(T`SQLite keeps ${name} at ${now}.`); else toast(T`${name} is now ${v}.`);
      }
      App.changed();
    };
    const choice = (name, options) => select(options, s(name), set(name), { id: 'p-' + name, disabled: locked });
    const number = (name, min = -2147483648, max = 2147483647) => el('input', { type: 'number', id: 'p-' + name, value: s(name), min, max, step: 1, disabled: locked,
      onchange: e => e.target.checkValidity() && e.target.value !== '' ? set(name)(e.target.value) : toast(T`Enter a whole number from ${min} to ${max}.`, true) });
    const like = select(this.onOff, this.likeState ? '1' : '0', v => { this.likeState = v === '1'; set('case_sensitive_like')(v); }, { id: 'p-case_sensitive_like', disabled: locked });      // this PRAGMA cannot be read
    const groups = [
      [T('Rules'), [
        ['foreign_keys', choice('foreign_keys', this.onOff), T('Check foreign keys. Applies while the file is open here.')],
        ['ignore_check_constraints', choice('ignore_check_constraints', this.onOff), T('Skip CHECK rules when rows are written.')],
        ['recursive_triggers', choice('recursive_triggers', this.onOff), T('Let a trigger start itself again.')],
        ['case_sensitive_like', like, T('Make LIKE tell a from A.')],
        ['automatic_index', choice('automatic_index', this.onOff), T('Let SQLite build temporary indexes for slow queries.')]]],
      [T('File'), [
        ['page_size', choice('page_size', ['512', '1024', '2048', '4096', '8192', '16384', '32768', '65536']), T('Bytes per page. Changing it rebuilds the file.')],
        ['auto_vacuum', choice('auto_vacuum', [['0', T('None')], ['1', T('Full')], ['2', T('Incremental')]]), T('Give free pages back. Changing it rebuilds the file.')],
        ['max_page_count', number('max_page_count', 1, 4294967294), T('Largest number of pages the file may have.')],
        ['user_version', number('user_version'), T('A number for your own program, stored in the file.')],
        ['application_id', number('application_id'), T('Identifies the program the file belongs to.')],
        ['secure_delete', choice('secure_delete', [['0', T('Off')], ['1', T('On')], ['2', T('Fast')]]), T('Overwrite deleted content with zeros.')]]],
      [T('Writing'), [
        ['journal_mode', choice('journal_mode', ['delete', 'truncate', 'persist', 'memory', 'wal', 'off']), T('How SQLite protects a write. WAL is stored in the file.')],
        ['journal_size_limit', number('journal_size_limit', -1), T('Largest journal in bytes, -1 for no limit.')],
        ['wal_autocheckpoint', number('wal_autocheckpoint', 0), T('Pages in the WAL before they are moved to the file.')],
        ['synchronous', choice('synchronous', [['0', T('Off')], ['1', T('Normal')], ['2', T('Full')], ['3', T('Extra')]]), T('How carefully SQLite waits for the disk.')],
        ['fullfsync', choice('fullfsync', this.onOff), T('Stronger waiting on macOS.')],
        ['checkpoint_fullfsync', choice('checkpoint_fullfsync', this.onOff), T('The same during WAL checkpoints.')],
        ['locking_mode', choice('locking_mode', ['normal', 'exclusive']), T('Keep the file locked between writes.')],
        ['temp_store', choice('temp_store', [['0', T('Default')], ['1', T('File')], ['2', T('Memory')]]), T('Where temporary tables live.')]]]
    ];
    const pages = Number(db.pragma('page_count')), size = Number(db.pragma('page_size'));
    const facts = [[T('File size'), `${(pages * size / 1024).toLocaleString('en')} KiB`], [T('Pages'), T`${pages} of ${size} bytes`], [T('Free pages'), s('freelist_count')],
      [T('Text encoding'), s('encoding').toUpperCase()], [T('Encryption'), App.password ? App.cipher.version === 'custom' ? T('SQLCipher, custom settings') : `SQLCipher ${App.cipher.version}` : T('none')], [T('SQLite version'), db.value('SELECT sqlite_version()')]];
    const run = (sql, good) => () => attempt(() => {
      const { columns, rows } = db.query(sql);
      const ok = !rows.length || (rows.length === 1 && rows[0][0] === 'ok');
      const grid = new Grid();
      if (!ok) { grid.setColumns(columns.map(name => ({ name }))); grid.setRows(rows.slice(0, 200)); }
      this.result.replaceChildren(el('p', { class: ok ? 'good' : 'dialog-error' }, ok ? good : T`${rows.length} problems found.`), ...(ok ? [] : [grid.node]));
    });
    const work = (keyword, done) => () => { if (attempt(() => db.execute({ sql: keyword, keyword }))) { toast(done); App.changed(); } };
    this.result = el('div', { class: 'check-result', role: 'status' });
    this.node.replaceChildren(
      el('div', {}, el('h2', {}, T('This file')), el('dl', {}, facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        el('h2', {}, T('Maintenance')), el('div', { class: 'row' },
          button(T('Integrity Check'), run('PRAGMA integrity_check', T('Integrity check: ok.'))),
          button(T('Quick Check'), run('PRAGMA quick_check', T('Quick check: ok.'))),
          button(T('Foreign-Key Check'), run('PRAGMA foreign_key_check', T('Every foreign key points to an existing row.'))),
          button(T('Analyze'), work('ANALYZE', T('Statistics for the query planner were collected.')), { disabled: db.readOnly }),
          button(T('Optimize'), run('PRAGMA optimize', 'SQLite optimized what it found useful.'), { disabled: db.readOnly }),
          button(T('Compact Database'), () => this.compact(), { disabled: locked })), this.result),
      ...groups.map(([title, list], i) => el('div', {}, el('h2', {}, title),
        !i && db.pending ? el('p', { class: 'notice' }, T('Write or revert the pending changes to edit these settings.')) : null,
        list.map(([name, input, help]) => el('label', { class: 'pragma' }, el('code', {}, name), input, el('small', {}, help))))));
  },

  compact() {
    const size = () => Number(App.db.pragma('page_count') * App.db.pragma('page_size'));
    const before = size();
    if (!attempt(() => App.db.execute({ sql: 'VACUUM', keyword: 'VACUUM' }))) return;
    toast(T`Compacted from ${before / 1024} to ${size() / 1024} KiB.`);
    App.changed();
  }
};
