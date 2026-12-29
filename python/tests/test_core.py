"""The model: SQL as text, CSV, table definitions and the class Database. Ported from tests/run.js."""
import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest
from conftest import SAMPLE, script
from litebench.core import csvtext, ddl, sqltext
from litebench.core.database import Database, fold

ROOT = Path(__file__).resolve().parent.parent.parent


def rows(db, sql):
    return db.query(sql).rows


def test_splitter_ignores_semicolons_in_strings_comments_and_triggers():
    s = sqltext.split_statements("""SELECT ';'; -- a;b
    /* ; */ CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT CASE WHEN 1 THEN 2 END; DELETE FROM y; END;
    SELECT "a;b" ;; SELECT 'it''s;'""")
    assert len(s) == 4
    assert (s[1].keyword, s[1].line) == ('CREATE', 2) and s[1].sql.endswith('END')


def test_tokenizer_keeps_every_character():
    for sql in ("SELECT 'açık', \"x\", 1.5e3 FROM [şehir] -- son\n/* open", "x'00' 'open", '`a``b` $1 é_1'):
        assert ''.join(t.text for t in sqltext.tokenize(sql)) == sql


def test_names_and_literals_are_quoted():
    assert sqltext.ident('a"b') == '"a""b"'
    assert [sqltext.literal(v) for v in ("it's", 2.0, 2, b'\x00\xff', None, 1e20, float('inf'))] == ["'it''s'", '2.0', '2', "X'00FF'", 'NULL', '100000000000000000000.0', '9e999']
    with pytest.raises(ValueError):
        sqltext.from_hex('ABC')


def test_csv():
    assert csvtext.parse('\ufeffa,b\r\n"x, ""y""","1\n2"\r\n\r\n,z') == [['a', 'b'], ['x, "y"', '1\n2'], ['', 'z']]
    with pytest.raises(ValueError):
        csvtext.parse('a,"b')
    assert csvtext.detect_delimiter('a;b;c,d') == ';'
    assert [csvtext.infer_type(v) for v in (['1', '', '-20'], ['1', '2.50'], ['007', '12'], ['', ''])] == ['INTEGER', 'REAL', 'TEXT', 'TEXT']
    data = [['a"b', 'x,y'], ['1\n2', 'ş']]
    assert csvtext.parse(csvtext.stringify(['h1', 'h2'], data))[1:] == data
    assert csvtext.stringify(['a', 'b'], [[None, '']]) == 'a,b\r\n,""\r\n'


def test_changes_stay_pending_until_written_and_can_be_reverted(people):
    db = people
    db.update_cell(db.describe('p'), [1], 'name', 'Deniz')
    assert db.pending
    with pytest.raises(ValueError):
        db.to_bytes()
    db.revert()
    assert db.value('SELECT name FROM p WHERE id = 1') == 'Ada'
    db.update_cell(db.describe('p'), [1], 'name', 'Deniz')
    db.commit()
    assert not db.pending and db.unsaved
    assert Database(db.to_bytes()).value('SELECT name FROM p WHERE id = 1') == 'Deniz'


def test_select_leaves_nothing_pending_and_a_failed_statement_keeps_earlier_ones(people):
    script(people, 'SELECT * FROM p; WITH c AS (SELECT 1) SELECT * FROM c')
    assert not people.pending
    script(people, "INSERT INTO p(name) VALUES ('Can')")
    with pytest.raises(sqlite3.Error):
        script(people, 'INSERT INTO p(name) VALUES (NULL)')
    assert people.pending and people.value('SELECT count(*) FROM p') == 4


def test_schema_changes_can_be_reverted_too(people):
    script(people, 'DROP TABLE p')
    people.revert()
    assert people.value('SELECT count(*) FROM p') == 3


def test_a_conflict_that_rolls_everything_back_is_noticed(people):
    db, bad = people, "INSERT OR ROLLBACK INTO p(id,name) VALUES (1,'x')"
    script(db, "INSERT INTO p(name) VALUES ('Can')")
    with pytest.raises(sqlite3.Error):
        script(db, bad)
    assert not db.pending
    with pytest.raises(sqlite3.Error):
        db.change(lambda: db.query(bad))
    assert not db.pending
    script(db, "INSERT INTO p(name) VALUES ('Can')")
    db.commit()


