/* execute.js - the Execute SQL tab: several editors, each with its own result. */
const Execute = {
  title: T('Execute SQL'),
  editors: [], active: 0, running: false,

  build() {
    this.bar = el('div', { class: 'editor-tabs', role: 'tablist', 'aria-label': T('SQL editors') });
    this.colors = el('pre', { class: 'colors', 'aria-hidden': 'true' });
    this.words = el('div', { class: 'words', role: 'listbox', hidden: true });
    this.input = el('textarea', { id: 'sql', spellcheck: false, wrap: 'off', 'aria-label': 'SQL', autocapitalize: 'off',
      oninput: () => { this.editor.text = this.input.value; this.keepSoon(); this.paint(); this.suggest(); }, onscroll: () => { this.sync(); this.words.hidden = true; }, onblur: () => setTimeout(() => { this.words.hidden = true; }, 150),
      onclick: () => { this.words.hidden = true; }, onkeydown: e => this.key(e) });
    this.message = el('div', { class: 'message', role: 'status' });
    this.range = el('span', { class: 'range' });
    this.find = new FindBar({ find: (p, back) => this.findNext(p, back), replace: (p, t) => this.replaceOne(p, t), replaceAll: (p, t) => this.replaceAll(p, t), close: () => this.input.focus() });
    this.grid = new Grid({ onSelect: (r, c) => this.sendCell(r, c), onRange: t => { this.range.textContent = t; } });
    this.foot = el('div', { class: 'foot' });
    this.runButton = button(T('Execute All'), () => this.run(false), { class: 'primary', title: 'Ctrl+Enter or F5' });
    this.stopButton = button(T('Stop'), () => { this.halt = true; Runner.stop(); }, { class: 'danger', hidden: true });
    this.node = el('div', { class: 'execute' },
      el('div', { class: 'tools', role: 'toolbar', 'aria-label': 'SQL' },
        this.runButton, this.stopButton,
        button(T('Execute Current'), () => this.run(true), { title: T('The statement at the cursor. Shift+F5') }),
        button(T('Explain Plan'), () => this.explain()), button(T('Suggest Indexes'), () => this.advise()),
        button(T('Format'), () => { this.setText(SqlText.format(this.input.value)); }),
        menu(T('Edit'), [[T('Find and replace'), () => this.find.show()], [T('Comment or uncomment'), () => this.comment()], [T('Query builder'), () => { App.show(Tools); Tools.open('builder'); }]]),
        menu(T('File'), [[T('Open SQL file'), () => this.openFile()], [T('Save SQL file'), () => Files.saveSafely(this.editor.name.replace(/\.sql$/i, '') + '.sql', this.editor.text)], [T('Rename editor'), () => this.rename()], [T('Print SQL'), () => printNode(this.editor.name, el('pre', {}, this.editor.text))]]),
        menu(T('Results'), [[T('Export as CSV'), () => this.exportResult('csv')], [T('Export as Excel'), () => this.exportResult('xlsx')], [T('Export as JSON'), () => this.exportResult('json')], [T('Copy with column names'), () => copyText(this.grid.selectionText('names'))], [T('Save query as view'), () => this.saveView()], [T('Print results'), () => { const r = this.editor.result; if (r) printNode(this.editor.name, plainTable(r.columns, r.rows)); }]])),
      this.bar, this.find.node, el('div', { class: 'editor' }, this.colors, this.input, this.words), this.message, this.grid.node, this.foot);
    addEventListener('pagehide', () => this.keep());
    if (!this.restore()) this.add('SQL 1', Execute.EXAMPLE);
  },
  EXAMPLE: `-- The five most borrowed books
SELECT b.title, a.name AS author, count(*) AS loans
FROM loans l
JOIN books b ON b.id = l.book_id
JOIN authors a ON a.id = b.author_id
GROUP BY b.id
ORDER BY loans DESC
LIMIT 5;
`,

  // The text of the editors survives a reload. It stays in this browser, like the preferences.
  keep() {
    clearTimeout(this.timer);
    try { localStorage.setItem('litebench-sql', JSON.stringify({ active: this.active, editors: this.editors.map(({ name, text }) => ({ name, text })) })); } catch { /* storage is blocked or full */ }
  },
  keepSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.keep(), 400); },
  restore() {
    try {
      const saved = JSON.parse(localStorage.getItem('litebench-sql'));
      if (!saved?.editors?.length) return false;
      this.editors = saved.editors.map(e => ({ name: String(e.name), text: String(e.text), message: null, result: null, offset: 0 }));
      this.open(this.editors[saved.active] ? saved.active : 0);
      return true;
    } catch { this.editors = []; return false; }
  },

  get editor() { return this.editors[this.active]; },
  add(name, text = '') { this.editors.push({ name, text, message: null, result: null, offset: 0 }); this.open(this.editors.length - 1); },

  open(i) {
    this.active = i;
    this.bar.replaceChildren(...this.editors.map((e, n) => el('span', { class: n === i ? 'editor-tab selected' : 'editor-tab' },
      button(e.name, () => this.open(n), { class: 'plain', role: 'tab', 'aria-selected': String(n === i), ondblclick: () => this.rename() }),
      this.editors.length > 1 ? button('×', () => this.close(n), { class: 'plain', 'aria-label': T`Close ${e.name}` }) : null)),
      button('+', () => this.add(`SQL ${Math.max(0, ...this.editors.map(e => +e.name.match(/^SQL (\d+)$/)?.[1] || 0)) + 1}`), { class: 'plain', 'aria-label': T('New editor') }));
    this.input.value = this.editor.text;
    this.keep();
    this.paint();
    this.showResult();
  },
  async rename() {
    const name = el('input', { type: 'text', id: 'editorName', value: this.editor.name });
    if (await dialog(T('Rename editor'), field(T('Name'), name)) && name.value.trim()) { this.editor.name = name.value.trim(); this.open(this.active); }
  },
  async close(n) {
    if (this.editors[n].text.trim() && !await confirmDialog(T`Close ${this.editors[n].name}?`, T('Its SQL text will be lost.'), T('Close'))) return;
    this.editors.splice(n, 1);
    this.open(Math.min(this.active - (n < this.active), this.editors.length - 1));
  },

  show() { this.showResult(); this.input.focus({ preventScroll: true }); },
  paint() { this.colors.replaceChildren(...highlight(this.input.value + '\n')); this.sync(); },
  sync() { this.colors.scrollTop = this.input.scrollTop; this.colors.scrollLeft = this.input.scrollLeft; },

  /** Changes the text in a way that Ctrl+Z of the browser can undo. */
  splice(from, to, text) {
    this.input.focus();
    this.input.setSelectionRange(from, to);
    if (!(text ? document.execCommand('insertText', false, text) : from === to || document.execCommand('delete'))) { this.input.setRangeText(text, from, to, 'end'); this.input.dispatchEvent(new Event('input')); }
  },
  setText(text) { this.splice(0, this.input.value.length, text); },
  insert(text) { this.splice(this.input.selectionStart, this.input.selectionEnd, text); this.words.hidden = true; },
  /** Selects a part of the text and scrolls to it. */
  mark(from, to) {
    this.input.focus();
    this.input.setSelectionRange(from, to);
    const line = this.input.value.slice(0, from).split('\n').length - 1, h = parseFloat(getComputedStyle(this.input).lineHeight);
    if (line * h < this.input.scrollTop || (line + 2) * h > this.input.scrollTop + this.input.clientHeight) this.input.scrollTop = Math.max(0, line * h - this.input.clientHeight / 3);
  },

  key(e) {
    const ctrl = e.ctrlKey || e.metaKey, open = !this.words.hidden;
    if (open && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      const all = [...this.words.children], at = all.findIndex(b => b.classList.contains('selected')), to = (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
      all.forEach((b, i) => b.classList.toggle('selected', i === to)); all[to].scrollIntoView({ block: 'nearest' }); this.chosen = true;
    } else if (open && (e.key === 'Tab' || (e.key === 'Enter' && this.chosen && !ctrl))) this.words.querySelector('.selected').click();
    else if (open && e.key === 'Escape') this.words.hidden = true;
    else if (e.key === 'F5' || (e.key === 'Enter' && ctrl)) { this.words.hidden = true; this.run(e.shiftKey); }
    else if (e.key === ' ' && ctrl) this.suggest(true);
    else if (e.key === '/' && ctrl) this.comment();
    else if (e.key === 'f' && ctrl) this.find.show();
    else if (e.key === 'F3') this.find.go((p, b) => this.findNext(p, b), e.shiftKey);
    else if (e.key === 'Tab' && !e.altKey && !ctrl) this.indent(e.shiftKey);
    else return;
    e.preventDefault();
  },

  /** The lines that the selection touches: [from, to] */
  lines() {
    const { value, selectionStart: a, selectionEnd: b } = this.input, end = value.indexOf('\n', Math.max(a, b - 1));
    return [value.lastIndexOf('\n', a - 1) + 1, end < 0 ? value.length : end];
  },
  changeLines(fn) { const [a, b] = this.lines(), text = this.input.value.slice(a, b).split('\n').map(fn).join('\n'); this.splice(a, b, text); this.input.setSelectionRange(a, a + text.length); },
  indent(back) {
    const unit = Prefs.spaces ? ' '.repeat(Prefs.tabSize) : '\t', { selectionStart: a, selectionEnd: b, value } = this.input;
    if (back) this.changeLines(l => l.replace(new RegExp(`^(\\t| {1,${Prefs.tabSize}})`), ''));
    else if (value.slice(a, b).includes('\n')) this.changeLines(l => l && unit + l); else this.insert(unit);
  },
  comment() {
    const [a, b] = this.lines(), all = this.input.value.slice(a, b).split('\n').filter(l => l.trim()), on = all.every(l => /^\s*--/.test(l));
    this.changeLines(l => on ? l.replace(/^(\s*)-- ?/, '$1') : l.trim() ? '-- ' + l : l);
  },

  // ---------------------------------------------------------------- suggestions while typing

  suggest(asked = false) {
    this.words.hidden = true; this.chosen = false;
    if (!asked && !Prefs.complete) return;
    const at = this.input.selectionStart, text = this.input.value.slice(0, at), m = text.match(/(?:([\p{L}_][\p{L}\p{N}_]*)\.)?([\p{L}_][\p{L}\p{N}_]*)?$/u), word = m[2] || '';
    if ((!asked && !m[1] && word.length < 2) || SqlText.tokenize(text).some((t, i, all) => i === all.length - 1 && ['string', 'comment'].includes(t.kind))) return;
    const tables = App.db.tableNames(), statement = this.currentStatement()?.sql || '', columns = t => Structure.columns(t).map(c => [c.name, Database.label(t)]);
    let list;
    if (m[1]) {                                             // after "b." only the columns of b, which may be an alias
      const alias = statement.match(new RegExp(`\\b(?:FROM|JOIN|,)\\s*"?([\\p{L}\\p{N}_]+)"?\\s+(?:AS\\s+)?${m[1]}\\b`, 'iu'))?.[1] || m[1];
      list = tables.filter(t => Database.split(t)[1].toLowerCase() === alias.toLowerCase()).flatMap(columns);
      if (!list.length) list = App.db.attached.filter(a => a.schema === m[1]).flatMap(a => App.db.tableNames().filter(t => Database.split(t)[0] === a.schema).map(t => [Database.split(t)[1], 'table']));
    } else {
      const used = new Set(SqlText.tokenize(statement).map(t => Ddl.unquote(t.text || ' ').toLowerCase()));
      const near = tables.filter(t => used.has(Database.split(t)[1].toLowerCase()));
      list = [...(near.length ? near : tables).flatMap(columns), ...tables.map(t => [Database.label(t), 'table']), ...[...SqlText.KEYWORDS].map(k => [Prefs.upperKeywords ? k : k.toLowerCase(), 'keyword']), ...['count', 'sum', 'avg', 'min', 'max', 'coalesce', 'length', 'lower', 'upper', 'substr', 'round', 'date', 'datetime', 'strftime', 'group_concat', 'printf', 'fold', ...Object.keys(App.db.functions)].map(f => [f, 'function'])];
    }
    const seen = new Set(), found = list.filter(([n]) => n.toLowerCase().startsWith(word.toLowerCase()) && (asked || n.toLowerCase() !== word.toLowerCase()) && !seen.has(n) && seen.add(n)).slice(0, 12);
    if (!found.length) return;
    this.words.replaceChildren(...found.map(([n, kind], i) => button(n, () => {
      const plain = kind === 'keyword' || kind === 'function' || /^[A-Za-z_][\w.]*$/.test(n);
      this.splice(at - word.length, at, plain ? n : SqlText.ident(n)); this.words.hidden = true;
    }, { class: i ? '' : 'selected', role: 'option', 'data-kind': kind, onmousedown: e => e.preventDefault() })));
    const css = getComputedStyle(this.input), line = text.split('\n').at(-1).replace(/\t/g, ' '.repeat(Prefs.tabSize)), g = (this.measure ||= el('canvas').getContext('2d'));
    g.font = `${css.fontSize} ${css.fontFamily}`;
    const top = text.split('\n').length * parseFloat(css.lineHeight) + 12 - this.input.scrollTop;
    this.words.style.left = Math.min(this.input.clientWidth - 220, 12 + g.measureText(line.slice(0, line.length - word.length)).width - this.input.scrollLeft) + 'px';
    this.words.style.top = top + 'px';
    this.words.style.maxHeight = Math.max(90, this.input.clientHeight - top - 6) + 'px';
    this.words.hidden = false;
  },

  // ---------------------------------------------------------------- find and replace

  findNext(pattern, back) {
    const text = this.input.value, all = [...text.matchAll(pattern)].filter(m => m[0]), { selectionStart: a, selectionEnd: b } = this.input;
    if (!all.length) { toast(T('Nothing found.')); return; }
    const m = back ? all.findLast(x => x.index + x[0].length <= a) || all.at(-1) : all.find(x => x.index >= b) || all[0];
    this.mark(m.index, m.index + m[0].length);
    this.message.textContent = T`${all.indexOf(m) + 1} of ${all.length} matches`;
  },
  replaceOne(pattern, text) {
    const { selectionStart: a, selectionEnd: b, value } = this.input, m = [...value.matchAll(pattern)].find(x => x.index === a && a + x[0].length === b);
    if (m && b > a) this.insert(replaceText(m[0], pattern, this.find, text));
    this.findNext(pattern, false);
  },
  replaceAll(pattern, text) {
    const n = [...this.input.value.matchAll(pattern)].length;
    if (n) this.setText(replaceText(this.input.value, pattern, this.find, text));
    toast(T`${n} replaced.`);
  },

  // ---------------------------------------------------------------- running

  /** The statement at the cursor, or the last one before it. */
  currentStatement() {
    const list = SqlText.splitStatements(this.input.value), at = this.input.selectionStart;
    return list.find(s => at <= s.end + 1) || list.at(-1);
  },

  /** Runs all statements, the selected text, or the current statement. Stops at the first error. */
  async run(onlyCurrent) {
    if (this.running) return;
    const { selectionStart: from, selectionEnd: to, value } = this.input, e = this.editor, db = App.db;
    const list = onlyCurrent ? [this.currentStatement()].filter(Boolean)
      : from !== to ? SqlText.splitStatements(value.slice(from, to)).map(s => ({ ...s, start: s.start + from, end: s.end + from, line: s.line + value.slice(0, from).split('\n').length - 1 }))
      : SqlText.splitStatements(value);
    if (!list.length) { e.message = { text: T('There is no SQL to run.') }; this.showResult(); return; }
    let ms = 0, affected = 0, changed = false, last = null;
    e.result = null; e.offset = 0; this.halt = false; this.running = true;
    const slow = setTimeout(() => { this.stopButton.hidden = false; this.runButton.hidden = true; this.message.className = 'message'; this.message.textContent = T('Running …'); }, 200);
    try {
      for (const s of list) {
        if (this.halt) throw Object.assign(new Error(T('Stopped.')), { stopped: true });
        last = s;
        let r;
        if (Runner.canRun(s, db)) {
          db.addLog('user', s.sql);
          try { r = await Runner.run(s.sql, db, 50000); }
          catch (x) { if (!x.noWorker) { if (!x.stopped) db.addLog('error', `${s.sql}\n-- ${x.message}`); throw x; } }
        }
        r ||= db.execute(s);
        ms += r.ms; affected += r.affected; changed ||= r.changed;
        if (r.columns.length) e.result = { ...r, sql: s.sql };
      }
      e.message = { text: [
        T`${list.length} ${list.length === 1 ? T('statement') : T('statements')} run in ${ms.toFixed(1)} ms`,
        e.result && T`${e.result.rows.length.toLocaleString('en')} rows returned${e.result.truncated ? T(' (stopped there, the query has more)') : ''}`,
        affected && T`${affected.toLocaleString('en')} rows changed`
      ].filter(Boolean).join('. ') + '.' };
    } catch (x) {
      const done = list.indexOf(last), hint = Analysis.explain(db, x.message);
      e.message = { error: !x.stopped, text: x.stopped ? T('The query was stopped.') : T`Line ${last.line}: ${x.message}.${hint && ' ' + hint}` + (done ? T` (The ${done === 1 ? T('statement') : done + T(' statements')} before it did run.)` : '') };
      if (e === this.editor && App.tab === this) this.mark(last.start, last.end);
    } finally { clearTimeout(slow); this.running = false; this.stopButton.hidden = true; this.runButton.hidden = false; }
    App.changed(changed);
  },

  explain() {
    const s = this.currentStatement();
    if (!s) return;
    const e = this.editor;
    try {
      const { rows } = App.db.query('EXPLAIN QUERY PLAN ' + s.sql, [], { who: 'user' });
      const depth = new Map([[0n, -1]]);
      e.result = { columns: ['plan'], sql: '', rows: rows.map(([id, parent, , text]) => { depth.set(id, (depth.get(parent) ?? -1) + 1); return ['\u2003'.repeat(depth.get(id)) + text]; }) };
      e.message = { text: T('How SQLite will run this statement. SCAN reads the whole table, SEARCH uses an index.') };
    } catch (x) { e.message = { error: true, text: x.message }; e.result = null; }
    e.offset = 0;
    this.showResult();
  },

  /** Tries indexes for the current query and offers the ones that SQLite would use. */
  async advise() {
    const s = this.currentStatement();
    let a;
    if (!s || !['SELECT', 'WITH'].includes(s.keyword)) { toast(T('Place the cursor in a SELECT statement.')); return; }
    if (!attempt(() => { a = Analysis.adviseIndexes(App.db, s.sql); })) return;
    if (!a.indexes.length) { dialog(T('Suggest indexes'), [el('p', {}, T('No single index would change how SQLite runs this query.')), el('pre', { class: 'sql' }, a.plan[0].join('\n'))], { ok: T('Done') }); return; }
    const boxes = a.indexes.map(i => ({ ...i, box: check(`${i.table} (${i.column})`, true) }));
    const ok = await dialog(T('Suggest indexes'), [
      el('p', {}, T`SQLite would use ${a.indexes.length === 1 ? T('this index') : T('these indexes')}. Measured here: ${a.before.toFixed(1)} ms without, ${a.after.toFixed(1)} ms with.`),
      ...boxes.map(b => b.box.node), el('div', { class: 'compare' }, el('div', {}, el('h3', {}, T('Plan now')), el('pre', { class: 'sql' }, a.plan[0].join('\n'))), el('div', {}, el('h3', {}, T('Plan with index')), el('pre', { class: 'sql' }, a.plan[1].join('\n')))),
      el('p', { class: 'hint' }, T('An index makes the file larger and writing a little slower.'))
    ], { ok: T('Create'), wide: true, onOk: () => { const sql = boxes.filter(b => b.box.input.checked).map(b => b.sql); if (sql.length) App.db.runSchema(...sql); } });
    if (ok) App.changed(true);
  },

  showResult() {
    const { message, result, offset } = this.editor, size = Prefs.pageSize;
    this.message.className = message?.error ? 'message error' : 'message';
    this.message.textContent = message?.text || T('Ctrl+Enter runs everything, or only the selected text. Ctrl+Space suggests words.');
    const rows = result ? result.rows.slice(offset, offset + size) : [];
    this.grid.cell = null;
    this.grid.setColumns((result?.columns || []).map(name => ({ name })));
    this.grid.setRows(rows, offset + 1);
    this.foot.replaceChildren(...(result && result.rows.length > size ? [pager(offset, size, result.rows.length, o => { this.editor.offset = o; this.showResult(); })] : []), ...(result ? [this.range] : []));
    if (App.tab !== this) return;
    Dock.setCell(null);
    Dock.setData(result?.columns || [], rows, result && result.rows.length > size ? () => result.rows : null);
  },

  sendCell(r, c) {
    const { result, offset } = this.editor;
    Dock.setCell({ value: result.rows[offset + r][c], label: T`${result.columns[c]}, row ${offset + r + 1}`, apply: null });
  },

  async openFile() { for (const f of await Files.pick('.sql,.txt', true)) this.add(f.name, new TextDecoder().decode(f.bytes)); },

  exportResult(kind) {
    const r = this.editor.result;
    if (!r) { toast(T('Run a query first.'), true); return; }
    Files.exportRows(kind, 'result', r.columns, r.rows);
  },

  async saveView() {
    const sql = this.editor.result?.sql;
    if (!sql || !/^(SELECT|WITH|VALUES)/i.test(sql)) { toast(T('Run a SELECT query first.'), true); return; }
    const name = el('input', { type: 'text', id: 'viewName', autocomplete: 'off' });
    const done = await dialog(T('Save query as view'), [field(T('View name'), name), sqlBlock(sql)], {
      ok: T('Save'), onOk: () => {
        if (!name.value.trim()) throw new Error(T('Give the view a name.'));
        App.db.runSchema(`CREATE VIEW ${SqlText.ident(name.value.trim())} AS ${sql}`);
      }
    });
    if (done) { App.changed(true); toast(T`View ${name.value.trim()} was created.`); }
  }
};
