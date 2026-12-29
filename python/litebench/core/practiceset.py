"""Exercise sets written by a teacher: the set file (.lbset), the second database, the result file (.lbresult), the table of a class.

The files are the same as those of the JavaScript version. They may come from anywhere, so everything in them is checked.
"""
import base64
import json
import math
import os
import re
import secrets
import sqlite3
import tempfile
import time
from collections import Counter
from contextlib import suppress
from dataclasses import asdict, dataclass, field, fields, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from . import csvtext, practice
from .database import Database, fold
from .i18n import T
from .practice import Exercise, is_stopped
from .sqltext import ident, split_statements, tokenize

MB = 1_000_000
MAX_FILE, MAX_DATABASE, MAX_RESULT = 60 * MB, 20 * MB, 5 * MB
MAX_EXERCISES, MAX_COLUMNS, MAX_TITLE, MAX_TEXT, MAX_SQL, MAX_ROWS = 200, 100, 120, 4000, 20000, 60000
SQL_ERRORS = (sqlite3.Error, sqlite3.Warning, ValueError, OverflowError)


@dataclass
class ExerciseSet:
    id: str
    title: str
    name: str                       # of the database
    exercises: list
    databases: list                 # one or two files as bytes, the second one has other rows
    solutions: bool = False         # students may look at them
    derived: bool = False           # the second database was made by derive()


# ---------------------------------------------------------------- small helpers

def new_id(prefix):
    """Exercises get a new id when their solution changes, so an old success never counts for a new question."""
    return f'{prefix}-{secrets.token_hex(8)}'


def veil(sql):
    """Keeps a solution from being read by accident in a text editor. This is no protection."""
    return base64.b64encode(sql.encode()).decode()[::-1]


def unveil(text):
    return base64.b64decode(text[::-1], validate=True).decode()


def _random(seed):
    """The generator of the JavaScript version, so that both make the same second database."""
    while True:
        seed = (seed * 1664525 + 1013904223) % 2 ** 32
        yield seed / 2 ** 32


def _shuffle(items, random):
    a = list(items)
    for i in range(len(a) - 1, 0, -1):
        j = int(next(random) * (i + 1))
        a[i], a[j] = a[j], a[i]
    return a


def outside(sql):
    """The keywords of a statement that stand outside of all brackets: [(word, start)]"""
    out, depth = [], 0
    for t in tokenize(sql):
        depth += (t.text == '(') - (t.text == ')')
        if depth == 0 and t.kind == 'keyword':
            out.append((t.text.upper(), t.start))
    return out


def changes(sql):
    """True when the statement changes rows, False when it shows them. Everything else is refused, for example ATTACH or DROP."""
    statements = split_statements(sql)
    if len(statements) != 1:
        raise ValueError(T('the solution must be one statement.') if statements else T('the solution is missing.'))
    keyword = statements[0].keyword
    if keyword in ('SELECT', 'VALUES'):
        return False
    if keyword in ('INSERT', 'UPDATE', 'DELETE', 'REPLACE'):
        return True
    if keyword != 'WITH':
        raise ValueError(T('the solution must be a SELECT, INSERT, UPDATE or DELETE.'))
    words = [w for w, _ in outside(statements[0].sql)] + ['']
    return any(w in ('INSERT', 'UPDATE', 'DELETE') or (w == 'REPLACE' and after == 'INTO') for w, after in zip(words, words[1:]))


# ---------------------------------------------------------------- the databases of a set

@dataclass
class Known:
    """What a table held when the database was opened."""
    name: str
    at: int                         # position of the INTEGER PRIMARY KEY, or -1
    ids: set


