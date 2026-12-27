/* database.js - the model. Everything the program does to a database goes through this class.
   It knows nothing about the screen, so the tests can run it in Node. */
if (typeof require !== 'undefined') { globalThis.SqlText = require('./sqltext.js'); globalThis.Csv = require('./csv.js'); }

class Database {
  /**
   * @param SQL   the loaded sql.js library (SQLite compiled to WebAssembly)
   * @param bytes content of a database file, or null for a new empty database
   */
  constructor(SQL, bytes = null, name = 'untitled.db') {
    this.db = new SQL.Database(bytes);
    this.name = name;
    this.pending = false;    // an open savepoint holds changes that can still be reverted
    this.unsaved = false;    // committed in memory, but not yet written to a file
    this.log = [];           // {who: 'user' | 'app', sql, time}
    this.onLog = () => {};
    this.query('SELECT count(*) FROM sqlite_master');   // fails here if this is no database
    this.db.run('PRAGMA foreign_keys = ON');
  }

  close() { this.db.close(); }

  // ---------------------------------------------------------------- running SQL

  addLog(who, sql) {
    const entry = { who, sql: sql.length > 2000 ? sql.slice(0, 2000) + ' ...' : sql, time: new Date() };
    this.log.push(entry);
    if (this.log.length > 500) this.log.shift();
    this.onLog(entry);
  }

  /** Runs one statement. Integers come back as BigInt, so 64-bit values keep every digit. */
  query(sql, params = [], { limit = Infinity, log = true, who = 'app' } = {}) {
    if (log) this.addLog(who, sql);
    const st = this.db.prepare(sql);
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
    if (!this.pending) { this.db.run('SAVEPOINT pending_changes'); this.pending = true; }
  }

  /** Runs fn as one unit: either all of its changes are kept (as pending) or none. */
  change(fn) {
    const wasPending = this.pending;
    this.beginPending();
    this.db.run('SAVEPOINT one_action');
    try {
      const result = fn();
      this.db.run('RELEASE one_action');
      return result;
    } catch (e) {
      this.checkTransactionAlive();
      if (this.pending) {
        this.db.run('ROLLBACK TO one_action; RELEASE one_action');
        if (!wasPending) { this.db.run('RELEASE pending_changes'); this.pending = false; }
      }
      throw e;
    }
  }

  /** ON CONFLICT ROLLBACK and RAISE(ROLLBACK) end the whole transaction. BEGIN only works if that happened. */
  checkTransactionAlive() {
    if (!this.pending) return;
    try { this.db.run('BEGIN'); } catch { return; }
    this.db.run('ROLLBACK');
    this.pending = false;
  }

  commit() {
    if (!this.pending) return;
    this.addLog('app', 'RELEASE pending_changes');
    this.db.run('RELEASE pending_changes');   // throws if a deferred foreign key is still broken
    this.pending = false;
    this.unsaved = true;
  }

  revert() {
    if (!this.pending) return;
    this.addLog('app', 'ROLLBACK TO pending_changes');
    this.db.run('ROLLBACK TO pending_changes; RELEASE pending_changes');
    this.pending = false;
  }

  /** The database file as bytes. Only committed data can be exported. */
  toBytes() {
    if (this.pending) throw new Error('Write or revert the pending changes first.');
    return this.db.export();
  }

  /** Numbers that differ after any statement that changed the database file. */
  fingerprint() {
    return this.query(`SELECT total_changes(), s.schema_version, u.user_version, a.application_id
      FROM pragma_schema_version s, pragma_user_version u, pragma_application_id a`, [], { log: false }).rows[0].join();
  }

