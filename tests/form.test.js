/* Run with:  node tests/form.test.js      Tests of the record form without a screen. */
const assert = require('node:assert/strict');
const SqlText = require('../js/sqltext.js'), Database = require('../js/database.js'), Sample = require('../js/sample.js'), Form = require('../js/form.js');
const tests = [], test = (name, fn) => tests.push([name, fn]);
let SQL;
const make = sql => { const db = new Database(SQL); db.importSql(sql); db.commit(); return db; };
const column = (db, table, name) => Form.columns(db, db.describe(table)).find(c => c.name === name);
const cols = (...list) => list.map(x => { const [name, type = ''] = x.split(' '); return { name, type }; });
const row = (db, table, where = '1') => db.query(`SELECT * FROM ${Database.table(table)} WHERE ${where}`).rows[0];

test('label column: usual names, first and last name, first text column, none', () => {
  assert.deepEqual(Form.labelColumns(cols('id INTEGER', 'email TEXT', 'name TEXT'), 'id'), ['name']);
  assert.deepEqual(Form.labelColumns(cols('id INTEGER', 'first_name TEXT', 'last_name TEXT'), 'id'), ['first_name', 'last_name']);
  assert.deepEqual(Form.labelColumns(cols('id INTEGER', 'Adı TEXT', 'Soyadı TEXT'), 'id'), ['Adı', 'Soyadı']);
  assert.deepEqual(Form.labelColumns(cols('id INTEGER', 'n INTEGER', 'city TEXT', 'note TEXT'), 'id'), ['city']);
  assert.deepEqual(Form.labelColumns(cols('code TEXT', 'country TEXT', 'city TEXT'), 'code', ['country']), ['city']);
  assert.deepEqual(Form.labelColumns(cols('code TEXT', 'n INTEGER'), 'code'), []);
});
test('sample: foreign keys, labels, search', () => {
  const db = make(Sample.sql), links = Form.links(db, 'loans');
  assert.deepEqual(links.book_id, { table: 'books', column: 'id', labels: ['title'] }); assert.deepEqual(links.member_id.labels, ['name']);
  assert.equal(Form.label(db, links.book_id, 5n), 'Kar'); assert.equal(Form.label(db, links.book_id, 999n), undefined);
  assert.deepEqual(Form.search(db, links.book_id, 'kar').slice(0, 2), [[5n, 'Kar'], [3n, 'Kara Kitap']]);       // exact, then beginnings
  assert.deepEqual(Form.search(db, links.book_id, 'kurk mantolu'), [[6n, 'Kürk Mantolu Madonna']]);             // accents ignored
  assert.equal(Form.search(db, links.book_id, '7')[0][0], 7n);
  assert.deepEqual(Form.search(db, links.book_id, '%'), []);
  assert.equal(Form.search(db, links.member_id).length, 50);
});
test('foreign keys: composite, missing table, implied key, text key, other capitals, itself', () => {
  const db = make(`CREATE TABLE city (code TEXT PRIMARY KEY, title TEXT) WITHOUT ROWID; INSERT INTO city VALUES ('06','Ankara'),('34','İstanbul');
    CREATE TABLE pair (a, b, PRIMARY KEY (a, b));
    CREATE TABLE x (id INTEGER PRIMARY KEY, c TEXT REFERENCES CITY, d REFERENCES city(CODE), a, b, gone REFERENCES nowhere(id), up INTEGER REFERENCES x, FOREIGN KEY (a, b) REFERENCES pair)`);
  const l = Form.links(db, 'x');
  assert.deepEqual(l.c, { table: 'city', column: 'code', labels: ['title'] }); assert.equal(l.d.column, 'code'); assert.equal(l.up.table, 'x');
  assert.match(l.a.text, /with a and b, refers to pair/); assert.ok(!l.a.table && !l.b.table); assert.match(l.gone.text, /nowhere/);
  assert.deepEqual(Form.search(db, l.c, 'ist'), [['34', 'İstanbul']]); assert.equal(Form.label(db, l.c, '06'), 'Ankara');
});
test('foreign keys in an attached database stay there', () => {
  const db = make('CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT)'), other = make(Sample.sql);
  db.attach('b', 'b.db', other.toBytes());
  const link = Form.links(db, 'b' + Database.SEP + 'loans').book_id;
  assert.equal(link.table, 'b' + Database.SEP + 'books'); assert.equal(Form.label(db, link, 5n), 'Kar');
  assert.match(column(db, 'b' + Database.SEP + 'books', 'copies').rules[0], /copies >= 0/);
});
test('searching 100000 rows gives one page, quickly', () => {
  const db = make(`CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE c (p INTEGER REFERENCES p);
    INSERT INTO p SELECT value, 'Person ' || value FROM (WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 100000) SELECT value FROM n)`);
  const { p } = Form.links(db, 'c'), t = performance.now();
  assert.equal(Form.search(db, p).length, 50); assert.equal(Form.search(db, p, '777')[0][0], 777n);
  assert.ok(performance.now() - t < 2000);
});

