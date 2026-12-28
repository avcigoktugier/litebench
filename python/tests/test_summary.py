"""The column summary. Ported from tests/summary.test.js. Running this file as a program measures it on a million rows."""
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import SAMPLE

from litebench.core import summary
from litebench.core.database import Database, text_of
from litebench.core.summary import Value, filter_for, read

ROOT = Path(__file__).resolve().parent.parent.parent


def make(sql):
    db = Database()
    db.import_sql(sql)
    db.commit()
    return db


def check_filters(db, table, column, r):
    """Every value and every bar must have a filter that finds exactly as many rows as the summary says."""
    items = list(r.top) + ([Value(None, r.nulls)] if r.nulls else []) + [b for p in (r.numbers, r.dates) if p for b in p.bars if b.n]
    for i in items:
        text = filter_for(db, table, column, i)
        assert db.browse(table, filters={column: text}).total == i.n, text
    return len(items)


@pytest.fixture
def small():
    return make("""CREATE TABLE t (id INTEGER PRIMARY KEY, city TEXT, n INTEGER, x REAL, big INTEGER, day TEXT, any, pic BLOB);
      INSERT INTO t VALUES (1,'İzmir',3,0.5,9007199254740993,'2026-01-31','5',x'0102'), (2,'izmir',7,1.5,9007199254740992,'2026-01-31',7,x''),
      (3,'Şırnak',7,2.5,9007199254740993,'2026-02-01',7.0,NULL), (4,NULL,12,NULL,-9223372036854775808,'2026-04-15','NULL',x'010203'),
      (5,'',NULL,1e-7,9223372036854775807,NULL,2.25,NULL), (6,'İzmir',40,2.0,NULL,'2026-04-30',NULL,NULL)""")


def test_text(small):
    r = read(small, 't', 'city')
    assert (r.rows, r.nulls, r.empty, r.distinct) == (6, 1, 1, 4)
    assert r.top == [('İzmir', 2), ('', 1), ('izmir', 1), ('Şırnak', 1)]
    assert (r.text.min, r.text.max, r.numbers, r.dates, len(r.parts)) == (5, 6, None, None, 1)
    assert check_filters(small, 't', 'city', r) == 5


def test_numbers(small):
    r = read(small, 't', 'n')
    assert (r.numbers.n, r.numbers.min, r.numbers.max, r.numbers.avg, r.numbers.median) == (5, 3, 40, 13.8, 7)
    bars = r.numbers.bars
    assert sum(b.n for b in bars) == 5 and (bars[0].low, bars[-1].high) == (3, 40)
    assert all(b.low == a.high + 1 for a, b in zip(bars, bars[1:]))      # no gaps and no overlaps
    check_filters(small, 't', 'n', r)
    x = read(small, 't', 'x')
    assert (x.numbers.min, x.numbers.max, x.numbers.median) == (1e-7, 2.5, 1.5) and sum(b.n for b in x.numbers.bars) == 5
    check_filters(small, 't', 'x', x)


def test_64_bit_integers_keep_every_digit(small):
    r = read(small, 't', 'big')
    assert r.top[0] == (9007199254740993, 2)
    assert (r.numbers.min, r.numbers.max, r.numbers.median, r.distinct) == (-9223372036854775808, 9223372036854775807, 9007199254740993, 4)
    check_filters(small, 't', 'big', r)


def test_dates(small):
    r = read(small, 't', 'day')
    assert (r.dates.n, r.dates.min, r.dates.max, r.dates.unit, r.text) == (5, '2026-01-31', '2026-04-30', 'month', None)
    assert [(b.low, b.n) for b in r.dates.bars] == [('2026-01', 2), ('2026-02', 1), ('2026-03', 0), ('2026-04', 2)]
    check_filters(small, 't', 'day', r)


def test_days_with_a_time_and_years():
    db = make("""CREATE TABLE d (a TEXT, b TEXT, c DATE); INSERT INTO d VALUES ('2025-12-31 23:59:59','2024-02-29','1901-05-05'),
        ('2026-01-31T10:00','2024-02-29 08:00','2026-01-01'), ('2026-02-01 00:00:00','2024-03-01','soon'), ('2026-02-28 12:00Z','2024-13-01','2026-06-01')""")
    for c in 'abc':
        check_filters(db, 'd', c, read(db, 'd', c))
    years = read(db, 'd', 'c').dates
    assert years.unit == '10 years' and sum(b.n for b in years.bars) == 3
    assert read(db, 'd', 'a').parts == [('dates', 4)] and read(db, 'd', 'b').parts == [('dates', 3), ('text', 1)]


