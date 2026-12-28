/* Run with:  node tests/summary.test.js      The column summary, without a browser.
   node tests/summary.test.js --speed         also measures it on a million rows. */
const assert = require('node:assert/strict');
const SqlText = require('../js/sqltext.js'), Database = require('../js/database.js'), Summary = require('../js/summary.js'), Sample = require('../js/sample.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

let SQL;
const make = sql => { const db = new Database(SQL); db.importSql(sql); db.commit(); return db; };
const top = r => r.top.map(t => [t.value, t.n]);
/** Every value and every bar must have a filter that finds exactly as many rows as the summary says. */
const checkFilters = (db, table, column, r) => {
  const items = [...r.top.map(t => [Summary.choice(column, t), t.n]), ...(r.nulls ? [[Summary.choice(column, { value: null }), r.nulls]] : []),
    ...(r.numbers?.bars || []).filter(b => b.n).map(b => [Summary.choice(column, b, 'numbers'), b.n]), ...(r.dates?.bars || []).filter(b => b.n).map(b => [Summary.choice(column, b, 'dates'), b.n])];
  for (const [choice, n] of items) {
    const text = Summary.filterFor(db, table, column, choice);
    assert.notEqual(text, null, `no filter for ${JSON.stringify(choice.texts)}`);
    assert.equal(db.browse(table, { filters: { [column]: text } }).total, n, text);
  }
  return items.length;
};

const small = () => make(`CREATE TABLE t (id INTEGER PRIMARY KEY, city TEXT, n INTEGER, x REAL, big INTEGER, day TEXT, any, pic BLOB);
  INSERT INTO t VALUES (1,'İzmir',3,0.5,9007199254740993,'2026-01-31','5',x'0102'), (2,'izmir',7,1.5,9007199254740992,'2026-01-31',7,x''),
  (3,'Şırnak',7,2.5,9007199254740993,'2026-02-01',7.0,NULL), (4,NULL,12,NULL,-9223372036854775808,'2026-04-15','NULL',x'010203'),
  (5,'',NULL,1e-7,9223372036854775807,NULL,2.25,NULL), (6,'İzmir',40,2.0,NULL,'2026-04-30',NULL,NULL)`);

test('text: empty values, different values, lengths, Turkish letters', async () => {
  const db = small(), r = await Summary.read(db, 't', 'city');
  assert.deepEqual([r.rows, r.nulls, r.empty, r.distinct], [6, 1, 1, 4]);
  assert.deepEqual(top(r), [['İzmir', 2], ['', 1], ['izmir', 1], ['Şırnak', 1]]);
  assert.deepEqual([r.text.min, r.text.max, r.numbers, r.dates, r.parts.length], [5, 6, null, null, 1]);
  assert.equal(checkFilters(db, 't', 'city', r), 5);
});
test('numbers: range, average, median, bars without gaps or overlaps', async () => {
  const db = small(), r = await Summary.read(db, 't', 'n');
  assert.deepEqual([r.numbers.n, r.numbers.min, r.numbers.max, r.numbers.avg, r.numbers.median], [5, 3n, 40n, 13.8, 7n]);
  assert.equal(r.numbers.bars.reduce((a, b) => a + b.n, 0), 5);
  checkFilters(db, 't', 'n', r);
  const x = await Summary.read(db, 't', 'x');
  assert.deepEqual([x.numbers.min, x.numbers.max, x.numbers.median], [1e-7, 2.5, 1.5]);
  assert.equal(x.numbers.bars.reduce((a, b) => a + b.n, 0), 5);
  checkFilters(db, 't', 'x', x);
});
test('64-bit integers keep every digit', async () => {
  const db = small(), r = await Summary.read(db, 't', 'big');
  assert.deepEqual(top(r)[0], [9007199254740993n, 2]);
  assert.deepEqual([r.numbers.min, r.numbers.max, r.numbers.median, r.distinct], [-9223372036854775808n, 9223372036854775807n, 9007199254740993n, 4]);
  checkFilters(db, 't', 'big', r);
});
test('dates: per month, per year, and days with a time', async () => {
  const db = small(), r = await Summary.read(db, 't', 'day');
  assert.deepEqual([r.dates.n, r.dates.min, r.dates.max, r.dates.unit, r.text], [5, '2026-01-31', '2026-04-30', 'month', null]);
  assert.deepEqual(r.dates.bars.map(b => [b.from, b.n]), [['2026-01', 2], ['2026-02', 1], ['2026-03', 0], ['2026-04', 2]]);
  checkFilters(db, 't', 'day', r);
  const times = make(`CREATE TABLE d (a TEXT, b TEXT, c DATE); INSERT INTO d VALUES ('2025-12-31 23:59:59','2024-02-29','1901-05-05'), ('2026-01-31T10:00','2024-02-29 08:00','2026-01-01'), ('2026-02-01 00:00:00','2024-03-01','soon'), ('2026-02-28 12:00Z','2024-13-01','2026-06-01')`);
  for (const c of ['a', 'b', 'c']) checkFilters(times, 'd', c, await Summary.read(times, 'd', c));
  const years = (await Summary.read(times, 'd', 'c')).dates;
  assert.equal(years.unit, '10 years'); assert.equal(years.bars.reduce((a, b) => a + b.n, 0), 3);
  assert.deepEqual((await Summary.read(times, 'd', 'b')).parts, [{ kind: 'dates', n: 3 }, { kind: 'text', n: 1 }]);
});
test('mixed columns are reported by what is really in them', async () => {
  const db = small(), r = await Summary.read(db, 't', 'any');
  assert.deepEqual(r.parts, [{ kind: 'numbers', n: 3 }, { kind: 'text', n: 2 }]);
  assert.deepEqual(top(r), [[7n, 2], [2.25, 1], ['5', 1], ['NULL', 1]]);       // 7 and 7.0 are one value, '5' is text
  assert.equal(r.nulls, 1);
  checkFilters(db, 't', 'any', r);
  const pic = await Summary.read(db, 't', 'pic');
  assert.deepEqual([pic.blobs.n, pic.blobs.min, pic.blobs.max, pic.blobs.bytes, pic.nulls, pic.top.length], [3, 0, 3, 5, 3, 0]);
});
test('values with characters of the filter language', async () => {
  const values = [' a', 'a', 'a ', '=x', '>5', '<>', '10~20', '/a/', 'NULL', '100%', 'a_b', '007', '7', "O'Neil", 'a\nb', 'x*y?[z]', '\\d', '🙂', '   '];
  const db = make('CREATE TABLE v (typed TEXT, plain, nocase TEXT COLLATE NOCASE)');
  db.importRows('v', ['typed', 'plain', 'nocase'], [...values, 'A'].map(v => [v, v, v])); db.commit();
  for (const c of ['typed', 'plain', 'nocase']) for (const v of [...values, 'A']) {
    const text = Summary.filterFor(db, 'v', c, Summary.choice(c, { value: v })), { rows } = db.browse('v', { filters: { [c]: text } });
    assert.deepEqual([c, rows.map(r => r[0])], [c, [v]], text);
  }
});
test('says so when no filter can select the value alone', () => {
  const db = make("CREATE TABLE u (a); INSERT INTO u VALUES (5), ('5')");
  assert.equal(Summary.filterFor(db, 'u', 'a', Summary.choice('a', { value: 5n })), '=5');
  assert.equal(Summary.filterFor(db, 'u', 'a', Summary.choice('a', { value: '5' })), null);
});
test('respects the filters of the grid', async () => {
  const db = make(Sample.sql), filters = { department: '=History' }, r = await Summary.read(db, 'members', 'joined', { filters });
  assert.equal(r.rows, db.browse('members', { filters }).total);
  const any = await Summary.read(db, 'members', 'department', { filters: { name: 'a' }, anywhere: '0555' });
  assert.equal(any.rows, db.browse('members', { filters: { name: 'a' }, anywhere: '0555' }).total);
  assert.equal(any.top.reduce((a, t) => a + t.n, 0) + any.nulls, any.rows);
});
test('views, WITHOUT ROWID, attached databases, odd names, pending changes', async () => {
  const db = make(`${Sample.sql}; CREATE TABLE w (a TEXT, b INTEGER, c TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID; CREATE TABLE "odd ""?name" ("a ""?b" INTEGER); INSERT INTO "odd ""?name" VALUES (4), (4), (6)`);
  const other = make("CREATE TABLE z (k TEXT); INSERT INTO z VALUES ('ş'), ('ş'), (NULL)"), z = 'extra' + Database.SEP + 'z';
  db.attach('extra', 'extra.db', other.toBytes());
  let r = await Summary.read(db, 'loans_per_month', 'loans');
  assert.equal(r.rows, Number(db.value('SELECT count(*) FROM loans_per_month'))); checkFilters(db, 'loans_per_month', 'loans', r);
  r = await Summary.read(db, z, 'k'); assert.deepEqual([top(r), r.nulls], [[['ş', 2]], 1]); checkFilters(db, z, 'k', r);
  r = await Summary.read(db, 'odd "?name', 'a "?b'); assert.deepEqual(top(r), [[4n, 2], [6n, 1]]); checkFilters(db, 'odd "?name', 'a "?b', r);
  db.change(() => db.query("INSERT INTO w WITH RECURSIVE c(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM c WHERE i < 999) SELECT 'k' || (i % 7), i, i % 3 FROM c"));
  const slice = Summary.SLICE; Summary.SLICE = 64;             // many slices, borders inside equal first key parts
  try {
    r = await Summary.read(db, 'w', 'c'); assert.deepEqual([r.rows, top(r)], [1000, [['0', 334], ['1', 333], ['2', 333]]]);
    r = await Summary.read(db, 'loans', 'member_id'); assert.equal(r.rows, Number(db.value('SELECT count(*) FROM loans')));
    assert.equal(r.distinct, Number(db.value('SELECT count(DISTINCT member_id) FROM loans')));
    assert.equal(top(r)[0][1], Number(db.value('SELECT count(*) FROM loans GROUP BY member_id ORDER BY 1 DESC LIMIT 1')));
  } finally { Summary.SLICE = slice; }
});
test('with too many different values to remember, the plain figures are still right', async () => {
  const db = small(), keep = Summary.KEEP; Summary.KEEP = 2;
  try {
    const n = await Summary.read(db, 't', 'n'), city = await Summary.read(db, 't', 'city'), day = await Summary.read(db, 't', 'day');
    assert.deepEqual([n.capped, n.numbers.n, n.numbers.min, n.numbers.max, n.numbers.avg, n.numbers.median], [true, 5, 3n, 40n, 13.8, null]);
    assert.deepEqual([city.capped, city.text.n, city.text.min, city.text.max], [true, 4, 5, 6]);
    assert.deepEqual([day.dates.n, day.dates.max, day.dates.bars.map(b => b.n)], [5, '2026-04-30', [2, 1, 0, 2]]);
  } finally { Summary.KEEP = keep; }
});
test('an empty table and a stopped run', async () => {
  const db = make('CREATE TABLE e (a TEXT)'), r = await Summary.read(db, 'e', 'a');
  assert.deepEqual([r.rows, r.distinct, r.top, r.parts], [0, 0, [], []]);
  assert.equal(await Summary.read(db, 'e', 'a', { stopped: () => true }), null);
});

/** Numbers for the report: time in total, the longest time without a pause, and what a click on a value costs. */
async function speed() {
  const db = make(`CREATE TABLE t (id INTEGER PRIMARY KEY, dep TEXT, name TEXT, amount REAL, n INTEGER, day TEXT)`);
  db.db.run(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 1000000) INSERT INTO t SELECT i, 'Department ' || (i * 7919 % 23), 'Person number ' || (i * 7919 % 1000003),
    (i * 7919 % 1000003) / 7.0, i * 31 % 5000, date('2015-01-01', '+' || (i * 7919 % 3650) || ' days') FROM c; CREATE VIEW v AS SELECT * FROM t`);
  for (const [table, c] of [['t', 'dep'], ['t', 'n'], ['t', 'day'], ['t', 'amount'], ['t', 'name'], ['t', 'id'], ['v', 'dep']]) {
    let last = performance.now(), longest = 0;
    const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; });
    const t0 = performance.now(), r = await Summary.read(db, table, c), ms = performance.now() - t0;
    await new Promise(f => setTimeout(f, 5)); clearInterval(beat);
    const t1 = performance.now(); Summary.filterFor(db, table, c, Summary.choice(c, r.top[0])); const click = performance.now() - t1;
    console.log(`  ${table}.${c}`.padEnd(12), `${r.distinct} different values`.padEnd(28), `${ms.toFixed(0)} ms, longest pause ${longest.toFixed(0)} ms, choosing a filter ${click.toFixed(0)} ms`);
  }
}

require('../vendor/sql-wasm-inline.js')({ useOldExtensionFunctions: false }).then(async lib => {
  SQL = lib;
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok    ' + name); }
    catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 12).join('\n        ')); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  process.exitCode = failed ? 1 : 0;
  if (process.argv.includes('--speed')) { console.log('\nA million rows:'); await speed(); }
});
