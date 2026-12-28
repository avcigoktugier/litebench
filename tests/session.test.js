/* Run with:  node tests/session.test.js      Tests of session recovery: recording actions and running them again. */
const assert = require('node:assert/strict');
const SqlText = require('../js/sqltext.js'), Database = require('../js/database.js'), Session = require('../js/session.js');
const Analysis = require('../js/analysis.js'), Sample = require('../js/sample.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const script = (db, sql) => SqlText.splitStatements(sql).map(s => db.execute(s));

let SQL;
const library = () => { const db = new Database(SQL, null, Sample.name); db.importSql(Sample.sql); db.commit(); return db; };
/** Every byte that a user can see: used here in place of the faster check value of the program. */
const content = db => db.dump({ rowids: true });
/** What IndexedDB does with a value. */
const stored = db => structuredClone(Session.capture(db));
const reload = (db, prepare) => Session.rebuild(SQL, stored(db), prepare);
/** After a reload: same content, still pending with the same actions, every undo gives the same state, revert gives the written state. */
const same = (db, { joined = false, prepare } = {}) => {
  const r = reload(db, prepare), next = r.db;
  assert.equal(r.lost, 0); assert.equal(r.joined, joined);
  assert.equal(content(next), content(db)); assert.equal(next.pending, db.pending); assert.equal(next.unsaved, db.unsaved);
  if (!joined) {
    assert.deepEqual(next.steps.map(s => [s.label, +s.time]), db.steps.map(s => [s.label, +s.time]));
    while (db.steps.length) { db.undo(); next.undo(); assert.equal(content(next), content(db)); }
  }
  db.revert(); next.revert();
  assert.equal(content(next), content(db)); assert.equal(next.pending, false);
  assert.equal(next.value('PRAGMA integrity_check'), 'ok');
  return next;
};

test('nothing pending: the written state comes back', () => {
  const db = library(); script(db, 'UPDATE books SET copies = 77 WHERE id = 1'); db.commit();
  const r = reload(db); assert.equal(content(r.db), content(db)); assert.equal(r.db.unsaved, true); assert.equal(r.db.pending, false);
});
test('edits, new and deleted rows, blobs, big numbers and awkward text', () => {
  const db = library(), info = db.describe('members');
  db.updateCell(info, [1n], 'name', "Şü'k\nrü \u{1F600}"); db.updateCell(info, [2n], 'avatar', new Uint8Array([0, 255, 7]));
  db.updateCells(info, [{ key: [3n], column: 'phone', value: null }, { key: [4n], column: 'phone', value: '007' }]);
  db.insertRow(info, { name: 'Yeni', department: 'X' }); db.deleteRows(db.describe('loans'), [[1n], [2n]]);
  script(db, "CREATE TABLE n(a, b REAL); INSERT INTO n VALUES (9223372036854775807, 0.1), (-9007199254740993, 1e300), ('', x'')");
  db.updateCell(db.describe('n'), [1n], 'a', 9007199254740993n);
  assert.equal(db.steps.length, 8); same(db);
});
test('tables: create, change, rename, drop, index, view, trigger', () => {
  const db = library(), Ddl = require('../js/ddl.js');
  db.runSchema('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER REFERENCES books(id) ON DELETE CASCADE, note TEXT)');
  script(db, `INSERT INTO t(book_id, note) VALUES (1,'a'),(2,'b'); CREATE INDEX i ON t(note); CREATE VIEW v AS SELECT note FROM t;
    CREATE TRIGGER g AFTER INSERT ON t BEGIN UPDATE t SET note = upper(note) WHERE id = NEW.id; END; INSERT INTO t(book_id, note) VALUES (3,'c')`);
  const def = Ddl.parse(db.value("SELECT sql FROM sqlite_master WHERE name = 'books'"));
  def.fields.forEach(f => { f.original = f.name; }); def.fields.find(f => f.name === 'genre').name = 'kind';
  db.alterTable('books', { ...def, name: 'books' }); script(db, 'DELETE FROM t WHERE id = 1; DROP VIEW v'); same(db);
});
test('imports and sample rows, also when some rows were refused', () => {
  const db = library(); db.importRows('c', ['a', 'b'], [['1', 'x'], ['2', '']], { types: ['INTEGER', 'TEXT'] });
  db.runSchema('CREATE UNIQUE INDEX u ON c(a)'); db.importRows('c', ['a', 'b'], [['1', 'y'], ['3', 'z']], { conflict: 'IGNORE' });
  Analysis.addSampleRows(db, 'loans', 40, 5); db.importSql("BEGIN; CREATE TABLE q(x); INSERT INTO q VALUES (1); COMMIT;"); same(db);
});
test('the time of a change stays the same', async () => {
  const db = library(); script(db, "CREATE TABLE log(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, ms TEXT)");
  script(db, "INSERT INTO log(ms) VALUES (strftime('%f', 'now'))"); const before = Date.now;
  await new Promise(r => setTimeout(r, 1100));
  assert.equal(db.steps[1].redo.ops !== null, true); same(db); assert.equal(Date.now, before);
});
test('chance and own functions: the result is kept, as one action', () => {
  const db = library(), own = d => { const f = () => Math.random(); d.db.create_function('dice', f); d.functions.dice = String(f); }; own(db);
  script(db, `CREATE TABLE r(id INTEGER PRIMARY KEY, x DEFAULT (hex(randomblob(8))), y); INSERT INTO r(y) VALUES (random()), (dice()); UPDATE books SET copies = abs(random() % 50);
    DELETE FROM loans WHERE id < 5; CREATE TABLE s(id INTEGER PRIMARY KEY AUTOINCREMENT, x); INSERT INTO s(x) VALUES (1); DELETE FROM s; CREATE VIRTUAL TABLE f USING fts4(body); INSERT INTO f VALUES ('kedi köpek')`);
  const next = same(db, { joined: true, prepare: own }); next.close();
});
test('undo and redo before the reload', () => {
  const db = library(); script(db, 'DELETE FROM loans WHERE id = 1; DELETE FROM loans WHERE id = 2; DELETE FROM loans WHERE id = 3');
  db.undo(2); db.redo(); assert.equal(db.steps.length, 2); same(db);
});
test('more than 200 actions', () => {
  const db = library(); for (let i = 0; i < 230; i++) script(db, `UPDATE books SET copies = ${i} WHERE id = ${1 + i % 31}`);
  const r = reload(db); assert.equal(r.lost, 0); assert.equal(content(r.db), content(db)); assert.equal(r.db.steps.length, db.steps.length); assert.equal(r.db.merged, true);
  r.db.revert(); db.revert(); assert.equal(content(r.db), content(db));
  script(db, 'DELETE FROM loans'); same(db);                       // the old actions are not run again
});
test('settings: a PRAGMA while changes are pending, foreign keys off', () => {
  const db = library(); script(db, 'PRAGMA foreign_keys = OFF; DELETE FROM books WHERE id = 1; PRAGMA user_version = 9; PRAGMA recursive_triggers = OFF; DELETE FROM books WHERE id = 2');
  const { db: next, lost } = reload(db); assert.equal(lost, 0); assert.equal(content(next), content(db));
  for (const p of ['foreign_keys', 'recursive_triggers', 'user_version']) assert.equal(next.pragma(p), db.pragma(p));
});
test('a temporary table and an attached database do not stop the main database from coming back', () => {
  const db = library(); script(db, 'CREATE TEMP TABLE x AS SELECT 5 AS n; UPDATE books SET copies = (SELECT n FROM x)'); same(db);
  const other = library(); db.attach('b', 'b.db', other.toBytes()); script(db, 'UPDATE b.books SET copies = 0; UPDATE main.books SET copies = 6 WHERE id = 3; INSERT INTO main.authors(name) SELECT name FROM b.authors');
  const { db: next, lost } = reload(db); assert.equal(lost, 0); assert.equal(content(next), content(db));
});
test('after a reload the actions can be undone, redone, written, and survive a second reload', () => {
  const db = library(); script(db, 'DELETE FROM loans WHERE id = 1; UPDATE books SET copies = 5'); const want = content(db);
  const a = reload(db).db; a.undo(2); a.redo(); a.redo(); assert.equal(content(a), want);
  const b = reload(a).db; assert.equal(content(b), want); b.commit(); assert.equal(content(new Database(SQL, b.toBytes())), want);
});
test('a damaged record brings back the written state and never half of the changes', () => {
  const db = library(), written = content(db); script(db, 'DELETE FROM loans WHERE id = 1; UPDATE books SET copies = 5; DELETE FROM loans WHERE id = 9');
  const damage = [c => { c.steps[1] = undefined; }, c => { c.steps[1].ops[0].sql = 'UPDATE nothing SET x = 1'; }, c => { c.steps[2].ops[0].sql = 'DELETE FROM loans WHERE id = 10'; }, c => { c.steps[2].changes = 4; }, c => { c.steps.pop(); }];
  const warn = console.warn; console.warn = () => {};
  try { for (const d of damage) { const c = stored(db); d(c); const r = Session.rebuild(SQL, c); assert.equal(r.lost, 3); assert.equal(content(r.db), written); assert.equal(r.db.pending, false); } } finally { console.warn = warn; }
});
test('a very large action is kept as its result', () => {
  const limit = Session.LOG_LIMIT; Session.LOG_LIMIT = 5000;
  try { const db = library(); db.importRows('big', ['a'], Array.from({ length: 1000 }, (_, i) => [String(i)]), { types: ['INTEGER'] }); assert.equal(db.steps[0].redo.ops, null); assert.equal(content(reload(db).db), content(db)); }
  finally { Session.LOG_LIMIT = limit; }
});
test('recording leaves the library as it was, also after an error', () => {
  const db = library(); assert.throws(() => script(db, 'INSERT INTO books(id) VALUES (1)'));
  assert.ok(!Object.hasOwn(db.db, 'run') && !Object.hasOwn(db.db, 'prepare')); assert.equal(db.pending, false);
});

require('../vendor/sql-wasm-inline.js')({ useOldExtensionFunctions: false }).then(async lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.slice(0, 900)); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
});