def test_transaction_commands_are_refused_and_vacuum_needs_no_pending_changes(people):
    with pytest.raises(ValueError, match='Write Changes'):
        script(people, 'BEGIN')
    script(people, 'DELETE FROM p')
    with pytest.raises(ValueError):
        script(people, 'VACUUM')
    people.commit()
    script(people, 'VACUUM')


def test_pragma_user_version_marks_the_file_as_unsaved(people):
    script(people, 'PRAGMA user_version')
    assert not people.unsaved
    script(people, 'PRAGMA user_version = 7')
    assert people.unsaved and Database(people.to_bytes()).pragma('user_version') == 7


def test_a_pragma_while_changes_are_pending_keeps_the_old_content_for_review(people):
    script(people, 'DELETE FROM p WHERE id = 1; PRAGMA user_version = 3')
    assert Database(people.baseline).value('SELECT count(*) FROM p') == 3


def test_filters(people):
    def names(column, text):
        return ','.join(r[1] for r in people.browse('p', filters={column: text}).rows)
    for column, text, want in [('name', 'e', 'Ece'), ('name', '%', '100%'), ('zip', '=007', 'Ada'), ('id', '>=2', 'Ece,100%'), ('id', '1~2', 'Ada,Ece'),
                               ('score', '=NULL', '100%'), ('score', '<>NULL', 'Ada,Ece'), ('name', "' OR 1=1 --", ''), ('name', '/^E/', 'Ece')]:
        assert names(column, text) == want, text


def test_filters_ignore_capitals_in_turkish_too(empty):
    db = empty
    script(db, "CREATE TABLE k (ad TEXT); INSERT INTO k VALUES ('Şeker'),('İzmir'),('ISPARTA'),('çay'),('i*b'),('i[b'),('i?b'),('ıi]x')")

    def count(ad):
        return db.browse('k', filters={'ad': ad}).total
    for t in ['şeker', 'ŞEKER', 'izmir', 'İZMİR', 'ısparta', 'isparta', 'Çay', 'i*b', 'i[b', 'i?b', 'İİ]X']:
        assert count(t) == 1, t
    for t in ['çay*', 'ş?ker', '[ş]', 'seker']:             # no signs with a special meaning, and accents still count
        assert count(t) == 0, t
    assert db.browse('k', anywhere='İZM').total == 1
    assert Database.matches('izmir', 'İZMİR') and Database.matches('ŞEK', 'şeker') and not Database.matches('sek', 'şeker')
    assert fold('Şeker İSTANBUL ığüö') == 'seker istanbul iguo' and db.value("SELECT fold('Yaşar')") == 'yasar'
    db.commit()
    script(db, 'PRAGMA case_sensitive_like = 1')
    assert count('şeker') == 0 and count('Şeker') == 1


def test_matches_speaks_the_filter_language():
    for text, value, want in [('>5', 7, True), ('>5', '10', True), ('10~20', 15.5, True), ('=NULL', None, True), ('<>NULL', None, False), ('/^a/', 'ab', True), ('/(/', 'x', False), ('=x', 'x', True), ('', None, True)]:
        assert Database.matches(text, value) is want, text


def test_sorting_paging_and_total(people):
    page = people.browse('p', sort=[('id', True)], limit=2, offset=1)
    assert (page.total, [r[0] for r in page.rows], page.keys) == (3, [2, 1], [(2,), (1,)])


def test_display_formats(people):
    assert people.browse('p', display={'name': 'upper(%1)'}).shown[0] == {'name': 'ADA'}


def test_64_bit_integers_and_blobs_survive(empty):
    script(empty, "CREATE TABLE t(a INTEGER, b BLOB); INSERT INTO t VALUES (9223372036854775807, x'00FF')")
    assert empty.browse('t').rows[0] == (9223372036854775807, b'\x00\xff')
    assert '"9223372036854775807"' in Database.to_json(['a'], [(9223372036854775807,)])


