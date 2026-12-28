"""The built-in exercises. Ported from tests/run.js ("practice: ...")."""
import json
import re
import sqlite3
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from litebench.core import practice
from litebench.core.i18n import DATA

ROOT = Path(__file__).resolve().parent.parent.parent
EXERCISES = {e.id: e for e in practice.exercises()}


@pytest.fixture(scope='module')
def dbs():
    return practice.databases()


@pytest.fixture(autouse=True)
def unchanged(dbs):
    before = [practice.state(db) for db in dbs]
    yield
    assert [practice.state(db) for db in dbs] == before and not any(db.pending for db in dbs)


@pytest.mark.parametrize('id', EXERCISES)
def test_every_solution_is_accepted(dbs, id):
    e = EXERCISES[id]
    verdict = practice.check(dbs, e, e.solution)
    assert verdict.ok and verdict.message == 'Right!'
    if e.change:
        assert verdict.result is None and verdict.expected is None
        return
    assert verdict.result.rows == verdict.expected
    column = next(x for x in json.loads((DATA / 'practice.json').read_text(encoding='utf-8'))['exercises'] if x['id'] == id).get('ordered')
    for db in dbs:
        rows = db.query(e.solution).rows
        assert rows and len(rows[0]) == len(e.columns)
        if e.ordered:                                       # otherwise two orders would be right
            assert len({r[column] for r in rows}) == len(rows)


def test_there_are_twenty_different_exercises():
    assert len(EXERCISES) == len(practice.exercises()) == 20
    assert {i for i, e in EXERCISES.items() if e.ordered} == {'oldest', 'running-total'}


@pytest.mark.parametrize('id, sql, message', [
    ('never-lent', 'SELECT title AS x FROM books WHERE id NOT IN (SELECT book_id FROM loans) ORDER BY 1 DESC;', 'Right!'),
    ('top-member', 'WITH c AS (SELECT member_id, count(*) n FROM loans GROUP BY 1) SELECT name, n FROM c JOIN members ON id = member_id WHERE n = (SELECT max(n) FROM c)', 'Right!'),
    ('add-author', "INSERT INTO authors VALUES (777, 'Elif Şafak', 'Türkiye', 1971)", 'Right!'),
    ('never-lent', "SELECT 'Frankenstein'", 'other rows'),
    ('the-titles', "SELECT title FROM books WHERE title LIKE 'The%'", 'other rows'),
    ('all-books', 'SELECT year, title FROM books', 'columns are in another order'),
    ('all-books', 'SELECT title FROM books', '1 column, but it should have 2: title, year.'),
    ('all-books', 'SELECT title, year FROM books LIMIT 3', '3 rows, but it should have 31'),
    ('all-books', 'SELECT title, copies FROM books', 'should be different'),
    ('oldest', 'SELECT * FROM (SELECT title, year FROM books ORDER BY year LIMIT 5) ORDER BY year DESC', 'not sorted'),
    ('delete-loans', 'DELETE FROM loans', 'loans has 0 rows'),
    ('more-copies', 'UPDATE books SET copies = copies + 1', 'table books')])
def test_other_right_answers_are_accepted_and_wrong_ones_explained(dbs, id, sql, message):
    assert message in practice.check(dbs, EXERCISES[id], sql).message


@pytest.mark.parametrize('id, sql', [('all-books', ''), ('all-books', 'DELETE FROM loans'), ('all-books', 'WITH x AS (SELECT 1) DELETE FROM loans'), ('all-books', 'SELECT 1; SELECT 2'),
                                     ('more-copies', 'DROP TABLE loans'), ('more-copies', 'PRAGMA foreign_keys = 0'), ('more-copies', 'SELECT 1')])
def test_answers_that_are_not_allowed_change_nothing(dbs, id, sql):
    assert not practice.check(dbs, EXERCISES[id], sql).ok


def test_errors_of_sqlite_come_through(dbs):
    with pytest.raises(sqlite3.Error, match='no such column'):
        practice.check(dbs, EXERCISES['all-books'], 'SELECT titel FROM books')
    with pytest.raises(sqlite3.Error, match='CHECK'):
        practice.check(dbs, EXERCISES['more-copies'], 'DELETE FROM loans; UPDATE books SET copies = -1')


def test_rows_are_compared_by_value():
    assert practice.difference([(3, .1 + .2)], [(3.0, .3)]) == ''
    for a, b in [('3', 3), (None, ''), (b'a', 'a'), (None, 0)]:
        assert practice.difference([(a,)], [(b,)]), (a, b)
    assert '1 row should' in practice.difference([(1,), (1,)], [(1,), (2,)])
    assert practice.difference([(2,), (1,)], [(1,), (2,)]) == ''
    assert 'sorted' in practice.difference([(2,), (1,)], [(1,), (2,)], True)


@pytest.mark.parametrize('id, sql', [('count-loans', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n'),
                                     ('more-copies', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) UPDATE books SET copies = (SELECT max(i) FROM n)')])
def test_an_endless_answer_can_be_stopped(dbs, id, sql):
    end = time.monotonic() + .1
    for db in dbs:
        db.set_progress(lambda: time.monotonic() > end)
    try:
        with pytest.raises(sqlite3.OperationalError) as error:
            practice.check(dbs, EXERCISES[id], sql)
    finally:
        for db in dbs:
            db.set_progress(None)
    assert practice.is_stopped(error.value) and not practice.is_stopped(sqlite3.OperationalError('x'))


def test_the_screen_can_run_the_statements_itself(dbs):
    seen = []

    def run(statement, db):
        seen.append((statement.keyword, db))
        return db.execute(statement)
    assert practice.check(dbs, EXERCISES['all-books'], EXERCISES['all-books'].solution, run).ok
    assert seen == [('SELECT', db) for db in dbs]


def timeless(dump):
    """Triggers write the present time, which differs between the two versions."""
    return re.sub(rf"'{datetime.now(timezone.utc).year}-\d\d-\d\d \d\d:\d\d:\d\d'", "'now'", dump)


def test_same_databases_and_exercises_as_the_javascript_version(dbs):
    code = """const P=require('./js/practice.js');require('./vendor/sql-wasm-inline.js')({useOldExtensionFunctions:false}).then(SQL=>
      process.stdout.write(JSON.stringify([P.databases(SQL).map(d=>d.dump()),P.EXERCISES.map(e=>[e.id,e.title,e.task,e.solution,e.level,e.hint])])))"""
    js = json.loads(subprocess.run(['node', '-e', code], cwd=ROOT, capture_output=True, check=True).stdout.decode('utf-8'))
    js[0] = [timeless(d) for d in js[0]]
    assert js == [[timeless(db.dump()) for db in dbs], [[e.id, e.title, e.task, e.solution, e.level, e.hint] for e in practice.exercises()]]
