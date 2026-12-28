/* Run with:  node tests/run.js      Tests of the model (no browser needed). */
const assert = require('node:assert/strict');
const SqlText = require('../js/sqltext.js'), Csv = require('../js/csv.js'), Database = require('../js/database.js'), Ddl = require('../js/ddl.js');
const Cipher = require('../js/cipher.js'), Analysis = require('../js/analysis.js');
const { execFileSync } = require('node:child_process'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Sample = require('../js/sample.js');
const Practice = require('../js/practice.js');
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
test('filters ignore capitals in Turkish too, also in a saved view', () => {
  const db = empty();
  script(db, `CREATE TABLE k (ad TEXT); INSERT INTO k VALUES ('Şeker'),('İzmir'),('ISPARTA'),('çay'),('i*b'),('i[b'),('i?b'),('ıi]x')`);
  const count = (ad, more = {}) => db.browse('k', { filters: { ad }, ...more }).total;
  for (const t of ['şeker', 'ŞEKER', 'izmir', 'İZMİR', 'ısparta', 'isparta', 'Çay', 'i*b', 'i[b', 'i?b', 'İİ]X']) assert.equal(count(t), 1, t);
  for (const t of ['çay*', 'ş?ker', '[ş]']) assert.equal(count(t), 0, t);           // these signs have no special meaning
  assert.equal(count('seker'), 0);                                                 // accents still count
  assert.equal(db.browse('k', { anywhere: 'İZM' }).total, 1);
  assert.ok(Database.matches('izmir', 'İZMİR') && Database.matches('ŞEK', 'şeker') && !Database.matches('sek', 'şeker'));
  db.commit(); db.execute(SqlText.splitStatements('PRAGMA case_sensitive_like = 1')[0]);
  assert.equal(count('şeker'), 0); assert.equal(count('Şeker'), 1);
});
test('sorting, paging and total', () => {
  const db = people(), page = db.browse('p', { sort: [{ name: 'id', descending: true }], limit: 2, offset: 1 });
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
  db.runSchema(Ddl.build('dept', [{ name: 'id', type: 'INTEGER', pk: true, ai: true }, { name: 'n', type: 'TEXT', dflt: "it's", unique: true }]));
  db.runSchema(Ddl.build('emp "x"', [
    { name: 'a', type: 'INTEGER', pk: true }, { name: 'b', type: 'INTEGER', pk: true, fk: { table: 'dept', column: 'id' } },
    { name: 'age', type: 'INTEGER', check: 'age > 17', dflt: '18' }]));
  script(db, 'INSERT INTO dept DEFAULT VALUES');
  assert.equal(db.value('SELECT n FROM dept'), "it's");
  assert.throws(() => script(db, 'INSERT INTO "emp ""x""" VALUES (1, 99, 20)'), /FOREIGN KEY/);
  assert.throws(() => script(db, 'INSERT INTO "emp ""x""" VALUES (1, 1, 3)'), /CHECK/);
  assert.throws(() => Ddl.build('t', [{ name: 'a', type: 'TEXT', pk: true, ai: true }]));
});
test('CREATE INDEX builder', () => {
  const db = people();
  db.runSchema(Database.createIndexSql({ name: 'i', table: 'p', columns: [{ name: 'zip', desc: true }], unique: true, where: 'zip IS NOT NULL' }));
  assert.equal(db.objects().find(o => o.type === 'index').table, 'p');
});

test('CSV import is all or nothing', () => {
  const db = people();
  db.importRows('c', ['n', 'zip'], [['1', '06100'], ['2', '']], { types: ['INTEGER', 'TEXT'] });
  assert.deepEqual(db.query('SELECT * FROM c').rows, [[1n, '06100'], [2n, null]]);
  assert.throws(() => db.importRows('p', ['id', 'name'], [['10', 'ok'], ['1', 'duplicate']]), /Row 2/);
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

test('undo and redo, step by step', () => {
  const db = people(), info = db.describe('p'), names = () => db.query('SELECT name FROM p ORDER BY id').rows.join();
  db.updateCell(info, [1n], 'name', 'A'); db.insertRow(info, { name: 'B' }); script(db, 'DELETE FROM p WHERE id = 2; SELECT 1');
  assert.equal(db.steps.length, 3);
  assert.equal(names(), 'A,100%,B');
  db.undo(); assert.equal(names(), 'A,Ece,100%,B');
  db.undo(2); assert.equal(names(), 'Ada,Ece,100%'); assert.ok(!db.pending);
  db.redo(); db.redo(); db.redo(); assert.equal(names(), 'A,100%,B'); assert.equal(db.undone.length, 0);
  db.commit(); assert.equal(db.steps.length, 0);
});
test('hundreds of steps are merged but can still be reverted', () => {
  const db = people();
  for (let i = 0; i < 450; i++) db.updateCell(db.describe('p'), [1n], 'name', 'n' + i);
  assert.ok(db.merged && db.steps.length <= 200);
  db.undo(200); assert.ok(db.pending); db.revert(); assert.equal(db.value('SELECT name FROM p WHERE id=1'), 'Ada');
});
test('read-only databases cannot be changed', () => {
  const db = new Database(SQL, people().toBytes(), 'x', { readOnly: true });
  assert.throws(() => script(db, 'DELETE FROM p')); assert.throws(() => script(db, 'PRAGMA query_only = 0'));
  assert.throws(() => db.change(() => {}), /read-only/); assert.equal(script(db, 'SELECT * FROM p')[0].rows.length, 3);
});

const TRICKY = `CREATE TABLE "my table" (id INTEGER PRIMARY KEY AUTOINCREMENT, -- the key
  [first name] TEXT NOT NULL DEFAULT 'a,b' COLLATE NOCASE, price DECIMAL(10, 2) DEFAULT -1.5 CHECK (price > (-2)),
  code TEXT CONSTRAINT code_len CHECK (length(code) < 9), dept INT REFERENCES dept(id) ON DELETE SET NULL ON UPDATE CASCADE,
  twice GENERATED ALWAYS AS (price * 2) STORED, note UNIQUE ON CONFLICT IGNORE, CONSTRAINT u UNIQUE (code, dept), CHECK (price <> 7))`;
test('CREATE TABLE is read completely', () => {
  const t = Ddl.parse(TRICKY), f = n => t.fields.find(x => x.name === n);
  assert.equal(t.name, 'my table'); assert.equal(t.fields.length, 7);
  assert.ok(f('id').pk && f('id').ai);
  assert.deepEqual([f('first name').dflt, f('first name').collate, f('first name').notnull], ["'a,b'", 'NOCASE', true]);
  assert.deepEqual([f('price').type, f('price').dflt, f('price').check], ['DECIMAL(10, 2)', '-1.5', 'price > (-2)']);
  assert.equal(f('code').extra, 'CONSTRAINT code_len CHECK (length(code) < 9)');
  assert.deepEqual(f('dept').fk, { table: 'dept', column: 'id', rest: 'ON DELETE SET NULL ON UPDATE CASCADE' });
  assert.equal(f('twice').extra, 'GENERATED ALWAYS AS (price * 2) STORED'); assert.equal(f('note').extra, 'UNIQUE ON CONFLICT IGNORE');
  assert.equal(t.constraints.length, 2);
  const again = Ddl.build(t.name, t.fields, t);
  assert.equal(Ddl.build(t.name, Ddl.parse(again).fields, Ddl.parse(again)), again);
  const db = empty(); script(db, 'CREATE TABLE dept(id INTEGER PRIMARY KEY)'); db.runSchema(again);
});
test('modify table: types, order, names and rules change, rows and references stay', () => {
  const db = empty();
  script(db, `CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, size TEXT, old TEXT);
    CREATE TABLE child(id INTEGER PRIMARY KEY, p INTEGER REFERENCES parent(id) ON DELETE CASCADE);
    CREATE INDEX by_size ON parent(size); CREATE VIEW v AS SELECT name FROM parent;
    CREATE TRIGGER tr AFTER INSERT ON parent BEGIN INSERT INTO child(p) VALUES (NEW.id); END;
    INSERT INTO parent(name, size) VALUES ('a', '10'), ('b', '9'); DELETE FROM parent WHERE id = 2`); db.commit();
  const t = Ddl.parse(db.value("SELECT sql FROM sqlite_master WHERE name = 'parent'"));
  t.fields.forEach(f => { f.original = f.name; });
  const [id, name, size] = t.fields;
  size.type = 'INTEGER'; size.check = 'size > 0'; name.name = 'title';
  t.fields = [id, size, name, { name: 'extra', type: 'TEXT', dflt: 'x' }]; t.name = 'mother';
  db.alterTable('parent', t); db.commit();
  assert.deepEqual(db.query('SELECT * FROM mother').rows, [[1n, 10n, 'a', 'x']]);
  assert.equal(db.value('SELECT count(*) FROM child'), 1n);
  assert.equal(db.value('SELECT title FROM v'), 'a');
  assert.match(db.value("SELECT sql FROM sqlite_master WHERE name = 'child'"), /mother/);
  assert.equal(db.objects().filter(o => ['by_size', 'tr'].includes(o.name)).length, 2);
  assert.equal(db.value("SELECT seq FROM sqlite_sequence WHERE name = 'mother'"), 2n);      // id 2 is not given out again
  assert.throws(() => script(db, 'INSERT INTO mother(size) VALUES (-1)'), /CHECK/);
  assert.equal(db.value('PRAGMA integrity_check'), 'ok');
  assert.equal(new Database(SQL, db.toBytes()).value('SELECT count(*) FROM mother'), 1n);
});
test('modify table: a change that does not fit leaves everything as it was', () => {
  const db = people(), before = db.dump(), t = Ddl.parse(db.value("SELECT sql FROM sqlite_master WHERE name = 'p'"));
  t.fields.forEach(f => { f.original = f.name; }); t.fields.find(f => f.name === 'score').notnull = true;
  assert.throws(() => db.alterTable('p', t), /NOT NULL/);
  assert.equal(db.dump(), before); assert.ok(!db.pending);
});
test('modify table keeps rowids that no column shows', () => {
  const db = empty(); script(db, "CREATE TABLE t(a TEXT); INSERT INTO t(rowid, a) VALUES (7, 'x')");
  const t = Ddl.parse('CREATE TABLE t(a TEXT)'); t.fields[0].original = 'a'; t.fields[0].notnull = true;
  db.alterTable('t', t); assert.equal(db.value('SELECT rowid FROM t'), 7n);
});

test('attached databases: join, browse, edit, save, detach', () => {
  const db = people(), other = empty(); script(other, "CREATE TABLE city(zip TEXT, n TEXT); INSERT INTO city VALUES ('007', 'Adana')"); other.commit();
  db.attach('geo', 'geo.db', other.toBytes());
  assert.equal(db.value('SELECT n FROM p JOIN geo.city USING (zip)'), 'Adana');
  const name = db.tableNames().find(n => n.includes('city')), page = db.browse(name);
  assert.equal(Database.label(name), 'geo.city');
  db.updateCell(page.info, page.keys[0], 'n', 'Mersin'); db.undo(); db.redo(); db.commit();
  assert.equal(new Database(SQL, db.attached[0].source.toBytes()).value('SELECT n FROM city'), 'Mersin');
  db.detach('geo'); assert.equal(db.tableNames().length, 1);
});

test('SQLCipher: files travel both ways between LiteBench and the real SQLCipher', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-')), py = code => execFileSync('python3', ['-c', code], { cwd: dir, encoding: 'utf8' }).trim();
  try { py('import sqlcipher3'); } catch { console.log('        (skipped: pip install sqlcipher3-binary)'); return; }
  const db = empty(); db.importSql(Sample.sql); db.commit(); db.setPragma('user_version', 5);
  const ready = db.withReserve(80, 4096);
  assert.equal(ready.dump(), db.dump()); assert.equal(ready.value('PRAGMA integrity_check'), 'ok');
  fs.writeFileSync(path.join(dir, 'ours.db'), await Cipher.encrypt(ready.toBytes(), 'şifre 1'));
  assert.equal(py(`import sqlcipher3 as s
c=s.connect('ours.db');c.execute("PRAGMA key='şifre 1'")
print(c.execute('PRAGMA integrity_check').fetchone()[0], c.execute('SELECT count(*) FROM loans').fetchone()[0], c.execute('PRAGMA user_version').fetchone()[0], c.execute('PRAGMA cipher_integrity_check').fetchall())`), 'ok 420 5 []');
  for (const version of [4, 3]) {
    py(`import sqlcipher3 as s
c=s.connect('theirs${version}.db');c.execute("PRAGMA key='abc'");c.execute('PRAGMA cipher_compatibility=${version}')
c.execute('CREATE TABLE t(a)');c.executemany('INSERT INTO t VALUES (?)',[('x'*i,) for i in range(300)]);c.commit()`);
    const file = new Uint8Array(fs.readFileSync(path.join(dir, `theirs${version}.db`)));
    const { bytes, options } = await Cipher.decrypt(file, 'abc');
    const back = new Database(SQL, bytes);
    assert.equal(options.version, version); assert.equal(back.value('SELECT sum(length(a)) FROM t'), 44850n); assert.equal(back.value('PRAGMA integrity_check'), 'ok');
    assert.equal((await Cipher.decrypt(await Cipher.encrypt(back.toBytes(), 'abc', options), 'abc')).options.version, version);
    await assert.rejects(Cipher.decrypt(file, 'wrong'), /Wrong password/);
  }
});

test('SQLCipher: settings of the user work both ways with the real SQLCipher', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-')), py = code => execFileSync('python3', ['-c', code], { cwd: dir, encoding: 'utf8' }).trim();
  try { py('import sqlcipher3'); } catch { console.log('        (skipped: pip install sqlcipher3-binary)'); return; }
  const key = `x'${'0123456789abcdef'.repeat(6)}'`, name = h => h.replace('-', '');
  for (const [password, o] of [
    ['gizli', { pageSize: 8192, iterations: 12345, macHash: 'SHA-256', hash: 'SHA-1', header: 0 }],
    ['gizli', { pageSize: 1024, iterations: 1000, macHash: 'SHA-1', hash: 'SHA-256', header: 0 }],
    [key, { pageSize: 4096, iterations: 256000, macHash: 'SHA-512', hash: 'SHA-512', header: 32 }],
    [key, { pageSize: 4096, iterations: 256000, macHash: 'SHA-512', hash: 'SHA-512', header: 96 }]]) {
    const options = { version: 'custom', ...o }, open = file => `import sqlcipher3 as s
c=s.connect('${file}');c.execute('''PRAGMA key="${password}"''')
c.execute('PRAGMA cipher_page_size=${o.pageSize}');c.execute('PRAGMA kdf_iter=${o.iterations}');c.execute('PRAGMA cipher_hmac_algorithm=HMAC_${name(o.macHash)}');c.execute('PRAGMA cipher_kdf_algorithm=PBKDF2_HMAC_${name(o.hash)}');c.execute('PRAGMA cipher_plaintext_header_size=${o.header}')
`;
    const v = Cipher.settings(options), db = empty(); db.importSql(Sample.sql); db.commit();
    const ours = await Cipher.encrypt(db.withReserve(v.reserve, v.pageSize).toBytes(), password, options);
    assert.equal(Cipher.isPlain(ours), false);
    fs.writeFileSync(path.join(dir, 'ours.db'), ours);
    assert.equal(py(open('ours.db') + "print(c.execute('PRAGMA integrity_check').fetchone()[0], c.execute('SELECT count(*) FROM loans').fetchone()[0], c.execute('PRAGMA cipher_integrity_check').fetchall())"), 'ok 420 []', JSON.stringify(o));
    py(open('theirs.db') + "c.execute('CREATE TABLE t(a)');c.executemany('INSERT INTO t VALUES (?)',[('x'*i,) for i in range(300)]);c.commit()");
    const { bytes, options: found } = await Cipher.decrypt(new Uint8Array(fs.readFileSync(path.join(dir, 'theirs.db'))), password, options), back = new Database(SQL, bytes);
    assert.equal(back.value('SELECT sum(length(a)) FROM t'), 44850n); assert.equal(back.value('PRAGMA integrity_check'), 'ok');
    assert.equal(new Database(SQL, (await Cipher.decrypt(await Cipher.encrypt(back.toBytes(), password, found), password, found)).bytes).value('SELECT count(*) FROM t'), 300n);
    await assert.rejects(Cipher.decrypt(ours, password), /Wrong password|plaintext header/);
    fs.rmSync(path.join(dir, 'theirs.db'));
  }
  assert.throws(() => Cipher.settings({ version: 'custom', pageSize: 4096, iterations: 10, hash: 'SHA-512', header: 20 }), /plaintext header/);
  assert.throws(() => Cipher.settings({ version: 'custom', pageSize: 5000, iterations: 10, hash: 'SHA-512' }), /page size/);
  await assert.rejects(Cipher.encrypt(new Uint8Array(4096).fill(80), 'gizli', { version: 'custom', pageSize: 4096, iterations: 10, hash: 'SHA-512', header: 32 }), /salt/);
  const old = empty(); old.importSql('CREATE TABLE t(a); INSERT INTO t VALUES (7);'); old.commit();
  const two = await Cipher.decrypt(await Cipher.encrypt(old.withReserve(48, 1024).toBytes(), 'abc', { version: 2 }), 'abc');
  assert.equal(two.options.version, 2); assert.equal(new Database(SQL, two.bytes).value('SELECT a FROM t'), 7n);
});

test('an SQL export can replace the tables that exist already', () => {
  const db = empty(); db.importSql('CREATE TABLE a(x); INSERT INTO a VALUES (1); CREATE VIEW v AS SELECT * FROM a;'); db.commit();
  const script = db.dump({ drop: true });
  db.importSql('DELETE FROM a; INSERT INTO a VALUES (5), (6);'); db.importSql(script);
  assert.equal(db.value('SELECT group_concat(x) FROM v'), '1');
});

test('Turkish: every text of the program is translated, with the same values in it', () => {
  const Lang = require('../js/i18n.js'), Turkish = require('../js/tr.js'), dir = path.join(__dirname, '..', 'js');
  for (const file of fs.readdirSync(dir).filter(f => !['tr.js', 'i18n.js'].includes(f))) {
    for (const [, text] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/\bT\('((?:[^'\\]|\\.)*)'\)/g)) assert.ok(new Function(`return '${text}'`)() in Turkish, `${file}: ${text}`);
  }
  const holes = s => [...new Set(s.match(/\{\d\}/g))].sort().join();
  for (const [en, tr] of Object.entries(Turkish)) if (!/pending \{1\}|that \{2\} not/.test(en)) assert.equal(holes(tr), holes(en), en);
  try {
    Lang.use('tr', Turkish);
    assert.equal(T('Open'), 'Aç'); assert.equal(T`Delete ${'a'} from ${'b'}`, 'b tablosundan a sil'); assert.equal(T('not in the list'), 'not in the list'); assert.equal(T`${'$1'} rows`, '$1 satır');
  } finally { Lang.use('en', null); }
  assert.equal(T`Delete ${'a'} from ${'b'}`, 'Delete a from b');
});