def test_rows_are_found_without_rowid_and_next_to_a_column_named_rowid(empty):
    script(empty, """CREATE TABLE w(a TEXT, b INT, v TEXT, PRIMARY KEY(b, a)) WITHOUT ROWID; INSERT INTO w VALUES ('x',1,'old'),('y',1,'old');
        CREATE TABLE r(_rowid_ TEXT, v TEXT); INSERT INTO r VALUES ('q','old'),('q','old')""")
    for t in ('w', 'r'):
        p = empty.browse(t)
        empty.update_cell(p.info, p.keys[1], 'v', 'new')
        assert [r[-1] for r in empty.browse(t).rows] == ['old', 'new']


def test_views_are_read_only_and_generated_columns_are_marked(people):
    script(people, 'CREATE VIEW v AS SELECT name FROM p; CREATE TABLE g(a INT, b INT AS (a*2))')
    assert not people.describe('v').editable and people.describe('g').columns[1].generated


def test_insert_and_delete_rows(people):
    info = people.describe('p')
    people.insert_row(info, {'name': 'Can'})
    with pytest.raises(sqlite3.Error, match='NOT NULL'):
        people.insert_row(info, {})
    people.delete_rows(info, [[1], [2]])
    assert [r[1] for r in people.browse('p').rows] == ['100%', 'Can']


def test_create_table_builder(empty):
    F = ddl.Field
    empty.run_schema(ddl.build('dept', [F('id', 'INTEGER', pk=True, ai=True), F('n', 'TEXT', dflt="it's", unique=True)]))
    empty.run_schema(ddl.build('emp "x"', [F('a', 'INTEGER', pk=True), F('b', 'INTEGER', pk=True, fk=ddl.Reference('dept', 'id')), F('age', 'INTEGER', check='age > 17', dflt='18')]))
    script(empty, 'INSERT INTO dept DEFAULT VALUES')
    assert empty.value('SELECT n FROM dept') == "it's"
    for sql, error in [('INSERT INTO "emp ""x""" VALUES (1, 99, 20)', 'FOREIGN KEY'), ('INSERT INTO "emp ""x""" VALUES (1, 1, 3)', 'CHECK')]:
        with pytest.raises(sqlite3.Error, match=error):
            script(empty, sql)
    with pytest.raises(ValueError):
        ddl.build('t', [F('a', 'TEXT', pk=True, ai=True)])


def test_create_index_builder(people):
    people.run_schema(Database.create_index_sql('i', 'p', [('zip', False, True), ('lower(name)', True, False)], True, 'zip IS NOT NULL'))
    assert next(o for o in people.objects() if o.type == 'index').table == 'p'


def test_row_import_is_all_or_nothing(people):
    assert people.import_rows('c', ['n', 'zip'], [['1', '06100'], ['2', '']], types=['INTEGER', 'TEXT']) == 2
    assert rows(people, 'SELECT * FROM c') == [(1, '06100'), (2, None)]
    with pytest.raises(ValueError, match='Row 2'):
        people.import_rows('p', ['id', 'name'], [['10', 'ok'], ['1', 'duplicate']])
    assert people.value('SELECT count(*) FROM p') == 3


def test_import_conflicts_defaults_and_missing_values(empty):
    script(empty, "CREATE TABLE t(id INTEGER PRIMARY KEY, a TEXT NOT NULL DEFAULT 'std', b TEXT); INSERT INTO t VALUES (1, 'old', 'x')")
    data = [['1', 'new', 'y'], ['2', '', '']]
    assert empty.import_rows('t', ['id', 'a', 'b'], data, empty_as='default', conflict='IGNORE') == 1
    assert rows(empty, 'SELECT * FROM t') == [(1, 'old', 'x'), (2, 'std', None)]
    empty.import_rows('t', ['id', 'a', 'b'], data, empty_as='text', conflict='REPLACE')
    assert rows(empty, 'SELECT * FROM t') == [(1, 'new', 'y'), (2, '', '')]
    with pytest.raises(ValueError, match='required'):
        empty.import_rows('t', ['id', 'a'], [['3', '']], fail_on_missing=True)


def test_dump_of_the_sample_restores_an_identical_database(library, empty):
    empty.import_sql(library.dump())
    empty.commit()
    assert empty.dump() == library.dump() and library.value('PRAGMA integrity_check') == 'ok'
    assert {'trigger', 'view'} <= {o.type for o in library.objects()}


