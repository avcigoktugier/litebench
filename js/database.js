/* database.js - the model. Everything the program does to a database goes through this class.
   It knows nothing about the screen, so the tests can run it in Node. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') { globalThis.SqlText = require('./sqltext.js'); globalThis.Csv = require('./csv.js'); globalThis.Ddl = require('./ddl.js'); }

class Database {
  /**
   * @param SQL   the loaded sql.js library (SQLite compiled to WebAssembly)
   * @param bytes content of a database file, or null for a new empty database
   */
  constructor(SQL, bytes = null, name = 'untitled.db', { readOnly = false } = {}) {
    this.SQL = SQL;
    this.db = new SQL.Database(bytes);
    this.name = name;
    this.readOnly = readOnly;
    this.steps = [];         // actions that can be undone: [{label, time, redo}], newest last
    this.undone = [];        // actions that can be redone
    this.merged = false;     // true when the oldest steps were joined and can only be reverted together
    this.baseline = null;    // file content before the pending changes, for Review Changes
    this.attached = [];      // [{schema, name, source}] see attach()
    this.functions = {};     // SQL functions written by the user
    this.pending = false;    // an open savepoint holds changes that can still be reverted
    this.unsaved = false;    // committed in memory, but not yet written to a file
    this.log = [];           // {who: 'user' | 'app', sql, time}
    this.onLog = () => {};
    this.query('SELECT count(*) FROM sqlite_master');   // fails here if this is no database
    this.db.run('PRAGMA foreign_keys = ON');
    // SQLite knows the REGEXP operator, but leaves the function behind it to the program.
    this.db.create_function('regexp', (pattern, text) => text !== null && new RegExp(pattern, 'u').test(String(text)) ? 1 : 0);
    // Compares text the way people do: Şeker = seker, İzmir = izmir
    this.db.create_function('fold', v => v === null || v instanceof Uint8Array ? null : Database.fold(v));
    if (readOnly) this.db.run('PRAGMA query_only = ON');
  }
  static fold(v) { return String(v).replace(/[ıIİ]/g, 'i').toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''); }

  /** Names of tables in attached databases carry their schema in front, separated by this character. */
  static SEP = '\u241F';
  static split(name) { const i = name.indexOf(Database.SEP); return i < 0 ? ['main', name] : [name.slice(0, i), name.slice(i + 1)]; }
  static label(name) { return name.replace(Database.SEP, '.'); }
  static table(name) { const [schema, t] = Database.split(name); return (schema === 'main' ? '' : SqlText.ident(schema) + '.') + SqlText.ident(t); }

  close() { this.db.close(); this.attached.forEach(a => a.source.close()); }

  // ---------------------------------------------------------------- running SQL

  addLog(who, sql) {
    const entry = { who, sql: sql.length > 2000 ? sql.slice(0, 2000) + ' ...' : sql, time: new Date() };
    if (!this.muted) this.log.push(entry); else return;
    if (this.log.length > 500) this.log.shift();
    this.onLog(entry);
  }

  /** Runs one statement. Integers come back as BigInt, so 64-bit values keep every digit. */
  query(sql, params = [], { limit = Infinity, log = true, who = 'app' } = {}) {
    if (log) this.addLog(who, sql);
    let st;
    try { st = this.db.prepare(sql); } catch (e) { if (who === 'user') this.addLog('error', `${sql}\n-- ${e.message}`); throw e; }
    try {
      if (params.length) st.bind(params);
      const columns = st.getColumnNames(), rows = [];
      let truncated = false;
      while (st.step()) {
        if (rows.length >= limit) { truncated = true; break; }
        if (columns.length) rows.push(st.get(null, { useBigInt: true }));
      }
      return { columns, rows, truncated };
    } finally { st.free(); }
  }

  value(sql, params) { return this.query(sql, params, { log: false }).rows[0]?.[0]; }

  // ---------------------------------------------------------------- Write / Revert Changes

  beginPending() {
    if (this.pending) return;
    this.baseline ??= this.db.export();
    this.db.run('SAVEPOINT pending_changes');
    this.pending = true;
  }

  /**
   * Runs fn as one unit: either all of its changes are kept (as pending) or none.
   * Every unit keeps its own savepoint, which is what makes Undo possible.
   */
  change(fn, label = T('Change')) {
    if (this.readOnly) throw new Error(T('This database was opened read-only.'));
    const result = this.step(fn, label);
    this.undone = [];
    return result;
  }

  step(fn, label) {
    fn = Database.recorder?.(this, fn) || fn;           // session.js notes what fn does
    const wasPending = this.pending;
    this.beginPending();
    if (this.steps.length >= 200) {                      // SQLite slows down with very many savepoints
      this.db.run(`RELEASE step_1`);
      this.steps = []; this.merged = true;
    }
    const id = `step_${this.steps.length + 1}`;
    this.db.run(`SAVEPOINT ${id}`);
    try {
      const result = fn();
      this.steps.push({ label, time: new Date(), redo: fn });
      return result;
    } catch (e) {
      this.checkTransactionAlive();
      if (this.pending) {
        this.db.run(`ROLLBACK TO ${id}; RELEASE ${id}`);
        if (!wasPending) this.endPending();
      }
      throw e;
    }
  }

  endPending() { this.db.run('RELEASE pending_changes'); this.pending = false; this.steps = []; this.merged = false; }

  /** Takes back the last n actions. */
  undo(n = 1) {
    n = Math.min(n, this.steps.length);
    if (!n) return;
    const id = `step_${this.steps.length - n + 1}`;
    this.addLog('app', `ROLLBACK TO ${id}`);
    this.db.run(`ROLLBACK TO ${id}; RELEASE ${id}`);
    this.undone.push(...this.steps.splice(-n).reverse());
    if (!this.steps.length && !this.merged) this.endPending();
  }

  /** Runs the last undone action again. */
  redo() {
    const s = this.undone.pop();
    if (!s) return;
    try { this.step(s.redo, s.label); } catch (e) { this.undone = []; throw e; }
  }

  /** ON CONFLICT ROLLBACK and RAISE(ROLLBACK) end the whole transaction. BEGIN only works if that happened. */
  checkTransactionAlive() {
    if (!this.pending) return;
    try { this.db.run('BEGIN'); } catch { return; }
    this.db.run('ROLLBACK');
    this.pending = false; this.steps = []; this.undone = []; this.merged = false;
  }

  commit() {
    if (!this.pending) return;
    this.addLog('app', 'RELEASE pending_changes');
    this.endPending();                        // throws if a deferred foreign key is still broken
    this.undone = []; this.baseline = null;
    this.unsaved = true;
    for (const a of this.attached) a.unsaved = true;
  }

  revert() {
    if (!this.pending) return;
    this.addLog('app', 'ROLLBACK TO pending_changes');
    this.db.run('ROLLBACK TO pending_changes');
    this.endPending();
    this.undone = [];
  }

  /** The database file as bytes. Only committed data can be exported. */
  toBytes() {
    if (this.pending) throw new Error(T('Write or revert the pending changes first.'));
    return this.baseline ??= this.db.export();
  }

  /** Numbers that differ after any statement that changed the database file. */
  fingerprint() {
    return this.query(`SELECT total_changes(), s.schema_version, u.user_version, a.application_id
      FROM pragma_schema_version s, pragma_user_version u, pragma_application_id a`, [], { log: false }).rows[0].join();
  }

  /** Runs one statement typed by the user (see SqlText.splitStatements). */
  execute({ sql, keyword }, limit = 50000) {
    if (['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(keyword)) {
      throw new Error(T`${keyword} is not needed here: changes stay pending until you press Write Changes or Revert Changes.`);
    }
    if (['ATTACH', 'DETACH'].includes(keyword)) throw new Error(T('Use Attach Database in the Database menu: the browser cannot open a file by its name.'));
    if (/^PRAGMA\s+(\w+\.)?(query_only|writable_schema)\b/i.test(sql)) throw new Error(T('LiteBench uses this PRAGMA itself.'));
    const outside = keyword === 'VACUUM';
    if (outside && this.pending) throw new Error(T`${keyword} cannot run while changes are pending. Write or revert them first.`);

    const direct = outside || keyword === 'PRAGMA';      // several PRAGMAs do nothing inside a transaction
    const before = this.fingerprint();
    const always = ['ANALYZE', 'REINDEX', 'VACUUM'].includes(keyword);
    const t0 = performance.now();
    const run = () => this.query(sql, [], { limit, who: 'user' });
    let result, changed;
    if (direct || this.readOnly) {
      try { result = run(); } finally {
        changed = always || before !== this.fingerprint();
        if (changed && !this.readOnly) { this.baseline = null; this.unsaved = true; }
      }
    } else {
      const wasPending = this.pending, undone = this.undone;
      result = this.step(run, sql.replace(/\s+/g, ' ').slice(0, 80));
      changed = always || before !== this.fingerprint();
      if (changed) this.undone = [];
      else {                                             // a SELECT: nothing to undo
        this.db.run(`RELEASE step_${this.steps.length}`);
        this.steps.pop(); this.undone = undone;
        if (!wasPending) this.endPending();
      }
    }
    const total = s => Number(s.split(',')[0]);
    return {
      ...result, changed, ms: performance.now() - t0,
      affected: total(this.fingerprint()) !== total(before) ? this.db.getRowsModified() : 0
    };
  }

  // ---------------------------------------------------------------- reading the schema

  /** All objects of the database: [{type, name, table, sql, kind}] */
  objects(schema = 'main') {
    const kinds = new Map(this.query('SELECT name, type FROM pragma_table_list WHERE schema = ?', [schema], { log: false }).rows);
    const full = n => schema === 'main' ? n : schema + Database.SEP + n;
    return this.query(`SELECT type, name, tbl_name, sql FROM ${SqlText.ident(schema)}.sqlite_master
      ORDER BY name COLLATE NOCASE`, [], { log: false }).rows
      .map(([type, name, table, sql]) => ({ type, name, table, sql, kind: kinds.get(name) || type }))
      .filter(o => !/^sqlite_/i.test(o.name) || o.name === 'sqlite_sequence')
      .map(o => ({ ...o, schema, name: full(o.name) }));
  }

  /** Names of everything that has rows, attached databases included. */
  tableNames({ views = true, all = true } = {}) {
    return ['main', ...(all ? this.attached.map(a => a.schema) : [])].flatMap(s => this.objects(s))
      .filter(o => (o.type === 'table' || (views && o.type === 'view')) && o.kind !== 'shadow').map(o => o.name);
  }

  /** Columns of a table or view, and how one of its rows can be addressed. */
  describe(name) {
    const [schema, table] = Database.split(name);
    const { rows } = this.query('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?, ?)', [table, schema], { log: false });
    const columns = rows.filter(r => r[5] !== 1n).map(([n, type, notnull, dflt, pk, hidden]) => ({
      name: n, type, notnull: !!notnull, dflt, pk: Number(pk), generated: hidden > 1n
    }));
    const [kind, withoutRowid] = this.query("SELECT type, wr FROM pragma_table_list WHERE schema = ? AND name = ?", [schema, table], { log: false }).rows[0] || [];
    let key = [];
    if (withoutRowid) {
      key = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => SqlText.ident(c.name));
    } else if (kind !== 'view') {
      // A normal column may be called rowid, so use an alias that is still free.
      const free = ['_rowid_', 'rowid', 'oid'].find(a => !columns.some(c => c.name.toLowerCase() === a));
      if (free) key = [free];
    }
    return { name, kind, columns, key, editable: key.length > 0 && kind !== 'view' && !this.readOnly };
  }

  // ---------------------------------------------------------------- Browse Data

  /** SQLite's column affinity rules, https://sqlite.org/datatype3.html section 3.1 */
  static affinity(type) {
    const t = (type || '').toUpperCase();
    if (t.includes('INT')) return 'INTEGER';
    if (/CHAR|CLOB|TEXT/.test(t)) return 'TEXT';
    if (t === '' || t.includes('BLOB')) return 'BLOB';
    return /REAL|FLOA|DOUB/.test(t) ? 'REAL' : 'NUMERIC';
  }

  /** Small letters, with the four Turkish forms of i as one letter. Accents stay, unlike in fold(). */
  static lower(v) { return String(v).replace(/[ıIİ]/g, 'i').toLowerCase(); }

  /**
   * A GLOB pattern for "contains text, in capitals or not". LIKE knows only the capitals of English: for it ö and Ö differ.
   * GLOB is a part of SQLite, so a filter saved as a view also works in other programs.
   */
  static containsPattern(text) {
    return '*' + [...text].map(c => {
      if (/[iıIİ]/.test(c)) return '[iıIİ]';
      const forms = [...new Set([c, c.toLowerCase(), c.toUpperCase()])].filter(f => [...f].length === 1);
      return forms.length > 1 || '*?['.includes(c) ? `[${forms.join('')}]` : c;
    }).join('') + '*';
  }

  /** Turns the text of a filter box into SQL:  >5   <>x   10~20   =NULL   abc (contains) */
  static filter(column, text, matchCase = false) {
    const name = SqlText.ident(column.name);
    const bind = v => Database.affinity(column.type) === 'BLOB' && v.trim() !== '' && !isNaN(v) ? Number(v) : v;
    let m;
    if ((m = text.match(/^(=|<>|!=)\s*NULL$/i))) return { sql: `${name} IS ${m[1] === '=' ? '' : 'NOT '}NULL`, params: [] };
    if ((m = text.match(/^\/(.+)\/$/))) { new RegExp(m[1], 'u'); return { sql: `${name} REGEXP ?`, params: [m[1]] }; }
    if ((m = text.match(/^(>=|<=|<>|!=|=|>|<)\s*([\s\S]*)$/))) return { sql: `${name} ${m[1]} ?`, params: [bind(m[2])] };
    if ((m = text.match(/^\s*(-?[\d.]+(?:-[\d-]+)?)\s*~\s*(-?[\d.]+(?:-[\d-]+)?)\s*$/))) return { sql: `${name} BETWEEN ? AND ?`, params: [bind(m[1]), bind(m[2])] };
    if (!matchCase && /[iıIİ]|[^\x00-\x7f]/.test(text)) return { sql: `${name} GLOB ?`, params: [Database.containsPattern(text)] };
    return { sql: `${name} LIKE ? ESCAPE '\\'`, params: ['%' + text.replace(/[\\%_]/g, '\\$&') + '%'] };
  }

  /** The same filter language for one value, used by conditional formats. */
  static matches(text, v) {
    if (text === '') return true;
    let m;
    if ((m = text.match(/^(=|<>|!=)\s*NULL$/i))) return (v === null) === (m[1] === '=');
    if (v === null) return false;
    const s = Database.text(v), number = x => x.trim() !== '' && !isNaN(x);
    const compare = x => number(x) && number(s) ? Number(s) - Number(x) : s < x ? -1 : s > x ? 1 : 0;
    if ((m = text.match(/^\/(.+)\/$/))) { try { return new RegExp(m[1], 'u').test(s); } catch { return false; } }
    if ((m = text.match(/^(>=|<=|<>|!=|=|>|<)\s*([\s\S]*)$/))) {
      const c = compare(m[2]);
      return { '>=': c >= 0, '<=': c <= 0, '<>': c !== 0, '!=': c !== 0, '=': c === 0, '>': c > 0, '<': c < 0 }[m[1]];
    }
    if ((m = text.match(/^\s*(-?[\d.-]+)\s*~\s*(-?[\d.-]+)\s*$/))) return compare(m[1]) >= 0 && compare(m[2]) <= 0;
    return Database.lower(s).includes(Database.lower(text));
  }

  /** WHERE and ORDER BY of a filtered, sorted table. sort: [{name, descending}] */
  static conditions(info, { filters = {}, anywhere = '', sort = [], matchCase = false }) {
    const active = info.columns.filter(c => filters[c.name]).map(c => Database.filter(c, filters[c.name], matchCase));
    if (anywhere) {
      const all = info.columns.map(c => Database.filter(c, anywhere, matchCase));
      active.push({ sql: '(' + all.map(f => f.sql).join(' OR ') + ')', params: all.flatMap(f => f.params) });
    }
    return {
      where: active.length ? ' WHERE ' + active.map(f => f.sql).join(' AND ') : '', params: active.flatMap(f => f.params),
      order: sort.length ? ' ORDER BY ' + sort.map(s => SqlText.ident(s.name) + (s.descending ? ' DESC' : '')).join(', ') : ''
    };
  }

  /**
   * Reads one page of a table. Returns {info, rows, keys, shown, total}; keys[i] addresses rows[i].
   * display: {column: expression with %1 for the column}; shown[i] = {column: displayed text}.
   */
  browse(table, options = {}) {
    const { limit = 200, offset = 0, display = {}, viewKey = null } = options;
    const info = this.describe(table);
    if (viewKey && info.kind === 'view') { info.key = [SqlText.ident(viewKey)]; info.editable = !this.readOnly; }
    const { where, params, order } = Database.conditions(info, { ...options, matchCase: !this.value("SELECT 'a' LIKE 'A'") });   // PRAGMA case_sensitive_like
    const from = ` FROM ${Database.table(table)}${where}`;
    const total = Number(this.query('SELECT count(*)' + from, params, { log: false }).rows[0][0]);
    const names = info.columns.map(c => SqlText.ident(c.name));
    const formatted = info.columns.filter(c => display[c.name]);
    const fields = [...info.key, ...names, ...formatted.map(c => display[c.name].replaceAll('%1', SqlText.ident(c.name)))].join(', ');
    const page = limit === Infinity ? '' : ` LIMIT ${limit} OFFSET ${offset}`;
    const { rows } = this.query(`SELECT ${fields}${from}${order}${page}`, params);
    const k = info.key.length, n = k + names.length;
    return {
      info, total, keys: rows.map(r => r.slice(0, k)), rows: rows.map(r => r.slice(k, n)),
      shown: formatted.length ? rows.map(r => Object.fromEntries(formatted.map((c, i) => [c.name, r[n + i]]))) : null
    };
  }

  static whereKey(info) { return info.key.map(k => `${k} IS ?`).join(' AND '); }

  updateCell(info, key, column, value) {
    this.change(() => {
      this.query(`UPDATE ${Database.table(info.name)} SET ${SqlText.ident(column)} = ? WHERE ${Database.whereKey(info)}`, [value, ...key]);
      if (info.kind !== 'view' && this.db.getRowsModified() !== 1) throw new Error(T('This row no longer exists. Refresh the table.'));
    }, T`Edit ${column} in ${Database.label(info.name)}`);
  }

  /** Several cells as one action: [{key, column, value}] */
  updateCells(info, cells, label = T`Edit ${cells.length} cells in ${Database.label(info.name)}`) {
    this.change(() => {
      for (const c of cells) this.query(`UPDATE ${Database.table(info.name)} SET ${SqlText.ident(c.column)} = ? WHERE ${Database.whereKey(info)}`, [c.value, ...c.key]);
    }, label);
  }

  /** values: {column: value}. Columns left out get their default. */
  insertRow(info, values) {
    const names = Object.keys(values);
    const sql = names.length
      ? `INSERT INTO ${Database.table(info.name)} (${names.map(SqlText.ident).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      : `INSERT INTO ${Database.table(info.name)} DEFAULT VALUES`;
    this.change(() => this.query(sql, Object.values(values)), T`New record in ${Database.label(info.name)}`);
  }

  deleteRows(info, keys) {
    this.change(() => {
      for (const key of keys) this.query(`DELETE FROM ${Database.table(info.name)} WHERE ${Database.whereKey(info)}`, key);
    }, T`Delete ${keys.length} from ${Database.label(info.name)}`);
  }

  // ---------------------------------------------------------------- Database Structure

  static createIndexSql({ name, table, columns, unique, where }) {
    const id = SqlText.ident;
    return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${id(name)} ON ${id(table)} (${columns.map(c => (c.expression ? `(${c.expression})` : id(c.name)) + (c.desc ? ' DESC' : '')).join(', ')})` +
      (where ? ` WHERE ${where}` : '');
  }

  /** Runs one or more schema statements as one action. */
  runSchema(...statements) { this.change(() => statements.forEach(s => this.query(s)), statements[0].replace(/\s+/g, ' ').slice(0, 60)); }

  drop({ type, name }) { this.runSchema(`DROP ${type.toUpperCase()} ${Database.table(name)}`); }

  /** Replaces the definition of an index, view or trigger. */
  redefine({ type, name }, sql) {
    this.change(() => { this.query(`DROP ${type.toUpperCase()} ${Database.table(name)}`); this.query(sql); }, T`Edit ${type} ${Database.label(name)}`);
  }

  /**
   * Gives a table a new definition: any change to names, order, types and constraints.
   * def = {name, fields, constraints, withoutRowid, strict}; field.original is the old column name, if any.
   * ALTER TABLE cannot do most of this, so the table is built again and its rows are copied.
   */
  alterTable(table, def) {
    this.change(() => {
      const id = SqlText.ident, run = (sql, p) => this.query(sql, p);
      const renamed = Object.fromEntries(def.fields.filter(f => f.original && f.original !== f.name).map(f => [f.original, f.name]));
      for (const [from, to] of Object.entries(renamed)) run(`ALTER TABLE ${id(table)} RENAME COLUMN ${id(from)} TO ${id(to)}`);   // also updates views, triggers and other tables
      const fix = text => Object.keys(renamed).length && text ? Ddl.renameIn(text, renamed) : text;
      const fields = def.fields.map(f => ({ ...f, check: fix(f.check), extra: fix(f.extra) }));
      const sql = Ddl.build(table, fields, { ...def, constraints: def.constraints.map(fix) });
      const oldSql = this.value("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table]), old = Ddl.parse(oldSql);
      if (Ddl.build(table, old.fields, old) !== sql) this.rebuild(table, oldSql, sql, fields.filter(f => f.original).map(f => f.name));
      if (def.name !== table) run(`ALTER TABLE ${id(table)} RENAME TO ${id(def.name)}`);
    }, T`Modify table ${table}`);
  }

  rebuild(table, oldSql, newSql, kept) {
    const id = SqlText.ident, run = (sql, p) => this.query(sql, p), temp = 'litebench_old_table';
    const broken = () => this.query('PRAGMA foreign_key_check', [], { log: false }).rows.length;
    const before = broken(), oldInfo = this.describe(table);
    const helpers = this.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL", [table], { log: false }).rows;
    for (const [type, name] of helpers) run(`DROP ${type} ${id(name)}`);
    run('PRAGMA defer_foreign_keys = ON');
    try {
      // DROP TABLE would delete the rows that refer to this table (ON DELETE CASCADE). Renaming the old table
      // inside the schema first means that nothing refers to it any more when it is dropped.
      this.db.run('PRAGMA writable_schema = ON');
      run(`UPDATE sqlite_master SET tbl_name = ?1, name = CASE type WHEN 'table' THEN ?1 ELSE replace(name, 'sqlite_autoindex_' || ?2, 'sqlite_autoindex_' || ?1) END,
        sql = CASE type WHEN 'table' THEN ?3 END WHERE tbl_name = ?2 AND type IN ('table', 'index')`, [temp, table, `CREATE TABLE ${temp} ${oldSql.slice(oldSql.indexOf('('))}`]);
      this.db.run('PRAGMA writable_schema = RESET');
      run(newSql);
      const info = this.describe(table);
      const copied = kept.filter(n => !info.columns.find(c => c.name === n).generated && !oldInfo.columns.find(c => c.name === n)?.generated).map(id);
      const pk = info.columns.filter(c => c.pk);
      const sameRowid = info.key.length === 1 && info.key[0] === oldInfo.key[0] && !(pk.length === 1 && pk[0].type.toUpperCase() === 'INTEGER');
      const list = [...(sameRowid && !info.key[0].startsWith('"') ? info.key : []), ...copied].join(', ');
      if (copied.length) run(`INSERT INTO ${id(table)} (${list}) SELECT ${list} FROM ${temp}`);
      run(`DROP TABLE ${temp}`);
      for (const [type, name, sql] of helpers) {
        try { run(sql); } catch (e) { throw new Error(T`The ${type} ${name} does not fit the new table: ${e.message}`); }
      }
      if (this.value('PRAGMA foreign_keys') && broken() > before) throw new Error(T('Existing rows break the new foreign key.'));
    } finally {
      this.db.run('PRAGMA writable_schema = OFF');
      this.db.run('PRAGMA defer_foreign_keys = OFF');
    }
  }

  // ---------------------------------------------------------------- attached databases

  /** Makes a second database file usable in the same SQL. Its content lives in its own sql.js database. */
  attach(schema, name, bytes) {
    if (this.pending) throw new Error(T('Write or revert the pending changes first.'));
    if (!/^[A-Za-z_]\w*$/.test(schema) || ['main', 'temp'].includes(schema.toLowerCase()) || this.attached.some(a => a.schema === schema)) throw new Error(T('Choose another short name, made of letters and digits.'));
    const source = new Database(this.SQL, bytes, name);
    this.query(`ATTACH DATABASE '${source.db.filename}' AS ${SqlText.ident(schema)}`);
    this.attached.push({ schema, name, source, unsaved: false });
  }
  detach(schema) {
    if (this.pending) throw new Error(T('Write or revert the pending changes first.'));
    this.query(`DETACH DATABASE ${SqlText.ident(schema)}`);
    this.attached.find(a => a.schema === schema).source.close();
    this.attached = this.attached.filter(a => a.schema !== schema);
  }

  // ---------------------------------------------------------------- pages with room for encryption

  /** A copy of this database whose pages leave `reserve` bytes free at the end, as SQLCipher needs. */
  withReserve(reserve, pageSize) {
    if (this.toBytes()[20] >= reserve && Number(this.pragma('page_size')) === pageSize) return this;
    const seed = new this.SQL.Database();
    seed.run(`PRAGMA page_size = ${pageSize}; CREATE TABLE t(a); DROP TABLE t; VACUUM`);
    const bytes = seed.export(), end = pageSize - reserve;
    seed.close();
    bytes[20] = reserve;                                       // header: free bytes per page
    bytes[105] = end >> 8; bytes[106] = end & 255;             // page 1: where cell content begins
    const copy = new Database(this.SQL, bytes, this.name);
    copy.muted = true;
    copy.importSql(this.dump({ rowids: true }));
    copy.commit();
    for (const p of ['user_version', 'application_id']) copy.setPragma(p, this.pragma(p));
    copy.muted = false;
    return copy;
  }

  // ---------------------------------------------------------------- Import and export

  /**
   * The database as an SQL script.
   * only: names of the tables to include, schema / data: which half to write, multi: rows per INSERT,
   * names: write column names, ifNotExists, drop: write DROP before CREATE, rowids: also keep rowids that no column shows
   */
  dump({ only = null, schema = true, data = true, multi = 1, names = true, ifNotExists = false, drop = false, rowids = false } = {}) {
    const id = SqlText.ident, all = this.objects().filter(o => o.sql && o.kind !== 'shadow' && (!only || only.includes(o.type === 'table' || o.type === 'view' ? o.name : o.table)));
    const out = ['BEGIN TRANSACTION;'];
    const create = o => (drop ? `DROP ${o.type.toUpperCase()} IF EXISTS ${id(o.name)};\n` : '') + (ifNotExists ? o.sql.replace(/^(CREATE\s+(?:UNIQUE\s+|VIRTUAL\s+)?\w+\s+)(?!IF\s)/i, '$1IF NOT EXISTS ') : o.sql) + ';';
    const tables = all.filter(o => o.type === 'table' && o.name !== 'sqlite_sequence');
    if (schema) for (const t of tables) out.push(create(t));   // all tables first: rows may refer to other tables
    if (data) for (const t of tables) {
      const info = this.describe(t.name), pk = info.columns.filter(c => c.pk);
      const hidden = rowids && info.key.length === 1 && !info.key[0].startsWith('"') && !(pk.length === 1 && pk[0].type.toUpperCase() === 'INTEGER') ? info.key : [];
      const cols = [...hidden, ...info.columns.filter(c => !c.generated).map(c => id(c.name))].join(', ');
      const { rows } = this.query(`SELECT ${cols} FROM ${id(t.name)}`, [], { log: false });
      for (let i = 0; i < rows.length; i += multi) {
        out.push(`INSERT INTO ${id(t.name)}${names ? ` (${cols})` : ''} VALUES${multi > 1 ? '\n' : ' '}${rows.slice(i, i + multi).map(r => `(${r.map(SqlText.literal).join(', ')})`).join(',\n')};`);
      }
    }
    if (schema && data && all.some(o => o.name === 'sqlite_sequence')) {
      out.push('DELETE FROM sqlite_sequence;');
      for (const r of this.query('SELECT * FROM sqlite_sequence', [], { log: false }).rows) out.push(`INSERT INTO sqlite_sequence VALUES (${r.map(SqlText.literal).join(', ')});`);
    }
    // Triggers come last, so that they do not fire while the rows are inserted.
    if (schema) for (const type of ['index', 'view', 'trigger']) for (const o of all.filter(x => x.type === type)) out.push(create(o));
    out.push('COMMIT;');
    return out.join('\n') + '\n';
  }

  /** Runs an SQL script as one action. Returns the number of statements. */
  importSql(script) {
    const list = SqlText.splitStatements(script).filter(s => !['BEGIN', 'COMMIT', 'END'].includes(s.keyword));
    // Dumps of other tools may insert rows before the table they refer to exists. Creating the tables
    // first solves that, and is safe as long as the script never drops, alters or copies a table.
    const createsTable = s => /^CREATE\s+TABLE/i.test(s.sql);
    if (!list.some(s => /^(DROP|ALTER)|^CREATE\s+TABLE[^(]*\sAS\s/i.test(s.sql))) list.sort((a, b) => createsTable(b) - createsTable(a));
    this.change(() => {
      this.withDeferredKeys(() => {
        for (const s of list) {
          try { this.query(s.sql, [], { log: false }); }
          catch (e) { throw new Error(T`Line ${s.line}: ${e.message}`); }
        }
      });
      this.addLog('app', `-- imported ${list.length} SQL statements`);
    }, T`Import ${list.length} SQL statements`);
    return list.length;
  }

  /** Rows may arrive before the rows they refer to, so foreign keys are checked at the end. */
  withDeferredKeys(fn) {
    const broken = () => this.query('PRAGMA foreign_key_check', [], { log: false }).rows.length;
    const before = broken();
    this.db.run('PRAGMA defer_foreign_keys = ON');
    try {
      fn();
      if (this.value('PRAGMA foreign_keys') && broken() > before) throw new Error(T('The imported rows break a foreign key.'));
    } finally { this.db.run('PRAGMA defer_foreign_keys = OFF'); }
  }

  /**
   * Inserts rows of text or values. With `types` a new table is created, otherwise the table must exist.
   * conflict: ABORT, IGNORE or REPLACE when a row breaks a unique key; emptyAs: 'null', 'text' or 'default'
   */
  importRows(table, columns, rows, { types = null, emptyAs = 'null', conflict = 'ABORT', failOnMissing = false } = {}) {
    const id = SqlText.ident;
    return this.change(() => {
      if (types) this.query(Ddl.build(table, columns.map((name, i) => ({ name, type: types[i] }))));
      const info = this.describe(table), defaults = columns.map(c => info.columns.find(x => x.name.toLowerCase() === c.toLowerCase()));
      this.addLog('app', `INSERT INTO ${id(table)}  -- ${rows.length} rows`);
      const before = Number(this.value('SELECT total_changes()'));
      const cache = new Map();                          // one prepared statement per set of filled columns
      const prepared = used => {
        const key = used.join();
        if (!cache.has(key)) cache.set(key, this.db.prepare(`INSERT OR ${conflict} INTO ${id(table)} ` + (used.length ? `(${used.map(i => id(columns[i])).join(', ')}) VALUES (${used.map(() => '?').join(', ')})` : 'DEFAULT VALUES')));
        return cache.get(key);
      };
      const every = columns.map((_, i) => i);
      try {
        rows.forEach((r, n) => {
          if (r.length > columns.length) throw new Error(T`Row ${n + 1} has ${r.length} fields, but the table has ${columns.length} columns.`);
          const empty = i => r[i] === undefined || r[i] === '';
          if (failOnMissing && every.some(i => empty(i) && defaults[i]?.notnull)) throw new Error(T`Row ${n + 1}: a required value is missing.`);
          const used = emptyAs === 'default' ? every.filter(i => !empty(i) || defaults[i]?.dflt == null) : every;
          try { prepared(used).run(used.map(i => r[i] === undefined || (r[i] === '' && emptyAs !== 'text') ? null : r[i])); }
          catch (e) { throw new Error(T`Row ${n + 1}: ${e.message}`); }
        });
      } finally { cache.forEach(st => st.free()); }
      return Number(this.value('SELECT total_changes()')) - before;
    }, T`Import ${rows.length} rows into ${table}`);
  }

  static toJson(columns, rows, pretty = true) {
    const cell = v => typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v))
      : v instanceof Uint8Array ? SqlText.toHex(v) : v;
    return JSON.stringify(rows.map(r => Object.fromEntries(columns.map((c, i) => [c, cell(r[i])]))), null, pretty ? 2 : 0);
  }

  // ---------------------------------------------------------------- Pragmas

  pragma(name) { return this.value(`PRAGMA ${name}`); }

  setPragma(name, value) {
    if (this.pending) throw new Error(T('Write or revert the pending changes first.'));
    this.query(`PRAGMA ${name} = ${value}`);
    if (['auto_vacuum', 'page_size'].includes(name)) this.query('VACUUM');      // only takes effect when the file is rebuilt
    if (['auto_vacuum', 'page_size', 'user_version', 'application_id', 'journal_mode'].includes(name)) { this.unsaved = true; this.baseline = null; }
  }
}
/** A value as the user sees it in a cell. */
Database.text = v => v === null ? 'NULL' : typeof v === 'number' ? SqlText.realText(v)
  : v instanceof Uint8Array ? SqlText.toHex(v) : String(v);
if (typeof module !== 'undefined') module.exports = Database;
