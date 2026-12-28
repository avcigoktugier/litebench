/* form.js - one record as a form: a field for every column, with pickers for foreign keys, dates and yes/no values.
   The first half needs no screen, so the tests can run it in Node. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined' && !globalThis.Database) globalThis.Database = require('./database.js');
const RecordForm = {
  quiet: { log: false },

  // ---------------------------------------------------------------- dates, numbers, yes/no

  /** The pattern a text is written in, or null when it is no real date. Only what the date controls of a browser can show. */
  dateFormat(text) {
    const m = typeof text === 'string' && text.match(/^(?:(\d{4}-\d\d-\d\d)(?:([ T])(?=\d))?)?(?:([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{3})?)?)?$/);
    if (!m || !text || (m[1] && m[3] && !m[2])) return null;
    if (m[1]) { const d = new Date(m[1] + 'T00:00Z'); if (isNaN(d) || d.toISOString().slice(0, 10) !== m[1] || m[1] < '0001') return null; }
    return (m[1] ? 'YYYY-MM-DD' : '') + (m[2] || '') + (m[3] ? 'HH:MM' + (m[4] ? ':SS' : '') + (m[5] ? '.SSS' : '') : '');
  },
  /** The date pattern of a column. The values that are there decide, the declared type only when there are none. */
  dateColumn({ type, dflt }, samples) {
    if (samples.length) {
      const format = RecordForm.dateFormat(samples[0]);
      if (!format || (format.startsWith('HH') && !/TIME/i.test(type))) return null;      // 12:30 may also be a duration
      return samples.every(v => RecordForm.dateFormat(v) === format) ? format : null;
    }
    const by = { CURRENT_DATE: 'YYYY-MM-DD', CURRENT_TIMESTAMP: 'YYYY-MM-DD HH:MM:SS', CURRENT_TIME: 'HH:MM:SS' }[(dflt || '').toUpperCase()];
    return by || (/DATETIME|TIMESTAMP/i.test(type) ? 'YYYY-MM-DD HH:MM:SS' : /^DATE\b/i.test(type) ? 'YYYY-MM-DD' : /^TIME\b/i.test(type) ? 'HH:MM:SS' : null);
  },
  /** The controls write 2026-12-27T10:00, the column may want 2026-12-27 10:00:00. */
  fromInput(format, value) {
    const [, date, time] = value.match(/^(?:(\d+-\d\d-\d\d)T?)?(.*)$/), [clock, part = ''] = time.split('.');
    const full = !format.includes('SS') ? clock.slice(0, 5) : (clock.length === 5 ? clock + ':00' : clock) + (format.includes('.') ? '.' + part.padEnd(3, '0') : '');
    return !date ? full : time ? date + format[10] + full : date;
  },

  /** Yes/no columns: declared BOOLEAN, a rule IN (0, 1), or a name like is_open that holds nothing but 0 and 1. */
  boolColumn({ name, type, rules }, samples) {
    if (!samples.every(v => v === 0n || v === 1n)) return false;
    return /^BOOL/i.test(type) || rules.some(r => /\bIN\s*\(\s*(0\s*,\s*1|1\s*,\s*0)\s*\)/i.test(r)) || (samples.length > 0 && /^(is|has|can)_/i.test(name));
  },

  /** Without affinity a column keeps the type it is given, so the form has to decide it. */
  keepsType: c => Database.affinity(c.type) === 'BLOB' || /^ANY$/i.test(c.type),
  /** What is wrong with a number that was typed, or ''. */
  numberProblem(text) {
    const t = text.trim();
    if (/^[+-]?\d+$/.test(t)) return BigInt.asIntN(64, BigInt(t.replace('+', ''))) === BigInt(t.replace('+', '')) ? '' : T('This whole number has more than 64 bits, so SQLite would lose digits.');
    if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return '';
    return /^[+-]?\d+,\d+$/.test(t) ? T('Write decimals with a point, like 1.5.') : T('This is not a number.');
  },
  /** Typed digits stay text: SQLite turns them into a number itself and keeps all 64 bits. */
  numberValue: (column, text) => !RecordForm.keepsType(column) ? text.trim() : /^\s*[+-]?\d+\s*$/.test(text) ? BigInt(text.trim().replace('+', '')) : Number(text),

  // ---------------------------------------------------------------- foreign keys

  /**
   * The columns that tell a person which row this is. First a column with a usual name (name, title, ...), together with
   * the last name if there is one, otherwise the first text column. Never the key itself or another foreign key.
   */
  labelColumns(columns, key, links = []) {
    const free = columns.filter(c => c.name !== key && !links.includes(c.name) && (Database.affinity(c.type) === 'TEXT' || !c.type)), find = re => free.find(c => re.test(Database.fold(c.name)));
    const first = find(/^(first_?name|given_?name|ad|adi)$/), last = find(/^(last_?name|family_?name|surname|soyad|soyadi)$/);
    if (first && last) return [first.name, last.name];
    const one = find(/^(full_?name|name|title|label|ad|adi|isim|baslik)$/) || find(/(name|title|adi)$/) || free.find(c => c.type) || free[0];
    return one ? [one.name] : [];
  },

  /** {column: {table, column, labels}} for keys the picker can handle, {column: {text}} for the others. */
  links(db, table) {
    const [schema, t] = Database.split(table), groups = new Map(), out = {};
    const read = name => db.query('SELECT id, "table", "from", "to" FROM pragma_foreign_key_list(?, ?) ORDER BY id, seq', [name, schema], RecordForm.quiet).rows;
    for (const r of read(t)) groups.set(r[0], [...(groups.get(r[0]) || []), r]);
    const names = groups.size ? db.tableNames({ views: false }) : [];
    for (const g of groups.values()) {
      const wanted = ((schema === 'main' ? '' : schema + Database.SEP) + g[0][1]).toLowerCase(), parent = names.find(n => n.toLowerCase() === wanted);
      const columns = parent ? db.describe(parent).columns : [], pk = columns.filter(c => c.pk);
      const key = g[0][3] ? columns.find(c => c.name.toLowerCase() === g[0][3].toLowerCase()) : pk.length === 1 ? pk[0] : null;
      const plain = g.length > 1 ? T`with ${g.map(r => r[2]).join(T(' and '))}, refers to ${g[0][1]}` : T`refers to ${g[0][1]}`;
      for (const [, , from] of g) {
        if (out[from]?.table) continue;                         // a column may have two keys: the first that works is used
        out[from] = g.length === 1 && key ? { table: parent, column: key.name, labels: RecordForm.labelColumns(columns, key.name, read(Database.split(parent)[1]).map(r => r[2])) } : { text: plain };
      }
    }
    return out;
  },
  labelSql: ({ labels }) => labels.length > 1 ? `trim(${labels.map(l => `coalesce(${SqlText.ident(l)}, '')`).join(" || ' ' || ")})` : labels.length ? `CAST(${SqlText.ident(labels[0])} AS TEXT)` : 'NULL',

  /** The label of one key: a text, null when the row has none, undefined when there is no such row. */
  label(db, link, key) { return db.value(`SELECT ${RecordForm.labelSql(link)} FROM ${Database.table(link.table)} WHERE ${SqlText.ident(link.column)} = ? LIMIT 1`, [key]); },

  /** One page of rows to choose from: [[key, label]]. Exact hits come first, then beginnings. Accents only matter if that finds something. */
  search(db, link, text = '', limit = 50) {
    const key = SqlText.ident(link.column), label = link.labels.length ? RecordForm.labelSql(link) : `CAST(${key} AS TEXT)`, any = Database.containsPattern(text);
    const run = (where, order, params) => db.query(`SELECT k, ${link.labels.length ? 'l' : 'NULL'} FROM (SELECT ${key} AS k, ${label} AS l FROM ${Database.table(link.table)}) WHERE k IS NOT NULL${where} ORDER BY ${order}${link.labels.length ? 'l COLLATE NOCASE, ' : ''}k LIMIT ${limit}`, params, RecordForm.quiet).rows;
    if (!text) return run('', '', []);
    const rows = run(' AND (l GLOB ?1 OR CAST(k AS TEXT) GLOB ?1)', 'CAST(k AS TEXT) = ?4 DESC, l GLOB ?2 DESC, l GLOB ?3 DESC, ', [any, any.slice(1, -1), any.slice(1), text]);
    return rows.length ? rows : run(' AND instr(fold(l), ?)', '', [Database.fold(text)]);
  },

  // ---------------------------------------------------------------- columns and saving

  /** Everything the form has to know about the columns of a table or view. */
  columns(db, info) {
    const id = SqlText.ident, [schema, table] = Database.split(info.name), isView = info.kind === 'view', links = isView ? {} : RecordForm.links(db, info.name);
    let def = { fields: [], constraints: [] };
    if (!isView) try { def = Ddl.parse(db.value(`SELECT sql FROM ${id(schema)}.sqlite_master WHERE type = 'table' AND name = ?`, [table])); } catch { /* a virtual table has no such definition */ }
    const unique = isView ? [] : db.query(`SELECT l.name, i.name FROM pragma_index_list(?1, ?2) l, pragma_index_info(l.name, ?2) i WHERE l."unique" AND NOT l.partial AND l.origin <> 'pk'`, [table, schema], RecordForm.quiet).rows;
    const uses = (sql, name) => SqlText.tokenize(sql).some(t => ['word', 'name', 'keyword'].includes(t.kind) && Ddl.unquote(t.text).toLowerCase() === name.toLowerCase());
    const checks = def.constraints.map(c => c.match(/^(?:CONSTRAINT\s+\S+\s+)?CHECK\s*\(([\s\S]*)\)$/i)?.[1]).filter(Boolean), pk = info.columns.filter(c => c.pk);
    const cut = c => `CASE typeof(${id(c.name)}) WHEN 'text' THEN substr(${id(c.name)}, 1, 81) WHEN 'blob' THEN x'' ELSE ${id(c.name)} END`, from = Database.table(info.name);
    const some = db.query(`SELECT ${info.columns.map(cut).join(', ')} FROM ${from} LIMIT 300`, [], RecordForm.quiet).rows;
    return info.columns.map((c, i) => {
      let samples = some.map(r => r[i]).filter(v => v !== null);
      if (!samples.length && some.length === 300 && !isView) samples = db.query(`SELECT ${cut(c)} FROM (SELECT ${id(c.name)} FROM ${from} LIMIT 20000) WHERE ${id(c.name)} IS NOT NULL LIMIT 50`, [], RecordForm.quiet).rows.map(r => r[0]);
      const f = def.fields.find(x => x.name.toLowerCase() === c.name.toLowerCase()), sets = [...new Set(unique.filter(u => u[1] === c.name).map(u => u[0]))].map(n => unique.filter(u => u[0] === n).map(u => u[1]));
      const out = { ...c, link: links[c.name], auto: !info.key[0]?.startsWith('"') && !isView && pk.length === 1 && !!c.pk && c.type.toUpperCase() === 'INTEGER',
        rules: [f?.check, f?.extra.match(/CHECK\s*\(([\s\S]*)\)/i)?.[1], ...checks.filter(x => uses(x, c.name))].filter(Boolean),
        unique: sets.some(s => s.length === 1) ? T('unique') : sets.length ? T`unique together with ${sets[0].filter(n => n !== c.name).join(', ')}` : '' };
      const numbers = samples.every(v => typeof v === 'bigint' || typeof v === 'number');
      out.date = RecordForm.dateColumn(c, samples);
      out.bool = RecordForm.boolColumn(out, samples);
      out.number = numbers && (RecordForm.keepsType(c) ? samples.length > 0 : Database.affinity(c.type) !== 'TEXT');
      out.long = samples.some(v => typeof v === 'string' && (v.length > 80 || /[\r\n]/.test(v)));
      return out;
    });
  },
  /** The small line under a field. */
  hint(c, isNew) {
    return [c.type.toLowerCase(), c.pk && T('primary key'), c.auto ? isNew && T('given automatically') : c.generated ? T('calculated') : c.notnull && c.dflt === null && T('required'), c.dflt !== null && T`default: ${c.dflt}`, c.unique, ...c.rules.map(r => T`rule: ${r}`),
      c.link && (c.link.text || T`refers to ${Database.label(c.link.table)}`), c.date && c.type.toUpperCase() !== 'DATE' && !c.generated && T`stored as ${c.date}`].filter(Boolean).join(', ');
  },
  /** Which control shows this value. A value that does not suit its column falls back to plain text, so nothing is lost. */
  kind(c, v) {
    if (v instanceof Uint8Array || (/BLOB/i.test(c.type) && v == null)) return 'blob';
    const text = v == null ? null : Database.text(v);
    if (c.link?.table) return 'link';
    if (c.bool && (text === null || text === '0' || text === '1')) return 'bool';
    if (c.date && (text === null || RecordForm.dateFormat(v) === c.date)) return 'date';
    if (c.number && typeof v !== 'string') return 'number';
    return c.long || (text !== null && (text.length > 80 || /[\r\n]/.test(text))) ? 'long' : 'text';
  },
  same: (a, b) => a === b || (a != null && b != null && !(a instanceof Uint8Array) && !(b instanceof Uint8Array) && Database.text(a) === Database.text(b)),

  /** One UPDATE or INSERT for all fields: rules over two columns must not see half of a change. write(value) gives the text for a value. */
  sql(info, key, changes, write) {
    const names = Object.keys(changes), t = Database.table(info.name);
    if (key) return `UPDATE ${t} SET ${names.map(n => `${SqlText.ident(n)} = ${write(changes[n])}`).join(', ')} WHERE ${info.key.map((k, i) => `${k} IS ${write(key[i])}`).join(' AND ')}`;
    return `INSERT INTO ${t}` + (names.length ? ` (${names.map(SqlText.ident).join(', ')}) VALUES (${names.map(n => write(changes[n])).join(', ')})` : ' DEFAULT VALUES');
  },
  update(db, info, key, changes) {
    const names = Object.keys(changes), params = [];
    if (!names.length) return;
    const sql = RecordForm.sql(info, key, changes, v => { params.push(v); return '?'; });
    db.change(() => {
      db.query(sql, params);
      if (info.kind !== 'view' && db.db.getRowsModified() !== 1) throw new Error(T('This row no longer exists. Refresh the table.'));
    }, T`Edit ${names.length === 1 ? names[0] : T('record')} in ${Database.label(info.name)}`);
  },
  /** How the row is addressed after the change: the key itself may have been edited. */
  keyAfter(info, key, changes) {
    const pk = info.columns.filter(c => c.pk), own = pk.length === 1 && pk[0].type.toUpperCase() === 'INTEGER' ? pk[0].name : null;
    return key.map((k, i) => { const name = info.key[i].startsWith('"') ? info.columns.find(c => SqlText.ident(c.name) === info.key[i])?.name : own; return changes[name] ?? k; });
  },
  sameKey: (a, b) => a.length === b.length && a.every((v, i) => SqlText.literal(v === null ? null : Database.text(v)) === SqlText.literal(b[i] === null ? null : Database.text(b[i]))),

  // ================================================================ the screen

  /** Opens the selected row of Browse Data. */
  edit() {
    if (!Browse.page) return;
    const r = Browse.grid.selectedRows()[0];
    if (r === undefined) { toast(T('Select a row first.')); return; }
    this.at = Browse.offset + r;
    this.open(false, Browse.grid.columns[Browse.grid.cell?.[1] ?? -1]?.name);
  },
  create() { if (Browse.page?.info.editable) this.open(true); },

  open(isNew, focus) {
    const { info } = Browse.page;
    if (!attempt(() => { this.all = this.columns(App.db, info); })) return;
    this.isNew = isNew; this.after = null; this.added = 0; this.locked = !info.editable;
    this.place = el('p', { class: 'hint', 'aria-live': 'polite' });
    this.body = el('div', { class: 'record' });
    this.preview = el('div');
    this.error = el('p', { class: 'dialog-error', role: 'alert' });
    const why = App.db.readOnly ? T('This database was opened read-only.') : info.kind === 'view' ? T('Views are read-only. See View, Unlock view editing.') : T('SQLite gives this table no key for its rows, so they cannot be edited here.');
    const form = el('form', { noValidate: true, onsubmit: e => { e.preventDefault(); if (this.locked || this.save()) this.node.close(); } },
      el('div', { class: 'record-title' }, el('h2', {}, T`${isNew ? T('New record') : this.locked ? T('Record') : T('Edit record')} in ${Database.label(info.name)}`), this.place),
      el('p', { class: 'hint' }, this.locked ? why : isNew ? T('Fields left empty get their default value or NULL. NULL means that there is no value.') : T('NULL means that there is no value.')),
      this.body, this.locked ? null : el('details', { open: !!this.showSql, ontoggle: e => { this.showSql = e.target.open; this.drawSql(); } }, el('summary', {}, T('Show the SQL')), this.preview),
      el('div', { class: 'record-foot' }, this.error, el('div', { class: 'dialog-buttons' },
        isNew ? button(T('Insert and add another'), () => { if (this.save()) { this.draw(); this.place.textContent = ++this.added === 1 ? T('1 record added.') : T`${this.added} records added.`; } }) : [this.back = button(T('Previous'), () => this.move(-1)), this.next = button(T('Next'), () => this.move(1))],
        el('span', { class: 'space' }), this.locked ? null : button(T('Cancel'), () => this.node.close()), el('button', { type: 'submit', class: 'primary' }, this.locked ? T('Done') : isNew ? T('Insert') : T('Save')))));
    const escape = async () => { if (await this.leave()) this.node.close(); };
    this.node = el('dialog', { class: 'record-dialog', oncancel: e => { e.preventDefault(); escape(); }, onclose: () => { this.node.remove(); (this.after || Browse.grid.table).focus({ preventScroll: true }); },
      onkeydown: e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !this.locked) { e.preventDefault(); form.requestSubmit(); }
        if (e.key === 'Escape') { e.preventDefault(); escape(); }
      } }, form);
    document.body.append(this.node);
    this.node.showModal();
    this.draw(focus);
  },

  /** Fills the form with the current record, or with nothing for a new one. */
  draw(focus) {
    const { page, s } = Browse, r = this.at - Browse.offset;
    this.key = this.isNew ? null : page.keys[r];
    this.fields = this.all.map((c, i) => {
      let old = this.isNew ? undefined : page.rows[r][i];
      if (typeof old === 'string' && s.encoding && !s.formats[c.name]) old = page.shown?.[r][c.name] ?? old;      // text of old files, see Text encoding
      return { c, old, value: old, id: 'record-' + i, locked: this.locked || c.generated };
    }).filter(f => !this.isNew || !f.c.generated);
    this.body.replaceChildren(...this.fields.map(f => this.build(f)));
    this.fields.forEach(f => { if (this.isNew && f.kind === 'bool' && f.c.notnull && f.c.dflt === null) f.value = 0n; f.first = f.value; f.show(f.value); this.refresh(f); });
    this.error.textContent = '';
    if (!this.isNew) {
      this.place.textContent = T`Row ${(this.at + 1).toLocaleString('en')} of ${page.total.toLocaleString('en')}`;
      this.back.disabled = this.at === 0; this.next.disabled = this.at + 1 >= page.total;
    }
    this.node.scrollTop = 0;
    if (focus !== false) (this.fields.find(f => f.c.name === focus && f.input) || this.fields.find(f => !f.locked && !f.c.auto) || this.fields[0])?.input?.focus();
  },

  /** One field: name, buttons for NULL and empty text, the control, the rules of the column. */
  build(f) {
    const { c } = f;
    f.kind = this.kind(c, f.old);
    f.message = el('small', { class: 'problem', id: f.id + '-problem' });
    const node = this.controls[f.kind].call(this, f), hint = this.hint(c, this.isNew), describe = `${f.id}-hint ${f.id}-problem`;
    if (f.input) { f.input.id = f.id; f.input.setAttribute('aria-describedby', describe); }
    if (f.locked && f.input) { if (f.kind === 'bool') f.input.disabled = true; else f.input.readOnly = true; }
    const toggle = (label, value, title) => button(label, () => { this.set(f, this.same(f.value, value) ? (this.same(f.old, value) ? undefined : f.old) : value); f.show(f.value); }, { class: 'mini', title });
    f.empty = !f.locked && ['text', 'long'].includes(f.kind) ? toggle(T('Empty text'), '', T`Store a text without letters in ${c.name}`) : null;
    f.none = !f.locked && !c.notnull && !c.auto ? toggle('NULL', null, T`Store no value in ${c.name}`) : null;
    const blob = f.kind === 'blob';
    return f.node = el('div', { class: 'field' + (f.kind === 'long' ? ' long' : ''), ...(blob && { role: 'group', 'aria-labelledby': f.id + '-name' }) },
      el('div', { class: 'field-head' }, el(blob ? 'span' : 'label', { id: f.id + '-name', ...(!blob && { for: f.id }) }, c.name), f.empty, f.none), node, f.message, el('small', { id: f.id + '-hint' }, hint));
  },

  /** What an emptied control means: the default in a new record, otherwise NULL, or empty text if there was text. */
  cleared: f => RecordForm.isNew ? undefined : ['text', 'long'].includes(f.kind) && f.old !== null ? '' : null,
  set(f, value) {
    // In an old record there is no "undefined": a NULL that is switched off becomes empty text or an empty control.
    f.value = value === undefined && !this.isNew ? (['text', 'long'].includes(f.kind) ? '' : null) : value;
    f.typed = null; f.message.textContent = '';
    this.refresh(f);
  },
  refresh(f) {
    const { c, value } = f;
    f.none?.setAttribute('aria-pressed', String(value === null)); f.empty?.setAttribute('aria-pressed', String(value === ''));
    if (f.input && 'placeholder' in f.input) f.input.placeholder = value === null ? 'NULL' : value === '' ? T('empty text') : value !== undefined ? '' : c.dflt !== null ? T`default: ${c.dflt}` : c.auto ? T('automatic') : c.notnull ? T('required') : 'NULL';
    f.input?.removeAttribute('aria-invalid');
    f.node.classList.toggle('edited', this.changed(f));
    this.drawSql();
  },
  changed: f => f.value !== undefined && !RecordForm.same(f.value, f.old),
  half: f => f.typed != null || !!f.input?.validity?.badInput,
  /** Is there something to lose? What the form filled in by itself (f.first) does not count. */
  get dirty() { return !this.locked && this.fields.some(f => (this.changed(f) && f.value !== f.first) || this.half(f)); },
  changes(fields = this.fields) { return Object.fromEntries(fields.filter(f => this.changed(f)).map(f => [f.c.name, f.kind === 'number' && typeof f.value === 'string' && !this.numberProblem(f.value) ? this.numberValue(f.c, f.value) : f.value])); },
  drawSql() {
    if (!this.showSql || this.locked) return;
    const changes = this.changes(), write = v => v instanceof Uint8Array && v.length > 24 ? SqlText.literal(v.subarray(0, 24)).slice(0, -1) + "...'" : SqlText.literal(v);
    this.preview.replaceChildren(this.isNew || Object.keys(changes).length ? sqlBlock(this.sql(Browse.page.info, this.key, changes, write)) : el('p', { class: 'hint' }, T('Nothing has been changed yet.')));
  },

  // ---------------------------------------------------------------- the controls: each sets f.input and f.show(value)

  controls: {
    text(f) {
      f.input = el('input', { type: 'text', autocomplete: 'off', dir: 'auto', oninput: () => this.set(f, f.input.value || this.cleared(f)) });
      f.show = v => { f.input.value = v == null ? '' : Database.text(v); };
      return f.input;
    },
    number(f) {
      const node = this.controls.text.call(this, f);       // not type=number: its arrows and wheel round big integers
      f.input.inputMode = 'decimal'; f.input.classList.add('number');
      f.check = () => typeof f.value === 'string' && !this.keepsType(f.c) ? this.numberProblem(f.value) : '';
      return node;
    },
    long(f) {
      const crlf = typeof f.old === 'string' && /\r\n/.test(f.old) && !/(^|[^\r])\n/.test(f.old);       // a text area only knows \n
      f.input = el('textarea', { rows: 4, dir: 'auto', oninput: () => this.set(f, (crlf ? f.input.value.replace(/\n/g, '\r\n') : f.input.value) || this.cleared(f)) });
      f.show = v => { f.input.value = v == null ? '' : Database.text(v); };
      return f.input;
    },
    bool(f) {
      const text = el('span'), say = () => { text.textContent = f.value === undefined ? T('Default') : f.value === null ? T('No value') : f.input.checked ? T('Yes (1)') : T('No (0)'); };
      f.input = el('input', { type: 'checkbox', onchange: () => { this.set(f, f.input.checked ? 1n : 0n); say(); } });
      f.show = v => { f.input.checked = v != null && Database.text(v) === '1'; f.input.indeterminate = v == null; say(); };
      return el('div', { class: 'check' }, f.input, text);
    },
    date(f) {
      const format = f.c.date, type = format === 'YYYY-MM-DD' ? 'date' : format.startsWith('HH') ? 'time' : 'datetime-local';
      f.input = el('input', { type, step: format.includes('.') ? '0.001' : format.includes('SS') ? '1' : undefined, max: type === 'date' ? '9999-12-31' : type === 'time' ? undefined : '9999-12-31T23:59',
        oninput: () => this.set(f, f.input.value ? this.fromInput(format, f.input.value) : this.cleared(f)) });
      f.show = v => { f.input.value = v == null ? '' : v.replace(' ', 'T'); };
      f.check = () => f.input.validity.badInput ? T('This date is not complete.') : '';
      const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };
      return el('div', { class: 'joined' }, f.input, type === 'date' && !f.locked ? button(T('Today'), () => { this.set(f, today()); f.show(f.value); }, { title: T`Set ${f.c.name} to today` }) : null);
    },
    blob(f) {
      const box = el('div', { class: 'blob-box' }), visible = Browse.grid.columns.findIndex(c => c.name === f.c.name);
      f.show = v => { box.replaceChildren(v instanceof Uint8Array ? Dock.image(v) || '' : '', el('span', {}, v instanceof Uint8Array ? T`BLOB, ${v.length.toLocaleString('en')} bytes` : v == null ? T('No value') : Database.text(v))); };
      const load = async () => { const file = await Files.pick(''); if (file) { this.set(f, file.bytes); f.show(f.value); } };
      const panel = async () => { if (await this.leave()) { const r = this.at - Browse.offset; this.node.close(); Browse.grid.select(r, visible); Dock.show('cell'); this.after = $('#cellText'); } };
      return el('div', { class: 'blob-field' }, box, f.locked ? null : el('div', { class: 'row' }, f.input = button(T('Load file'), load), !this.isNew && visible >= 0 ? button(T('Open in Edit Cell'), panel) : null));
    },
    /** A search box with a list. The text is the label of the row, the key stands beside it. */
    link(f) {
      const { link } = f.c, name = Database.label(link.table), key = el('code', { class: 'key', id: f.id + '-key' }), list = el('div', { class: 'pick-list', role: 'listbox', id: f.id + '-list', 'aria-label': T`Rows of ${name}`, hidden: true });
      let rows = [], active = -1;
      const close = () => { list.hidden = true; active = -1; f.input.setAttribute('aria-expanded', 'false'); f.input.removeAttribute('aria-activedescendant'); };
      const mark = i => {
        active = i;
        [...list.querySelectorAll('[role=option]')].forEach((o, n) => { o.setAttribute('aria-selected', String(n === i)); if (n === i) { f.input.setAttribute('aria-activedescendant', o.id); o.scrollIntoView({ block: 'nearest' }); } });
      };
      const stop = () => { clearTimeout(f.timer); f.timer = null; };
      const choose = row => { stop(); this.set(f, row[0]); f.show(row[0]); close(); };
      const open = text => {
        if (f.locked || !attempt(() => { rows = this.search(App.db, link, text); })) return;
        list.replaceChildren(...rows.map(([k, l], i) => el('div', { role: 'option', id: `${f.id}-option-${i}`, 'aria-selected': 'false', onmousedown: e => e.preventDefault(), onclick: () => choose(rows[i]) }, el('span', {}, l || Database.text(k)), l ? el('code', {}, Database.text(k)) : null)),
          ...(rows.length === 50 ? [el('small', {}, T('The first 50 rows. Type to find others.'))] : rows.length ? [] : [el('small', {}, text ? T('Nothing found.') : T`${name} has no rows yet.`)]));
        list.hidden = false; f.input.setAttribute('aria-expanded', 'true'); f.input.removeAttribute('aria-activedescendant');
        active = -1;
        if (text && rows.length) mark(0);
        list.scrollIntoView({ block: 'nearest' });
      };
      /** Typing a full label or key and leaving the field is enough, as long as only one row fits. */
      f.settle = () => {
        stop();
        if (f.typed == null) return;
        const text = f.typed.trim(), hits = this.search(App.db, link, text).filter(([k, l]) => Database.text(k) === text || (l !== null && Database.lower(l) === Database.lower(text)));
        if (hits.length === 1) choose(hits[0]); else f.message.textContent = T`Choose a row of ${name} from the list.`;
      };
      f.input = el('input', { type: 'text', role: 'combobox', autocomplete: 'off', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id,
        onclick: () => { if (list.hidden) { f.input.select(); open(''); } },
        onblur: () => { attempt(() => f.settle()); close(); },
        oninput: () => {
          const text = f.input.value;
          stop(); key.textContent = '';
          if (text.trim()) { f.typed = text; f.message.textContent = ''; } else this.set(f, this.cleared(f));
          f.timer = setTimeout(() => { f.timer = null; if (f.input.isConnected && document.activeElement === f.input) open(text.trim()); }, 120);
        },
        onkeydown: e => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (e.key === 'Enter' && f.timer && f.typed != null) { stop(); open(f.typed.trim()); if (rows.length) choose(rows[0]); }      // faster than the list
          else if (step && list.hidden) open(f.typed?.trim() || '');
          else if (step && rows.length) mark((active + step + rows.length) % rows.length);
          else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !list.hidden && active >= 0) choose(rows[active]);
          else if (e.key === 'Escape' && !list.hidden) { close(); e.stopPropagation(); }
          else return;
          e.preventDefault();
        } });
      f.show = v => {
        const label = v == null ? null : this.label(App.db, link, v);
        f.input.value = v == null ? '' : label || Database.text(v); key.textContent = label ? Database.text(v) : '';
        f.message.textContent = v != null && label === undefined ? T`No row of ${name} has this key.` : '';
      };
      f.check = () => { f.settle(); return f.typed != null ? f.message.textContent : ''; };
      return el('div', { class: 'picker' }, el('div', { class: 'joined' }, f.input, key), list);
    }
  },

  // ---------------------------------------------------------------- saving and walking

  /** Shows an error in the form and marks the field it is about. */
  fail(message, field) {
    this.error.textContent = [message, Analysis.explain(App.db, message)].filter(Boolean).join('. ');
    field ||= this.fields.find(f => new RegExp(`(NOT NULL|UNIQUE) constraint failed: (.*, )?[^,]*\\.${f.c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`).test(message));
    if (field?.input) { field.input.setAttribute('aria-invalid', 'true'); field.input.focus(); }
    return false;
  },
  /** Writes the record as one action. Returns false, with everything still in the form, when SQLite refuses. */
  save() {
    this.error.textContent = '';
    for (const f of this.fields) if (!f.locked && (this.changed(f) || this.half(f))) { const problem = f.check?.(); if (problem) return this.fail(`${f.c.name}: ${problem}`, f); }
    const { info } = Browse.page, changes = this.changes(), wasPending = App.db.pending;
    try { if (this.isNew) App.db.insertRow(info, changes); else this.update(App.db, info, this.key, changes); }
    catch (e) {
      if (wasPending && !App.db.pending) App.changed();       // a rule with ON CONFLICT ROLLBACK took back the other changes too
      return this.fail(e.message || String(e));
    }
    if (this.isNew) { Browse.toEnd(); return true; }
    if (!Object.keys(changes).length) return true;
    this.key = this.keyAfter(info, this.key, changes);
    App.changed();
    const r = Browse.page.keys.findIndex(k => this.sameKey(k, this.key));       // sorting may have moved the row
    if (r >= 0) { this.at = Browse.offset + r; Browse.grid.select(r, Browse.grid.cell?.[1] || 0); }
    return true;
  },

  /** Asks what to do with unsaved edits. Resolves to true when the record may be left. */
  async leave() {
    if (!this.dirty) return true;
    let drop = false;
    const discard = button(T('Discard edits'), e => { drop = true; e.target.closest('dialog').close(); });
    const save = await dialog(T('Unsaved edits'), [el('p', {}, T('This record has edits that are not saved.')), el('div', { class: 'row' }, discard)], { ok: this.isNew ? T('Insert') : T('Save') });
    return save ? this.save() : drop;
  },
  /** Goes to the row before or after this one, in the order of the grid. */
  async move(step) {
    const at = this.at + step, options = Browse.options();
    if (at < 0 || at >= Browse.page.total) return;
    const target = Browse.page.keys[at - Browse.offset] || App.db.browse(Browse.table, { ...options, limit: 1, offset: at }).keys[0], edited = this.dirty;
    if (!await this.leave()) return;
    this.at = edited ? this.find(target, at) : at;            // saving may have moved rows, so look for the neighbour itself
    if (this.at < 0) { this.node.close(); toast(T('No row fits the filter any more.')); return; }
    const r = this.at - Browse.offset;
    if (r >= 0 && r < Browse.page.rows.length) Browse.grid.select(r, Browse.grid.cell?.[1] || 0); else Browse.goTo(this.at + 1);
    this.draw(false);                                          // the focus stays on the button, or goes to the other one at the end
    const [same, other] = step > 0 ? [this.next, this.back] : [this.back, this.next];
    (same.disabled ? other : same).focus();
  },
  /** The position of a key in the filtered and sorted table. */
  find(key, otherwise) {
    const { page, offset } = Browse, last = Math.min(otherwise, page.total - 1);
    if (!key?.length) return last;
    let r = page.keys.findIndex(k => this.sameKey(k, key));
    if (r >= 0) return offset + r;
    const c = Database.conditions(page.info, { ...Browse.options(), matchCase: !App.db.value("SELECT 'a' LIKE 'A'") });
    r = App.db.query(`SELECT ${page.info.key.join(', ')} FROM ${Database.table(Browse.table)}${c.where}${c.order}`, c.params, this.quiet).rows.findIndex(k => this.sameKey(k, key));
    return r >= 0 ? r : last;
  }
};
if (typeof module !== 'undefined') module.exports = RecordForm;