def test_dump_options(library, empty):
    text = library.dump(only=['authors'], multi=5, names=False, if_not_exists=True)
    assert 'CREATE TABLE IF NOT EXISTS authors' in text and text.count('INSERT INTO') == 3 and 'books' not in text
    script(empty, 'CREATE TABLE a(x); INSERT INTO a VALUES (1); CREATE VIEW v AS SELECT * FROM a')
    again = empty.dump(drop=True)
    empty.import_sql('DELETE FROM a; INSERT INTO a VALUES (5), (6);')
    empty.import_sql(again)
    assert empty.value('SELECT group_concat(x) FROM v') == '1'


def test_sql_import_takes_rows_in_any_order_but_refuses_broken_references(empty):
    empty.import_sql('BEGIN; CREATE TABLE a(id INTEGER PRIMARY KEY); CREATE TABLE b(a REFERENCES a(id)); INSERT INTO b VALUES (1); INSERT INTO a VALUES (1); COMMIT;')
    empty.commit()
    with pytest.raises(ValueError, match='foreign key'):
        empty.import_sql('INSERT INTO b VALUES (55);')
    assert not empty.pending


def test_a_file_that_is_not_a_database_is_refused():
    with pytest.raises(sqlite3.Error):
        Database(b'A' * 2000)


def test_undo_and_redo_step_by_step(people):
    db, info = people, people.describe('p')

    def names():
        return ','.join(r[0] for r in rows(db, 'SELECT name FROM p ORDER BY id'))
    db.update_cell(info, [1], 'name', 'A')
    db.insert_row(info, {'name': 'B'})
    script(db, 'DELETE FROM p WHERE id = 2; SELECT 1')
    assert len(db.steps) == 3 and names() == 'A,100%,B'
    db.undo()
    assert names() == 'A,Ece,100%,B'
    db.undo(2)
    assert names() == 'Ada,Ece,100%' and not db.pending
    for _ in range(3):
        db.redo()
    assert names() == 'A,100%,B' and not db.undone
    db.commit()
    assert not db.steps


def test_hundreds_of_steps_are_merged_but_can_still_be_reverted(people):
    for i in range(450):
        people.update_cell(people.describe('p'), [1], 'name', f'n{i}')
    assert people.merged and len(people.steps) <= 200
    people.undo(200)
    assert people.pending
    people.revert()
    assert people.value('SELECT name FROM p WHERE id=1') == 'Ada'


def test_read_only_databases_cannot_be_changed(people):
    db = Database(people.to_bytes(), 'x', read_only=True)
    for sql in ('DELETE FROM p', 'PRAGMA query_only = 0'):
        with pytest.raises((sqlite3.Error, ValueError)):
            script(db, sql)
    with pytest.raises(ValueError, match='read-only'):
        db.change(lambda: None)
    assert len(script(db, 'SELECT * FROM p')[0].rows) == 3


TRICKY = '''CREATE TABLE "my table" (id INTEGER PRIMARY KEY AUTOINCREMENT, -- the key
  [first name] TEXT NOT NULL DEFAULT 'a,b' COLLATE NOCASE, price DECIMAL(10, 2) DEFAULT -1.5 CHECK (price > (-2)),
  code TEXT CONSTRAINT code_len CHECK (length(code) < 9), dept INT REFERENCES dept(id) ON DELETE SET NULL ON UPDATE CASCADE,
  twice GENERATED ALWAYS AS (price * 2) STORED, note UNIQUE ON CONFLICT IGNORE, CONSTRAINT u UNIQUE (code, dept), CHECK (price <> 7))'''


def test_create_table_is_read_completely(empty):
    t = ddl.parse(TRICKY)
    f = {x.name: x for x in t.fields}
    assert t.name == 'my table' and len(t.fields) == 7 and f['id'].pk and f['id'].ai
    assert (f['first name'].dflt, f['first name'].collate, f['first name'].notnull) == ("'a,b'", 'NOCASE', True)
    assert (f['price'].type, f['price'].dflt, f['price'].check) == ('DECIMAL(10, 2)', '-1.5', 'price > (-2)')
    assert f['code'].extra == 'CONSTRAINT code_len CHECK (length(code) < 9)'
    assert f['dept'].fk == ddl.Reference('dept', 'id', 'ON DELETE SET NULL ON UPDATE CASCADE')
    assert f['twice'].extra == 'GENERATED ALWAYS AS (price * 2) STORED' and f['note'].extra == 'UNIQUE ON CONFLICT IGNORE'
    assert len(t.constraints) == 2
    again = ddl.build_def(t)
    assert ddl.build_def(ddl.parse(again)) == again
    script(empty, 'CREATE TABLE dept(id INTEGER PRIMARY KEY)')
    empty.run_schema(again)


