/* Run with:  node tests/templates.test.js      Builds every template of js/templates.js and checks its design. */
const assert = require('node:assert/strict');
const Database = require('../js/database.js'), Analysis = require('../js/analysis.js'), Ddl = require('../js/ddl.js'), SqlText = require('../js/sqltext.js');
const Templates = require('../js/templates.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
let SQL;
const count = (db, name) => Number(db.value(`SELECT count(*) FROM ${SqlText.ident(name)}`));
const names = (db, type) => db.objects().filter(o => o.type === type).map(o => o.name);
const template = id => Templates.LIST.find(t => t.id === id);

test('ids and file names are unique, every text is there', () => {
  for (const key of ['id', 'name', 'file']) assert.equal(new Set(Templates.LIST.map(t => t[key])).size, Templates.LIST.length);
  for (const t of Templates.LIST) { assert.match(t.file, /^[a-z_]+\.db$/); assert.ok(t.about && t.shows && t.schema && t.rows); }
});

for (const t of Templates.LIST) for (const rows of [true, false]) test(`${t.id}, ${rows ? 'with' : 'without'} example rows`, () => {
  const db = Templates.make(SQL, t, rows);
  assert.equal(db.name, t.file); assert.ok(!db.pending && !db.unsaved);
  assert.deepEqual(db.query('PRAGMA foreign_key_check').rows, []);
  assert.deepEqual(db.query('PRAGMA integrity_check').rows, [['ok']]);
  const tables = names(db, 'table'), views = names(db, 'view');
  assert.ok(tables.length >= 3 && views.length >= 1);
  for (const n of tables) {
    assert.match(n, /^[a-z]+(_[a-z]+)*$/);
    assert.equal(count(db, n) > 0, rows, `rows in ${n}`);
    const info = db.describe(n);
    assert.ok(info.columns.some(c => c.pk), `${n} has a primary key`);
    const def = Ddl.parse(db.objects().find(o => o.type === 'table' && o.name === n).sql);       // the Modify Table dialog can open it
    assert.deepEqual(def.fields.map(f => f.name), info.columns.map(c => c.name));
    const leading = db.query('SELECT (SELECT name FROM pragma_index_info(l.name) WHERE seqno = 0) FROM pragma_index_list(?) l', [n]).rows.flat();
    for (const [column, onDelete] of db.query('SELECT "from", on_delete FROM pragma_foreign_key_list(?)', [n]).rows) {
      assert.ok(leading.includes(column), `${n}.${column} has an index`);
      assert.notEqual(onDelete, 'NO ACTION', `${n}.${column} says what happens on delete`);
    }
  }
  for (const v of views) { const r = db.query(`SELECT * FROM ${SqlText.ident(v)}`); assert.equal(r.rows.length > 0, rows, `rows in view ${v}`); }

  const dump = db.dump(), copy = new Database(SQL);
  copy.importSql(dump); copy.commit();
  assert.equal(copy.dump(), dump);
  const diff = Analysis.compare(db, copy);
  assert.deepEqual(diff.schema, []);
  assert.ok(diff.tables.every(x => !x.added.length && !x.removed.length && !x.changed.length));
});

test('the outline shows the tables and relations of the schema', () => {
  const o = Templates.outline(SQL, template('shop'));
  assert.deepEqual(o.tables, ['customers', 'products', 'orders', 'order_lines', 'price_changes']);
  assert.deepEqual(o.links.map(l => `${l.table}.${l.column} ${l.to} ${l.onDelete}`), ['orders.customer_id customers RESTRICT', 'order_lines.order_id orders CASCADE', 'order_lines.product_id products RESTRICT', 'price_changes.product_id products CASCADE']);
  for (const t of Templates.LIST) for (const l of Templates.outline(SQL, t).links) assert.ok(Templates.rule(l), `words for ${l.onDelete}`);
});
test('shop: a new price is written down, a customer with orders stays', () => {
  const db = Templates.make(SQL, template('shop')), before = count(db, 'price_changes');
  db.query('UPDATE products SET price_cents = price_cents WHERE id = 2'); assert.equal(count(db, 'price_changes'), before);
  db.query('UPDATE products SET price_cents = 70000 WHERE id = 2'); assert.equal(count(db, 'price_changes'), before + 1);
  assert.throws(() => db.query('DELETE FROM customers WHERE id = 1'), /FOREIGN KEY/);
  assert.equal(db.value('SELECT total FROM order_totals WHERE order_id = 1'), 970);
  // the newest price in the log is the price of the product, and orders use the price of their day
  assert.equal(db.value(`SELECT count(*) FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
    WHERE p.id <> 2 AND l.unit_price_cents <> coalesce((SELECT old_price_cents FROM price_changes c WHERE c.product_id = p.id AND c.changed_at > o.ordered_on ORDER BY changed_at LIMIT 1), p.price_cents)`), 0n);
});
test('blog: editing a post sets updated_at, deleting it takes its comments along', () => {
  const db = Templates.make(SQL, template('blog'));
  db.query("UPDATE posts SET body = 'new' WHERE id = 1"); assert.notEqual(db.value('SELECT updated_at FROM posts WHERE id = 1'), '2026-02-06 09:00:00');
  db.query('DELETE FROM posts WHERE id = 1'); assert.equal(db.value('SELECT count(*) FROM comments WHERE post_id = 1'), 0n);
  assert.equal(db.value('SELECT count(*) FROM comments c JOIN comments a ON a.id = c.answers_id WHERE a.post_id <> c.post_id'), 0n);
});
test('inventory: no more can be taken out than there is', () => {
  const db = Templates.make(SQL, template('inventory')), take = n => db.query("INSERT INTO movements (item_id, location_id, quantity, reason) VALUES (4, 3, ?, 'use')", [n]);
  assert.throws(() => take(-2), /not enough/); take(-1);
  assert.deepEqual(db.query('SELECT code FROM items_to_order').rows.flat(), ['BUL-E27', 'CLN-GLS']);
});
test('club: a full event refuses another member', () => {
  const db = Templates.make(SQL, template('club')), join = e => db.query('INSERT INTO registrations (event_id, member_id) VALUES (?, 5)', [e]);
  assert.throws(() => join(2), /full/); join(3);
});
test('school and budget: rules and sums', () => {
  const s = Templates.make(SQL, template('school'));
  assert.throws(() => s.query("INSERT INTO grades (enrolment_id, exam, points) VALUES (13, 'final', 101)"), /CHECK/);
  assert.throws(() => s.query('INSERT INTO enrolments (student_id, course_id) VALUES (1, 1)'), /UNIQUE/);
  assert.throws(() => s.query("UPDATE students SET born_on = '12.04.2007' WHERE id = 1"), /CHECK/);
  s.query('DELETE FROM teachers WHERE id = 1'); assert.equal(s.value('SELECT count(*) FROM courses WHERE teacher_id IS NULL'), 3n);
  const b = Templates.make(SQL, template('budget'));
  assert.deepEqual(b.query("SELECT category FROM monthly_spending WHERE month = '2026-03' AND over_limit").rows, [['Eating out']]);
  assert.equal(b.value("SELECT balance FROM account_balances WHERE account = 'Wallet'"), 3130);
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
