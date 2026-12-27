/* Run with:  node tests/run.js      Tests of the model (no browser needed). */
const assert = require('node:assert/strict');
const SqlText = require('../js/sqltext.js'), Csv = require('../js/csv.js'), Database = require('../js/database.js');
const Sample = require('../js/sample.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const script = (db, sql) => SqlText.splitStatements(sql).map(s => db.execute(s));

let SQL;
const empty = () => new Database(SQL);
const people = () => {
  const db = empty();
  script(db, `CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT NOT NULL, zip TEXT, score REAL);
    INSERT INTO p VALUES (1,'Ada','007',1.5),(2,'Ece','034',2),(3,'100%','340',NULL)`);
  db.commit(); db.unsaved = false;
  return db;
};

test('splitter ignores semicolons in strings, comments and triggers', () => {
  const s = SqlText.splitStatements(`SELECT ';'; -- a;b
    /* ; */ CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT CASE WHEN 1 THEN 2 END; DELETE FROM y; END;
    SELECT "a;b" ;; SELECT 'it''s;'`);
  assert.equal(s.length, 4);
  assert.equal(s[1].keyword, 'CREATE'); assert.equal(s[1].line, 2);
  assert.ok(s[1].sql.endsWith('END'));
});
test('tokenizer keeps every character', () => {
  const sql = "SELECT 'açık', \"x\", 1.5e3 FROM [şehir] -- son\n/* open";
  assert.equal(SqlText.tokenize(sql).map(t => t.text).join(''), sql);
});
test('names and literals are quoted', () => {
  assert.equal(SqlText.ident('a"b'), '"a""b"');
  assert.equal(SqlText.literal("it's"), "'it''s'");
  assert.equal(SqlText.literal(2), '2.0');
  assert.equal(SqlText.literal(new Uint8Array([0, 255])), "X'00FF'");
  assert.throws(() => SqlText.fromHex('ABC'));
});

test('CSV: quotes, line breaks, CRLF, BOM', () => {
  assert.deepEqual(Csv.parse('\uFEFFa,b\r\n"x, ""y""","1\n2"\r\n\r\n,z'), [['a', 'b'], ['x, "y"', '1\n2'], ['', 'z']]);
  assert.throws(() => Csv.parse('a,"b'));
});
test('CSV: separator and type detection', () => {
  assert.equal(Csv.detectDelimiter('a;b;c,d'), ';');
  assert.equal(Csv.inferType(['1', '', '-20']), 'INTEGER');
  assert.equal(Csv.inferType(['1', '2.50']), 'REAL');
  assert.equal(Csv.inferType(['007', '12']), 'TEXT');
  assert.equal(Csv.inferType(['', '']), 'TEXT');
});
test('CSV: what is written can be read back', () => {
  const rows = [['a"b', 'x,y'], ['1\n2', 'ş']];
  assert.deepEqual(Csv.parse(Csv.stringify(['h1', 'h2'], rows)).slice(1), rows);
});

test('changes stay pending until written, and can be reverted', () => {
  const db = people();
  db.updateCell(db.describe('p'), [1n], 'name', 'Deniz');
  assert.ok(db.pending);
  assert.throws(() => db.toBytes());
  db.revert();
  assert.equal(db.value('SELECT name FROM p WHERE id = 1'), 'Ada');
  db.updateCell(db.describe('p'), [1n], 'name', 'Deniz');
  db.commit();
  assert.ok(!db.pending && db.unsaved);
  const again = new Database(SQL, db.toBytes());
  assert.equal(again.value('SELECT name FROM p WHERE id = 1'), 'Deniz');
});
test('SELECT leaves nothing pending, a failed statement keeps earlier ones', () => {
  const db = people();
  script(db, 'SELECT * FROM p; WITH c AS (SELECT 1) SELECT * FROM c');
  assert.ok(!db.pending);
  script(db, "INSERT INTO p(name) VALUES ('Can')");
  assert.throws(() => script(db, 'INSERT INTO p(name) VALUES (NULL)'));
  assert.ok(db.pending);
  assert.equal(db.value('SELECT count(*) FROM p'), 4n);
});
test('schema changes can be reverted too', () => {
  const db = people();
  script(db, 'DROP TABLE p'); assert.ok(db.pending); db.revert();
  assert.equal(db.value('SELECT count(*) FROM p'), 3n);
});
test('a conflict that rolls everything back is noticed', () => {
  const db = people();
  script(db, "INSERT INTO p(name) VALUES ('Can')");
  assert.throws(() => script(db, "INSERT OR ROLLBACK INTO p(id,name) VALUES (1,'x')"));
  assert.ok(!db.pending);
  assert.throws(() => db.change(() => db.query("INSERT OR ROLLBACK INTO p(id,name) VALUES (1,'x')")));
  assert.ok(!db.pending);
  script(db, "INSERT INTO p(name) VALUES ('Can')"); db.commit();
});
test('transaction commands are refused, VACUUM needs no pending changes', () => {
  const db = people();
  assert.throws(() => script(db, 'BEGIN'), /Write Changes/);
  script(db, 'DELETE FROM p'); assert.throws(() => script(db, 'VACUUM')); db.commit(); script(db, 'VACUUM');
});
test('PRAGMA user_version marks the file as unsaved', () => {
  const db = people();
  script(db, 'PRAGMA user_version'); assert.ok(!db.unsaved);
  script(db, 'PRAGMA user_version = 7'); assert.ok(db.unsaved);
});

test('filters', () => {
  const db = people();
  const names = (column, text) => db.browse('p', { filters: { [column]: text } }).rows.map(r => r[1]).join();
  assert.equal(names('name', 'e'), 'Ece');
  assert.equal(names('name', '%'), '100%');
  assert.equal(names('zip', '=007'), 'Ada');
  assert.equal(names('id', '>=2'), 'Ece,100%');
  assert.equal(names('id', '1~2'), 'Ada,Ece');
  assert.equal(names('score', '=NULL'), '100%');
  assert.equal(names('score', '<>NULL'), 'Ada,Ece');
  assert.equal(names('name', "' OR 1=1 --"), '');
});
test('sorting, paging and total', () => {
  const db = people(), page = db.browse('p', { sort: 'id', descending: true, limit: 2, offset: 1 });
  assert.equal(page.total, 3);
  assert.deepEqual(page.rows.map(r => r[0]), [2n, 1n]);
  assert.deepEqual(page.keys, [[2n], [1n]]);
});
test('64-bit integers and blobs survive', () => {
  const db = empty();
  script(db, 'CREATE TABLE t(a INTEGER, b BLOB); INSERT INTO t VALUES (9223372036854775807, x\'00FF\')');
  const { rows } = db.browse('t');
  assert.equal(rows[0][0], 9223372036854775807n);
  assert.deepEqual([...rows[0][1]], [0, 255]);
});
test('rows are found in WITHOUT ROWID tables and next to a column named rowid', () => {
  const db = empty();
  script(db, `CREATE TABLE w(a TEXT, b INT, v TEXT, PRIMARY KEY(b, a)) WITHOUT ROWID; INSERT INTO w VALUES ('x',1,'old'),('y',1,'old');
    CREATE TABLE r(_rowid_ TEXT, v TEXT); INSERT INTO r VALUES ('q','old'),('q','old')`);
  for (const t of ['w', 'r']) {
    const p = db.browse(t); db.updateCell(p.info, p.keys[1], 'v', 'new');
    assert.deepEqual(db.browse(t).rows.map(r => r.at(-1)), ['old', 'new']);
  }
});
test('views are read-only, generated columns are marked', () => {
  const db = people();
  script(db, 'CREATE VIEW v AS SELECT name FROM p; CREATE TABLE g(a INT, b INT AS (a*2))');
  assert.equal(db.describe('v').editable, false);
  assert.equal(db.describe('g').columns[1].generated, true);
});
test('insert and delete rows', () => {
  const db = people(), info = db.describe('p');
  db.insertRow(info, { name: 'Can' });
  assert.throws(() => db.insertRow(info, {}), /NOT NULL/);
  db.deleteRows(info, [[1n], [2n]]);
  assert.deepEqual(db.browse('p').rows.map(r => r[1]), ['100%', 'Can']);
});

test('CREATE TABLE builder', () => {
  const db = empty();
  db.runSchema(Database.createTableSql('dept', [{ name: 'id', type: 'INTEGER', pk: true, ai: true }, { name: 'n', type: 'TEXT', dflt: "it's", unique: true }]));
  db.runSchema(Database.createTableSql('emp "x"', [
    { name: 'a', type: 'INTEGER', pk: true }, { name: 'b', type: 'INTEGER', pk: true, fk: { table: 'dept', column: 'id' } },
    { name: 'age', type: 'INTEGER', check: 'age > 17', dflt: '18' }]));
  script(db, 'INSERT INTO dept DEFAULT VALUES');
  assert.equal(db.value('SELECT n FROM dept'), "it's");
  assert.throws(() => script(db, 'INSERT INTO "emp ""x""" VALUES (1, 99, 20)'), /FOREIGN KEY/);
  assert.throws(() => script(db, 'INSERT INTO "emp ""x""" VALUES (1, 1, 3)'), /CHECK/);
  assert.throws(() => Database.createTableSql('t', [{ name: 'a', type: 'TEXT', pk: true, ai: true }]));
});
test('CREATE INDEX builder', () => {
  const db = people();
  db.runSchema(Database.createIndexSql({ name: 'i', table: 'p', columns: [{ name: 'zip', desc: true }], unique: true, where: 'zip IS NOT NULL' }));
  assert.equal(db.objects().find(o => o.type === 'index').table, 'p');
});

test('CSV import is all or nothing', () => {
  const db = people();
  db.importCsv('c', ['n', 'zip'], [['1', '06100'], ['2', '']], { types: ['INTEGER', 'TEXT'] });
  assert.deepEqual(db.query('SELECT * FROM c').rows, [[1n, '06100'], [2n, null]]);
  assert.throws(() => db.importCsv('p', ['id', 'name'], [['10', 'ok'], ['1', 'duplicate']]), /Row 2/);
  assert.equal(db.value('SELECT count(*) FROM p'), 3n);
});
test('SQL dump of the sample database restores an identical database', () => {
  const a = empty(); a.importSql(Sample.sql); a.commit();
  const b = empty(); b.importSql(a.dump()); b.commit();
  assert.equal(b.dump(), a.dump());
  assert.equal(a.value('PRAGMA integrity_check'), 'ok');
  assert.ok(a.objects().some(o => o.type === 'trigger') && a.objects().some(o => o.type === 'view'));
});
test('SQL import: rows in any order, but broken references are refused', () => {
  const db = empty();
  const schema = 'CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(a REFERENCES a(id));';
  db.importSql(`BEGIN; ${schema} INSERT INTO b VALUES (1); INSERT INTO a VALUES (1); COMMIT;`); db.commit();
  assert.throws(() => db.importSql('INSERT INTO b VALUES (55);'), /foreign key/);
  assert.ok(!db.pending);
});
test('a file that is not a database is refused', () => {
  assert.throws(() => new Database(SQL, new Uint8Array(2000).fill(65)));
});

require('../vendor/sql-wasm-inline.js')().then(lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 4).join('\n        ')); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
});