def test_modify_table_keeps_rows_and_references(empty):
    db = empty
    script(db, '''CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, size TEXT, old TEXT);
        CREATE TABLE child(id INTEGER PRIMARY KEY, p INTEGER REFERENCES parent(id) ON DELETE CASCADE);
        CREATE INDEX by_size ON parent(size); CREATE VIEW v AS SELECT name FROM parent;
        CREATE TRIGGER tr AFTER INSERT ON parent BEGIN INSERT INTO child(p) VALUES (NEW.id); END;
        INSERT INTO parent(name, size) VALUES ('a', '10'), ('b', '9'); DELETE FROM parent WHERE id = 2''')
    db.commit()
    t = ddl.parse(db.value("SELECT sql FROM sqlite_master WHERE name = 'parent'"))
    for f in t.fields:
        f.original = f.name
    key, name, size, _ = t.fields
    size.type, size.check, name.name = 'INTEGER', 'size > 0', 'title'
    t.fields, t.name = [key, size, name, ddl.Field('extra', 'TEXT', dflt='x')], 'mother'
    db.alter_table('parent', t)
    db.commit()
    assert rows(db, 'SELECT * FROM mother') == [(1, 10, 'a', 'x')]
    assert db.value('SELECT count(*) FROM child') == 1 and db.value('SELECT title FROM v') == 'a'
    assert 'mother' in db.value("SELECT sql FROM sqlite_master WHERE name = 'child'")
    assert len([o for o in db.objects() if o.name in ('by_size', 'tr')]) == 2
    assert db.value("SELECT seq FROM sqlite_sequence WHERE name = 'mother'") == 2      # id 2 is not given out again
    with pytest.raises(sqlite3.Error, match='CHECK'):
        script(db, 'INSERT INTO mother(size) VALUES (-1)')
    assert db.value('PRAGMA integrity_check') == 'ok'
    assert Database(db.to_bytes() if not db.pending else db.baseline).value('SELECT count(*) FROM mother') == 1


def test_modify_table_that_does_not_fit_changes_nothing(people):
    before, t = people.dump(), ddl.parse(people.value("SELECT sql FROM sqlite_master WHERE name = 'p'"))
    for f in t.fields:
        f.original = f.name
        f.notnull = f.notnull or f.name == 'score'
    with pytest.raises(sqlite3.Error, match='NOT NULL'):
        people.alter_table('p', t)
    assert people.dump() == before and not people.pending


def test_modify_table_keeps_rowids_that_no_column_shows(empty):
    script(empty, "CREATE TABLE t(a TEXT); INSERT INTO t(rowid, a) VALUES (7, 'x')")
    t = ddl.parse('CREATE TABLE t(a TEXT)')
    t.fields[0].original, t.fields[0].notnull = 'a', True
    empty.alter_table('t', t)
    assert empty.value('SELECT rowid FROM t') == 7


def test_attached_databases(people):
    other = Database()
    script(other, "CREATE TABLE city(zip TEXT, n TEXT); INSERT INTO city VALUES ('007', 'Adana')")
    other.commit()
    people.attach('geo', 'geo.db', other.to_bytes())
    assert people.value('SELECT n FROM p JOIN geo.city USING (zip)') == 'Adana'
    name = next(n for n in people.table_names() if 'city' in n)
    page = people.browse(name)
    assert Database.label(name) == 'geo.city'
    people.update_cell(page.info, page.keys[0], 'n', 'Mersin')
    people.undo()
    people.redo()
    people.commit()
    assert Database(people.attached_bytes('geo')).value('SELECT n FROM city') == 'Mersin'
    with pytest.raises(sqlite3.Error):
        people.attach('bad', 'bad.db', b'A' * 2000)
    people.detach('geo')
    assert people.table_names() == ['p']


