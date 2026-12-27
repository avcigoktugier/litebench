/* execute.js - the Execute SQL tab: several editors, each with its own result. */
const Execute = {
  title: 'Execute SQL',
  size: 200, editors: [], active: 0,

  build() {
    this.bar = el('div', { class: 'editor-tabs', role: 'tablist', 'aria-label': 'SQL editors' });
    this.colors = el('pre', { class: 'colors', 'aria-hidden': 'true' });
    this.input = el('textarea', { id: 'sql', spellcheck: false, wrap: 'off', 'aria-label': 'SQL', autocapitalize: 'off',
      oninput: () => { this.editor.text = this.input.value; this.paint(); }, onscroll: () => this.sync(),
      onkeydown: e => {
        if (e.key === 'F5' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.run(e.shiftKey); }
      } });
    this.message = el('div', { class: 'message', role: 'status' });
    this.grid = new Grid({ onSelect: (r, c) => this.sendCell(r, c) });
    this.foot = el('div', { class: 'foot' });
    this.node = el('div', { class: 'execute' },
      el('div', { class: 'tools', role: 'toolbar', 'aria-label': 'SQL' },
        button('Execute All', () => this.run(false), { class: 'primary', title: 'Ctrl+Enter or F5' }),
        button('Execute Current', () => this.run(true), { title: 'The statement at the cursor. Shift+F5' }),
        button('Explain Plan', () => this.explain()),
        menu('File', [['Open SQL file', () => this.openFile()], ['Save SQL file', () => Files.save(this.editor.name.replace(/\.sql$/i, '') + '.sql', this.editor.text).catch(e => toast(e.message, true))]]),
        menu('Results', [['Export as CSV', () => this.exportResult('csv')], ['Export as JSON', () => this.exportResult('json')], ['Save query as view', () => this.saveView()]])),
      this.bar, el('div', { class: 'editor' }, this.colors, this.input), this.message, this.grid.node, this.foot);
    this.add('SQL 1', `-- The five most borrowed books
SELECT b.title, a.name AS author, count(*) AS loans
FROM loans l
JOIN books b ON b.id = l.book_id
JOIN authors a ON a.id = b.author_id
GROUP BY b.id
ORDER BY loans DESC
LIMIT 5;
`);
  },

  get editor() { return this.editors[this.active]; },

  add(name, text = '') {
    this.editors.push({ name, text, message: null, result: null, offset: 0 });
    this.open(this.editors.length - 1);
  },

  open(i) {
    this.active = i;
    this.bar.replaceChildren(...this.editors.map((e, n) => el('span', { class: n === i ? 'editor-tab selected' : 'editor-tab' },
      button(e.name, () => this.open(n), { class: 'plain', role: 'tab', 'aria-selected': String(n === i) }),
      this.editors.length > 1 ? button('×', () => this.close(n), { class: 'plain', 'aria-label': `Close ${e.name}` }) : null)),
      button('+', () => this.add(`SQL ${Math.max(0, ...this.editors.map(e => +e.name.match(/^SQL (\d+)$/)?.[1] || 0)) + 1}`), { class: 'plain', 'aria-label': 'New editor' }));
    this.input.value = this.editor.text;
    this.paint();
    this.showResult();
  },

  async close(n) {
    if (this.editors[n].text.trim() && !await confirmDialog(`Close ${this.editors[n].name}?`, 'Its SQL text will be lost.', 'Close')) return;
    this.editors.splice(n, 1);
    this.open(Math.min(this.active - (n < this.active), this.editors.length - 1));
  },

  show() { this.showResult(); this.input.focus({ preventScroll: true }); },
  paint() { this.colors.replaceChildren(...highlight(this.input.value + '\n')); this.sync(); },
  sync() { this.colors.scrollTop = this.input.scrollTop; this.colors.scrollLeft = this.input.scrollLeft; },

  /** The statement at the cursor, or the last one before it. */
  currentStatement() {
    const list = SqlText.splitStatements(this.input.value), at = this.input.selectionStart;
    return list.find(s => at <= s.end + 1) || list.at(-1);
  },

  /** Runs all statements, the selected text, or the current statement. Stops at the first error. */
  run(onlyCurrent) {
    const { selectionStart: from, selectionEnd: to, value } = this.input;
    const all = SqlText.splitStatements(value);
    const list = onlyCurrent ? [this.currentStatement()].filter(Boolean)
      : from !== to ? SqlText.splitStatements(value.slice(from, to)).map(s => ({ ...s, start: s.start + from, end: s.end + from, line: s.line + value.slice(0, from).split('\n').length - 1 }))
      : all;
    const e = this.editor;
    if (!list.length) { e.message = { text: 'There is no SQL to run.' }; this.showResult(); return; }
    let ms = 0, affected = 0, changed = false, last = null;
    e.result = null; e.offset = 0;
    try {
      for (const s of list) {
        last = s;
        const r = App.db.execute(s);
        ms += r.ms; affected += r.affected; changed ||= r.changed;
        if (r.columns.length) e.result = { ...r, sql: s.sql };
      }
      e.message = { text: [
        `${list.length} ${list.length === 1 ? 'statement' : 'statements'} run in ${ms.toFixed(1)} ms`,
        e.result && `${e.result.rows.length.toLocaleString('en')} rows returned${e.result.truncated ? ' (stopped there, the query has more)' : ''}`,
        affected && `${affected.toLocaleString('en')} rows changed`
      ].filter(Boolean).join('. ') + '.' };
    } catch (x) {
      const done = list.indexOf(last);
      e.message = { error: true, text: `Line ${last.line}: ${x.message}` + (done ? ` (The ${done === 1 ? 'statement' : done + ' statements'} before it did run.)` : '') };
      this.input.focus();
      this.input.setSelectionRange(last.start, last.end);
    }
    App.changed(changed);
  },

  explain() {
    const s = this.currentStatement();
    if (!s) return;
    const e = this.editor;
    try {
      const { rows } = App.db.query('EXPLAIN QUERY PLAN ' + s.sql, [], { who: 'user' });
      const depth = new Map([[0n, -1]]);
      e.result = { columns: ['plan'], sql: '', rows: rows.map(([id, parent, , text]) => { depth.set(id, depth.get(parent) + 1); return ['\u2003'.repeat(depth.get(id)) + text]; }) };
      e.message = { text: 'How SQLite will run this statement. SCAN reads the whole table, SEARCH uses an index.' };
    } catch (x) { e.message = { error: true, text: x.message }; e.result = null; }
    e.offset = 0;
    this.showResult();
  },

  showResult() {
    const { message, result, offset } = this.editor;
    this.message.className = message?.error ? 'message error' : 'message';
    this.message.textContent = message?.text || 'Ctrl+Enter runs everything, or only the selected text.';
    const rows = result ? result.rows.slice(offset, offset + this.size) : [];
    this.grid.cell = null;
    this.grid.setColumns((result?.columns || []).map(name => ({ name })));
    this.grid.setRows(rows, offset + 1);
    this.foot.replaceChildren(...(result && result.rows.length > this.size ? [pager(offset, this.size, result.rows.length, o => { this.editor.offset = o; this.showResult(); })] : []));
    if (App.tab !== this) return;
    Dock.setCell(null);
    Dock.setData(result?.columns || [], rows);
  },

  sendCell(r, c) {
    const { result, offset } = this.editor;
    Dock.setCell({ value: result.rows[offset + r][c], label: `${result.columns[c]}, row ${offset + r + 1}`, apply: null });
  },

  async openFile() {
    const f = await Files.pick('.sql,.txt');
    if (f) this.add(f.name, new TextDecoder().decode(f.bytes));
  },

  exportResult(kind) {
    const r = this.editor.result;
    if (!r) { toast('Run a query first.', true); return; }
    Files.exportRows(kind, 'result', r.columns, r.rows);
  },

  async saveView() {
    const sql = this.editor.result?.sql;
    if (!sql || !/^(SELECT|WITH|VALUES)/i.test(sql)) { toast('Run a SELECT query first.', true); return; }
    const name = el('input', { type: 'text', id: 'viewName', autocomplete: 'off' });
    const done = await dialog('Save query as view', [field('View name', name), sqlBlock(sql)], {
      ok: 'Save', onOk: () => {
        if (!name.value.trim()) throw new Error('Give the view a name.');
        App.db.runSchema(`CREATE VIEW ${SqlText.ident(name.value.trim())} AS ${sql}`);
      }
    });
    if (done) { App.changed(true); toast(`View ${name.value.trim()} was created.`); }
  }
};