def open_database(data, name='set.db'):
    """Opens one database of a set. Its attribute `known` remembers which rows it has, see state()."""
    if len(data) > MAX_DATABASE:
        raise ValueError(T('The database is larger than {0} MB.', MAX_DATABASE // MB))
    db = None
    try:
        db = Database(data, name)
        db.muted = True
        sound = db.value('PRAGMA quick_check(1)') == 'ok'
    except SQL_ERRORS:
        sound = False
    if not sound:
        if db:
            db.close()
        raise ValueError(T('The database in it is damaged.'))
    try:
        db.known = [_known(db, t) for t in tables_of(db)]
    except Exception:
        db.close()
        raise
    return db


def _known(db, table):
    columns = db.describe(table).columns
    pk = [i for i, c in enumerate(columns) if c.pk]
    if len(pk) != 1 or columns[pk[0]].type.upper() != 'INTEGER':
        return Known(table, -1, set())
    return Known(table, pk[0], {r[0] for r in db.query(f'SELECT {ident(columns[pk[0]].name)} FROM {ident(table)}', log=False).rows})


def tables_of(db):
    return [o.name for o in db.objects() if o.type == 'table' and o.kind != 'shadow' and o.name != 'sqlite_sequence']


def _count(db, table):
    return db.value(f'SELECT count(*) FROM {ident(table)}')


def clean(data):
    """A copy without the remains of deleted rows: a set file goes to other people."""
    db = Database(data)
    try:
        db.run('VACUUM')
        return db.con.serialize()
    finally:
        db.close()


_TIME = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}')


def state(db, exact=False):
    """All rows of all tables: this is what an answer that changes data is judged by. Two things may differ between right answers and
    are left out: the automatic number of a row that is new (unless `exact`), and a time that is now, for example from CURRENT_TIMESTAMP."""
    clocks = datetime.now(timezone.utc).replace(tzinfo=None), datetime.now()        # it may be written in UTC or in local time

    def value(v):
        if isinstance(v, str) and _TIME.match(v):
            with suppress(ValueError):                      # 2026-02-31 is only text
                then = datetime.fromisoformat(v[:19])
                if any(abs(then - now) < timedelta(minutes=2) for now in clocks):
                    return 'now'
        return v

    return [[tuple('new' if i == t.at and not exact and v not in t.ids else value(v) for i, v in enumerate(r))
             for r in db.query(f'SELECT * FROM {ident(t.name)}', log=False).rows] for t in db.known]


def ready(e, db):
    """An exercise of a set in the form that practice.check understands. db: the first database of the set."""
    statement = split_statements(e.solution)[0]

    def answer(d, run):
        try:
            rows = run(statement, d).rows
            if d.pending:
                raise ValueError(T('it changes rows'))
            return rows
        except SQL_ERRORS as x:
            if is_stopped(x):
                raise
            raise ValueError(T('The solution stored in this set does not work: {0}', x)) from x

    return replace(e, tables=[t.name for t in db.known], state=lambda d: state(d, e.ids), answer=answer)


def same_tables(a, b):
    """Solutions run on both databases, so both need the same tables and columns."""
    def columns(db):
        return {t: [c.name for c in db.describe(t).columns] for t in tables_of(db)}
    other = columns(b)
    for table, names in columns(a).items():
        if table not in other:
            raise ValueError(T('The second database has no table {0}.', table))
        if other[table] != names:
            raise ValueError(T('The table {0} has other columns in the second database.', table))


# ---------------------------------------------------------------- a second database, made from the first

@dataclass(eq=False)
class _Table:
    name: str
    info: Any
    names: list                     # of the columns, in small letters
    keys: list
    rows: list
    pk: list                        # positions of the key columns
    fixed: set                      # positions of the columns whose values must stay in their row
    gone: set = field(default_factory=set)      # numbers of the rows that are taken away


@dataclass(eq=False)
class _Link:
    child: _Table
    parent: _Table
    columns: list                   # positions in the child. None: there is no such column
    to: list                        # positions in the parent
    children: dict = field(default_factory=dict)
    parents: dict = field(default_factory=dict)
    all: bool = False               # every department has a member: keep it that way


def _find(items, x):
    return items.index(x) if x in items else None


def _key(row, positions):
    """The values that a link compares, or None when one is missing."""
    values = [None if i is None else row[i] for i in positions]
    return None if None in values else practice.key(values)


def _read(db):
    """Reads all tables with their links, declared or evident from the names."""
    tables = []
    for o in db.objects():
        if o.type != 'table' or o.kind != 'table' or o.name == 'sqlite_sequence':
            continue
        info = db.describe(o.name)
        k = len(info.key)
        rows = db.query(f"SELECT {', '.join(info.key + [ident(c.name) for c in info.columns])} FROM {ident(o.name)}", log=False).rows if k else []
        unique = {r[0] for r in db.query('SELECT i.name FROM pragma_index_list(?) l, pragma_index_info(l.name) i WHERE l."unique"', [o.name], log=False).rows}
        tables.append(_Table(o.name, info, [c.name.lower() for c in info.columns], [r[:k] for r in rows], [r[k:] for r in rows],
                             sorted((i for i, c in enumerate(info.columns) if c.pk), key=lambda i: info.columns[i].pk),
                             {i for i, c in enumerate(info.columns) if c.pk or c.generated or c.name in unique}))
    links = []
    for child in tables:
        groups = {}
        for column, table, to, _, _, n, seq in sorted(db.foreign_keys(child.name), key=lambda k: (k[5], k[6])):
            parent = next((t for t in tables if t.name.lower() == table.lower()), None)
            if not parent:
                continue
            link = groups.setdefault(n, _Link(child, parent, [], []))
            link.columns.append(_find(child.names, column.lower()))
            link.to.append(_find(parent.names, to.lower()) if to is not None else parent.pk[seq] if seq < len(parent.pk) else None)
        links += groups.values()
        declared = {i for link in groups.values() for i in link.columns}
        for i in range(len(child.names)):                   # many school databases do not declare their foreign keys
            parent = None if i in declared else next((t for t in tables if _refers(child, i, t)), None)
            if parent:
                links.append(_Link(child, parent, [i], [parent.pk[0]]))
    for link in links:
        if link.child is link.parent:                       # a tree must not become a circle
            link.child.fixed.update(link.columns)
    return tables, links


def _refers(child, i, parent):
    """Do the name and the values of a column say that it refers to this table?"""
    if len(parent.pk) != 1 or (parent is child and parent.pk[0] == i):
        return False
    name, table, key = child.names[i], parent.name.lower(), parent.pk[0]
    stem = re.sub(r'_?id\Z', '', name)
    if parent is child:
        fits = re.search('parent|manager|boss|superior|reports', name)
    else:
        fits = (name == parent.names[key] and name != 'id') or (stem != name and len(stem) > 2 and table.startswith(stem[:max(3, len(stem) - 1)]))
    if not fits:
        return False
    used = {practice.key([r[i]]) for r in child.rows if r[i] is not None}
    return bool(used) and used <= {practice.key([r[key]]) for r in parent.rows}


def _decides(x, y):
    """Do equal values in x always stand next to equal values in y, more often than by chance?"""
    pairs = [(a, b) for a, b in zip(x, y) if a is not None]
    distinct = len({a for a, _ in pairs})
    if len(set(pairs)) != distinct:
        return False
    luck = sum((c / len(y)) ** 2 for c in Counter(y).values())      # how often two rows agree by chance
    return luck < 1 and luck ** (len(pairs) - distinct) < .2


def _kind(v):
    return 'number' if isinstance(v, (int, float)) else 'date' if isinstance(v, str) and re.match(r'[0-9]{4}-[0-9]', v) else ''


def _related(a, b):
    """Does something in two columns say that they belong together? Then their values stay side by side, although no constraint asks for
    it: one decides the other (city and postcode), one is never smaller (lent and returned), or both are empty together."""
    no_a, no_b = [v is None for v in a], [v is None for v in b]
    if any(_decides(x, y) for x, y in ((a, b), (b, a), (a, no_b), (b, no_a), (no_a, no_b))):
        return True
    both = [(x, y) for x, y in zip(a, b) if x is not None and y is not None]
    if len(both) < 5 or not all(_kind(x) and _kind(x) == _kind(y) for x, y in both):
        return False

    def apart(pairs):                                       # sorted in every row, but not simply because the ranges differ
        return all(x <= y for x, y in pairs) and max(x for x, _ in pairs) > min(y for _, y in pairs)
    return apart(both) or apart([(y, x) for x, y in both])


def _blocks(t, links):
    """Groups of columns of a table whose values may move to other rows, each group as a whole."""
    n = len(t.names)
    group = list(range(n))

    def join(a, b):
        old, new = group[b], group[a]
        group[:] = [new if g == old else g for g in group]
    for link in links:
        if link.child is t:
            known = [i for i in link.columns if i is not None]
            for i in known:
                join(known[0], i)
    if n > 40:
        return []
    some = list(zip(*(practice.key(r) for r in t.rows[:1000]))) or [()] * n
    for a in range(n):
        for b in range(a + 1, n):
            if group[a] != group[b] and _related(some[a], some[b]):
                join(a, b)
    blocks = [[i for i in range(n) if group[i] == g] for g in dict.fromkeys(group)]
    return [b for b in blocks if not t.fixed.intersection(b)]


def _take(table, row, links, counts):
    """Removes a row with everything that refers to it, unless that would be too much."""
    if row in table.gone:
        return False
    plan = [(table, row)]
    table.gone.add(row)
    for t, i in plan:                                       # the plan grows while it is read
        for link in links:
            if link.parent is t:
                for j in link.children.get(_key(t.rows[i], link.to), ()):
                    if j not in link.child.gone:
                        link.child.gone.add(j)
                        plan.append((link.child, j))

    def keeps_a_child(link, i):
        k = _key(link.child.rows[i], link.columns)
        parent = link.parents.get(k) if k is not None else None
        return parent is None or parent in link.parent.gone or any(j not in link.child.gone for j in link.children[k])

    fine = (all(len(t.rows) - len(t.gone) >= max(2, math.ceil(counts.get(t.name, len(t.rows)) * .6)) for t in {t for t, _ in plan})
            and all(keeps_a_child(link, i) for t, i in plan for link in links if link.all and link.child is t))
    if not fine:
        for t, i in plan:
            t.gone.discard(i)
    return fine


def derive(data, seed=1, drop='rows', move=True, near=(), counts=None):
    """Makes another database from this one, or returns None. Some rows go away, together with the rows that refer to them, and the values
    of a column move to other rows. Nothing is invented and nothing is doubled, so that every rule still holds: the declared ones, which
    SQLite checks, and the ones that only the teacher knows, for example that no two names are the same.
    drop: take away 'rows' here and there, or all rows that share one 'value' (only this changes SELECT DISTINCT city), if possible in a
    column named in `near`. move: let values move. counts: rows per table at the start, of which 60 % always stay."""
    db, random = Database(data), _random(seed * 7919)
    db.muted = True
    try:
        db.run('PRAGMA foreign_keys = OFF')                 # rows go one after the other, the links are checked at the end
        if sum(_count(db, t) for t in tables_of(db)) > MAX_ROWS:
            return None

        def broken():
            return len(db.query('PRAGMA foreign_key_check', log=False).rows)
        before = broken()
        tables, links = _read(db)
        if not _choose_rows(tables, links, random, drop, near, counts or {}):
            return None
        if not db.change(lambda: _apply(db, tables, links, random, move)) or broken() > before or db.value('PRAGMA integrity_check(1)') != 'ok':
            return None
        db.commit()
        db.run('VACUUM')
        return db.con.serialize()
    except SQL_ERRORS:
        return None
    finally:
        db.close()


def _choose_rows(tables, links, random, drop, near, counts):
    """Fills `gone` of the tables. False when nothing fits."""
    for link in links:
        link.parents = {_key(r, link.to): i for i, r in enumerate(link.parent.rows)}
        for i, r in enumerate(link.child.rows):
            k = _key(r, link.columns)
            if k is not None:
                link.children.setdefault(k, []).append(i)
        link.all = all(k in link.children for k in link.parents)
    if drop == 'rows':
        for t in tables:
            want = math.ceil(len(t.rows) * (.1 if any(link.parent is t for link in links) else .2))
            tries = want * 6
            for i in _shuffle(range(len(t.rows)), random):
                if not want or not tries:
                    break
                tries -= 1
                want -= _take(t, i, links, counts)
        return True
    choices = []
    for t in tables:
        for c in range(len(t.names)):
            values = list(dict.fromkeys(practice.key([r[c]]) for r in t.rows))
            if 1 < len(values) <= len(t.rows) / 2:
                choices.append((t, c, values))
    choices = [x for x in choices if x[0].names[x[1]] in near] or choices
    if not choices:
        return False
    t, c, values = choices[int(next(random) * len(choices))]
    v = values[int(next(random) * len(values))]
    return all(practice.key([r[c]]) != v or i in t.gone or _take(t, i, links, counts) for i, r in enumerate(t.rows))


def _apply(db, tables, links, random, move):
    """Deletes the chosen rows and moves values. Returns the number of changes."""
    changed = 0
    for t in tables:
        if t.gone:
            db.con.executemany(f'DELETE FROM {ident(t.name)} WHERE {db.where_key(t.info)}', [t.keys[i] for i in t.gone]).close()
            changed += 1
    for t in tables if move else ():
        stay = [i for i in range(len(t.rows)) if i not in t.gone]
        for block in _blocks(t, links) if len(stay) > 1 else ():
            other = _shuffle(stay, random)
            values = ', '.join(f'{ident(t.info.columns[c].name)} = ?' for c in block)
            db.run('SAVEPOINT block')
            try:
                db.con.executemany(f'UPDATE {ident(t.name)} SET {values} WHERE {db.where_key(t.info)}',
                                   [(*(t.rows[o][c] for c in block), *t.keys[i]) for i, o in zip(stay, other)]).close()
                changed += 1
            except sqlite3.Error:                           # a rule of the table forbids this move: its values stay where they are
                db.run('ROLLBACK TO block')
            db.run('RELEASE block')
    return changed


@dataclass
class TableChange:
    name: str
    old: dict                       # {key: row} before
    touched: list                   # keys of the rows that were changed or removed
    removed: int
    added: list


@dataclass
class Outcome:
    columns: list
    rows: list
    tables: Optional[list] = None   # [TableChange], when the solution changes rows


def outcome(db, e):
    """What a solution shows, or which rows it touches. The database stays as it was."""
    def read():
        out = {}
        for t in db.known:
            key = db.describe(t.name).key
            k = len(key)
            rows = db.query(f"SELECT {', '.join([*key, '*'])} FROM {ident(t.name)}", log=False).rows
            out[t.name], seen = {}, Counter()
            for r in map(practice.key, rows):
                seen[r] += 1                                # without a rowid, equal rows are numbered
                out[t.name][r[:k] if k else (r, seen[r])] = r[k:]
        return out

    statement = split_statements(e.solution)[0]
    try:
        before = read() if e.change else None
        result = db.execute(statement)
        if not e.change:
            return Outcome(result.columns, result.rows)
        tables = []
        for name, new in read().items():
            old = before[name]
            touched = [k for k in old if k not in new or new[k] != old[k]]
            tables.append(TableChange(name, old, touched, sum(k not in new for k in old), [r for k, r in new.items() if k not in old]))
        return Outcome([], [], tables)
    finally:
        db.revert()


def tells(e, a, b):
    """Would an answer with typed-in values, taken from the first database, fail on the second one? a and b are the two outcomes."""
    words = [t.text.upper() for t in tokenize(e.solution) if t.kind == 'keyword']
    if words[0] in ('INSERT', 'REPLACE') and 'SELECT' not in words if e.change else 'FROM' not in words:
        return True                                         # there the typed-in values are the right answer
    if not e.change:
        return bool(practice.difference(a.rows, b.rows, e.ordered))
    other = {t.name: t for t in b.tables}
    for t in a.tables:
        u = other[t.name]
        if t.added and Counter(t.added) != Counter(u.added):
            return True
        if t.touched and (len(t.touched) == len(t.old) or {k for k in t.touched if k in u.old} != set(u.touched)):
            return True
    return False


def second(data, exercises, pause=lambda: None, seconds=5):
    """Looks for the derived database that tells typed-in answers from real ones in as many exercises as possible. Returns its bytes or
    None. pause() is called between the attempts, so that the window can be drawn; the search ends when it raises."""
    end = time.monotonic() + seconds

    def late():
        return time.monotonic() > end
    first = open_database(data)
    try:
        counts = {t.name: _count(first, t.name) for t in first.known}
        first.set_progress(late)
        mine = []
        for e in exercises:
            with suppress(*SQL_ERRORS):
                mine.append((e, outcome(first, e)))
        best, most, near = None, -1, set()
        for n in range(1, 46):
            if late():
                break
            pause()
            more = best is not None and n % 3 == 0          # take away one more value from the best one so far
            found = derive(best if more else data, n, 'rows' if n % 3 == 1 else 'value', not more, near, counts)
            if found is None:
                continue
            db, helped, left = open_database(found), 0, []  # left: the exercises that this one does not help
            try:
                db.set_progress(late)
                for e, a in mine:
                    if tells(e, a, outcome(db, e)):
                        helped += 1
                    else:
                        left.append(e)
            except SQL_ERRORS:                              # a solution fails there: not usable
                helped = -1
            finally:
                db.close()
            if helped > most:
                best, most = found, helped
                near = {re.sub(r'^["`\[]|["`\]]\Z', '', t.text).lower() for e in left for t in tokenize(e.solution) if t.kind in ('word', 'name')}
            if most == len(mine):
                break
        return best
    finally:
        first.close()


# ---------------------------------------------------------------- advice for the teacher

@dataclass
class Advice:
    error: str = ''
    warnings: list = field(default_factory=list)
    tells: Optional[bool] = None    # typed-in answers fail. None without a second database


def _shaky(db, e, rows):
    """Is the result left to chance? Then a right answer could be refused. Ties are broken at random here to find out."""
    sql = split_statements(e.solution)[0].sql
    words = outside(sql)
    order = max((i for i, (w, _) in enumerate(words) if w == 'ORDER'), default=None)

    def other(text):
        try:
            return bool(practice.difference(db.query(text, log=False).rows, rows, e.ordered))
        except SQL_ERRORS as x:
            if is_stopped(x):
                raise
            return False
    if order is None:
        db.run('PRAGMA reverse_unordered_selects = ON')
        try:
            return other(sql)
        finally:
            db.run('PRAGMA reverse_unordered_selects = OFF')
    at = next((start for w, start in words[order:] if w == 'LIMIT'), len(sql))
    return any(other(f'{sql[:at]}, random() {sql[at:]}') for _ in range(4))


def examine(databases, e, run=practice.execute):
    """Checks one exercise of a teacher on the opened databases of the set. Returns an Advice."""
    out = Advice()
    try:
        if not practice.check(databases, ready(e, databases[0]), e.solution, run).ok:
            out.error = T('The solution gives another result each time it runs, so no answer can be compared with it.')
            return out
        results = [outcome(db, e) for db in databases]
        if e.change:
            if not any(t.touched or t.added for t in results[0].tables):
                out.warnings.append(T('The solution changes nothing.'))
        else:
            if not results[0].rows:
                out.warnings.append(T('The solution shows no rows.'))
            if re.search(r"'now'|CURRENT_(DATE|TIME)", e.solution, re.I):
                out.warnings.append(T('The result depends on the day or time, so it changes later.'))
            if any(_shaky(db, e, r.rows) for db, r in zip(databases, results)):
                out.warnings.append(T('Some rows are equal in the sorting, so their order is open and a right answer could be refused. Sort by one more column.') if e.ordered
                                    else T('Which rows are shown is left to chance, so a right answer could be refused. Rows are equal where LIMIT cuts, or the sorting is missing.'))
        if len(results) > 1:
            out.tells = tells(e, *results)
            if not out.tells:
                out.warnings.append(T('The second database gives the same result, so an answer with typed-in values would be accepted.'))
    except SQL_ERRORS as x:
        out.error = T('The solution takes too long.') if is_stopped(x) else str(x)
    return out


# ---------------------------------------------------------------- the set file

def _text(v, name, most, required=True):
    """A text from a form or a file, checked. Its length is counted like in JavaScript, where 😀 counts as two."""
    v = '' if v is None else v
    if not isinstance(v, str):
        raise ValueError(T('{0} is not text.', name))
    if required and not v.strip():
        raise ValueError(T('{0} is missing.', name))
    units = v.encode('utf-16-le', 'surrogatepass')
    if len(units) > most * 2:
        raise ValueError(T('{0} is longer than {1} characters.', name, most))
    return units.decode('utf-16-le', 'replace').strip()     # half a character, "\ud83d" in JSON, cannot be stored later


def _parse_json(data, most, what):
    if len(data) > most:
        raise ValueError(T('The file is larger than {0} MB.', most // MB))
    p = None
    with suppress(ValueError, RecursionError):
        p = json.loads(data.decode('utf-8-sig', 'replace'))
    if not isinstance(p, dict) or not p:
        raise ValueError(T('This is not {0}.', what))
    return p


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _check_version(v, what):
    if not _is_number(v) or v != 1:
        raise ValueError(T('This file was made by a newer version of LiteBench.') if _is_number(v) and v > 1 else T('This is not {0}.', what))


def exercise(x, n):
    """Takes over the known fields of an exercise and nothing else. Used for the form and for files. x: a dict, n: its number."""
    where = T('Exercise {0}: ', n)
    if not isinstance(x, dict):
        raise ValueError(where + T('is empty.'))
    e = Exercise(id=x.get('id'), title=_text(x.get('title'), where + T('the title'), MAX_TITLE),
                 level=_text(x.get('level'), where + T('the level'), MAX_TITLE, False) or T('Exercises'),
                 task=_text(x.get('task'), where + T('the task'), MAX_TEXT), hint=_text(x.get('hint'), where + T('the hint'), MAX_TEXT, False),
                 solution=_text(x.get('solution'), where + T('the solution'), MAX_SQL), ordered=x.get('ordered') is True, ids=x.get('ids') is True)
    if not isinstance(e.id, str) or not re.fullmatch('e-[a-z0-9]{4,30}', e.id):
        raise ValueError(where + T('the id is not valid.'))
    try:
        e.change = changes(e.solution)
    except ValueError as error:
        raise ValueError(where + str(error)) from None
    if not e.change:
        columns = x.get('columns')
        if not isinstance(columns, list) or not 0 < len(columns) <= MAX_COLUMNS:
            raise ValueError(where + T('the list of columns is missing.'))
        e.columns = [_text(c, where + T('the name of a column'), MAX_TITLE) for c in columns]
    return e


def _pack_exercises(exercises):
    names = ('id', 'title', 'level', 'task', 'hint', 'ordered', 'ids', 'change', 'columns')
    checked = [exercise(vars(e), i) for i, e in enumerate(exercises, 1)]
    return [{n: getattr(e, n) for n in names if n != 'columns' or not e.change} | {'solution': veil(e.solution)} for e in checked]


def _parse_exercises(items):
    out = []
    for i, x in enumerate(items, 1):
        try:
            solution = unveil(x['solution'])
        except (ValueError, TypeError, KeyError):
            raise ValueError(T('Exercise {0}: the solution cannot be read.', i)) from None
        out.append(exercise({**x, 'solution': solution}, i))
    if len({e.id for e in out}) != len(out):
        raise ValueError(T('Two exercises have the same id.'))
    return out


def _to_json(value, indent=None):
    return json.dumps(value, ensure_ascii=False, indent=indent, separators=None if indent else (',', ':'))


def _to_base64(data):
    return base64.b64encode(data).decode()


def pack(s):
    """The text of a set file."""
    if not s.exercises:
        raise ValueError(T('Add an exercise first.'))
    return _to_json({'litebenchSet': 1, 'id': s.id, 'title': _text(s.title, T('The title of the set'), MAX_TITLE), 'name': s.name, 'solutions': s.solutions,
                     'derived': s.derived, 'exercises': _pack_exercises(s.exercises), 'databases': [_to_base64(d) for d in s.databases]})


def parse(data):
    """Reads a set file. The file may come from anywhere, so everything in it is checked."""
    what = T('an exercise set')
    p = _parse_json(data, MAX_FILE, what)
    _check_version(p.get('litebenchSet'), what)
    set_id, items, files = p.get('id'), p.get('exercises'), p.get('databases')
    if not isinstance(set_id, str) or not re.fullmatch('s-[a-z0-9]{4,30}', set_id):
        raise ValueError(T('The id of the set is not valid.'))
    if not isinstance(items, list) or not items:
        raise ValueError(T('The set has no exercises.'))
    if len(items) > MAX_EXERCISES:
        raise ValueError(T('The set has more than {0} exercises.', MAX_EXERCISES))
    if not isinstance(files, list) or not 1 <= len(files) <= 2 or not all(isinstance(d, str) for d in files):
        raise ValueError(T('The database of the set is missing.'))
    if any(len(d) > MAX_DATABASE * 4 / 3 + 4 for d in files):
        raise ValueError(T('A database in the set is larger than {0} MB.', MAX_DATABASE // MB))
    exercises = _parse_exercises(items)
    title = _text(p.get('title'), T('The title of the set'), MAX_TITLE)
    name = _text(p.get('name'), T('The name of the database'), 200, False) or 'set.db'
    try:
        databases = [base64.b64decode(d, validate=True) for d in files]
    except ValueError:
        raise ValueError(T('The database in it is damaged.')) from None
    opened = []
    try:
        for d in databases:
            opened.append(open_database(d))
        if len(opened) > 1:
            same_tables(*opened)
    finally:
        for db in opened:
            db.close()
    return ExerciseSet(set_id, title, name, exercises, databases, p.get('solutions') is True, p.get('derived') is True)


# ---------------------------------------------------------------- progress and results

@dataclass
class Progress:
    """What a student did in one set. All dictionaries go from the id of an exercise to the value."""
    solved: list = field(default_factory=list)
    answers: dict = field(default_factory=dict)     # the text in the box, right or wrong
    current: str = ''
    tries: dict = field(default_factory=dict)       # up to the first right answer
    first: dict = field(default_factory=dict)       # time of the first right answer
    accepted: dict = field(default_factory=dict)    # that answer
    shown: dict = field(default_factory=dict)       # the solution was looked at before


def progress(saved=None):
    """Progress from stored JSON. What is missing or of another kind starts empty."""
    p = Progress()
    for f in fields(p):
        value = saved.get(f.name) if isinstance(saved, dict) else None
        if isinstance(value, type(getattr(p, f.name))):
            setattr(p, f.name, value)
    return p


def _iso(t):
    return t.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def note(p, exercise_id, text, ok, now=None):
    """Counts an attempt. After the first right answer nothing is counted any more."""
    if not text.strip() or exercise_id in p.first:
        return
    p.tries[exercise_id] = p.tries.get(exercise_id, 0) + 1
    if ok:
        p.first[exercise_id] = _iso(now or datetime.now(timezone.utc))
        p.accepted[exercise_id] = text.strip().encode('utf-16-le', 'surrogatepass')[:MAX_SQL * 2].decode('utf-16-le', 'ignore')


@dataclass
class Answer:
    id: str
    title: str
    solved: bool
    tries: int
    first: Optional[str]            # 2026-03-01T10:00:00.000Z
    answer: str
    solution_shown: bool


@dataclass
class Report:
    """The content of a result file."""
    set_id: str
    set_title: str
    student_id: str
    student_name: str
    saved: str
    exercises: list                 # [Answer]

    @property
    def solved(self):
        return sum(e.solved for e in self.exercises)


def result(s, p, student_id, student_name, now=None):
    """The Report of a student about one set."""
    return Report(s.id, s.title, student_id, student_name, _iso(now or datetime.now(timezone.utc)),
                  [Answer(e.id, e.title, e.id in p.first, p.tries.get(e.id, 0), p.first.get(e.id), p.accepted.get(e.id, ''), bool(p.shown.get(e.id)))
                   for e in s.exercises])


def pack_result(r):
    """The text of a result file."""
    exercises = [{'id': e.id, 'title': e.title, 'solved': e.solved, 'tries': e.tries, 'first': e.first, 'answer': e.answer,
                  'solutionShown': e.solution_shown} for e in r.exercises]
    return _to_json({'litebenchResult': 1, 'set': {'id': r.set_id, 'title': r.set_title}, 'student': {'id': r.student_id, 'name': r.student_name},
                     'saved': r.saved, 'exercises': exercises}, indent=1)


def _parse_time(v):
    try:
        if not isinstance(v, str) or len(v) > 40:
            raise ValueError
        t = datetime.fromisoformat(v)
        return _iso(t.replace(tzinfo=timezone.utc) if len(v) == 10 else t)      # a date alone is meant in UTC, as in JavaScript
    except (ValueError, OverflowError, OSError):
        raise ValueError(T('A time in the file is not valid.')) from None


def _parse_answer(e):
    tries = e.get('tries') if isinstance(e, dict) else None
    if not _is_number(tries) or tries != tries // 1 or not 0 <= tries <= 1_000_000:
        raise ValueError(T('A number of attempts is not valid.'))
    return Answer(_text(e.get('id'), T('The id of an exercise'), 40), _text(e.get('title'), T('The title of an exercise'), MAX_TITLE),
                  e.get('solved') is True, int(tries),
                  _parse_time(e['first']) if e.get('first') else None, _text(e.get('answer'), T('An answer'), MAX_SQL, False), e.get('solutionShown') is True)


def parse_result(data):
    """Reads a result file into a Report."""
    what = T('a result file')
    p = _parse_json(data, MAX_RESULT, what)
    _check_version(p.get('litebenchResult'), what)
    items = p.get('exercises')
    if not isinstance(items, list) or not 0 < len(items) <= MAX_EXERCISES:
        raise ValueError(T('The list of exercises is missing.'))
    about, student = (v if isinstance(v, dict) else {} for v in (p.get('set'), p.get('student')))
    return Report(_text(about.get('id'), T('The id of the set'), 40), _text(about.get('title'), T('The title of the set'), MAX_TITLE),
                  _text(student.get('id'), T('The id of the student'), 40, False), _text(student.get('name'), T('The name of the student'), MAX_TITLE),
                  _parse_time(p.get('saved')), [_parse_answer(e) for e in items])


def cell(e):
    """One exercise of a student in words. e: an Answer, or None when the exercise is not in the file."""
    if not e or not (e.tries or e.solved):
        return T('not tried')
    return f"{T('solved') if e.solved else T('not solved')}, {e.tries} {T('attempt') if e.tries == 1 else T('attempts')}"


def summary(r):
    """A result as plain text, for a message to the teacher."""
    def moment(t):
        return t[:16].replace('T', ' ') + ' UTC'
    lines = [f'{r.set_title}: {r.student_name}', T('{0} of {1} solved, {2}', r.solved, len(r.exercises), moment(r.saved)), '']
    for i, e in enumerate(r.exercises, 1):
        lines.append(f"{i}. {e.title}: {cell(e)}{', ' + moment(e.first) if e.first else ''}{T(', solution shown') if e.solution_shown else ''}")
        if e.answer:
            lines.append(re.sub('^', '   ', e.answer, flags=re.M))
    return '\n'.join(lines) + '\n'


def add_result(reports, r):
    """Adds a Report to a list and returns the new list. The same student counts once per set, with the newest file."""
    def who(x):
        return x.set_id, x.student_id, x.student_name
    if any(who(x) == who(r) and x.saved > r.saved for x in reports):
        return reports
    return sorted([*(x for x in reports if who(x) != who(r)), r], key=lambda x: (fold(x.student_name), x.student_name))


@dataclass
class ClassTable:
    exercises: list                 # [(id, title)], all that occur
    students: list                  # [(Report, [Answer or None for each exercise])]


def table(reports):
    """One set as a table: one line per student."""
    titles = {e.id: e.title for r in reports for e in r.exercises}
    students = []
    for r in reports:
        mine = {e.id: e for e in reversed(r.exercises)}
        students.append((r, [mine.get(i) for i in titles]))
    return ClassTable(list(titles.items()), students)


def to_csv(reports):
    """The table of a class as CSV."""
    def safe(v):                                            # a spreadsheet would run a cell that starts with =
        return "'" + v if isinstance(v, str) and re.match(r'[=+\-@\t\r]', v) else v
    t = table(reports)
    columns = ['student', 'file saved', 'solved'] + [f'{i}. {title}{x}' for i, (_, title) in enumerate(t.exercises, 1)
                                                     for x in ('', ' attempts', ' first right answer', ' answer', ' solution shown')]
    rows = []
    for r, answers in t.students:
        row = [r.student_name, r.saved, r.solved]
        for e in answers:
            row += ['yes' if e.solved else 'no', e.tries, e.first, e.answer or None, 'yes' if e.solution_shown else 'no'] if e else [None] * 5
        rows.append(map(safe, row))
    return csvtext.stringify(columns, rows)


# ---------------------------------------------------------------- storage

@dataclass
class Draft:
    """The set that a teacher is working on. Unlike a set file it may be incomplete."""
    set_id: str
    name: str                       # of the database
    data: bytes
    title: str = ''
    second: Optional[bytes] = None
    mode: str = 'auto'              # where the second database comes from: auto, file or none
    second_name: str = ''
    solutions: bool = False
    exercises: list = field(default_factory=list)


class Storage:
    """Keeps sets, the draft, answers and progress as JSON files in one folder. Methods that write raise OSError when they cannot."""
    LIBRARY = 'library'             # stands for the built-in exercises where the id of a set is asked

    def __init__(self, folder):
        self.folder = Path(folder)

    def _path(self, kind, set_id):
        if set_id != self.LIBRARY and not re.fullmatch('s-[a-z0-9]{4,30}', set_id):      # it becomes the name of a file
            raise ValueError(T('The id of the set is not valid.'))
        return self.folder / f'{kind}-{set_id}.json'

    def _write(self, path, text):
        """Through a temporary file: when the program or the computer stops, the old content is still there."""
        self.folder.mkdir(parents=True, exist_ok=True)
        handle, temporary = tempfile.mkstemp(dir=self.folder, prefix=path.stem, suffix='.tmp')
        try:
            with open(handle, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temporary, path)
        except BaseException:
            with suppress(OSError):
                os.remove(temporary)
            raise

    @staticmethod
    def _read(path):
        """The content of a JSON file, or None when it is missing or damaged."""
        with suppress(OSError, ValueError, RecursionError):
            return json.loads(path.read_text(encoding='utf-8'))
        return None

    def sets(self):
        """All stored sets. Files that cannot be read are left out, but they stay in the folder."""
        out = []
        for path in sorted(self.folder.glob('set-*.json')):
            with suppress(OSError, *SQL_ERRORS):
                out.append(parse(path.read_bytes()))
        return out

    def put(self, s):
        """Stores a set. One with the same id is replaced, the progress in it stays."""
        self._write(self._path('set', s.id), pack(s))

    def remove(self, set_id):
        """Deletes a set with the answers and the progress in it."""
        for kind in ('set', 'progress'):
            self._path(kind, set_id).unlink(missing_ok=True)

    def progress(self, set_id=LIBRARY):
        return progress(self._read(self._path('progress', set_id)))

    def keep(self, p, set_id=LIBRARY):
        self._write(self._path('progress', set_id), json.dumps(asdict(p)))

    def recall(self, name, default=None):
        """A small value of the screen, for example the set that is shown or the name of the student."""
        values = self._read(self.folder / 'settings.json')
        return values.get(name, default) if isinstance(values, dict) else default

    def remember(self, name, value):
        values = self._read(self.folder / 'settings.json')
        self._write(self.folder / 'settings.json', json.dumps({**(values if isinstance(values, dict) else {}), name: value}))

    def save_draft(self, d):
        """Stores the draft of the teacher. None deletes it."""
        path = self.folder / 'draft.json'
        if d is None:
            path.unlink(missing_ok=True)
            return
        self._write(path, _to_json({**vars(d), 'data': _to_base64(d.data), 'second': d.second and _to_base64(d.second),
                                    'exercises': _pack_exercises(d.exercises)}))

    def draft(self):
        """The stored Draft, or None."""
        p = self._read(self.folder / 'draft.json')
        try:
            d = Draft(**{**p, 'data': base64.b64decode(p['data']), 'second': base64.b64decode(p['second']) if p['second'] else None,
                         'exercises': _parse_exercises(p['exercises'])})
            texts = (d.set_id, d.name, d.title, d.second_name)
            return d if all(isinstance(t, str) for t in texts) and d.mode in ('auto', 'file', 'none') else None
        except (TypeError, KeyError, ValueError):
            return None
