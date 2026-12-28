/* Run with:  node tests/practiceset.test.js      Tests of the exercise sets for teachers (no browser needed). */
const assert = require('node:assert/strict');
const PracticeSet = require('../js/practiceset.js'), Database = globalThis.Database, Practice = globalThis.Practice, SqlText = globalThis.SqlText, Csv = require('../js/csv.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

let SQL;
const SHOP = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, city TEXT, postcode TEXT, since TEXT);
  CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL CHECK (price > 0), stock INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products (id), amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 9), ordered_on TEXT NOT NULL, sent_on TEXT, changed_at TEXT DEFAULT CURRENT_TIMESTAMP, CHECK (sent_on >= ordered_on));
  CREATE TABLE tags (product_id INTEGER REFERENCES products (id), tag TEXT, PRIMARY KEY (product_id, tag)) WITHOUT ROWID;
  CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT, boss_id INTEGER REFERENCES staff (id));`;
/** A small shop. Every rule that a teacher may rely on is in it, declared or not: a city has one postcode, nothing is sent before it is ordered. */
const shop = () => {
  const db = new Database(SQL, null, 'shop.db'), cities = [['Ankara', '06'], ['İzmir', '35'], ['Bursa', '16'], ['Adana', '01']], day = n => new Date(Date.UTC(2026, 0, 1) + n * 864e5).toISOString().slice(0, 10);
  const rows = (table, n, f) => Array.from({ length: n }, (_, i) => `INSERT INTO ${table} VALUES (${f(i).map(SqlText.literal).join(', ')});`).join('\n'), n = v => BigInt(v);
  db.importSql(SHOP + rows('customers', 16, i => [n(i + 1), 'Customer ' + String.fromCharCode(65 + i), ...cities[i * 7 % 4], day(i * 5)]) + rows('products', 12, i => [n(i + 1), 'Product ' + (i + 1), 2.5 + i * 3 % 17, n(i * 5 % 11)])
    + rows('orders', 60, i => [n(i + 1), n(1 + i * 5 % 16), n(1 + (i * 7 + (i / 5 | 0)) % 12), n(1 + i % 9), day(i * 3 % 50), i % 4 ? day(i * 3 % 50 + i % 6) : null, '2026-01-01 10:00:00']) + rows('tags', 18, i => [n(1 + i % 12), 'tag' + i % 5]) + rows('staff', 9, i => [n(i + 1), 'Person ' + i, i ? n(1 + (i - 1) / 2 | 0) : null]));
  db.commit();
  return db.toBytes();
};
let count = 0;
const ex = (title, solution, more = {}) => { const change = PracticeSet.changes(solution); return PracticeSet.exercise({ id: 'e-test' + ++count, title, task: title, solution, columns: change ? undefined : more.columns || ['a'], ...more }, 1); };
const EXERCISES = () => [
  ex('In Ankara', "SELECT name FROM customers WHERE city = 'Ankara'"), ex('Number of orders', 'SELECT count(*) FROM orders'), ex('Cities', 'SELECT DISTINCT city FROM customers'),
  ex('Most expensive', 'SELECT name, price FROM products ORDER BY price DESC, name LIMIT 3', { columns: ['name', 'price'], ordered: true }), ex('Fill the shelves', 'UPDATE products SET stock = stock + 10 WHERE stock < 3')
];
const make = async () => { const bytes = shop(), exercises = EXERCISES(); return { id: 's-shop1', title: 'Shop', name: 'shop.db', solutions: false, derived: true, exercises, databases: [bytes, await PracticeSet.second(SQL, bytes, exercises)] }; };
const open = set => set.databases.map(b => PracticeSet.open(SQL, b));
const check = async (dbs, e, sql) => Practice.check(dbs, PracticeSet.ready(e, dbs[0]), sql);
const file = p => new TextEncoder().encode(typeof p === 'string' ? p : JSON.stringify(p));

test('a set from a small database: every solution is right and typed-in answers fail', async () => {
  const set = await make(), dbs = open(set);
  for (const e of set.exercises) {
    const r = await PracticeSet.examine(dbs, e);
    assert.deepEqual(r, { error: '', warnings: [], tells: true }, e.title);
    assert.equal((await check(dbs, e, e.solution)).message, 'Right!');
    if (e.change) continue;
    const typed = 'VALUES ' + dbs[0].query(e.solution).rows.map(row => `(${row.map(SqlText.literal).join(', ')})`).join(', ');
    assert.equal((await check(dbs.slice(0, 1), e, typed)).ok, true, 'fits the first database: ' + e.title);
    assert.match((await check(dbs, e, typed)).message, /other rows/, e.title);
  }
  const ids = dbs[0].query('SELECT id FROM products WHERE stock < 3').rows.join(), update = set.exercises[4];
  assert.match((await check(dbs, update, `UPDATE products SET stock = stock + 10 WHERE id IN (${ids})`)).message, /other rows/);
  const names = dbs[0].query("SELECT name FROM customers WHERE city = 'Ankara'").rows.map(r => SqlText.literal(r[0])).join();
  assert.match((await check(dbs, set.exercises[0], `SELECT name FROM customers WHERE name IN (${names})`)).message, /other rows/);
});
test('the derived database keeps every rule, declared or not', async () => {
  const bytes = shop(), original = PracticeSet.open(SQL, bytes);
  let made = 0;
  for (let seed = 1; seed <= 25; seed++) for (const options of [{}, { drop: 'value' }, { drop: 'value', move: false }]) {
    const next = PracticeSet.derive(SQL, bytes, seed, options);
    if (!next) continue;
    made++;
    const db = PracticeSet.open(SQL, next), v = sql => db.value(sql);
    PracticeSet.sameTables(original, db);
    assert.equal(v('PRAGMA integrity_check'), 'ok'); assert.equal(db.query('PRAGMA foreign_key_check').rows.length, 0);
    assert.equal(v('SELECT count(*) FROM orders WHERE sent_on < ordered_on'), 0n);
    assert.equal(v('SELECT count(*) FROM (SELECT city FROM customers GROUP BY city HAVING count(DISTINCT postcode) > 1)'), 0n, 'one postcode per city');
    assert.equal(v('SELECT count(*) FROM (SELECT name FROM products GROUP BY name HAVING count(*) > 1)'), 0n, 'no name twice');
    assert.equal(v('WITH RECURSIVE t(id, n) AS (SELECT id, 0 FROM staff WHERE boss_id IS NULL UNION ALL SELECT s.id, n + 1 FROM staff s JOIN t ON s.boss_id = t.id WHERE n < 50) SELECT count(*) - (SELECT count(*) FROM staff) FROM t'), 0n, 'the staff is still a tree');
    assert.equal(v('SELECT count(*) FROM customers WHERE id NOT IN (SELECT customer_id FROM orders)'), 0n, 'every customer has an order, as before');
    for (const t of ['customers', 'products', 'orders']) assert.ok(v(`SELECT count(*) FROM ${t}`) * 10n >= original.value(`SELECT count(*) FROM ${t}`) * 6n, t);
    db.close();
  }
  assert.ok(made > 40, String(made)); original.close();
});
test('undeclared links are kept, and hopeless databases give null', async () => {
  const db = new Database(SQL); db.importSql('CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT); CREATE TABLE pupil (id INTEGER PRIMARY KEY, name TEXT, class_id INTEGER);' + Array.from({ length: 6 }, (_, i) => `INSERT INTO class VALUES (${i + 1}, 'R${i}');`).join('') + Array.from({ length: 30 }, (_, i) => `INSERT INTO pupil VALUES (${i + 1}, 'P${i}', ${1 + i % 6});`).join('')); db.commit();
  for (let seed = 1; seed < 10; seed++) { const next = PracticeSet.derive(SQL, db.toBytes(), seed), d = PracticeSet.open(SQL, next); assert.equal(d.value('SELECT count(*) FROM pupil WHERE class_id NOT IN (SELECT id FROM class)'), 0n); d.close(); }
  const none = new Database(SQL); none.importSql('CREATE TABLE a (x)'); none.commit();
  assert.equal(PracticeSet.derive(SQL, none.toBytes(), 1), null); assert.equal(await PracticeSet.second(SQL, none.toBytes(), [ex('all', 'SELECT x FROM a')]), null);
});
test('the teacher is warned about exercises that cannot be judged well', async () => {
  const bytes = shop(), twice = [bytes, bytes].map(b => PracticeSet.open(SQL, b)), one = twice.slice(0, 1), look = async (dbs, ...a) => PracticeSet.examine(dbs, ex(...a));
  assert.match((await look(twice, 'same', 'SELECT name FROM products')).warnings.join(), /typed-in values would be accepted/);
  assert.equal((await look(one, 'same', 'SELECT name FROM products')).tells, null);
  assert.match((await look(one, 'ties', 'SELECT city, name FROM customers ORDER BY city', { columns: ['a', 'b'], ordered: true })).warnings.join(), /order is open/);
  assert.match((await look(one, 'cut', 'SELECT name FROM customers ORDER BY city LIMIT 2')).warnings.join(), /left to chance/);
  assert.match((await look(one, 'no order', 'SELECT name FROM customers LIMIT 2')).warnings.join(), /left to chance/);
  assert.match((await look(one, 'random', 'SELECT random()')).error, /another result each time/);
  assert.match((await look(one, 'wrong', 'SELECT nme FROM products')).error, /no such column/);
  assert.match((await look(one, 'nothing', 'DELETE FROM orders WHERE id = 999')).warnings.join(), /changes nothing/);
  assert.deepEqual((await look(twice, 'new row', "INSERT INTO products (name, price) VALUES ('Tea', 3)")).warnings, []);
});
test('answers that change data are judged on all tables', async () => {
  const set = await make(), dbs = open(set), before = dbs.map(db => JSON.stringify(PracticeSet.state(db, true).map(t => t.map(Practice.key)))), says = async (e, sql) => (await check(dbs, e, sql)).message;
  const add = ex('Add', "INSERT INTO orders (customer_id, product_id, amount, ordered_on) SELECT id, 1, 2, '2026-05-01' FROM customers WHERE id = 1");
  assert.equal(await says(add, add.solution), 'Right!');
  assert.equal(await says(add, "INSERT INTO orders (id, customer_id, product_id, amount, ordered_on) VALUES (900, 1, 1, 2, '2026-05-01')"), 'Right!', 'the id of a new row is free, the time of change is now');
  assert.match(await says({ ...add, ids: true }, "INSERT INTO orders (id, customer_id, product_id, amount, ordered_on) VALUES (900, 1, 1, 2, '2026-05-01')"), /table orders/);
  assert.match(await says(add, "INSERT INTO orders (customer_id, product_id, amount, ordered_on) VALUES (1, 1, 3, '2026-05-01')"), /table orders/);
  const remove = ex('Remove', "DELETE FROM customers WHERE city = 'Bursa'");
  assert.equal(await says(remove, "DELETE FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE city = 'Bursa'); DELETE FROM customers WHERE city = 'Bursa'"), 'Right!');
  assert.match(await says(remove, "DELETE FROM customers WHERE city = 'Bursa'; DELETE FROM tags WHERE product_id = 1"), /tags has/);
  assert.equal((await check(dbs, remove, 'DROP TABLE tags')).ok, false);
  assert.deepEqual(dbs.map(db => JSON.stringify(PracticeSet.state(db, true).map(t => t.map(Practice.key)))), before); assert.ok(!dbs.some(db => db.pending));
});
test('a set file round-trips and does not show the solutions at a glance', async () => {
  const set = await make(), text = PracticeSet.pack(set), back = PracticeSet.parse(SQL, file(text));
  assert.deepEqual(back, set);
  assert.ok(!text.includes('city =') && !text.includes('SELECT'));
  assert.equal(PracticeSet.unveil(PracticeSet.veil("SELECT 'Şeker ✓'")), "SELECT 'Şeker ✓'");
});
test('deleted rows do not travel with the file', () => {
  const db = new Database(SQL); db.importSql('CREATE TABLE a (x); CREATE TABLE b (y)'); db.importSql("INSERT INTO a VALUES ('very secret text')"); db.commit(); db.importSql('DELETE FROM a'); db.commit();
  const has = b => Buffer.from(b).includes('very secret text');
  assert.ok(!has(PracticeSet.clean(SQL, db.toBytes())));
});
test('malformed and oversized files are refused with a clear message', async () => {
  const set = await make(), good = JSON.parse(PracticeSet.pack(set)), no = (change, message) => { const p = structuredClone(good); assert.throws(() => PracticeSet.parse(SQL, file(change(p) ?? p)), message); };
  const solution = sql => p => { p.exercises[0].solution = PracticeSet.veil(sql); };
  no(() => 'hello', /not an exercise set/); no(() => '[]', /not an exercise set/); no(() => '{}', /not an exercise set/); no(p => { p.litebenchSet = 2; }, /newer version/);
  no(p => { p.id = '../x'; }, /id of the set/); no(p => { p.exercises = []; }, /no exercises/); no(p => { p.exercises = Array(201).fill(p.exercises[0]); }, /more than 200/);
  no(p => { p.title = { toString: 1 }; }, /not text/); no(p => { p.exercises[1].title = ' '; }, /Exercise 2: the title is missing/); no(p => { p.exercises[0].task = 'x'.repeat(5000); }, /longer than 4000/);
  no(p => { p.exercises[0].id = 'constructor'; }, /id is not valid/); no(p => { p.exercises[1].id = p.exercises[0].id; }, /same id/); no(p => { p.exercises[0].columns = 'name'; }, /list of columns/); no(p => { p.exercises[2] = null; }, /Exercise 3/); no(p => { p.exercises[0].solution = '%%'; }, /cannot be read/);
  for (const sql of ["ATTACH DATABASE 'x' AS y", 'DROP TABLE orders', 'PRAGMA foreign_keys = OFF', "VACUUM INTO 'x'"]) no(solution(sql), /must be a SELECT/);
  no(solution('SELECT 1; SELECT 2'), /one statement/);
  no(p => { p.databases = []; }, /database of the set is missing/); no(p => { p.databases[0] = btoa('not a database at all'.repeat(100)); }, /damaged/); no(p => { p.databases[0] = '***'; }, /damaged/); no(p => { p.databases[0] = p.databases[0].slice(0, 8000); }, /damaged/);
  const other = new Database(SQL); other.importSql('CREATE TABLE orders (id)'); other.commit(); no(p => { p.databases[1] = PracticeSet.toBase64(other.toBytes()); }, /second database has no table/);
  no(p => { p.databases[0] = 'A'.repeat(27e6); }, /larger than 20 MB/);
  assert.throws(() => PracticeSet.parse(SQL, new Uint8Array(60e6 + 1)), /larger than 60 MB/);
  const extra = structuredClone(good); extra.exercises[0].state = 'x'; extra.exercises[0].answer = 'x'; extra.functions = { f: 'alert(1)' };
  assert.deepEqual(Object.keys(PracticeSet.parse(SQL, file(extra))).sort(), Object.keys(set).sort()); assert.equal(PracticeSet.parse(SQL, file(extra)).exercises[0].answer, undefined);
});
test('progress of each set is separate, and a result file round-trips', async () => {
  const set = await make(), [a, b, c] = set.exercises, one = PracticeSet.progress(), two = PracticeSet.progress(), at = new Date('2026-03-01T10:00:00Z');
  PracticeSet.note(one, a.id, 'SELECT 1', false, at); PracticeSet.note(one, a.id, '  ', false, at); PracticeSet.note(one, a.id, 'SELECT name', true, at); PracticeSet.note(one, a.id, 'SELECT later', true); PracticeSet.note(one, b.id, 'SELECT 0', false);
  assert.deepEqual(two, PracticeSet.progress()); assert.equal(one.tries[a.id], 2);
  const r = PracticeSet.result(set, one, { id: 'p-1', name: '=Ada' }, at), back = PracticeSet.parseResult(file(r));
  assert.deepEqual({ litebenchResult: 1, ...back }, r);
  assert.deepEqual(r.exercises[0], { id: a.id, title: a.title, solved: true, tries: 2, first: at.toISOString(), answer: 'SELECT name', solutionShown: false });
  assert.match(PracticeSet.summary(r), /1 of 5 solved[\s\S]*1\. In Ankara: solved, 2 attempts[\s\S]*SELECT name[\s\S]*2\. Number of orders: not solved, 1 attempt\n3\. Cities: not tried/);
  const newer = PracticeSet.result(set, two, { id: 'p-1', name: '=Ada' }, new Date('2026-03-02')), other = PracticeSet.result(set, two, { id: 'p-2', name: 'Bo' }, at);
  const list = [r, newer, other, r].reduce(PracticeSet.addResult, []);
  assert.deepEqual(list.map(x => x.saved.slice(8, 10)).sort(), ['01', '02']);
  const rows = Csv.parse(PracticeSet.csv([r, other])); assert.equal(rows[1][0], "'=Ada"); assert.deepEqual(rows[1].slice(3, 8), ['yes', '2', at.toISOString(), 'SELECT name', 'no']); assert.equal(rows[2][3], 'no'); assert.equal(rows[0].length, 3 + 5 * set.exercises.length); void c;
  for (const [change, message] of [[p => { p.exercises[0].tries = -1; }, /attempts/], [p => { p.saved = 'x'; }, /time/], [p => { p.student.name = ''; }, /name of the student/], [p => { delete p.litebenchResult; }, /not a result file/]]) { const p = structuredClone(r); change(p); assert.throws(() => PracticeSet.parseResult(file(p)), message); }
});

require('../vendor/sql-wasm-inline.js')({ useOldExtensionFunctions: false }).then(async lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 14).join('\n        ')); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
});
