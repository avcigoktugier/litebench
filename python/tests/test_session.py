"""Session recovery: recording actions, running them again, and the files of the copies. Ported from tests/session.test.js."""
import json
import random
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import script
from litebench.core import ddl, session
from litebench.core.database import Database
from litebench.core.session import Store, capture, rebuild


def content(db):
    """Every byte that a user can see: used here in place of the faster check value of the program."""
    return db.dump(rowids=True)


def reload(db, prepare=None):
    meta, parts = capture(db)
    return rebuild(session.Copy(json.loads(json.dumps(meta)), parts), prepare)


def times(db):
    return [(s.label, s.time) for s in db.steps]


def same(db, joined=False, prepare=None):
    """After a reload: same content, the same pending actions, every undo gives the same state, revert gives the written state."""
    r = reload(db, prepare)
    new = r.db
    assert (r.problem, r.lost, r.joined) == ('', 0, joined)
    assert content(new) == content(db) and new.pending == db.pending and new.unsaved == db.unsaved
    assert new.baseline == db.baseline
    if not joined:
        assert times(new) == times(db)
        while db.steps:
            db.undo()
            new.undo()
            assert content(new) == content(db)
    db.revert()
    new.revert()
    assert content(new) == content(db) and not new.pending and new.value('PRAGMA integrity_check') == 'ok'
    return new


def test_nothing_pending(library):
    script(library, 'UPDATE books SET copies = 77 WHERE id = 1')
    library.commit()
    r = reload(library)
    assert content(r.db) == content(library) and r.db.unsaved and not r.db.pending and r.count == 0


@pytest.mark.parametrize('loaded', [False, True])
def test_edits_blobs_big_numbers_and_awkward_text(library, loaded):
    db = Database(library.to_bytes(), 'x.db') if loaded else library
    info = db.describe('members')
    db.update_cell(info, [1], 'name', "Şü'k\nrü \U0001F600")
    db.update_cell(info, [2], 'avatar', bytes([0, 255, 7]))
    db.update_cells(info, [([3], 'phone', None), ([4], 'phone', '007')])
    db.insert_row(info, {'name': 'Yeni', 'department': 'X'})
    db.delete_rows(db.describe('loans'), [[1], [2]])
    script(db, "CREATE TABLE n(a, b REAL); INSERT INTO n VALUES (9223372036854775807, 0.1), (-9007199254740993, 1e300), ('', x'')")
    db.update_cell(db.describe('n'), [1], 'a', 9007199254740993)
    db.insert_row(db.describe('n'), {'a': float('inf'), 'b': 0.1 + 0.2})
    assert len(db.steps) == 9 and all(s.redo.record.ops for s in db.steps)
    same(db)


def test_tables_indexes_views_triggers(library):
    db = library
    db.run_schema('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER REFERENCES books(id) ON DELETE CASCADE, note TEXT)')
    script(db, """INSERT INTO t(book_id, note) VALUES (1,'a'),(2,'b'); CREATE INDEX i ON t(note); CREATE VIEW v AS SELECT note FROM t;
        CREATE TRIGGER g AFTER INSERT ON t BEGIN UPDATE t SET note = upper(note) WHERE id = NEW.id; END; INSERT INTO t(book_id, note) VALUES (3,'c')""")
    d = ddl.parse(db.value("SELECT sql FROM sqlite_master WHERE name = 'books'"))
    for f in d.fields:
        f.original = f.name
        if f.name == 'genre':
            f.name = 'kind'
    db.alter_table('books', d)
    script(db, 'DELETE FROM t WHERE id = 1; DROP VIEW v')
    assert all(s.redo.record.ops for s in db.steps)
    same(db)


def test_imports_also_when_some_rows_were_refused(library):
    db = library
    db.import_rows('c', ['a', 'b'], [['1', 'x'], ['2', '']], types=['INTEGER', 'TEXT'])
    db.run_schema('CREATE UNIQUE INDEX u ON c(a)')
    db.import_rows('c', ['a', 'b'], [['1', 'y'], ['3', 'z']], conflict='IGNORE')
    db.import_sql('BEGIN; CREATE TABLE q(x); INSERT INTO q VALUES (1); COMMIT;')
    assert all(s.redo.record.ops for s in db.steps)
    same(db)


def test_current_timestamp_stays_the_same(library):
    db = library
    script(db, "CREATE TABLE log(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP); INSERT INTO log(at) VALUES (CURRENT_TIME || CURRENT_DATE)")
    db.insert_row(db.describe('log'), {})
    assert all(s.redo.record.ops for s in db.steps)
    assert abs(db.value("SELECT unixepoch(at) - unixepoch() FROM log WHERE id = 2")) <= 1
    time.sleep(1.1)
    same(db)