test('dates: formats and what is no date', () => {
  const f = Form.dateFormat;
  assert.equal(f('2026-12-27'), 'YYYY-MM-DD'); assert.equal(f('2026-12-27 10:05'), 'YYYY-MM-DD HH:MM'); assert.equal(f('2026-12-27T10:05:09.120'), 'YYYY-MM-DDTHH:MM:SS.SSS'); assert.equal(f('23:59'), 'HH:MM');
  for (const bad of ['', '2026-02-30', '2026-13-01', '2026-12-27 ', '2026-12-2710:05', '27.12.2026', '2026-12-27 24:00', '0000-01-01', 5n, null]) assert.equal(f(bad), null, String(bad));
});
test('dates: the values of a column decide, then the default and the type', () => {
  const d = (type, samples, dflt = null) => Form.dateColumn({ type, dflt }, samples);
  assert.equal(d('TEXT', ['2026-12-27', '2020-01-01']), 'YYYY-MM-DD'); assert.equal(d('TEXT', ['2026-12-27', 'soon']), null);
  assert.equal(d('DATE', ['27.12.2026']), null); assert.equal(d('DATE', [1700000000n]), null); assert.equal(d('DATE', []), 'YYYY-MM-DD');
  assert.equal(d('DATETIME', []), 'YYYY-MM-DD HH:MM:SS'); assert.equal(d('TEXT', [], 'CURRENT_DATE'), 'YYYY-MM-DD'); assert.equal(d('TEXT', []), null);
  assert.equal(d('TEXT', ['12:30']), null); assert.equal(d('TIME', ['12:30']), 'HH:MM');
});
test('dates: the control gives the format of the column', () => {
  assert.equal(Form.fromInput('YYYY-MM-DD', '2026-12-27'), '2026-12-27'); assert.equal(Form.fromInput('YYYY-MM-DD HH:MM:SS', '2026-12-27T10:00'), '2026-12-27 10:00:00');
  assert.equal(Form.fromInput('YYYY-MM-DDTHH:MM', '2026-12-27T10:00:30'), '2026-12-27T10:00'); assert.equal(Form.fromInput('YYYY-MM-DD HH:MM:SS.SSS', '2026-12-27T10:00:01.5'), '2026-12-27 10:00:01.500');
  assert.equal(Form.fromInput('HH:MM:SS', '09:30'), '09:30:00');
});
test('controls fit the columns', () => {
  const db = make(`CREATE TABLE t (id INTEGER PRIMARY KEY, ok BOOLEAN, flag INT CHECK (flag IN (0, 1)), is_open INT, copies INT, price DECIMAL(9,2), note TEXT, pic BLOB, free, twice AS (copies * 2), mail TEXT UNIQUE, a INT, b INT, UNIQUE (a, b), CHECK (a <= b));
    INSERT INTO t (ok, flag, is_open, copies, price, note, free) VALUES (1, 0, 1, 1, 2.5, 'one' || char(10) || 'two', 7), (NULL, 1, 0, 0, 3, NULL, 8)`);
  const all = Object.fromEntries(Form.columns(db, db.describe('t')).map(c => [c.name, c])), kind = (n, v = null) => Form.kind(all[n], v);
  assert.deepEqual(['ok', 'flag', 'is_open', 'copies', 'price', 'note', 'pic', 'free', 'mail'].map(n => kind(n)), ['bool', 'bool', 'bool', 'number', 'number', 'long', 'blob', 'number', 'text']);
  assert.equal(kind('ok', 5n), 'number'); assert.equal(kind('copies', 'many'), 'text'); assert.equal(kind('note', new Uint8Array(2)), 'blob');
  assert.ok(all.id.auto && all.twice.generated); assert.equal(all.mail.unique, 'unique'); assert.equal(all.a.unique, 'unique together with b'); assert.deepEqual(all.b.rules, ['a <= b']);
  assert.match(Form.hint(all.flag, true), /rule: flag IN \(0, 1\)/); assert.match(Form.hint(all.id, true), /given automatically/);
});

