"""Compare and patch, data quality, search, index advice, sample rows, documentation, explained errors."""
import json
import re
import sqlite3
import subprocess
from pathlib import Path

import pytest
from conftest import script

from litebench.core import analysis
from litebench.core.database import Database

ROOT = Path(__file__).resolve().parent.parent.parent


def make(sql):
    db = Database()
    script(db, sql)
    db.commit()
    return db


def patched(a, b):
    """Applies the patch to a and returns what is still different."""
    a.import_sql(analysis.patch(analysis.compare(a, b)))
    a.commit()
    return analysis.compare(a, b)


def test_patch_produces_the_other_database(library):
    a, b = library, Database(library.to_bytes())
    script(b, """UPDATE members SET name = 'X', phone = NULL WHERE id = 3; DELETE FROM loans WHERE id < 4; INSERT INTO authors(name) VALUES ('New');
        CREATE TABLE extra(a, b); INSERT INTO extra VALUES (1, 'it''s'); DROP VIEW open_loans; CREATE INDEX i2 ON books(year)""")
    b.commit()
    d = analysis.compare(a, b)
    t = {x.name: x for x in d.tables}
    assert len(t['members'].changed[0].cells) == 2 and len(t['loans'].removed) == 3 and len(t['authors'].added) == 1
    assert t['members'].key == ['id'] and t['loans'].removed[0].after is None and t['authors'].added[0].before is None
    assert sorted(f'{s.change} {s.name}' for s in d.schema) == ['added extra', 'added i2', 'removed open_loans']
    assert patched(a, b) == analysis.Diff([], [])


def test_compare_edge_cases():
    # 1 and 1.0, text and blob are different values; rows without a key are matched by rowid
    a, b = make("CREATE TABLE t(x); INSERT INTO t VALUES (1), ('a'), (5)"), make("CREATE TABLE t(x); INSERT INTO t VALUES (1.0), (x'61'), (5), (NULL)")
    t = analysis.compare(a, b).tables[0]
    assert (t.key, t.key_sql, len(t.changed), len(t.added)) == ([], ['_rowid_'], 2, 1)
    assert patched(a, b).tables == []
    # NULL in a primary key does not identify a row
    a, b = (make(f"CREATE TABLE t(k TEXT PRIMARY KEY, x); INSERT INTO t VALUES (NULL, 1), (NULL, {n}), ('a', 3)") for n in (2, 9))
    assert [r.after[1] for r in analysis.compare(a, b).tables[0].changed] == [9]
    assert patched(a, b).tables == []
    # too many rows, and rows that are addressed in different ways, are reported instead of guessed
    d = analysis.compare(a, make('CREATE TABLE t(k TEXT PRIMARY KEY, x)'), limit=2)
    assert d.tables[0].skipped == 'size' and 'not compared' in analysis.patch(d)
    assert analysis.compare(a, make('CREATE TABLE t(k TEXT, x INT, PRIMARY KEY(k, x)) WITHOUT ROWID')).tables[0].skipped == 'key'
    # rows of a table that can address none of them are still all there
    a, b = Database(), make('CREATE TABLE t(rowid, oid, _rowid_); INSERT INTO t VALUES (1,2,3), (1,2,3)')
    assert patched(a, b).tables[0].skipped == 'key' and a.query('SELECT * FROM t').rows == [(1, 2, 3), (1, 2, 3)]
    # views and triggers that changed are written again, a changed table is only mentioned
    a, b = make('CREATE TABLE t(x); CREATE VIEW v AS SELECT 1 AS a'), make('CREATE TABLE t(x,\n y); CREATE VIEW v AS SELECT 2 AS a')
    assert [s.name for s in patched(a, b).schema] == ['t'] and a.value('SELECT a FROM v') == 2


def test_patch_keeps_the_autoincrement_numbers():
    ai = 'CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT, x);'
    full = make(ai + "INSERT INTO t(x) VALUES (1), (2), (3); DELETE FROM t WHERE id = 3")
    for a in (Database(), make(ai), make(ai + 'INSERT INTO t VALUES (90, 1)')):
        assert patched(a, full) == analysis.Diff([], [])
        assert a.query('SELECT * FROM sqlite_sequence').rows == [('t', 3)]
    assert patched(full, Database()).schema == []
    plain = make('CREATE TABLE t(id INTEGER PRIMARY KEY, x); INSERT INTO t VALUES (1, 1)')
    patched(plain, make(ai + 'INSERT INTO t VALUES (2, 2)'))    # there is no sqlite_sequence to write to
    assert plain.query('SELECT id FROM t').rows == [(2,)]