def test_chance_clock_and_own_functions_keep_their_result_each_as_its_own_action(library):
    db = library

    def own(d):
        d.add_function('dice', lambda *_: random.random(), 'random()')
    own(db)
    script(db, """CREATE TABLE r(id INTEGER PRIMARY KEY, x DEFAULT (hex(randomblob(8))), y);
        INSERT INTO r(y) VALUES (1); INSERT INTO r(y) VALUES (random()), (dice());
        UPDATE books SET copies = abs("RANDOM" () % 50); UPDATE r SET y = strftime('%f', 'now'); DELETE FROM loans WHERE id < 5;
        CREATE TABLE s(id INTEGER PRIMARY KEY AUTOINCREMENT, x); INSERT INTO s(x) VALUES (1); DELETE FROM s;
        CREATE VIRTUAL TABLE f USING fts4(body); INSERT INTO f VALUES ('kedi köpek'); INSERT INTO f SELECT 'x' || last_insert_rowid()""")
    kept = [s.redo.record.result is not None for s in db.steps]
    assert kept == [False, True, True, True, True, False, False, False, False, False, False, True]
    again = reload(db, own).db
    assert content(reload(again, own).db) == content(db)                # a second reload
    same(db, prepare=own).close()


def test_the_same_statement_twice_is_noticed_although_sqlite3_keeps_it_prepared(library):
    script(library, 'CREATE TABLE r(x); INSERT INTO r VALUES (random()); INSERT INTO r VALUES (random())')
    assert [s.redo.record.result is not None for s in library.steps] == [False, True, True]


def test_chance_inside_a_trigger_and_a_view(library):
    script(library, """CREATE TABLE r(x); CREATE VIEW v AS SELECT random() AS n; CREATE TRIGGER g AFTER DELETE ON loans BEGIN INSERT INTO r VALUES (random()); END;
        INSERT INTO r SELECT n FROM v; DELETE FROM loans WHERE id = 3""")
    assert [s.redo.record.result is not None for s in library.steps] == [False] * 3 + [True] * 2
    same(library)


def test_a_result_can_be_written_although_keys_and_rules_are_broken():
    db = Database()
    script(db, """CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(p REFERENCES p, n CHECK (n > 0))""")
    db.commit()
    script(db, """PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; INSERT INTO c VALUES (7, -1); PRAGMA ignore_check_constraints = OFF""")
    db.commit()
    script(db, 'PRAGMA foreign_keys = ON; INSERT INTO p VALUES (abs(random()))')
    r = reload(db)
    assert not r.lost and content(r.db) == content(db)
    r.db.commit()


def test_undo_and_redo_before_the_reload(library):
    script(library, 'DELETE FROM loans WHERE id = 1; DELETE FROM loans WHERE id = 2; DELETE FROM loans WHERE id = 3')
    library.undo(2)
    library.redo()
    assert len(library.steps) == 2
    same(library)


def test_more_than_200_actions(library):
    db = library
    for i in range(230):
        script(db, f'UPDATE books SET copies = {i} WHERE id = {1 + i % 31}')
    r = reload(db)
    assert not r.lost and content(r.db) == content(db) and len(r.db.steps) == len(db.steps) and r.db.merged and r.count == 230
    r.db.revert()
    db.revert()
    assert content(r.db) == content(db)
    script(db, 'DELETE FROM loans')                                     # the old actions are not run again
    same(db)


def test_settings_while_changes_are_pending(library):
    script(library, 'PRAGMA foreign_keys = OFF; DELETE FROM books WHERE id = 1; PRAGMA user_version = 9; PRAGMA recursive_triggers = OFF; DELETE FROM books WHERE id = 2')
    r = reload(library)
    assert not r.lost and content(r.db) == content(library)
    for db in (library, r.db):
        assert [db.pragma(p) for p in ('foreign_keys', 'recursive_triggers', 'user_version')] == [0, 0, 9]
        db.undo()
        assert db.pragma('user_version') == 9
        db.revert()
        assert db.pragma('user_version') == 0


def test_temporary_tables_and_attached_databases(library):
    db, other = library, library.to_bytes()
    script(db, 'CREATE TEMP TABLE x AS SELECT 5 AS n; UPDATE books SET copies = (SELECT n FROM x)')
    same(db)
    db.attach('b', 'b.db', other)
    script(db, 'UPDATE b.books SET copies = 0; UPDATE main.books SET copies = 6 WHERE id = 3; INSERT INTO main.authors(name) SELECT name FROM b.authors')
    r = reload(db)
    assert not r.lost and content(r.db) == content(db)