def test_mixed_columns(small):
    r = read(small, 't', 'any')
    assert r.parts == [('numbers', 3), ('text', 2)] and r.nulls == 1
    assert r.top == [(7, 2), (2.25, 1), ('5', 1), ('NULL', 1)] and isinstance(r.top[0].value, int)      # 7 and 7.0 are one value, '5' is text
    check_filters(small, 't', 'any', r)
    pic = read(small, 't', 'pic')
    assert (pic.blobs.n, pic.blobs.min, pic.blobs.max, pic.blobs.bytes, pic.nulls, pic.top) == (3, 0, 3, 5, 3, [])


def test_values_with_characters_of_the_filter_language():
    values = [' a', 'a', 'a ', '=x', '>5', '<>', '10~20', '/a/', 'NULL', '100%', 'a_b', '007', '7', "O'Neil", 'a\nb', 'a\n', 'x*y?[z]', '\\d', '🙂', '   ', 'A']
    db = make('CREATE TABLE v (typed TEXT, plain, nocase TEXT COLLATE NOCASE)')
    db.import_rows('v', ['typed', 'plain', 'nocase'], [[v] * 3 for v in values])
    for c in ('typed', 'plain', 'nocase'):
        for v in values:
            text = filter_for(db, 'v', c, Value(v))
            assert db.browse('v', filters={c: text}).rows == [(v, v, v)], text


def test_says_so_when_no_filter_can_select_the_value_alone():
    db = make("CREATE TABLE u (a); INSERT INTO u VALUES (5), ('5')")
    assert filter_for(db, 'u', 'a', Value(5)) == '=5'
    with pytest.raises(ValueError, match='look the same'):
        filter_for(db, 'u', 'a', Value('5'))


def test_respects_the_filters_of_the_grid(library):
    filters = {'department': '=History'}
    assert read(library, 'members', 'joined', filters).rows == library.browse('members', filters=filters).total > 0
    r = read(library, 'members', 'department', {'name': 'a'}, '0555')
    assert r.rows == library.browse('members', filters={'name': 'a'}, anywhere='0555').total == sum(t.n for t in r.top) + r.nulls


def test_views_without_rowid_attached_odd_names_pending_changes():
    db = make(f"""{SAMPLE}; CREATE TABLE w (a TEXT, b INTEGER, c TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID;
        CREATE TABLE "odd ""?name" ("a ""?b" INTEGER); INSERT INTO "odd ""?name" VALUES (4), (4), (6)""")
    z = 'extra' + Database.SEP + 'z'
    db.attach('extra', 'extra.db', make("CREATE TABLE z (k TEXT); INSERT INTO z VALUES ('ş'), ('ş'), (NULL)").to_bytes())
    r = read(db, 'loans_per_month', 'loans')
    assert r.rows == db.value('SELECT count(*) FROM loans_per_month')
    check_filters(db, 'loans_per_month', 'loans', r)
    r = read(db, z, 'k')
    assert (r.top, r.nulls) == ([('ş', 2)], 1)
    check_filters(db, z, 'k', r)
    r = read(db, 'odd "?name', 'a "?b')
    assert r.top == [(4, 2), (6, 1)]
    check_filters(db, 'odd "?name', 'a "?b', r)
    db.change(lambda: db.query("INSERT INTO w WITH RECURSIVE c(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM c WHERE i < 999) SELECT 'k' || (i % 7), i, i % 3 FROM c"))
    r = read(db, 'w', 'c')
    assert (r.rows, r.top) == (1000, [('0', 334), ('1', 333), ('2', 333)])


def test_infinity_and_tiny_ranges():
    db = make('CREATE TABLE f (a REAL, b REAL); INSERT INTO f VALUES (9e999, 0.1), (1, 0.2), (NULL, 0.30000000000000004), (2, 0.3)')
    a, b = read(db, 'f', 'a'), read(db, 'f', 'b')
    assert (a.numbers.max, a.numbers.bars, a.numbers.median) == (float('inf'), [], 2) and sum(x.n for x in b.numbers.bars) == 4
    check_filters(db, 'f', 'a', a)
    check_filters(db, 'f', 'b', b)