def test_page_size_auto_vacuum_and_journal_mode(library):
    before = library.dump()
    library.set_pragma('page_size', 1024)
    library.set_pragma('auto_vacuum', 1)
    library.set_pragma('journal_mode', 'wal')
    again = Database(library.to_bytes())
    assert (again.pragma('page_size'), again.pragma('auto_vacuum'), again.pragma('journal_mode')) == (1024, 1, 'wal') and again.dump() == before


def test_reserved_bytes_for_encryption(library):
    library.set_pragma('user_version', 5)
    data = library.with_reserve(80, 4096)
    copy = Database(data)
    assert data[20] == 80 and copy.dump() == library.dump() and copy.value('PRAGMA integrity_check') == 'ok' and copy.pragma('user_version') == 5


def test_modules_the_web_version_does_not_have(empty):
    script(empty, "CREATE VIRTUAL TABLE f USING fts5(t); INSERT INTO f VALUES ('kara kitap'); CREATE VIRTUAL TABLE r USING rtree(id, a, b)")
    assert empty.value("SELECT count(*) FROM f WHERE f MATCH 'kitap'") == 1


def test_a_running_query_can_be_stopped(empty):
    calls = []
    empty.set_progress(lambda: calls.append(1) or len(calls) > 5)
    with pytest.raises(sqlite3.OperationalError, match='interrupted'):
        script(empty, 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*) FROM n')
    empty.set_progress(None)
    assert empty.value('SELECT 1') == 1 and not empty.pending


@pytest.mark.skipif(not shutil.which('node') or not (ROOT / 'js').exists(), reason='needs Node and the JavaScript version')
def test_same_dump_as_the_javascript_version(library):
    code = """const D=require('./js/database.js'),S=require('./js/sample.js'),init=require('./vendor/sql-wasm-inline.js');
      init({useOldExtensionFunctions:false}).then(SQL=>{const d=new D(SQL);d.importSql(S.sql);d.commit();process.stdout.write(d.dump({rowids:true,multi:7}))})"""
    js = subprocess.run(['node', '-e', code], cwd=ROOT, capture_output=True, check=True).stdout.decode('utf-8')
    assert js == library.dump(rowids=True, multi=7) and len(js) > 20000


def test_sample_is_the_one_of_the_javascript_version(library):
    assert library.value('SELECT count(*) FROM loans') == 420 and SAMPLE


def test_a_writing_statement_cannot_be_stopped_while_older_changes_are_pending(people):
    script(people, "INSERT INTO p(name) VALUES ('Can')")
    people.set_progress(lambda: people.can_stop, 1000)
    script(people, 'CREATE TABLE big AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 5000) SELECT i FROM n')
    assert len(people.steps) == 2 and people.value('SELECT count(*) FROM p') == 4
    with pytest.raises(sqlite3.OperationalError, match='interrupted'):
        script(people, 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*) FROM n')
    people.set_progress(None)
    assert people.pending and len(people.steps) == 2


def test_another_page_size_keeps_settings_functions_and_attached_databases(library, people):
    library.attach('other', 'other.db', people.to_bytes())
    library.add_function('twice', lambda a: 2 * a, 'lambda a: 2 * a')
    script(library, 'PRAGMA foreign_keys = 0; PRAGMA recursive_triggers = 1; PRAGMA case_sensitive_like = 1')
    for size in (512, 65536, 1024, 8192) * 3:
        library.set_pragma('page_size', size)
        assert library.pragma('page_size') == size and library.value('PRAGMA integrity_check') == 'ok' and library.browse('loans').total == 420
        library.update_cell(library.describe('books'), [1], 'title', 'x' * 3000)
        library.undo()
    assert (library.pragma('foreign_keys'), library.pragma('recursive_triggers'), library.value("SELECT 'a' LIKE 'A'"), library.value('SELECT twice(4)')) == (0, 1, 0, 8)
    assert library.value('SELECT count(*) FROM other.p') == 3


def test_an_error_in_the_progress_handler_never_stops_a_statement(people, capsys):
    script(people, "INSERT INTO p(name) VALUES ('Can')")
    people.set_progress(lambda: 1 / 0, 1000)
    script(people, 'CREATE TABLE big AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 5000) SELECT i FROM n')
    people.set_progress(None)
    assert len(people.steps) == 2 and 'ZeroDivisionError' in capsys.readouterr().err