test('numbers: 64 bits, decimal comma, columns without a type', () => {
  assert.equal(Form.numberProblem('9223372036854775807'), ''); assert.match(Form.numberProblem('9223372036854775808'), /64 bits/); assert.match(Form.numberProblem('1,5'), /point/);
  assert.match(Form.numberProblem('abc'), /not a number/); assert.equal(Form.numberProblem(' -1.5e3 '), '');
  assert.equal(Form.numberValue({ type: '' }, '9007199254740993'), 9007199254740993n); assert.equal(Form.numberValue({ type: '' }, '1.5'), 1.5); assert.equal(Form.numberValue({ type: 'INT' }, ' 12 '), '12');
});
test('update: one step, every digit, undo', () => {
  const db = make(Sample.sql), info = db.describe('loans'), key = [1n], before = row(db, 'loans', 'id = 1');
  Form.update(db, info, key, { book_id: 5n, returned_on: '2026-12-27', fine: '2.5', member_id: '2' });
  assert.equal(db.steps.length, 1); assert.equal(db.steps[0].label, 'Edit record in loans');
  assert.deepEqual(row(db, 'loans', 'id = 1').filter((_, i) => i !== 3), [1n, 5n, 2n, '2026-12-27', 2.5]);
  db.undo(); assert.deepEqual(row(db, 'loans', 'id = 1'), before);
  Form.update(db, info, key, {}); assert.equal(db.steps.length, 0);
  Form.update(db, db.describe('books'), key, { year: '9223372036854775807' }); assert.equal(db.value('SELECT year FROM books WHERE id = 1'), 9223372036854775807n);
  assert.throws(() => Form.update(db, info, [99999n], { fine: '1' }), /no longer exists/); assert.equal(db.steps.length, 1);
});
test('update: a rule over two columns, WITHOUT ROWID with a changed key', () => {
  const db = make(`CREATE TABLE s (a INT, b INT, CHECK (a <= b)); INSERT INTO s VALUES (1, 2); CREATE TABLE w (k TEXT, n INT, v TEXT, PRIMARY KEY (k, n)) WITHOUT ROWID; INSERT INTO w VALUES ('x', 1, 'old')`);
  Form.update(db, db.describe('s'), [1n], { a: '5', b: '9' }); assert.deepEqual(row(db, 's'), [5n, 9n]);
  assert.throws(() => Form.update(db, db.describe('s'), [1n], { a: '10' }), /CHECK/);
  const info = db.describe('w'), change = { k: 'y', v: 'new' };
  Form.update(db, info, ['x', 1n], change); assert.deepEqual(row(db, 'w'), ['y', 1n, 'new']);
  assert.deepEqual(Form.keyAfter(info, ['x', 1n], change), ['y', 1n]); assert.ok(Form.sameKey(['7'], [7n]) && !Form.sameKey([null], ['NULL']));
  assert.deepEqual(Form.keyAfter({ key: ['_rowid_'], columns: [{ name: 'id', type: 'INTEGER', pk: 1 }] }, [1n], { id: '8' }), ['8']);
});
test('the SQL that is shown', () => {
  const info = { name: 't"x', key: ['_rowid_'], columns: [] };
  assert.equal(Form.sql(info, [3n], { a: "it's", b: null }, SqlText.literal), `UPDATE "t""x" SET "a" = 'it''s', "b" = NULL WHERE _rowid_ IS 3`);
  assert.equal(Form.sql(info, null, {}, SqlText.literal), 'INSERT INTO "t""x" DEFAULT VALUES');
});
test('views and tables without a definition can be described', () => {
  const db = make(Sample.sql + '; CREATE VIRTUAL TABLE f USING fts4(body)');
  assert.equal(Form.columns(db, db.describe('open_loans')).length, 4); assert.ok(column(db, 'f', 'body'));
});

require('../vendor/sql-wasm-inline.js')({ useOldExtensionFunctions: false }).then(async lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 12).join('\n        ')); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
});