def test_after_a_reload_everything_goes_on(library):
    script(library, 'DELETE FROM loans WHERE id = 1; UPDATE books SET copies = 5')
    want = content(library)
    a = reload(library).db
    a.undo(2)
    a.redo()
    a.redo()
    assert content(a) == want
    b = reload(a).db
    assert content(b) == want
    b.commit()
    assert content(Database(b.to_bytes())) == want


def damage_sql(c, i, sql):
    step = c.meta['steps'][i]
    part = json.loads(c.parts.pop(step['part']))
    part['ops'][0][0] = sql
    data = json.dumps(part).encode()
    step['part'] = session._digest(data)
    c.parts[step['part']] = data


@pytest.mark.parametrize('damage', [
    lambda c: c.parts.pop(c.meta['steps'][1]['part']),
    lambda c: c.parts.update({c.meta['steps'][1]['part']: b'{}'}),
    lambda c: damage_sql(c, 1, 'UPDATE nothing SET x = 1'),
    lambda c: damage_sql(c, 2, 'DELETE FROM loans WHERE id = 10'),
    lambda c: damage_sql(c, 2, 'DELETE FROM loans WHERE id > 400'),
    lambda c: c.meta['steps'].pop()])
def test_a_damaged_record_brings_back_the_written_state_and_never_half(library, damage):
    written = content(library)
    script(library, 'DELETE FROM loans WHERE id = 1; UPDATE books SET copies = 5; DELETE FROM loans WHERE id = 9')
    c = capture(library)
    damage(c)
    r = rebuild(c)
    assert (r.lost, r.count, r.db.pending) == (3, 3, False) and r.problem and content(r.db) == written


def test_very_large_actions(library, monkeypatch):
    monkeypatch.setattr(session, 'LOG_LIMIT', 5000)
    library.import_rows('big', ['a'], [[str(i)] for i in range(1000)], types=['INTEGER'])
    assert library.steps[0].redo.record.result
    same(library)
    monkeypatch.setattr(session, 'RESULT_LIMIT', 5000)                  # not even the result: all actions come back as one
    script(library, 'DELETE FROM loans WHERE id = 1')
    library.import_rows('big', ['a'], [[str(i)] for i in range(1000)], types=['INTEGER'])
    script(library, 'DELETE FROM loans WHERE id = 2')
    r = reload(library)
    assert [s.label for s in r.db.steps] == ['Restored changes (3)']
    same(library, joined=True)


def test_recording_leaves_the_connection_as_it_was(library):
    con = library.con
    with pytest.raises(Exception):
        script(library, 'INSERT INTO books(id) VALUES (1)')
    assert library.con is con and not library.pending and library.session.now is None


def test_an_import_is_not_much_slower(library):
    rows = [[i, f'name {i}'] for i in range(50000)]
    t = time.perf_counter()
    library.import_rows('big', ['a', 'b'], rows, types=['INTEGER', 'TEXT'])
    assert time.perf_counter() - t < 2
    same(library)


# ---------------------------------------------------------------- the folder

def files(folder):
    return sorted(f.name.split('.', 1)[1][-5:] for f in Path(folder).iterdir())


def test_store_brings_the_database_back(library, tmp_path):
    folder = tmp_path / 'a' / 'b'
    first = Store(folder)
    assert first.restore() is None
    script(library, 'DELETE FROM loans WHERE id = 1; UPDATE books SET copies = abs(random())')
    assert first.save(library, {'tab': 'Browse'}) == ''
    library.undo()
    assert first.save(library, {'tab': 'Diagram'}) == '' and files(folder) == ['.part', '.part', 'json', 'lock']
    assert Store(folder).restore() is None                              # in use
    first.close()
    second = Store(folder)
    r = second.restore()
    assert r.extra == {'tab': 'Diagram'} and r.count == 1 and not r.lost and content(r.db) == content(library)
    r.db.commit()
    assert second.save(r.db) == '' and files(folder).count('.part') == 1
    second.close()


def test_two_programs_have_their_own_copies(library, people, tmp_path):
    a, b = Store(tmp_path), Store(tmp_path)
    assert a.save(library) == b.save(people) == ''
    a.close()
    c = Store(tmp_path)
    assert c.restore().db.name == 'library.db'
    b.close()
    assert Store(tmp_path).restore().db.name == 'untitled.db'