test('regular expressions in filters and SQL, conditional format rules', () => {
  const db = people();
  assert.equal(db.browse('p', { filters: { name: '/^[AE]/' } }).total, 2);
  assert.equal(db.browse('p', { anywhere: '34' }).total, 2);
  assert.equal(db.value("SELECT count(*) FROM p WHERE name REGEXP '^A'"), 1n);
  assert.equal(db.browse('p', { display: { name: 'upper(%1)' } }).shown[0].name, 'ADA');
  for (const [rule, v, want] of [['>5', 10n, true], ['>5', 4.5, false], ['=NULL', null, true], ['5~10', 7n, true], ['a', 'BAC', true], ['<>x', 'x', false], ['/^b/', 'abc', false], ['', null, true]]) assert.equal(Database.matches(rule, v), want, rule);
});
test('import: conflicts, defaults and missing values', () => {
  const db = empty(); script(db, "CREATE TABLE t(id INTEGER PRIMARY KEY, a TEXT NOT NULL DEFAULT 'dflt', b TEXT)"); db.commit();
  const rows = [['1', 'x', ''], ['1', 'y', 'q'], ['2', '', 'z']];
  assert.equal(db.importRows('t', ['id', 'a', 'b'], rows, { conflict: 'IGNORE', emptyAs: 'default' }), 2);
  assert.deepEqual(db.query('SELECT * FROM t').rows, [[1n, 'x', null], [2n, 'dflt', 'z']]); db.revert();
  db.importRows('t', ['id', 'a', 'b'], rows, { conflict: 'REPLACE', emptyAs: 'text' }); assert.equal(db.value('SELECT a FROM t WHERE id = 1'), 'y');
  assert.throws(() => db.importRows('t', ['id', 'a', 'b'], [['9', '', '']], { failOnMissing: true }), /missing/);
});
test('SQL export options', () => {
  const db = people(), d = o => db.dump(o);
  assert.ok(!d({ data: false }).includes('INSERT')); assert.ok(!d({ schema: false }).includes('CREATE'));
  assert.match(d({ multi: 10, names: false }), /INSERT INTO "p" VALUES\n\(1.*\n\(2/); assert.match(d({ ifNotExists: true }), /CREATE TABLE IF NOT EXISTS p/);
});

test('compare: every difference is found, and the patch really produces the other database', () => {
  const a = empty(); a.importSql(Sample.sql); a.commit();
  const b = new Database(SQL, a.toBytes());
  script(b, `UPDATE members SET name = 'X', phone = NULL WHERE id = 3; DELETE FROM loans WHERE id < 4; INSERT INTO authors(name) VALUES ('New');
    CREATE TABLE extra(a, b); INSERT INTO extra VALUES (1, 'it''s'); DROP VIEW open_loans; CREATE INDEX i2 ON books(year)`); b.commit();
  const d = Analysis.compare(a, b), t = n => d.tables.find(x => x.name === n);
  assert.equal(t('members').changed[0].cells.length, 2); assert.equal(t('loans').removed.length, 3); assert.equal(t('authors').added.length, 1);
  assert.deepEqual(d.schema.map(s => s.change + ' ' + s.name).sort(), ['added extra', 'added i2', 'removed open_loans']);
  a.importSql(Analysis.patch(d)); a.commit();
  const rest = Analysis.compare(a, b); assert.equal(rest.schema.length, 0); assert.deepEqual(rest.tables.map(x => x.name).filter(n => n !== 'sqlite_sequence'), []);
});
test('index advice names an index that SQLite uses, and changes nothing', () => {
  const db = empty(); db.importSql(Sample.sql); db.commit(); db.unsaved = false; const before = db.dump();
  const r = Analysis.adviseIndexes(db, "SELECT * FROM members WHERE phone = '0555 000 0009'");
  assert.deepEqual(r.indexes.map(i => i.table + '.' + i.column), ['members.phone']);
  assert.equal(db.dump(), before); assert.ok(!db.pending && !db.unsaved);
  assert.equal(Analysis.adviseIndexes(db, 'SELECT * FROM loans WHERE id = 5').indexes.length, 0);
});
test('data quality warnings', () => {
  const db = empty(); script(db, "CREATE TABLE q(city TEXT, n INTEGER, num TEXT); INSERT INTO q VALUES ('İzmir',1,'9'),('izmir ',2,'10'),('Bursa','x','11')");
  const p = Analysis.profile(db, 'q'), w = i => p.columns[i].warnings.join(' ');
  assert.match(w(0), /space/); assert.match(w(0), /differ/); assert.match(w(1), /mixed/); assert.match(w(2), /10 before 9/); assert.match(p.warnings.join(), /no primary key/);
});
test('search everywhere ignores case and accents', () => {
  const db = empty(); db.importSql(Sample.sql);
  assert.ok(Analysis.search(db, 'yasar kemal').some(r => r.table === 'authors' && r.column === 'name' && r.count === 1));
});
test('sample rows respect the rules of the table', () => {
  const db = empty(); db.importSql(Sample.sql); db.commit();
  for (const t of ['authors', 'books', 'members', 'loans']) assert.equal(Analysis.addSampleRows(db, t, 50), 50);
  assert.equal(db.query('PRAGMA foreign_key_check').rows.length, 0); db.commit();
  const e = empty(); script(e, 'CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(a INTEGER NOT NULL REFERENCES a(id))');
  assert.throws(() => Analysis.addSampleRows(e, 'b', 1), /Fill the table a first/);
});
test('practice: every solution is accepted and leaves the data as it was', async () => {
  const dbs = Practice.databases(SQL), before = dbs.map(db => JSON.stringify(Practice.state(db).map(t => t.map(Practice.key))));
  for (const e of Practice.EXERCISES) {
    assert.equal((await Practice.check(dbs, e, e.solution)).message, 'Right!', e.id);
    if (e.change) continue;
    for (const db of dbs) {
      const { rows } = db.query(e.solution);
      assert.ok(rows.length && rows[0].length === e.columns.length, e.id);
      if (e.ordered !== undefined) assert.equal(new Set(rows.map(r => r[e.ordered])).size, rows.length, e.id);      // otherwise two orders would be right
    }
  }
  assert.deepEqual(dbs.map(db => JSON.stringify(Practice.state(db).map(t => t.map(Practice.key)))), before);
  assert.equal(new Set(Practice.EXERCISES.map(e => e.id)).size, Practice.EXERCISES.length);
});
test('practice: other right answers are accepted, wrong ones are explained', async () => {
  const dbs = Practice.databases(SQL), check = async (id, sql) => (await Practice.check(dbs, Practice.EXERCISES.find(e => e.id === id), sql)).message;
  assert.equal(await check('never-lent', 'SELECT title AS x FROM books WHERE id NOT IN (SELECT book_id FROM loans) ORDER BY 1 DESC;'), 'Right!');
  assert.equal(await check('top-member', 'WITH c AS (SELECT member_id, count(*) n FROM loans GROUP BY 1) SELECT name, n FROM c JOIN members ON id = member_id WHERE n = (SELECT max(n) FROM c)'), 'Right!');
  assert.equal(await check('add-author', "INSERT INTO authors VALUES (777, 'Elif Şafak', 'Türkiye', 1971)"), 'Right!');
  assert.match(await check('never-lent', "SELECT 'Frankenstein'"), /other rows/);
  assert.match(await check('the-titles', "SELECT title FROM books WHERE title LIKE 'The%'"), /other rows/);
  assert.match(await check('all-books', 'SELECT year, title FROM books'), /columns are in another order/);
  assert.match(await check('all-books', 'SELECT title FROM books'), /1 column, but it should have 2/);
  assert.match(await check('all-books', 'SELECT title, year FROM books LIMIT 3'), /3 rows, but it should have 31/);
  assert.match(await check('all-books', 'SELECT title, copies FROM books'), /should be different/);
  assert.match(await check('oldest', 'SELECT * FROM (SELECT title, year FROM books ORDER BY year LIMIT 5) ORDER BY year DESC'), /not sorted/);
  assert.match(await check('delete-loans', 'DELETE FROM loans'), /loans has 0 rows/);
  assert.match(await check('more-copies', 'UPDATE books SET copies = copies + 1'), /table books/);
});
test('practice: answers that are not allowed change nothing', async () => {
  const dbs = Practice.databases(SQL), e = id => Practice.EXERCISES.find(x => x.id === id);
  for (const [id, sql] of [['all-books', ''], ['all-books', 'DELETE FROM loans'], ['all-books', 'WITH x AS (SELECT 1) DELETE FROM loans'], ['all-books', 'SELECT 1; SELECT 2'], ['more-copies', 'DROP TABLE loans'], ['more-copies', 'PRAGMA foreign_keys = 0'], ['more-copies', 'SELECT 1']])
    assert.equal((await Practice.check(dbs, e(id), sql)).ok, false, sql);
  await assert.rejects(Practice.check(dbs, e('all-books'), 'SELECT titel FROM books'), /no such column/);
  await assert.rejects(Practice.check(dbs, e('more-copies'), 'DELETE FROM loans; UPDATE books SET copies = -1'), /CHECK/);
  assert.equal(dbs[0].value('SELECT count(*) FROM loans'), 420n); assert.ok(!dbs.some(db => db.pending));
});
test('errors are explained', () => {
  const db = people();
  assert.match(Analysis.explain(db, 'no such column: nmae'), /name/); assert.match(Analysis.explain(db, 'no such table: qqqqqq'), /Structure/);
  assert.match(Analysis.explain(db, 'NOT NULL constraint failed: p.name'), /needs a value/);
});
test('documentation lists tables and links', () => {
  const db = empty(); db.importSql(Sample.sql); assert.match(Analysis.documentation(db), /\| author_id \| INTEGER \|  \| yes \|  \| authors\.id \|/);
});

require('../vendor/sql-wasm-inline.js')({ useOldExtensionFunctions: false }).then(async lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 4).join('\n        ')); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
});
