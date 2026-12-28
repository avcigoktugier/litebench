"""Exercise sets for teachers. Ported from tests/practiceset.test.js."""
import base64
import copy
import json
import subprocess
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from litebench.core import csvtext, practice, practiceset
from litebench.core.database import Database
from litebench.core.practiceset import Storage
from litebench.core.sqltext import literal

ROOT = Path(__file__).resolve().parent.parent.parent
SHOP = '''
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, city TEXT, postcode TEXT, since TEXT);
  CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL CHECK (price > 0), stock INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products (id), amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 9), ordered_on TEXT NOT NULL, sent_on TEXT, changed_at TEXT DEFAULT CURRENT_TIMESTAMP, CHECK (sent_on >= ordered_on));
  CREATE TABLE tags (product_id INTEGER REFERENCES products (id), tag TEXT, PRIMARY KEY (product_id, tag)) WITHOUT ROWID;
  CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT, boss_id INTEGER REFERENCES staff (id));
'''
AT = datetime(2026, 3, 1, 10, tzinfo=timezone.utc)


def build(script):
    db = Database()
    db.import_sql(script)
    db.commit()
    return db.to_bytes()


def make_shop():
    """A small shop. Every rule that a teacher may rely on is in it, declared or not: a city has one postcode, nothing is sent before it is ordered."""
    cities = [('Ankara', '06'), ('İzmir', '35'), ('Bursa', '16'), ('Adana', '01')]

    def day(n):
        return (date(2026, 1, 1) + timedelta(n)).isoformat()

    def rows(table, n, f):
        return ''.join(f"INSERT INTO {table} VALUES ({', '.join(map(literal, f(i)))});\n" for i in range(n))
    return build(SHOP + rows('customers', 16, lambda i: [i + 1, 'Customer ' + chr(65 + i), *cities[i * 7 % 4], day(i * 5)])
                 + rows('products', 12, lambda i: [i + 1, f'Product {i + 1}', 2.5 + i * 3 % 17, i * 5 % 11])
                 + rows('orders', 60, lambda i: [i + 1, 1 + i * 5 % 16, 1 + (i * 7 + i // 5) % 12, 1 + i % 9, day(i * 3 % 50), day(i * 3 % 50 + i % 6) if i % 4 else None, '2026-01-01 10:00:00'])
                 + rows('tags', 18, lambda i: [1 + i % 12, f'tag{i % 5}']) + rows('staff', 9, lambda i: [i + 1, f'Person {i}', 1 + (i - 1) // 2 if i else None]))


def ex(title, solution, id='e-test0', columns=('a',), **more):
    return practiceset.exercise({'id': id, 'title': title, 'task': title, 'solution': solution, 'columns': list(columns), **more}, 1)


SHOP_FILE = make_shop()
EXERCISES = [
    ex('In Ankara', "SELECT name FROM customers WHERE city = 'Ankara'", 'e-test1'), ex('Number of orders', 'SELECT count(*) FROM orders', 'e-test2'),
    ex('Cities', 'SELECT DISTINCT city FROM customers', 'e-test3'),
    ex('Most expensive', 'SELECT name, price FROM products ORDER BY price DESC, name LIMIT 3', 'e-test4', ['name', 'price'], ordered=True),
    ex('Fill the shelves', 'UPDATE products SET stock = stock + 10 WHERE stock < 3', 'e-test5')]


@pytest.fixture(scope='module')
def shop():
    return practiceset.ExerciseSet('s-shop1', 'Shop', 'shop.db', EXERCISES, [SHOP_FILE, practiceset.second(SHOP_FILE, EXERCISES)], derived=True)


@pytest.fixture
def dbs(shop):
    return [practiceset.open_database(d) for d in shop.databases]


def check(dbs, e, sql):
    return practice.check(dbs, practiceset.ready(e, dbs[0]), sql)


def test_every_solution_is_right_and_typed_in_answers_fail(shop, dbs):
    for e in shop.exercises:
        assert practiceset.examine(dbs, e) == practiceset.Advice('', [], True), e.title
        assert check(dbs, e, e.solution).message == 'Right!'
        if e.change:
            continue
        typed = 'VALUES ' + ', '.join(f"({', '.join(map(literal, r))})" for r in dbs[0].query(e.solution).rows)
        assert check(dbs[:1], e, typed).ok                  # fits the first database
        assert 'other rows' in check(dbs, e, typed).message
    ids = ','.join(str(r[0]) for r in dbs[0].query('SELECT id FROM products WHERE stock < 3').rows)
    assert 'other rows' in check(dbs, shop.exercises[4], f'UPDATE products SET stock = stock + 10 WHERE id IN ({ids})').message


def test_the_derived_database_keeps_every_rule_declared_or_not():
    original, made = practiceset.open_database(SHOP_FILE), 0
    for seed in range(1, 26):
        for options in ({}, {'drop': 'value'}, {'drop': 'value', 'move': False}):
            found = practiceset.derive(SHOP_FILE, seed, **options)
            if not found:
                continue
            made += 1
            db = practiceset.open_database(found)
            practiceset.same_tables(original, db)
            assert db.value('PRAGMA integrity_check') == 'ok' and not db.query('PRAGMA foreign_key_check').rows
            for sql in ['SELECT count(*) FROM orders WHERE sent_on < ordered_on',
                        'SELECT count(*) FROM (SELECT city FROM customers GROUP BY city HAVING count(DISTINCT postcode) > 1)',       # one postcode per city
                        'SELECT count(*) FROM (SELECT name FROM products GROUP BY name HAVING count(*) > 1)',
                        'WITH RECURSIVE t(id, n) AS (SELECT id, 0 FROM staff WHERE boss_id IS NULL UNION ALL SELECT s.id, n + 1 FROM staff s JOIN t ON s.boss_id = t.id WHERE n < 50) SELECT count(*) - (SELECT count(*) FROM staff) FROM t',
                        'SELECT count(*) FROM customers WHERE id NOT IN (SELECT customer_id FROM orders)']:      # every customer has an order, as before
                assert db.value(sql) == 0, sql
            for t in ('customers', 'products', 'orders'):
                assert db.value(f'SELECT count(*) FROM {t}') * 10 >= original.value(f'SELECT count(*) FROM {t}') * 6
            db.close()
    assert made > 40


def test_undeclared_links_are_kept_and_hopeless_databases_give_none():
    data = build('CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT); CREATE TABLE pupil (id INTEGER PRIMARY KEY, name TEXT, class_id INTEGER);'
                 + ''.join(f"INSERT INTO class VALUES ({i + 1}, 'R{i}');" for i in range(6)) + ''.join(f"INSERT INTO pupil VALUES ({i + 1}, 'P{i}', {1 + i % 6});" for i in range(30)))
    for seed in range(1, 10):
        db = practiceset.open_database(practiceset.derive(data, seed))
        assert db.value('SELECT count(*) FROM pupil WHERE class_id NOT IN (SELECT id FROM class)') == 0
    none = build('CREATE TABLE a (x)')
    assert practiceset.derive(none) is None and practiceset.second(none, [ex('all', 'SELECT x FROM a')]) is None


def test_unusual_tables():
    """A foreign key to a table without a key gives no second database. Names that hide the rowid and an empty table do no harm."""
    db = Database()
    db.run('PRAGMA foreign_keys = OFF', 'CREATE TABLE p (x)', 'CREATE TABLE c (id INTEGER PRIMARY KEY, x REFERENCES p)', 'INSERT INTO p VALUES (1), (2), (3)')
    assert practiceset.derive(db.to_bytes()) is None
    data = build('CREATE TABLE r (rowid, _rowid_, oid); CREATE TABLE empty (a, b); CREATE TABLE s (a, b);' + ''.join(f'INSERT INTO r VALUES ({i}, 1, 2); INSERT INTO s VALUES ({i}, {i * 7 % 5});' for i in range(20)))
    db = practiceset.open_database(practiceset.derive(data))
    assert db.value('SELECT count(*) FROM r') == 20 and db.value('SELECT count(*) FROM s') == 16
    change = next(t for t in practiceset.outcome(db, ex('r', 'DELETE FROM r WHERE rowid < 5')).tables if t.name == 'r')
    assert change.removed == 5 and not db.pending


def test_the_teacher_is_warned_about_exercises_that_cannot_be_judged_well():
    twice = [practiceset.open_database(SHOP_FILE) for _ in range(2)]
    one = twice[:1]

    def look(dbs, *a, **k):
        return practiceset.examine(dbs, ex(*a, **k))
    assert 'typed-in values would be accepted' in look(twice, 'same', 'SELECT name FROM products').warnings[0]
    assert look(one, 'same', 'SELECT name FROM products').tells is None
    assert 'order is open' in look(one, 'ties', 'SELECT city, name FROM customers ORDER BY city', columns=['a', 'b'], ordered=True).warnings[0]
    assert 'left to chance' in look(one, 'cut', 'SELECT name FROM customers ORDER BY city LIMIT 2').warnings[0]
    assert 'left to chance' in look(one, 'no order', 'SELECT name FROM customers LIMIT 2').warnings[0]
    assert 'another result each time' in look(one, 'random', 'SELECT random()').error
    assert 'no such column' in look(one, 'wrong', 'SELECT nme FROM products').error
    assert 'changes nothing' in look(one, 'nothing', 'DELETE FROM orders WHERE id = 999').warnings[0]
    assert look(twice, 'new row', "INSERT INTO products (name, price) VALUES ('Tea', 3)").warnings == []
    one[0].set_progress(lambda: True, 1000)
    assert look(one, 'slow', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n').error == 'The solution takes too long.'


def test_answers_that_change_data_are_judged_on_all_tables(dbs):
    before = [practiceset.state(db, True) for db in dbs]

    def says(e, sql):
        return check(dbs, e, sql).message
    add = ex('Add', "INSERT INTO orders (customer_id, product_id, amount, ordered_on) SELECT id, 1, 2, '2026-05-01' FROM customers WHERE id = 1")
    other_id = "INSERT INTO orders (id, customer_id, product_id, amount, ordered_on) VALUES (900, 1, 1, 2, '2026-05-01')"
    assert says(add, add.solution) == 'Right!'
    assert says(add, other_id) == 'Right!'                  # the id of a new row is free, the time of change is now
    assert 'table orders' in says(replace(add, ids=True), other_id)
    assert 'table orders' in says(add, "INSERT INTO orders (customer_id, product_id, amount, ordered_on) VALUES (1, 1, 3, '2026-05-01')")
    remove = ex('Remove', "DELETE FROM customers WHERE city = 'Bursa'")
    assert says(remove, "DELETE FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE city = 'Bursa'); DELETE FROM customers WHERE city = 'Bursa'") == 'Right!'
    assert 'tags has' in says(remove, "DELETE FROM customers WHERE city = 'Bursa'; DELETE FROM tags WHERE product_id = 1")
    assert not check(dbs, remove, 'DROP TABLE tags').ok
    assert [practiceset.state(db, True) for db in dbs] == before and not any(db.pending for db in dbs)


def test_a_time_that_is_now_does_not_count():
    db = practiceset.open_database(build("CREATE TABLE t (x); INSERT INTO t VALUES (CURRENT_TIMESTAMP), (datetime('now', 'localtime')), ('1900-01-01 00:00:00'), ('2026-02-31 10:00:00')"))
    assert practiceset.state(db) == [[('now',), ('now',), ('1900-01-01 00:00:00',), ('2026-02-31 10:00:00',)]]


def test_a_set_file_round_trips_and_does_not_show_the_solutions_at_a_glance(shop):
    text = practiceset.pack(shop)
    assert practiceset.parse(text.encode()) == shop
    assert 'city =' not in text and 'SELECT' not in text
    assert practiceset.unveil(practiceset.veil("SELECT 'Şeker ✓'")) == "SELECT 'Şeker ✓'"


def test_deleted_rows_do_not_travel_with_the_file():
    db = Database(build("CREATE TABLE a (x); INSERT INTO a VALUES ('very secret text')"))
    db.run('PRAGMA secure_delete = OFF')
    db.import_sql('DELETE FROM a')
    db.commit()
    assert b'very secret text' in db.to_bytes() and b'very secret text' not in practiceset.clean(db.to_bytes())


def test_malformed_and_oversized_files_are_refused_with_a_clear_message(shop):
    good = json.loads(practiceset.pack(shop))

    def refused(message, data=None, **changes):
        with pytest.raises(ValueError, match=message):
            practiceset.parse(data if data is not None else json.dumps({**good, **changes}).encode())

    def first(n=0, **changes):
        out = copy.deepcopy(good['exercises'])
        out[n].update(changes)
        return out
    for data in (b'hello', b'[]', b'{}', b'', b'[' * 100000, b'\xff\xfe'):
        refused('not an exercise set', data)
    refused('newer version', litebenchSet=2)
    for version in (True, '1', None):
        refused('not an exercise set', litebenchSet=version)
    for bad in ('../x', 's-ABCD', 's-abcd\n', 5):
        refused('id of the set', id=bad)
    refused('no exercises', exercises=[])
    refused('more than 200', exercises=first()[:1] * 201)
    refused('not text', title={'toString': 1})
    refused('Exercise 2: the title is missing', exercises=first(1, title=' '))
    refused('longer than 4000', exercises=first(task='x' * 5000))
    refused('longer than 120', exercises=first(title='😀' * 61))     # JavaScript would refuse it too
    refused('id is not valid', exercises=first(id='constructor'))
    refused('same id', exercises=first(1, id=good['exercises'][0]['id']))
    refused('list of columns', exercises=first(columns='name'))
    refused('Exercise 3', exercises=[*good['exercises'][:2], None])
    for bad in ('%%', None, 7):
        refused('cannot be read', exercises=first(solution=bad))
    for sql in ("ATTACH DATABASE 'x' AS y", 'DROP TABLE orders', 'PRAGMA foreign_keys = OFF', "VACUUM INTO 'x'"):
        refused('must be a SELECT', exercises=first(solution=practiceset.veil(sql)))
    refused('one statement', exercises=first(solution=practiceset.veil('SELECT 1; SELECT 2')))
    a, b = good['databases']
    refused('database of the set is missing', databases=[])
    for bad in (base64.b64encode(b'not a database at all' * 100).decode(), '***', a[:8000]):
        refused('damaged', databases=[bad, b])
    refused('second database has no table', databases=[a, base64.b64encode(build('CREATE TABLE orders (id)')).decode()])
    refused('larger than 20 MB', databases=['A' * 27_000_000])
    refused('larger than 60 MB', bytes(60_000_001))
    extra = json.dumps({**good, 'exercises': first(state='x', answer='x', tables='x'), 'functions': {'f': 'alert(1)'}}).encode()
    assert practiceset.parse(extra) == shop and practiceset.parse(extra).exercises[0].answer is None
    half = practiceset.parse(json.dumps({**good, 'title': 'a\ud83d'}).encode())       # half a character cannot be written to a file later
    practiceset.pack(half).encode()


def some_progress(shop):
    p, (a, b, *_) = practiceset.progress(), shop.exercises
    for text, ok in (('SELECT 1', False), ('  ', False), ('SELECT name', True), ('SELECT later', True)):
        practiceset.note(p, a.id, text, ok, AT)
    practiceset.note(p, b.id, 'SELECT 0', False)
    return p


def test_progress_and_result_file(shop):
    p, a = some_progress(shop), shop.exercises[0]
    assert p.tries[a.id] == 2
    r = practiceset.result(shop, p, 'p-1', '=Ada', AT)
    assert practiceset.parse_result(practiceset.pack_result(r).encode()) == r and r.solved == 1
    assert r.exercises[0] == practiceset.Answer(a.id, a.title, True, 2, '2026-03-01T10:00:00.000Z', 'SELECT name', False)
    assert practiceset.summary(r) == ('Shop: =Ada\n1 of 5 solved, 2026-03-01 10:00 UTC\n\n1. In Ankara: solved, 2 attempts, 2026-03-01 10:00 UTC\n   SELECT name\n'
                                      '2. Number of orders: not solved, 1 attempt\n3. Cities: not tried\n4. Most expensive: not tried\n5. Fill the shelves: not tried\n')


def test_the_table_of_a_class(shop):
    r = practiceset.result(shop, some_progress(shop), 'p-1', '=Ada', AT)
    newer = practiceset.result(shop, practiceset.progress(), 'p-1', '=Ada', AT + timedelta(1))
    other = practiceset.result(shop, practiceset.progress(), 'p-2', 'Bo', AT)
    reports = []
    for x in (r, newer, other, r):
        reports = practiceset.add_result(reports, x)
    assert reports == [newer, other]
    head, ada, bo = csvtext.parse(practiceset.to_csv([r, other]))
    assert len(head) == 3 + 5 * len(shop.exercises) and head[:5] == ['student', 'file saved', 'solved', '1. In Ankara', '1. In Ankara attempts']
    assert ada[0] == "'=Ada" and ada[3:8] == ['yes', '2', '2026-03-01T10:00:00.000Z', 'SELECT name', 'no'] and bo[3] == 'no'
    less = replace(other, exercises=other.exercises[1:])
    assert practiceset.table([r, less]).students[1][1][0] is None and practiceset.cell(None) == 'not tried'


def test_malformed_result_files_are_refused(shop):
    good = json.loads(practiceset.pack_result(practiceset.result(shop, practiceset.progress(), 'p-1', 'Ada', AT)))

    def refused(message, **changes):
        with pytest.raises(ValueError, match=message):
            practiceset.parse_result(json.dumps({**good, **changes}).encode())
    for tries in (-1, 1.5, True, '1', None, 1e300, float('inf'), float('nan')):
        refused('attempts', exercises=[{**good['exercises'][0], 'tries': tries}])
    for saved in ('x', 5, '9999-12-31T23:59:59-10:00', '2026-01-01' * 9):
        refused('time', saved=saved)
    refused('name of the student', student={'id': 'p-1', 'name': ''})
    refused('name of the student', student=[])
    refused('not a result file', litebenchResult=None)
    refused('list of exercises', exercises={})
    with pytest.raises(ValueError, match='larger than 5 MB'):
        practiceset.parse_result(bytes(5_000_001))


# ---------------------------------------------------------------- the JavaScript version

def node(code, given):
    head = "const P=require('./js/practiceset.js'),Q=globalThis.Practice,given=JSON.parse(require('fs').readFileSync(0,'utf8')),bytes=t=>new TextEncoder().encode(t);"
    run = "require('./vendor/sql-wasm-inline.js')({useOldExtensionFunctions:false}).then(async SQL=>{process.stdout.write(JSON.stringify(await(async()=>{" + code + '})()))})'
    out = subprocess.run(['node', '-e', head + run], cwd=ROOT, input=json.dumps(given).encode(), capture_output=True)
    assert out.returncode == 0, out.stderr.decode()
    return json.loads(out.stdout.decode('utf-8'))


def test_files_open_in_the_javascript_version_and_back(shop):
    s = replace(shop, title='Dükkân ✓ 😀', solutions=True)
    r = practiceset.result(s, some_progress(s), 'p-1', 'Çağrı', AT)
    js = node('''const set=P.parse(SQL,bytes(given.set)),dbs=set.databases.map(b=>P.open(SQL,b)),says=[];
        for(const e of set.exercises)says.push(await P.examine(dbs,e),(await Q.check(dbs,P.ready(e,dbs[0]),e.solution)).message);
        const r=P.parseResult(bytes(given.result)),p=P.progress();P.note(p,set.exercises[0].id,"SELECT 'ş'",true,new Date('2026-04-01T08:00:00Z'));
        return {says,titles:set.exercises.map(e=>e.title),set:P.pack(set),summary:P.summary(r),csv:P.csv([r]),result:JSON.stringify({litebenchResult:1,...r},null,1),
          own:JSON.stringify(P.result(set,p,{id:'p-2',name:'Işık'},new Date('2026-04-02T08:00:00Z')))}''', {'set': practiceset.pack(s), 'result': practiceset.pack_result(r)})
    assert js['says'] == [{'error': '', 'warnings': [], 'tells': True}, 'Right!'] * 5 and js['titles'] == [e.title for e in EXERCISES]
    assert practiceset.parse(js['set'].encode()) == s
    assert json.loads(js['set']) == json.loads(practiceset.pack(s))
    assert js['result'] == practiceset.pack_result(r) and js['summary'] == practiceset.summary(r) and js['csv'] == practiceset.to_csv([r])
    own = practiceset.parse_result(js['own'].encode())
    assert (own.student_name, own.solved, own.exercises[0].answer, own.exercises[0].first) == ('Işık', 1, "SELECT 'ş'", '2026-04-01T08:00:00.000Z')


def test_a_set_made_by_the_javascript_version_works_here():
    js = node('''const e=P.exercise({id:P.newId('e'),title:'Şehirler',task:'t',solution:given.sql,columns:['city']},1),data=P.fromBase64(given.data);
        return P.pack({id:P.newId('s'),title:'JS',name:'a.db',solutions:true,derived:true,exercises:[e],databases:[data,await P.second(SQL,data,[e])]})''',
              {'sql': EXERCISES[2].solution, 'data': base64.b64encode(SHOP_FILE).decode()})
    s = practiceset.parse(js.encode())
    dbs = [practiceset.open_database(d) for d in s.databases]
    assert (s.title, s.exercises[0].title, s.solutions) == ('JS', 'Şehirler', True) and practiceset.examine(dbs, s.exercises[0]) == practiceset.Advice('', [], True)


def test_both_versions_derive_the_same_database():
    options = [('rows', True), ('value', True), ('value', False)]
    js = node('''const data=P.fromBase64(given.data),out=[];for(let seed=1;seed<=8;seed++)for(const [drop,move] of given.options){
        const b=P.derive(SQL,data,seed,{drop,move,near:new Set(['city'])});out.push(b&&new Database(SQL,b).dump())}return out''', {'data': base64.b64encode(SHOP_FILE).decode(), 'options': options})
    found = [practiceset.derive(SHOP_FILE, seed, drop, move, {'city'}) for seed in range(1, 9) for drop, move in options]
    assert js == [b and Database(b).dump() for b in found] and any(js)


# ---------------------------------------------------------------- storage

def test_storage_keeps_sets_progress_and_settings(shop, tmp_path):
    folder = tmp_path / 'new' / 'practice'
    s = Storage(folder)
    assert s.sets() == [] and s.progress(shop.id) == practiceset.progress() and s.recall('active') is None and s.draft() is None
    p = some_progress(shop)
    s.put(shop)
    s.keep(p, shop.id)
    s.keep(practiceset.Progress(['all-books'], {'all-books': 'SELECT ş'}, 'oldest'))
    s.remember('active', shop.id)
    s.remember('student', {'id': 'p-1', 'name': 'Işık'})
    s = Storage(folder)
    assert s.sets() == [shop] and s.progress(shop.id) == p
    assert s.progress().answers == {'all-books': 'SELECT ş'} and s.progress().current == 'oldest'
    assert (s.recall('active'), s.recall('student')['name']) == (shop.id, 'Işık')
    s.put(replace(shop, title='Again'))
    assert [x.title for x in s.sets()] == ['Again'] and s.progress(shop.id) == p
    s.remove(shop.id)
    s.remove(shop.id)
    assert s.sets() == [] and s.progress(shop.id) == practiceset.progress() and s.progress().solved == ['all-books']
    assert not list(folder.glob('*.tmp'))


def test_storage_keeps_an_unfinished_draft(tmp_path):
    s, d = Storage(tmp_path), practiceset.Draft('s-abcd', 'shop.db', SHOP_FILE)
    s.save_draft(d)
    assert s.draft() == d
    d = replace(d, title='x', second=SHOP_FILE, mode='file', second_name='b.db', solutions=True, exercises=EXERCISES)
    s.save_draft(d)
    assert s.draft() == d
    s.save_draft(None)
    assert s.draft() is None


def test_damaged_storage_starts_again_and_a_failed_write_keeps_the_old_file(shop, tmp_path, monkeypatch):
    s = Storage(tmp_path)
    for name, text in [('progress-library.json', '{"solved": 5, "current": "x", "odd": 1}'), ('settings.json', '[1'), ('set-s-abcd.json', '{}'), ('draft.json', '{"title": "x"}')]:
        (tmp_path / name).write_text(text)
    assert s.progress() == practiceset.Progress(current='x') and s.recall('a', 3) == 3 and s.sets() == [] and s.draft() is None
    assert (tmp_path / 'set-s-abcd.json').exists()
    for bad in ('../x', 'draft', 's-ab/cd'):
        with pytest.raises(ValueError):
            s.keep(practiceset.progress(), bad)
    s.keep(practiceset.Progress(current='old'))

    def fail(*_):
        raise PermissionError
    monkeypatch.setattr(practiceset.os, 'replace', fail)
    with pytest.raises(OSError):
        s.keep(practiceset.Progress(current='new'))
    assert s.progress().current == 'old' and not list(tmp_path.glob('*.tmp'))
