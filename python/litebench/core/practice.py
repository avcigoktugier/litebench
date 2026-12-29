"""SQL exercises that are checked automatically. They work on their own copies of the sample database."""
import json
import sqlite3
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .database import Database
from .i18n import DATA, T
from .sqltext import split_statements

_data = json.loads((DATA / 'practice.json').read_text(encoding='utf-8'))
TABLES = _data['tables']            # the columns that matter for the exercises: {table: 'id, name, ...'}
OTHER_ROWS = _data['other_rows']    # the same tables with other rows. An answer that only fits the rows on the screen fails there.


@dataclass
class Exercise:
    """solution is one right answer, others are accepted too. An exercise of a teacher's set (practiceset.py) brings its own
    state(db), tables and answer(db, run)."""
    id: str
    title: str
    task: str
    solution: str
    level: str = ''
    hint: str = ''
    columns: Optional[list] = None  # what the answer shows, in this order. None when it changes rows
    ordered: bool = False           # the rows must be sorted as asked
    change: bool = False            # the answer changes rows instead of showing them
    ids: bool = False               # the automatic number of a new row counts too, only in sets
    state: Optional[Callable] = field(default=None, compare=False, repr=False)
    tables: Optional[list] = field(default=None, compare=False, repr=False)
    answer: Optional[Callable] = field(default=None, compare=False, repr=False)


@dataclass
class Verdict:
    ok: bool
    message: str
    result: Any = None              # Result of the answer on the first database, None when it changes rows
    expected: Optional[list] = None  # the rows that were expected there


def exercises():
    """The built-in exercises in the language of the program."""
    return [Exercise(e['id'], T(e['title']), T(e['task']), e['solution'], T(e['level']), T(e['hint']), e.get('columns'), 'ordered' in e, e.get('change', False))
            for e in _data['exercises']]


def databases():
    """The two databases that answers are tried on."""
    sample, out = (DATA / 'sample.sql').read_text(encoding='utf-8'), []
    for more in ('', OTHER_ROWS):
        db = Database(name='library.db')
        db.import_sql(sample + '\n' + more)
        db.commit()
        out.append(db)
    return out


def state(db):
    """All rows that an answer may change. The id of an author is left out, because everybody may choose it."""
    queries = 'SELECT name, country, born FROM authors', 'SELECT * FROM books', 'SELECT * FROM members', 'SELECT * FROM loans'
    return [db.query(q, log=False).rows for q in queries]


def key(row):
    """A row in a form that can be compared: 3 and 3.0 are the same, and so are sums that differ only in the last digits."""
    return tuple(round(v, 6) if isinstance(v, float) else v for v in row)


def count_rows(n):
    return f"{n} {T('row') if n == 1 else T('rows')}"


def difference(got, want, ordered=False):
    """Compares two lists of rows. Returns '' or what is wrong."""
    a, b = [key(r) for r in got], [key(r) for r in want]
    if len(a) != len(b):
        return T('Your answer has {0}, but it should have {1}.', count_rows(len(a)), len(b))
    wrong = (Counter(a) - Counter(b)).total()
    if wrong:
        def any_order(rows):
            return Counter(frozenset(Counter(r).items()) for r in rows)
        if any_order(a) == any_order(b):
            return T('The values are right, but the columns are in another order.')
        return T('The number of rows is right, but {0} should be different.', count_rows(wrong))
    return T('The rows are right, but they are not sorted as asked.') if ordered and a != b else ''


def is_stopped(error):
    """Was the statement stopped with Database.interrupt or set_progress?"""
    return getattr(error, 'sqlite_errorcode', None) == sqlite3.SQLITE_INTERRUPT


def execute(statement, db):
    return db.execute(statement)


def check(databases, exercise, text, run=execute):
    """Checks an answer and returns a Verdict. run(statement, db) executes one statement and returns its Result; the screen
    can give its own, to stop an answer that takes too long. Raises when SQLite reports an error. The databases stay as they were."""
    statements, change = split_statements(text), exercise.change
    if not statements:
        return Verdict(False, T('Write an answer first.'))
    if not change and len(statements) > 1:
        return Verdict(False, T('Write one statement only.'))
    allowed = ('INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH') if change else ('SELECT', 'WITH', 'VALUES')
    if any(s.keyword not in allowed for s in statements):
        return Verdict(False, T('Change the rows with INSERT, UPDATE or DELETE.') if change else T('This exercise asks for a SELECT.'))
    look, first = exercise.state or state, None
    for n, db in enumerate(databases):
        result = None
        try:
            if change:
                for s in statements:
                    run(s, db)
                got = look(db)
                db.revert()
                run(split_statements(exercise.solution)[0], db)
                want = look(db)
            else:
                result = run(statements[0], db)
                if db.pending:                              # WITH ... DELETE
                    return Verdict(False, T('This exercise asks for a SELECT.'))
                got = result.rows
                want = exercise.answer(db, run) if exercise.answer else db.query(exercise.solution, log=False).rows
        finally:
            db.revert()
        first = first or (result, None if change else want)
        message = _wrong_tables(exercise, got, want) if change else _wrong_rows(exercise, result, want)
        if message:
            if n:
                message = T('This fits the rows you see, but it goes wrong when the tables have other rows. Look for a value you wrote by hand, or a condition that is not exact.')
            return Verdict(False, message, *first)
    return Verdict(True, T('Right!'), *first)


def _wrong_tables(exercise, got, want):
    for name, a, b in zip(exercise.tables or TABLES, got, want):
        if difference(a, b):
            if len(a) == len(b):
                return T('The table {0} does not have the right content afterwards.', name)
            return T('Afterwards {0} has {1} rows, but it should have {2}.', name, len(a), len(b))
    return ''


def _wrong_rows(exercise, result, want):
    n = len(result.columns)
    if n != len(exercise.columns):
        word = T('column') if n == 1 else T('columns')
        return T('Your answer has {0} {1}, but it should have {2}: {3}.', n, word, len(exercise.columns), ', '.join(exercise.columns))
    return difference(result.rows, want, exercise.ordered)