def test_empty_table_missing_column_and_a_stopped_run(library):
    db = make('CREATE TABLE e (a TEXT)')
    r = read(db, 'e', 'a')
    assert (r.rows, r.distinct, r.top, r.parts) == (0, 0, [], [])
    with pytest.raises(ValueError, match='no column'):
        read(db, 'e', 'b')
    assert read(db, 'e', 'a', tick=lambda: True) is None
    db.query("INSERT INTO e WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 50000) SELECT 'v' || i FROM c")
    calls = []
    assert read(db, 'e', 'a', tick=lambda: calls.append(1) or len(calls) > 3) is None and len(calls) == 4
    assert read(db, 'e', 'a', tick=lambda: False).distinct == 50000


def test_same_figures_as_the_javascript_version(library):
    code = """const D=require('./js/database.js'),S=require('./js/sample.js'),M=require('./js/summary.js'),init=require('./vendor/sql-wasm-inline.js');
      init({useOldExtensionFunctions:false}).then(async SQL=>{const d=new D(SQL),out={};d.importSql(S.sql);d.commit();
        for(const t of d.tableNames())for(const c of d.describe(t).columns){const r=await M.read(d,t,c.name),N=r.numbers,Y=r.dates;
          out[t+'.'+c.name]=[r.rows,r.nulls,r.empty,r.distinct,r.top.map(x=>[x.value===''?'':D.text(x.value),x.n]),N&&[N.n,D.text(N.min),D.text(N.max),+N.avg.toFixed(6),D.text(N.median),N.bars.map(b=>[b.n,Number(b.from),Number(b.to)])],
            Y&&[Y.n,Y.min,Y.max,Y.unit,Y.bars.map(b=>[b.n,b.from,b.to])],r.text&&[r.text.n,r.text.min,r.text.max]]}
        process.stdout.write(JSON.stringify(out))})"""
    js = json.loads(subprocess.run(['node', '-e', code], cwd=ROOT, capture_output=True, check=True).stdout)
    assert len(js) > 20
    for name, want in js.items():
        r = read(library, *name.split('.'))
        n, d, t = r.numbers, r.dates, r.text
        assert [r.rows, r.nulls, r.empty, r.distinct, [[text_of(v), k] for v, k in r.top],
                n and [n.n, text_of(n.min), text_of(n.max), round(n.avg, 6), text_of(n.median), [[b.n, b.low, b.high] for b in n.bars]],
                d and [d.n, d.min, d.max, d.unit, [[b.n, b.low, b.high] for b in d.bars]], t and [t.n, t.min, t.max]] == want, name


def speed():
    db = Database()
    db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, dep TEXT, name TEXT, amount REAL, n INTEGER, day TEXT, at TEXT)', """WITH RECURSIVE c(i) AS
        (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 1000000) INSERT INTO t SELECT i, 'Department ' || (i * 7919 % 23), 'Person number ' || (i * 7919 % 1000003), (i * 7919 % 1000003) / 7.0,
        i * 31 % 5000, date('2015-01-01', '+' || (i * 7919 % 3650) || ' days'), datetime('2015-01-01', '+' || (i * 7919) || ' seconds') || 'Z' FROM c""", 'CREATE VIEW v AS SELECT * FROM t')
    for table, c in [('t', 'dep'), ('t', 'n'), ('t', 'day'), ('t', 'at'), ('t', 'amount'), ('t', 'name'), ('t', 'id'), ('v', 'dep')]:
        gaps, start = [0], time.perf_counter()
        last = start

        def tick():
            nonlocal last
            now = time.perf_counter()
            gaps.append(now - last)
            last = now
        r = summary.read(db, table, c, tick=tick)
        tick()
        end = time.perf_counter()
        filter_for(db, table, c, r.top[0])
        print(f'{table}.{c:8}{r.distinct:9} different values  {end - start:.2f} s, longest pause {max(gaps) * 1000:.0f} ms, choosing a filter {(time.perf_counter() - end) * 1000:.0f} ms')


if __name__ == '__main__':
    sys.exit(speed())