def test_index_advice_names_an_index_that_sqlite_uses_and_changes_nothing(library):
    db, before = library, library.dump()
    r = analysis.advise_indexes(db, "SELECT * FROM members WHERE phone = '0555 000 0009'")
    assert [(i.table, i.column, i.sql) for i in r.indexes] == [('members', 'phone', 'CREATE INDEX "members_by_phone" ON "members" ("phone")')]
    assert 'SCAN members' in r.plan_before[0] and 'members_by_phone' in r.plan_after[0] and r.before > 0 and r.after > 0
    assert db.dump() == before and not db.pending and not db.unsaved
    assert analysis.advise_indexes(db, 'SELECT * FROM loans WHERE id = 5').indexes == []
    analysis.advise_indexes(db, 'WITH x AS (SELECT 1) DELETE FROM loans')
    with pytest.raises(sqlite3.Error):
        analysis.advise_indexes(db, 'SELECT nothing FROM loans')
    assert db.dump() == before and not db.pending
    db.update_cell(db.describe('members'), [1], 'name', 'Z')
    analysis.advise_indexes(db, 'SELECT * FROM members WHERE phone = 1')
    assert db.pending and len(db.steps) == 1 and db.value('SELECT name FROM members WHERE id = 1') == 'Z'
    with pytest.raises(ValueError, match='read-only'):
        analysis.advise_indexes(Database(read_only=True), 'SELECT 1')


def test_data_quality():
    db = make("CREATE TABLE q(city TEXT, n INTEGER, num TEXT); INSERT INTO q VALUES ('İzmir',1,'9'),('izmir ',2,'10'),('Bursa','x','11')")
    p = analysis.profile(db, 'q')
    city, n, num = (' '.join(c.warnings) for c in p.columns)
    assert 'space' in city and 'differ' in city and 'mixed' in n and '10 before 9' in num and 'no primary key' in p.warnings[0]
    db = make('CREATE TABLE e(a INTEGER, b REAL)')
    assert [c.warnings for c in analysis.profile(db, 'e').columns] == [[], []]
    script(db, 'WITH RECURSIVE s(i) AS (SELECT -8 UNION ALL SELECT i + 1 FROM s WHERE i < 15) INSERT INTO e SELECT i, CASE WHEN i < 5 THEN i ELSE 9e999 END FROM s')
    a, b = analysis.profile(db, 'e').columns
    assert a.histogram == [2] * 11 + [2] and (a.min, a.max, a.avg, a.name) == (-8, 15, 3.5, 'a')
    assert b.histogram is None and b.top == [(float('inf'), 11)]


def test_missing_index_on_a_foreign_key():
    db = make('CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(id INTEGER PRIMARY KEY, x REFERENCES a, y REFERENCES a); CREATE INDEX i ON b(y)')
    assert analysis.profile(db, 'b').warnings == ['The foreign key x (to a) has no index, which slows down joins and deletes.']
    other = Database()
    other.attach('geo', 'geo.db', db.to_bytes())
    assert len(analysis.profile(other, 'geo' + Database.SEP + 'b').warnings) == 1


def test_search_ignores_case_and_accents(library):
    assert ('authors', 'name', 1) in [(r.table, r.column, r.count) for r in analysis.search(library, 'yasar kemal')]
    assert analysis.search(library, 'no such text') == []


def test_sample_rows_respect_the_rules_of_the_table(library):
    db = library
    for t in ('authors', 'books', 'members', 'loans'):
        assert analysis.add_sample_rows(db, t, 50) == 50
    assert db.query('PRAGMA foreign_key_check').rows == []
    rows = db.query('SELECT * FROM loans').rows
    db.undo()
    db.redo()
    assert db.query('SELECT * FROM loans').rows == rows
    e = make('CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(a INTEGER NOT NULL REFERENCES a(id)); CREATE TABLE c(x CHECK (x IS NULL)); CREATE TABLE w(id INTEGER PRIMARY KEY) WITHOUT ROWID')
    with pytest.raises(ValueError, match='Fill the table a first'):
        analysis.add_sample_rows(e, 'b', 1)
    with pytest.raises(ValueError, match='Only 0 rows fit.*CHECK'):
        analysis.add_sample_rows(e, 'c', 1)
    assert not e.pending and analysis.add_sample_rows(e, 'a', 3) == 3 and analysis.add_sample_rows(e, 'w', 20) == 20