def test_old_copies_are_deleted_and_other_files_stay(people, tmp_path):
    (tmp_path / 'notes.json').write_text('mine')
    for i in range(8):
        s = Store(tmp_path)
        people.name = str(i)
        s.save(people)
        s.close()
        time.sleep(0.02)
    s = Store(tmp_path)
    assert s.restore().db.name == '7'
    assert len(list(tmp_path.glob('*.json'))) == Store.OLD + 1 and (tmp_path / 'notes.json').exists()
    s.close()


def test_what_is_not_kept(library, people, tmp_path, monkeypatch):
    s = Store(tmp_path)
    assert s.save(library) == ''
    library.untouched = library.fingerprint()
    assert s.save(library) == 'sample' and files(tmp_path) == ['lock']
    script(library, 'DELETE FROM loans WHERE id = 1')
    assert s.save(library) == ''
    assert s.save(library, encrypted=True) == 'encrypted' and files(tmp_path) == ['lock']
    assert s.save(Database()) == 'empty'
    assert s.save(Database(people.to_bytes(), read_only=True)) == 'read-only'
    monkeypatch.setattr(session, 'SIZE_LIMIT', 1000)
    assert s.save(people) == 'large' and '0 MB' in s.message('large') and s.message('sample') == ''


def test_forget(library, people, tmp_path):
    old, s = Store(tmp_path), Store(tmp_path)
    old.save(people)
    old.close()
    s.save(library)
    s.forget(library)
    assert files(tmp_path) == ['lock'] and s.save(library) == 'forgotten' and s.save(people) == ''


def test_damaged_files(library, tmp_path):
    script(library, 'DELETE FROM loans WHERE id = 1')

    def broken(which):
        s = Store(tmp_path)
        s.save(library)
        s.close()
        meta = json.loads(next(tmp_path.glob('*.json')).read_text())
        name = {'json': '*.json', 'base': f"*.{meta['base']}.part", 'step': f"*.{meta['steps'][0]['part']}.part"}[which]
        path = next(tmp_path.glob(name))
        path.write_bytes(path.read_bytes()[:100])
        return Store(tmp_path)
    s = broken('step')
    r = s.restore()
    assert r.lost == 1 and r.db.value('SELECT count(*) FROM loans') == 420
    s.drop()
    s.close()
    for which in ('json', 'base'):
        with pytest.raises(ValueError, match='damaged'):
            broken(which).restore()
        assert not list(tmp_path.glob('*.json'))


def test_a_failed_write_keeps_the_copy_before_it(library, tmp_path, monkeypatch):
    s = Store(tmp_path)
    s.save(library)
    want = content(library)
    script(library, 'DELETE FROM loans WHERE id = 1')

    def full(source, target):
        raise OSError('disk full')
    with monkeypatch.context() as m:
        m.setattr(session.os, 'replace', full)
        assert s.save(library) == 'full' and s.message('full')
    s.close()
    s = Store(tmp_path)
    assert content(s.restore().db) == want
    other = Database(library.baseline)
    monkeypatch.setattr(session.os, 'replace', full)
    assert s.save(other) == 'full' and not list(tmp_path.glob('*.json'))    # the copy belonged to the database before


def test_a_killed_program_leaves_its_copy(tmp_path):
    code = f"""import sys, os; sys.path.insert(0, {str(Path(__file__).resolve().parent.parent)!r})
from litebench.core.session import Store
from litebench.core.database import Database
db = Database(name='killed.db'); db.run_schema('CREATE TABLE t (x)'); s = Store({str(tmp_path)!r}); s.save(db); print('ready', flush=True); sys.stdin.readline(); os._exit(1)"""
    p = subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        assert p.stdout.readline().strip() == b'ready'
        assert Store(tmp_path).restore() is None
    finally:
        p.communicate(b'die\n')
    r = Store(tmp_path).restore()
    assert r.db.name == 'killed.db' and [s.label for s in r.db.steps] == ['CREATE TABLE t (x)']


def test_the_folder_cannot_be_used(library, tmp_path):
    (tmp_path / 'file').write_text('')
    s = Store(tmp_path / 'file')
    assert s.restore() is None and s.save(library) == 'full'


def test_the_clock_still_stands_after_another_page_size():
    from litebench.core import session
    db = Database()
    db.import_sql("CREATE TABLE t(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, x)")
    db.commit()
    db.set_pragma('page_size', 1024)
    assert ('current_timestamp', 0) in db._callables
    db.insert_row(db.describe('t'), {'x': 1})
    back = session.rebuild(session.capture(db)).db
    assert back.query('SELECT * FROM t').rows == db.query('SELECT * FROM t').rows and back.pending