  /** Runs one statement typed by the user (see SqlText.splitStatements). */
  execute({ sql, keyword }, limit = 50000) {
    if (['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(keyword)) {
      throw new Error(`${keyword} is not needed here: changes stay pending until you press Write Changes or Revert Changes.`);
    }
    const outside = ['VACUUM', 'ATTACH', 'DETACH'].includes(keyword);
    if (outside && this.pending) throw new Error(`${keyword} cannot run while changes are pending. Write or revert them first.`);

    const direct = outside || keyword === 'PRAGMA';      // several PRAGMAs do nothing inside a transaction
    const opened = !direct && !this.pending;
    const before = this.fingerprint();
    const t0 = performance.now();
    if (opened) this.beginPending();
    let result, changed = false;
    try {
      result = this.query(sql, [], { limit, who: 'user' });
    } finally {
      this.checkTransactionAlive();
      changed = ['ANALYZE', 'REINDEX', 'VACUUM'].includes(keyword) || before !== this.fingerprint();
      if (opened && this.pending && !changed) { this.db.run('RELEASE pending_changes'); this.pending = false; }
      if (direct && changed && !this.pending) this.unsaved = true;
    }
    const total = s => Number(s.split(',')[0]);
    return {
      ...result, changed, ms: performance.now() - t0,
      affected: total(this.fingerprint()) !== total(before) ? this.db.getRowsModified() : 0
    };
  }

  // ---------------------------------------------------------------- reading the schema

  /** All objects of the database: [{type, name, table, sql, kind}] */
  objects() {
    const kinds = new Map(this.query("SELECT name, type FROM pragma_table_list WHERE schema = 'main'", [], { log: false }).rows);
    return this.query(`SELECT type, name, tbl_name, sql FROM sqlite_master
      ORDER BY name COLLATE NOCASE`, [], { log: false }).rows
      .map(([type, name, table, sql]) => ({ type, name, table, sql, kind: kinds.get(name) || type }))
      .filter(o => !/^sqlite_/i.test(o.name) || o.name === 'sqlite_sequence');
  }

  /** Columns of a table or view, and how one of its rows can be addressed. */
  describe(name) {
    const { rows } = this.query('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?)', [name], { log: false });
    const columns = rows.filter(r => r[5] !== 1n).map(([n, type, notnull, dflt, pk, hidden]) => ({
      name: n, type, notnull: !!notnull, dflt, pk: Number(pk), generated: hidden > 1n
    }));
    const [kind, withoutRowid] = this.query("SELECT type, wr FROM pragma_table_list WHERE schema = 'main' AND name = ?", [name], { log: false }).rows[0] || [];
    let key = [];
    if (withoutRowid) {
      key = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => SqlText.ident(c.name));
    } else if (kind !== 'view') {
      // A normal column may be called rowid, so use an alias that is still free.
      const free = ['_rowid_', 'rowid', 'oid'].find(a => !columns.some(c => c.name.toLowerCase() === a));
      if (free) key = [free];
    }
    return { name, kind, columns, key, editable: key.length > 0 && kind !== 'view' };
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

  /** Turns the text of a filter box into SQL:  >5   <>x   10~20   =NULL   abc (contains) */
  static filter(column, text) {
    const name = SqlText.ident(column.name);
    const bind = v => Database.affinity(column.type) === 'BLOB' && v.trim() !== '' && !isNaN(v) ? Number(v) : v;
    let m;
    if ((m = text.match(/^(=|<>|!=)\s*NULL$/i))) return { sql: `${name} IS ${m[1] === '=' ? '' : 'NOT '}NULL`, params: [] };
    if ((m = text.match(/^(>=|<=|<>|!=|=|>|<)\s*([\s\S]*)$/))) return { sql: `${name} ${m[1]} ?`, params: [bind(m[2])] };
    if ((m = text.match(/^\s*(-?[\d.]+(?:-[\d-]+)?)\s*~\s*(-?[\d.]+(?:-[\d-]+)?)\s*$/))) return { sql: `${name} BETWEEN ? AND ?`, params: [bind(m[1]), bind(m[2])] };
    return { sql: `${name} LIKE ? ESCAPE '\\'`, params: ['%' + text.replace(/[\\%_]/g, '\\$&') + '%'] };
  }

  /** Reads one page of a table. Returns {info, rows, keys, total}; keys[i] addresses rows[i]. */
  browse(table, { filters = {}, sort = null, descending = false, limit = 200, offset = 0 } = {}) {
    const info = this.describe(table);
    const active = info.columns.filter(c => filters[c.name]).map(c => Database.filter(c, filters[c.name]));
    const where = active.length ? ' WHERE ' + active.map(f => f.sql).join(' AND ') : '';
    const params = active.flatMap(f => f.params);
    const from = ` FROM ${SqlText.ident(table)}${where}`;
    const total = Number(this.query('SELECT count(*)' + from, params, { log: false }).rows[0][0]);
    const fields = [...info.key, ...info.columns.map(c => SqlText.ident(c.name))].join(', ');
    const order = sort ? ` ORDER BY ${SqlText.ident(sort)}${descending ? ' DESC' : ''}` : '';
    const page = limit === Infinity ? '' : ` LIMIT ${limit} OFFSET ${offset}`;
    const { rows } = this.query(`SELECT ${fields}${from}${order}${page}`, params);
    const k = info.key.length;
    return { info, total, keys: rows.map(r => r.slice(0, k)), rows: rows.map(r => r.slice(k)) };
  }

  static whereKey(info) { return info.key.map(k => `${k} IS ?`).join(' AND '); }

  updateCell(info, key, column, value) {
    this.change(() => {
      this.query(`UPDATE ${SqlText.ident(info.name)} SET ${SqlText.ident(column)} = ? WHERE ${Database.whereKey(info)}`, [value, ...key]);
      if (this.db.getRowsModified() !== 1) throw new Error('This row no longer exists. Refresh the table.');
    });
  }

  /** values: {column: value}. Columns left out get their default. */
  insertRow(info, values) {
    const names = Object.keys(values);
    const sql = names.length
      ? `INSERT INTO ${SqlText.ident(info.name)} (${names.map(SqlText.ident).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      : `INSERT INTO ${SqlText.ident(info.name)} DEFAULT VALUES`;
    this.change(() => this.query(sql, Object.values(values)));
  }

  deleteRows(info, keys) {
    this.change(() => {
      for (const key of keys) this.query(`DELETE FROM ${SqlText.ident(info.name)} WHERE ${Database.whereKey(info)}`, key);
    });
  }

  // ---------------------------------------------------------------- Database Structure

  /** Builds CREATE TABLE. fields: [{name, type, notnull, pk, ai, unique, dflt, check, fk}] with fk as {table, column}. */
  static createTableSql(name, fields) {
    const id = SqlText.ident, pk = fields.filter(f => f.pk), ai = fields.find(f => f.ai);
    if (ai && (pk.length !== 1 || !ai.pk || ai.type !== 'INTEGER')) {
      throw new Error('Auto-increment needs an INTEGER column that is the only primary key.');
    }
    const lines = fields.map(f => ['\t' + id(f.name), f.type,
      f.notnull && 'NOT NULL', f.ai && 'PRIMARY KEY AUTOINCREMENT', f.unique && 'UNIQUE',
      f.dflt && 'DEFAULT ' + Database.defaultSql(f.dflt), f.check && `CHECK (${f.check})`
    ].filter(Boolean).join(' '));
    if (pk.length && !ai) lines.push(`\tPRIMARY KEY (${pk.map(f => id(f.name)).join(', ')})`);
    for (const f of fields) if (f.fk) lines.push(`\tFOREIGN KEY (${id(f.name)}) REFERENCES ${id(f.fk.table)} (${id(f.fk.column)})`);
    return `CREATE TABLE ${id(name)} (\n${lines.join(',\n')}\n)`;
  }

  /** Accepts  0   'text'   (expression)   CURRENT_DATE   and quotes everything else as text. */
  static defaultSql(text) {
    const t = text.trim();
    return /^([+-]?\d+(\.\d+)?|x?'([^']|'')*'|\([\s\S]*\)|NULL|TRUE|FALSE|CURRENT_(DATE|TIME|TIMESTAMP))$/i.test(t) ? t : SqlText.literal(t);
  }

  static createIndexSql({ name, table, columns, unique, where }) {
    const id = SqlText.ident;
    return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${id(name)} ON ${id(table)} (${columns.map(c => id(c.name) + (c.desc ? ' DESC' : '')).join(', ')})` +
      (where ? ` WHERE ${where}` : '');
  }

  /** Runs one or more schema statements as one action. */
  runSchema(...statements) { this.change(() => statements.forEach(s => this.query(s))); }

  drop({ type, name }) { this.runSchema(`DROP ${type.toUpperCase()} ${SqlText.ident(name)}`); }

  // ---------------------------------------------------------------- Import and export

  /** The whole database as an SQL script. */
  dump() {
    const id = SqlText.ident, all = this.objects().filter(o => o.sql && o.kind !== 'shadow');
    const out = ['BEGIN TRANSACTION;'];
    const tables = all.filter(o => o.type === 'table' && o.name !== 'sqlite_sequence');
    for (const t of tables) out.push(t.sql + ';');           // all tables first: rows may refer to other tables
    const rowsOf = name => this.query(`SELECT * FROM ${id(name)}`, [], { log: false }).rows;
    for (const t of tables) {
      const cols = this.describe(t.name).columns.filter(c => !c.generated).map(c => id(c.name)).join(', ');
      const { rows } = this.query(`SELECT ${cols} FROM ${id(t.name)}`, [], { log: false });
      for (const r of rows) out.push(`INSERT INTO ${id(t.name)} (${cols}) VALUES (${r.map(SqlText.literal).join(', ')});`);
    }
    if (all.some(o => o.name === 'sqlite_sequence')) {
      out.push('DELETE FROM sqlite_sequence;');
      for (const r of rowsOf('sqlite_sequence')) out.push(`INSERT INTO sqlite_sequence VALUES (${r.map(SqlText.literal).join(', ')});`);
    }
    // Triggers come last, so that they do not fire while the rows are inserted.
    for (const type of ['index', 'view', 'trigger']) for (const o of all.filter(x => x.type === type)) out.push(o.sql + ';');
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
          catch (e) { throw new Error(`Line ${s.line}: ${e.message}`); }
        }
      });
      this.addLog('app', `-- imported ${list.length} SQL statements`);
    });
    return list.length;
  }

  /** Rows may arrive before the rows they refer to, so foreign keys are checked at the end. */
  withDeferredKeys(fn) {
    const broken = () => this.query('PRAGMA foreign_key_check', [], { log: false }).rows.length;
    const before = broken();
    this.db.run('PRAGMA defer_foreign_keys = ON');
    try {
      fn();
      if (this.value('PRAGMA foreign_keys') && broken() > before) throw new Error('The imported rows break a foreign key.');
    } finally { this.db.run('PRAGMA defer_foreign_keys = OFF'); }
  }

  /** Inserts CSV rows. With `types` a new table is created, otherwise the table must exist. */
  importCsv(table, columns, rows, { types = null, emptyAsNull = true } = {}) {
    const id = SqlText.ident;
    this.change(() => {
      if (types) this.query(Database.createTableSql(table, columns.map((name, i) => ({ name, type: types[i] }))));
      const sql = `INSERT INTO ${id(table)} (${columns.map(id).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
      this.addLog('app', `${sql}  -- ${rows.length} rows`);
      const st = this.db.prepare(sql);
      try {
        rows.forEach((r, i) => {
          if (r.length > columns.length) throw new Error(`Row ${i + 1} has ${r.length} fields, but the table has ${columns.length} columns.`);
          try { st.run(columns.map((_, c) => r[c] === undefined || (r[c] === '' && emptyAsNull) ? null : r[c])); }
          catch (e) { throw new Error(`Row ${i + 1}: ${e.message}`); }
        });
      } finally { st.free(); }
    });
  }

  static toJson(columns, rows) {
    const cell = v => typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v))
      : v instanceof Uint8Array ? SqlText.toHex(v) : v;
    return JSON.stringify(rows.map(r => Object.fromEntries(columns.map((c, i) => [c, cell(r[i])]))), null, 2);
  }

  // ---------------------------------------------------------------- Pragmas

  pragma(name) { return this.value(`PRAGMA ${name}`); }

  setPragma(name, value) {
    if (this.pending) throw new Error('Write or revert the pending changes first.');
    this.query(`PRAGMA ${name} = ${value}`);
    if (name === 'auto_vacuum') this.query('VACUUM');      // only takes effect when the file is rebuilt
    if (['auto_vacuum', 'user_version', 'application_id'].includes(name)) this.unsaved = true;
  }
}
/** A value as the user sees it in a cell. */
Database.text = v => v === null ? 'NULL' : typeof v === 'number' ? SqlText.realText(v)
  : v instanceof Uint8Array ? SqlText.toHex(v) : String(v);
if (typeof module !== 'undefined') module.exports = Database;