def test_errors_are_explained(people):
    """With the messages that this version of SQLite really gives."""
    db = people
    script(db, 'CREATE TABLE q(id INTEGER REFERENCES p, u UNIQUE, c CHECK (c > 1)); INSERT INTO q VALUES (1, 1, 2)')
    for sql, hint in [
            ('SELECT nmae FROM p', 'Did you mean name?'), ('SELECT p.nmae FROM p', 'Did you mean name?'), ('SELECT * FROM pp', 'Did you mean p?'),
            ('SELECT * FROM qqqqqqq', 'See Database Structure'), ('SELECT * FROM main.pp', 'Did you mean p?'), ('SELECT "nmae" FROM p WHERE xxxxxxxxx = 1', 'single quotes'),
            ('INSERT INTO p(name) VALUES (NULL)', 'p.name needs a value.'), ('INSERT INTO q(u) VALUES (1)', 'already has this value in q.u.'),
            ('INSERT INTO q(c) VALUES (0)', 'breaks this rule: c > 1'), ('DELETE FROM p', 'other rows still refer to it'),
            ('SELECT id FROM p, q', 'Write table.id.'), ('SELECT (1', 'stops too early'), ('SELECT 1 FORM p x', 'Look just before'),
            ('SELECT 1 FROM p WHERE count(*) > 1', 'belong in HAVING')]:
        with pytest.raises(sqlite3.Error) as e:
            db.query(sql)
        assert hint in analysis.explain(db, e.value), f'{sql}: {e.value}'
    assert analysis.explain(db, 'no such column: "nmae" - should this be a string literal in single-quotes?') == 'Did you mean name?'
    assert analysis.explain(db, 'database disk image is malformed') == ''


def test_documentation(library):
    text = analysis.documentation(library)
    assert re.search(r'\| author_id \| INTEGER \|  \| yes \|  \| authors\.id \|', text) and '```sql\nCREATE VIEW' in text
    link = next(t for t in analysis.model(library) if t.name == 'books').links[0]
    assert (link.column, link.table, link.to) == ('author_id', 'authors', 'id')


JS = """const A=require('./js/analysis.js'),D=require('./js/database.js'),S=require('./js/sample.js');
require('./vendor/sql-wasm-inline.js')({useOldExtensionFunctions:false}).then(SQL=>{
  const db=new D(SQL,null,'library.db'), plain=v=>typeof v==='bigint'?Number(v):v instanceof Uint8Array?Buffer.from(v).toString('hex'):v; db.name='library.db'; db.importSql(S.sql); db.commit();
  const out={doc:A.documentation(db), profiles:['authors','books','members','loans'].map(t=>{const p=A.profile(db,t);return [p.total,p.warnings,
    p.columns.map(c=>[c.name,c.filled,c.nulls,c.distinct,plain(c.min),plain(c.max),c.avg,c.top.map(r=>r.map(plain)),c.warnings,c.histogram])]}),
    search:A.search(db,'an').map(r=>[r.table,r.column,r.count,r.samples.map(plain)])};
  for(const t of ['authors','books','members','loans'])A.addSampleRows(db,t,40,7);
  out.rows=['authors','books','members','loans'].map(t=>db.query('SELECT * FROM '+t).rows.map(r=>r.map(plain)));
  process.stdout.write(JSON.stringify(out))})"""


def as_json(v):
    return json.loads(json.dumps(v, default=bytes.hex))


def test_same_results_as_the_javascript_version(library):
    js = json.loads(subprocess.run(['node', '-e', JS], cwd=ROOT, capture_output=True, check=True).stdout.decode('utf-8'))
    tables, db = ['authors', 'books', 'members', 'loans'], library
    assert analysis.documentation(db) == js['doc']
    ours = [(p.total, p.warnings, [(c.name, c.filled, c.nulls, c.distinct, c.min, c.max, c.avg, c.top, c.warnings, c.histogram) for c in p.columns])
            for p in (analysis.profile(db, t) for t in tables)]
    assert as_json(ours) == js['profiles']
    assert [[r.table, r.column, r.count, r.samples] for r in analysis.search(db, 'an')] == js['search'] != []
    for t in tables:
        analysis.add_sample_rows(db, t, 40, 7)
    assert as_json([db.query(f'SELECT * FROM {t}').rows for t in tables]) == js['rows']
