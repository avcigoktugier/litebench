"""The model. Everything the program does to a database goes through the class Database.

The content is held in memory by SQLite itself, and written to a file only when the user says so (see to_bytes).
Pending changes are savepoints: the first edit opens one, every action adds its own inside. Undo rolls back to the
last one, revert to the first, commit releases them all. SQLite can undo CREATE and DROP, so this covers the schema too.
"""
import json
import math
import os
import re
import sqlite3
import tempfile
import time
import traceback
import unicodedata
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Callable, Optional

from . import ddl
from .i18n import T
from .sqltext import ident, literal, real_text, split_statements, to_hex, tokenize


@dataclass
class Column:
    name: str
    type: str
    notnull: bool
    dflt: Optional[str]
    pk: int                     # 0, or the position inside the primary key
    generated: bool


@dataclass
class TableInfo:
    name: str
    kind: Optional[str]         # table, view, virtual, shadow
    columns: list
    key: list                   # SQL expressions that address one row
    editable: bool

    def column(self, name):
        return next((c for c in self.columns if c.name.lower() == name.lower()), None)


@dataclass
class SchemaObject:
    type: str                   # table, index, view, trigger
    name: str                   # with the schema in front for attached databases, see Database.SEP
    table: str
    sql: Optional[str]
    kind: str
    schema: str = 'main'


@dataclass
class Result:
    columns: list
    rows: list
    truncated: bool = False
    changed: bool = False
    ms: float = 0
    affected: int = 0


@dataclass
class Page:
    info: TableInfo
    total: int
    keys: list                  # keys[i] addresses rows[i]
    rows: list
    shown: Optional[list]       # shown[i] = {column: text of its display format}


@dataclass
class Step:
    label: str
    time: datetime
    redo: Callable


@dataclass
class LogEntry:
    who: str                    # user, app or error
    sql: str
    time: datetime


@dataclass
class Attached:
    schema: str
    name: str
    saved: bytes                # what the file holds
    path: Optional[str] = None


def is_number(text):
    """True for text that SQLite would read as a number."""
    return re.fullmatch(r'\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*', text) is not None


def number(text):
    """'5' -> 5, '5.5' -> 5.5"""
    return int(text) if re.fullmatch(r'\s*[+-]?\d+\s*', text) else float(text)


def text_of(v):
    """A value as the user sees it in a cell."""
    if v is None:
        return 'NULL'
    if isinstance(v, float):
        return real_text(v)
    return to_hex(v) if isinstance(v, (bytes, bytearray)) else str(v)


def fold(v):
    """Compares text the way people do: Şeker = seker, İzmir = izmir"""
    return ''.join(c for c in unicodedata.normalize('NFD', re.sub('[ıIİ]', 'i', str(v)).lower()) if not unicodedata.category(c).startswith('M'))


def lower(v):
    """Small letters, with the four Turkish forms of i as one letter. Accents stay, unlike in fold()."""
    return re.sub('[ıIİ]', 'i', str(v)).lower()


class Database:
    SEP = '\u241f'              # stands between the schema and the name of a table in an attached database
    MAX_STEPS = 200
    recorder = None             # session.py notes here what an action does: recorder(db, fn) -> fn

    def __init__(self, data=None, name='untitled.db', read_only=False):
        self.name = name
        self.read_only = read_only
        self.steps = []         # actions that can be undone, newest last
        self.undone = []        # actions that can be redone
        self.merged = False     # the oldest steps were joined and can only be reverted together
        self.baseline = None    # file content before the pending changes, for Review Changes
        self.attached = []
        self.functions = {}     # SQL functions written by the user: {name: code}
        self.pending = False    # an open savepoint holds changes that can still be reverted
        self.can_stop = True    # False while a stopped statement would take older pending changes with it, see step()
        self.unsaved = False    # committed in memory, but not yet written to a file
        self.muted = False
        self.log = []
        self.on_log = lambda entry: None
        self.wal = False        # the file asks for write-ahead logging; memory cannot do that, so it is noted here
        self._callables = {}
        self._connect(data)
        self.run('PRAGMA foreign_keys = ON')
        if read_only:
            self.run('PRAGMA query_only = ON')

    def _connect(self, data):
        self.con = sqlite3.connect(':memory:', isolation_level=None, check_same_thread=False)
        self.con.text_factory = lambda b: b.decode('utf-8', 'replace')
        if data:
            self.wal = data[18:20] == b'\x02\x02'
            self.con.deserialize(data[:18] + b'\x01\x01' + data[20:] if self.wal else bytes(data))
        self.query('SELECT count(*) FROM sqlite_master', log=False)     # fails here if this is no database
        self.con.create_function('regexp', 2, lambda p, t: 0 if t is None else int(re.search(p, text_of(t)) is not None), deterministic=True)
        self.con.create_function('fold', 1, lambda v: None if v is None or isinstance(v, bytes) else fold(text_of(v)), deterministic=True)
        for (name, arguments), fn in self._callables.items():
            self.con.create_function(name, arguments, fn)

    CONNECTION_SETTINGS = ('foreign_keys', 'recursive_triggers', 'ignore_check_constraints', 'automatic_index', 'secure_delete', 'synchronous', 'temp_store', 'fullfsync', 'checkpoint_fullfsync',
                           'journal_size_limit', 'wal_autocheckpoint', 'query_only')

    def _reconnect(self, data):
        """Loads other content. A new connection is needed for that: loading a file with another page size into the old one
        can crash SQLite. Settings, functions and attached databases move along."""
        settings = {p: self.value(f'PRAGMA {p}') for p in self.CONNECTION_SETTINGS}
        case_sensitive, others, old = not self.value("SELECT 'a' LIKE 'A'"), [(a.schema, self._export(a.schema)) for a in self.attached], self.con
        self._connect(data)
        old.close()
        self.run(*(f'PRAGMA {p} = {v}' for p, v in settings.items() if v is not None and p != 'query_only'))
        if case_sensitive:
            self.run('PRAGMA case_sensitive_like = 1')
        for schema, content in others:
            self.run(f"ATTACH DATABASE ':memory:' AS {ident(schema)}")
            self.con.deserialize(content[:18] + b'\x01\x01' + content[20:], name=schema)
        self.run(f"PRAGMA query_only = {settings['query_only'] or 0}")

    def close(self):
        self.con.close()

    # ---------------------------------------------------------------- names

    @classmethod
    def split(cls, name):
        schema, sep, table = name.partition(cls.SEP)
        return (schema, table) if sep else ('main', name)

    @classmethod
    def label(cls, name):
        return name.replace(cls.SEP, '.', 1)

    @classmethod
    def table(cls, name):
        schema, t = cls.split(name)
        return ident(t) if schema == 'main' else f'{ident(schema)}.{ident(t)}'

    # ---------------------------------------------------------------- running SQL

    def add_log(self, who, sql):
        if self.muted:
            return
        entry = LogEntry(who, sql[:2000] + ' ...' if len(sql) > 2000 else sql, datetime.now())
        self.log.append(entry)
        del self.log[:-500]
        self.on_log(entry)

    def run(self, *statements):
        """Commands of the program itself. They are not logged and return nothing."""
        for s in statements:
            self.con.execute(s).close()

    def query(self, sql, params=(), limit=None, log=True, who='app'):
        """Runs one statement and returns a Result."""
        if log:
            self.add_log(who, sql)
        cur = self.con.cursor()
        try:
            cur.execute(sql, tuple(params))
            columns = [d[0] for d in cur.description or ()]
            rows = [] if not columns else cur.fetchall() if limit is None else cur.fetchmany(limit)
            truncated = limit is not None and len(rows) == limit and cur.fetchone() is not None
            return Result(columns, rows, truncated)
        except (sqlite3.Error, sqlite3.Warning, OverflowError) as e:
            if who == 'user':
                self.add_log('error', f'{sql}\n-- {e}')
            raise
        finally:
            cur.close()

    def value(self, sql, params=()):
        rows = self.query(sql, params, log=False).rows
        return rows[0][0] if rows else None

    def changes(self):
        return self.con.execute('SELECT changes()').fetchone()[0]

    def set_progress(self, handler, every=20000):
        """handler() is called while a statement runs, and stops it by returning True, unless older changes would be lost
        with it (see step). None removes it. An error in handler() must not count as Stop, which is what SQLite would do."""
        def guarded():
            try:
                return bool(handler()) and self.can_stop
            except Exception:
                traceback.print_exc()
                return False
        self.con.set_progress_handler(guarded if handler else None, every if handler else 0)

    def interrupt(self):
        self.con.interrupt()

    def register(self, name, arguments, fn):
        """Makes a Python function known to SQL, also for a later connection of this database. arguments: their number, or -1."""
        self.con.create_function(name, arguments, fn)
        self._callables[name, arguments] = fn

    def add_function(self, name, fn, code):
        self.register(name, -1, fn)
        self.functions[name] = code

    def remove_function(self, name):
        """SQLite keeps the name, but every call fails from now on."""
        self.con.create_function(name, -1, None)
        self._callables.pop((name, -1), None)
        self.functions.pop(name, None)

    # ---------------------------------------------------------------- Write / Revert Changes

    def begin_pending(self):
        if self.pending:
            return
        if self.baseline is None:
            self.baseline = self._export()
        self.run('SAVEPOINT pending_changes')
        self.pending = True

    def change(self, fn, label=None):
        """Runs fn as one unit: either all of its changes are kept (as pending) or none.
        Every unit keeps its own savepoint, which is what makes Undo possible."""
        if self.read_only:
            raise ValueError(T('This database was opened read-only.'))
        result = self.step(fn, label or T('Change'))
        self.undone = []
        return result

    def step(self, fn, label, reading=False):
        """SQLite rolls back the whole transaction when a writing statement is interrupted. With older changes pending such a
        statement therefore must not be stopped: can_stop is False meanwhile, and whoever offers a Stop button asks it."""
        if Database.recorder:
            fn = Database.recorder(self, fn) or fn          # session.py notes what fn does
        was_pending = self.pending
        self.begin_pending()
        if len(self.steps) >= self.MAX_STEPS:               # SQLite slows down with very many savepoints
            self.run('RELEASE step_1')
            self.steps, self.merged = [], True
        name = f'step_{len(self.steps) + 1}'
        self.run(f'SAVEPOINT {name}')
        self.can_stop = reading or not was_pending
        try:
            result = fn()
        except BaseException:
            self._check_alive()
            if self.pending:
                self.run(f'ROLLBACK TO {name}', f'RELEASE {name}')
                if not was_pending:
                    self._end_pending()
            raise
        finally:
            self.can_stop = True
        self.steps.append(Step(label, datetime.now(), fn))
        return result

    def _end_pending(self):
        self.run('RELEASE pending_changes')
        self.pending, self.steps, self.merged = False, [], False

    def undo(self, n=1):
        """Takes back the last n actions."""
        n = min(n, len(self.steps))
        if not n:
            return
        name = f'step_{len(self.steps) - n + 1}'
        self.add_log('app', f'ROLLBACK TO {name}')
        self.run(f'ROLLBACK TO {name}', f'RELEASE {name}')
        self.undone += reversed(self.steps[-n:])
        del self.steps[-n:]
        if not self.steps and not self.merged:
            self._end_pending()

    def redo(self):
        """Runs the last undone action again."""
        if not self.undone:
            return
        s = self.undone.pop()
        try:
            self.step(s.redo, s.label)
        except Exception:
            self.undone = []
            raise

    def _check_alive(self):
        """ON CONFLICT ROLLBACK and RAISE(ROLLBACK) end the whole transaction."""
        if self.pending and not self.con.in_transaction:
            self.pending, self.steps, self.undone, self.merged = False, [], [], False

    def commit(self):
        if not self.pending:
            return
        self.add_log('app', 'RELEASE pending_changes')
        self._end_pending()                                 # raises if a deferred foreign key is still broken
        self.undone, self.baseline, self.unsaved = [], None, True

    def revert(self):
        if not self.pending:
            return
        self.add_log('app', 'ROLLBACK TO pending_changes')
        self.run('ROLLBACK TO pending_changes')
        self._end_pending()
        self.undone = []

    def _export(self, schema='main'):
        if not self.con.execute(f'PRAGMA {ident(schema)}.page_count').fetchone()[0]:
            self.con.execute(f'VACUUM {ident(schema)}').close()     # an empty database has no page yet
        data = self.con.serialize(name=schema)
        return data[:18] + b'\x02\x02' + data[20:] if self.wal and schema == 'main' else data

    def to_bytes(self):
        """The database file as bytes. Only committed data can be exported."""
        if self.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        if self.baseline is None:
            self.baseline = self._export()
        return self.baseline

    def fingerprint(self):
        """Numbers that differ after any statement that changed the database file."""
        return self.query('''SELECT total_changes(), s.schema_version, u.user_version, a.application_id
            FROM pragma_schema_version s, pragma_user_version u, pragma_application_id a''', log=False).rows[0]

    def execute(self, statement, limit=50000):
        """Runs one statement typed by the user (see sqltext.split_statements)."""
        sql, keyword = statement.sql, statement.keyword
        if keyword in ('BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'):
            raise ValueError(T('{0} is not needed here: changes stay pending until you press Write Changes or Revert Changes.', keyword))
        if keyword in ('ATTACH', 'DETACH'):
            raise ValueError(T('Use Attach Database in the Database menu.'))
        if re.match(r'PRAGMA\s+(\w+\.)?(query_only|writable_schema)\b', sql, re.I):
            raise ValueError(T('LiteBench uses this PRAGMA itself.'))
        outside = keyword == 'VACUUM'
        if outside and self.pending:
            raise ValueError(T('{0} cannot run while changes are pending. Write or revert them first.', keyword))
        before, start = self.fingerprint(), time.perf_counter()
        always = keyword in ('ANALYZE', 'REINDEX', 'VACUUM')

        def run():
            return self.query(sql, limit=limit, who='user')

        if outside or keyword == 'PRAGMA' or self.read_only:    # several PRAGMAs do nothing inside a transaction
            changed = always
            try:
                result = run()
            finally:
                changed = always or before != self.fingerprint()
                if changed and not self.read_only:
                    self.unsaved = True
                    if not self.pending:                        # Review Changes still needs the old content
                        self.baseline = None
        else:
            was_pending, undone = self.pending, self.undone
            words = {t.text.upper() for t in tokenize(sql) if t.kind == 'keyword'}
            reading = keyword in ('SELECT', 'WITH', 'VALUES', 'EXPLAIN') and not words & {'INSERT', 'UPDATE', 'DELETE', 'REPLACE'}
            result = self.step(run, re.sub(r'\s+', ' ', sql)[:80], reading)
            changed = always or before != self.fingerprint()
            if changed:
                self.undone = []
            else:                                               # a SELECT: nothing to undo
                self.run(f'RELEASE step_{len(self.steps)}')
                self.steps.pop()
                self.undone = undone
                if not was_pending:
                    self._end_pending()
        ms = (time.perf_counter() - start) * 1000
        affected = self.changes() if self.fingerprint()[0] != before[0] else 0
        return replace(result, changed=changed, ms=ms, affected=affected)

    # ---------------------------------------------------------------- reading the schema

    def objects(self, schema='main'):
        """All objects of the database, as a list of SchemaObject."""
        kinds = dict(self.query('SELECT name, type FROM pragma_table_list WHERE schema = ?', [schema], log=False).rows)
        prefix = '' if schema == 'main' else schema + self.SEP
        rows = self.query(f'SELECT type, name, tbl_name, sql FROM {ident(schema)}.sqlite_master ORDER BY name COLLATE NOCASE', log=False).rows
        return [SchemaObject(kind, prefix + name, table, sql, kinds.get(name) or kind, schema)
                for kind, name, table, sql in rows if not name.lower().startswith('sqlite_') or name == 'sqlite_sequence']

    def table_names(self, views=True, all=True):
        """Names of everything that has rows, attached databases included."""
        schemas = ['main'] + ([a.schema for a in self.attached] if all else [])
        return [o.name for s in schemas for o in self.objects(s) if (o.type == 'table' or (views and o.type == 'view')) and o.kind != 'shadow']

    def describe(self, name):
        """Columns of a table or view, and how one of its rows can be addressed."""
        schema, table = self.split(name)
        rows = self.query('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?, ?)', [table, schema], log=False).rows
        columns = [Column(n, t, bool(nn), d, pk, hidden > 1) for n, t, nn, d, pk, hidden in rows if hidden != 1]
        found = self.query('SELECT type, wr FROM pragma_table_list WHERE schema = ? AND name = ?', [schema, table], log=False).rows
        kind, without_rowid = found[0] if found else (None, 0)
        key = []
        if without_rowid:
            key = [ident(c.name) for c in sorted((c for c in columns if c.pk), key=lambda c: c.pk)]
        elif kind != 'view':                                # a normal column may be called rowid, so use an alias that is free
            taken = {c.name.lower() for c in columns}
            key = [a for a in ('_rowid_', 'rowid', 'oid') if a not in taken][:1]
        return TableInfo(name, kind, columns, key, bool(key) and kind != 'view' and not self.read_only)

    def foreign_keys(self, table):
        """[(column, parent table, parent column, on update, on delete, id, seq)] of a table."""
        schema, t = self.split(table)
        return [(r[3], r[2], r[4], r[5], r[6], r[0], r[1]) for r in self.query('SELECT * FROM pragma_foreign_key_list(?, ?)', [t, schema], log=False).rows]

    # ---------------------------------------------------------------- Browse Data

    @staticmethod
    def affinity(type):
        """SQLite's column affinity rules, https://sqlite.org/datatype3.html section 3.1"""
        t = (type or '').upper()
        if 'INT' in t:
            return 'INTEGER'
        if re.search('CHAR|CLOB|TEXT', t):
            return 'TEXT'
        if t == '' or 'BLOB' in t:
            return 'BLOB'
        return 'REAL' if re.search('REAL|FLOA|DOUB', t) else 'NUMERIC'

    @staticmethod
    def contains_pattern(text):
        """A GLOB pattern for "contains text, in capitals or not". LIKE knows only the capitals of English: for it ö and Ö
        differ. GLOB is a part of SQLite, so a filter saved as a view also works in other programs."""
        out = []
        for c in text:
            if c in 'iıIİ':
                out.append('[iıIİ]')
                continue
            forms = [f for f in dict.fromkeys([c, c.lower(), c.upper()]) if len(f) == 1]
            out.append(f"[{''.join(forms)}]" if len(forms) > 1 or c in '*?[' else c)
        return '*' + ''.join(out) + '*'

    @classmethod
    def filter(cls, column, text, match_case=False):
        """Turns the text of a filter box into (SQL, parameters):  >5   <>x   10~20   =NULL   /regex/   abc (contains)"""
        name = ident(column.name)

        def bind(v):
            return number(v) if cls.affinity(column.type) == 'BLOB' and is_number(v) else v

        if m := re.fullmatch(r'(=|<>|!=)\s*NULL', text, re.I):
            return f"{name} IS {'' if m[1] == '=' else 'NOT '}NULL", []
        if m := re.fullmatch(r'/(.+)/', text):
            re.compile(m[1])
            return f'{name} REGEXP ?', [m[1]]
        if m := re.fullmatch(r'(>=|<=|<>|!=|=|>|<)\s*([\s\S]*)', text):
            return f'{name} {m[1]} ?', [bind(m[2])]
        if m := re.fullmatch(r'\s*(-?[\d.]+(?:-[\d-]+)?)\s*~\s*(-?[\d.]+(?:-[\d-]+)?)\s*', text):
            return f'{name} BETWEEN ? AND ?', [bind(m[1]), bind(m[2])]
        if not match_case and re.search(r'[iıIİ]|[^\x00-\x7f]', text):
            return f'{name} GLOB ?', [cls.contains_pattern(text)]
        return f"{name} LIKE ? ESCAPE '\\'", ['%' + re.sub(r'([\\%_])', r'\\\1', text) + '%']

    @staticmethod
    def matches(text, v):
        """The same filter language for one value, used by conditional formats."""
        if text == '':
            return True
        if m := re.fullmatch(r'(=|<>|!=)\s*NULL', text, re.I):
            return (v is None) == (m[1] == '=')
        if v is None:
            return False
        s = text_of(v)

        def compare(x):
            a, b = (number(s), number(x)) if is_number(x) and is_number(s) else (s, x)
            return (a > b) - (a < b)

        if m := re.fullmatch(r'/(.+)/', text):
            try:
                return re.search(m[1], s) is not None
            except re.error:
                return False
        if m := re.fullmatch(r'(>=|<=|<>|!=|=|>|<)\s*([\s\S]*)', text):
            c = compare(m[2])
            return {'>=': c >= 0, '<=': c <= 0, '<>': c != 0, '!=': c != 0, '=': c == 0, '>': c > 0, '<': c < 0}[m[1]]
        if m := re.fullmatch(r'\s*(-?[\d.-]+)\s*~\s*(-?[\d.-]+)\s*', text):
            return compare(m[1]) >= 0 and compare(m[2]) <= 0
        return lower(text) in lower(s)

    @classmethod
    def conditions(cls, info, filters=None, anywhere='', sort=(), match_case=False):
        """(WHERE, parameters, ORDER BY) of a filtered, sorted table. sort: [(name, descending)]"""
        active = [cls.filter(c, filters[c.name], match_case) for c in info.columns if (filters or {}).get(c.name)]
        if anywhere:
            every = [cls.filter(c, anywhere, match_case) for c in info.columns]
            active.append(('(' + ' OR '.join(sql for sql, _ in every) + ')', [p for _, ps in every for p in ps]))
        where = ' WHERE ' + ' AND '.join(sql for sql, _ in active) if active else ''
        order = ' ORDER BY ' + ', '.join(ident(n) + (' DESC' if d else '') for n, d in sort) if sort else ''
        return where, [p for _, ps in active for p in ps], order

    def browse(self, table, limit=200, offset=0, filters=None, anywhere='', sort=(), display=None, view_key=None):
        """Reads one page of a table. display: {column: expression with %1 for the column}. limit None reads everything."""
        info, display = self.describe(table), display or {}
        if view_key and info.kind == 'view':
            info.key, info.editable = [ident(view_key)], not self.read_only
        where, params, order = self.conditions(info, filters, anywhere, sort, not self.value("SELECT 'a' LIKE 'A'"))    # PRAGMA case_sensitive_like
        source = f' FROM {self.table(table)}{where}'
        total = self.query('SELECT count(*)' + source, params, log=False).rows[0][0]
        formatted = [c.name for c in info.columns if display.get(c.name)]
        fields = info.key + [ident(c.name) for c in info.columns] + [display[n].replace('%1', ident(n)) for n in formatted]
        page = '' if limit is None else f' LIMIT {limit} OFFSET {offset}'
        rows = self.query(f"SELECT {', '.join(fields)}{source}{order}{page}", params).rows
        k = len(info.key)
        n = k + len(info.columns)
        return Page(info, total, [r[:k] for r in rows], [r[k:n] for r in rows], [dict(zip(formatted, r[n:])) for r in rows] if formatted else None)

    @staticmethod
    def where_key(info):
        return ' AND '.join(f'{k} IS ?' for k in info.key)

    def update_cell(self, info, key, column, value):
        def run():
            self.query(f'UPDATE {self.table(info.name)} SET {ident(column)} = ? WHERE {self.where_key(info)}', [value, *key])
            if info.kind != 'view' and self.changes() != 1:
                raise ValueError(T('This row no longer exists. Refresh the table.'))
        self.change(run, T('Edit {0} in {1}', column, self.label(info.name)))

    def update_cells(self, info, cells, label=None):
        """Several cells as one action: [(key, column, value)]"""
        def run():
            for key, column, value in cells:
                self.query(f'UPDATE {self.table(info.name)} SET {ident(column)} = ? WHERE {self.where_key(info)}', [value, *key])
        self.change(run, label or T('Edit {0} cells in {1}', len(cells), self.label(info.name)))

    def insert_row(self, info, values):
        """values: {column: value}. Columns left out get their default."""
        names = list(values)
        into = f"({', '.join(map(ident, names))}) VALUES ({', '.join('?' * len(names))})" if names else 'DEFAULT VALUES'
        self.change(lambda: self.query(f'INSERT INTO {self.table(info.name)} {into}', list(values.values())), T('New record in {0}', self.label(info.name)))

    def delete_rows(self, info, keys):
        def run():
            for key in keys:
                self.query(f'DELETE FROM {self.table(info.name)} WHERE {self.where_key(info)}', key)
        self.change(run, T('Delete {0} from {1}', len(keys), self.label(info.name)))

    # ---------------------------------------------------------------- Database Structure

    @staticmethod
    def create_index_sql(name, table, columns, unique=False, where=''):
        """columns: [(name or expression, is expression, descending)]"""
        parts = ', '.join((f'({c})' if expression else ident(c)) + (' DESC' if desc else '') for c, expression, desc in columns)
        return f"CREATE {'UNIQUE ' if unique else ''}INDEX {ident(name)} ON {ident(table)} ({parts})" + (f' WHERE {where}' if where else '')

    def run_schema(self, *statements):
        """Runs one or more schema statements as one action."""
        self.change(lambda: [self.query(s) for s in statements] and None, re.sub(r'\s+', ' ', statements[0])[:60])

    def drop(self, kind, name):
        self.run_schema(f'DROP {kind.upper()} {self.table(name)}')

    def redefine(self, kind, name, sql):
        """Replaces the definition of an index, view or trigger."""
        def run():
            self.query(f'DROP {kind.upper()} {self.table(name)}')
            self.query(sql)
        self.change(run, T('Edit {0} {1}', kind, self.label(name)))

    def alter_table(self, table, new):
        """Gives a table a new definition: any change to names, order, types and constraints. new is a ddl.TableDef whose
        fields carry their old name in `original`. ALTER TABLE cannot do most of this, so the table is built again and
        its rows are copied."""
        def run():
            renamed = {f.original: f.name for f in new.fields if f.original and f.original != f.name}
            for old_name, name in renamed.items():          # also updates views, triggers and other tables
                self.query(f'ALTER TABLE {ident(table)} RENAME COLUMN {ident(old_name)} TO {ident(name)}')

            def fix(text):
                return ddl.rename_in(text, renamed) if renamed and text else text

            fields = [replace(f, check=fix(f.check), extra=fix(f.extra)) for f in new.fields]
            sql = ddl.build(table, fields, [fix(c) for c in new.constraints], new.without_rowid, new.strict)
            old_sql = self.value("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [table])
            if ddl.build_def(ddl.parse(old_sql), table) != sql:
                self._rebuild(table, old_sql, sql, [f.name for f in fields if f.original])
            if new.name != table:
                self.query(f'ALTER TABLE {ident(table)} RENAME TO {ident(new.name)}')
        self.change(run, T('Modify table {0}', table))

    def _broken_keys(self):
        return len(self.query('PRAGMA foreign_key_check', log=False).rows)

    def _rebuild(self, table, old_sql, new_sql, kept):
        temp, before, old = 'litebench_old_table', self._broken_keys(), self.describe(table)
        helpers = self.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL", [table], log=False).rows
        for kind, name, _ in helpers:
            self.query(f'DROP {kind} {ident(name)}')
        self.query('PRAGMA defer_foreign_keys = ON')
        try:
            # DROP TABLE would delete the rows that refer to this table (ON DELETE CASCADE). Renaming the old table
            # inside the schema first means that nothing refers to it any more when it is dropped.
            self.run('PRAGMA writable_schema = ON')
            self.query('''UPDATE sqlite_master SET tbl_name = ?1, name = CASE type WHEN 'table' THEN ?1 ELSE replace(name, 'sqlite_autoindex_' || ?2, 'sqlite_autoindex_' || ?1) END,
                sql = CASE type WHEN 'table' THEN ?3 END WHERE tbl_name = ?2 AND type IN ('table', 'index')''', [temp, table, f"CREATE TABLE {temp} {old_sql[old_sql.index('('):]}"])
            self.run('PRAGMA writable_schema = RESET')
            self.query(new_sql)
            info = self.describe(table)
            copied = [ident(n) for n in kept if not info.column(n).generated and not (old.column(n) and old.column(n).generated)]
            pk = [c for c in info.columns if c.pk]
            integer_key = len(pk) == 1 and pk[0].type.upper() == 'INTEGER'
            same_rowid = len(info.key) == 1 and info.key == old.key and not integer_key and not info.key[0].startswith('"')
            columns = ', '.join((info.key if same_rowid else []) + copied)
            if copied:
                self.query(f'INSERT INTO {ident(table)} ({columns}) SELECT {columns} FROM {temp}')
            self.query(f'DROP TABLE {temp}')
            for kind, name, sql in helpers:
                try:
                    self.query(sql)
                except sqlite3.Error as e:
                    raise ValueError(T('The {0} {1} does not fit the new table: {2}', kind, name, e)) from e
            if self.value('PRAGMA foreign_keys') and self._broken_keys() > before:
                raise ValueError(T('Existing rows break the new foreign key.'))
        finally:
            self.run('PRAGMA writable_schema = OFF', 'PRAGMA defer_foreign_keys = OFF')

    # ---------------------------------------------------------------- attached databases

    def attach(self, schema, name, data, path=None):
        """Makes a second database file usable in the same SQL."""
        if self.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        if not re.fullmatch(r'[A-Za-z_]\w*', schema, re.A) or schema.lower() in ('main', 'temp') or any(a.schema.lower() == schema.lower() for a in self.attached):
            raise ValueError(T('Choose another short name, made of letters and digits.'))
        Database(data).close()                              # raises here if this is no database
        self.query(f"ATTACH DATABASE ':memory:' AS {ident(schema)}")
        self.con.deserialize(data[:18] + b'\x01\x01' + data[20:], name=schema)
        self.attached.append(Attached(schema, name, bytes(data), path))

    def attached_bytes(self, schema):
        if self.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        return self._export(schema)

    def detach(self, schema):
        if self.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        self.query(f'DETACH DATABASE {ident(schema)}')
        self.attached = [a for a in self.attached if a.schema != schema]

    # ---------------------------------------------------------------- the pages of the file

    def _through_file(self, *statements, patch=None):
        """Some settings only take effect in a real file: writes one, changes it and reads it back."""
        path = tempfile.mktemp(suffix='.db')
        try:
            with open(path, 'wb') as f:
                f.write(self.to_bytes())
            con = sqlite3.connect(path, isolation_level=None)
            try:
                con.execute('PRAGMA journal_mode = DELETE')
                for s in statements:
                    con.execute(s).close()
            finally:
                con.close()
            with open(path, 'rb') as f:
                return f.read()
        finally:
            if os.path.exists(path):
                os.remove(path)

    def with_reserve(self, reserve, page_size):
        """A copy of the file whose pages leave `reserve` bytes free at the end, as SQLCipher needs."""
        data = self.to_bytes()
        if data[20] >= reserve and self.pragma('page_size') == page_size:
            return data
        seed = Database()
        seed_file = bytearray(seed._through_file(f'PRAGMA page_size = {page_size}', 'VACUUM'))
        seed.close()
        end = page_size - reserve
        seed_file[20] = reserve                             # header: free bytes per page
        seed_file[105:107] = bytes([end >> 8 & 255, end & 255])    # page 1: where cell content begins
        copy = Database(bytes(seed_file), self.name)
        copy.muted = True
        copy.import_sql(self.dump(rowids=True))
        copy.commit()
        for p in ('user_version', 'application_id'):
            copy.set_pragma(p, self.pragma(p))
        out = copy.to_bytes()
        copy.close()
        return out

    # ---------------------------------------------------------------- Import and export

    def dump(self, only=None, schema=True, data=True, multi=1, names=True, if_not_exists=False, drop=False, rowids=False):
        """The database as an SQL script. only: names of the tables to include, schema / data: which half to write,
        multi: rows per INSERT, names: write column names, drop: write DROP before CREATE, rowids: also keep rowids that no column shows"""
        everything = [o for o in self.objects() if o.sql and o.kind != 'shadow' and (only is None or (o.name if o.type in ('table', 'view') else o.table) in only)]
        out = ['BEGIN TRANSACTION;']

        def create(o):
            sql = re.sub(r'^(CREATE\s+(?:UNIQUE\s+|VIRTUAL\s+)?\w+\s+)(?!IF\s)', r'\1IF NOT EXISTS ', o.sql, flags=re.I) if if_not_exists else o.sql
            return (f'DROP {o.type.upper()} IF EXISTS {ident(o.name)};\n' if drop else '') + sql + ';'

        tables = [o for o in everything if o.type == 'table' and o.name != 'sqlite_sequence']
        if schema:                                          # all tables first: rows may refer to other tables
            out += map(create, tables)
        for t in tables if data else ():
            info = self.describe(t.name)
            pk = [c for c in info.columns if c.pk]
            hidden = info.key if rowids and len(info.key) == 1 and not info.key[0].startswith('"') and not (len(pk) == 1 and pk[0].type.upper() == 'INTEGER') else []
            columns = ', '.join(hidden + [ident(c.name) for c in info.columns if not c.generated])
            rows = self.query(f'SELECT {columns} FROM {ident(t.name)}', log=False).rows
            start = f"INSERT INTO {ident(t.name)}{f' ({columns})' if names else ''} VALUES" + ('\n' if multi > 1 else ' ')
            for i in range(0, len(rows), multi):
                out.append(start + ',\n'.join('(' + ', '.join(map(literal, r)) + ')' for r in rows[i:i + multi]) + ';')
        if schema and data and any(o.name == 'sqlite_sequence' for o in everything):
            out.append('DELETE FROM sqlite_sequence;')
            out += [f"INSERT INTO sqlite_sequence VALUES ({', '.join(map(literal, r))});" for r in self.query('SELECT * FROM sqlite_sequence', log=False).rows]
        if schema:                                          # triggers come last, so that they do not fire while the rows are inserted
            out += [create(o) for kind in ('index', 'view', 'trigger') for o in everything if o.type == kind]
        return '\n'.join(out + ['COMMIT;']) + '\n'

    def import_sql(self, script):
        """Runs an SQL script as one action. Returns the number of statements."""
        statements = [s for s in split_statements(script) if s.keyword not in ('BEGIN', 'COMMIT', 'END')]
        # Dumps of other tools may insert rows before the table they refer to exists. Creating the tables
        # first solves that, and is safe as long as the script never drops, alters or copies a table.
        if not any(re.match(r'(DROP|ALTER)|CREATE\s+TABLE[^(]*\sAS\s', s.sql, re.I) for s in statements):
            statements.sort(key=lambda s: not re.match(r'CREATE\s+TABLE', s.sql, re.I))

        def rows():
            for s in statements:
                try:
                    self.query(s.sql, log=False)
                except (sqlite3.Error, sqlite3.Warning) as e:
                    raise ValueError(T('Line {0}: {1}', s.line, e)) from e

        def run():
            self.with_deferred_keys(rows)
            self.add_log('app', f'-- imported {len(statements)} SQL statements')

        self.change(run, T('Import {0} SQL statements', len(statements)))
        return len(statements)

    def with_deferred_keys(self, fn):
        """Rows may arrive before the rows they refer to, so foreign keys are checked at the end."""
        before = self._broken_keys()
        self.query('PRAGMA defer_foreign_keys = ON', log=False)
        try:
            fn()
            if self.value('PRAGMA foreign_keys') and self._broken_keys() > before:
                raise ValueError(T('The imported rows break a foreign key.'))
        finally:
            self.query('PRAGMA defer_foreign_keys = OFF', log=False)

    def import_rows(self, table, columns, rows, types=None, empty_as='null', conflict='ABORT', fail_on_missing=False):
        """Inserts rows of text or values. With `types` a new table is created, otherwise the table must exist.
        conflict: ABORT, IGNORE or REPLACE when a row breaks a unique key; empty_as: 'null', 'text' or 'default'"""
        if conflict not in ('ABORT', 'IGNORE', 'REPLACE'):
            raise ValueError(conflict)
        width = len(columns)

        def run():
            if types:
                self.query(ddl.build(table, [ddl.Field(n, t) for n, t in zip(columns, types)]))
            info = self.describe(table)
            known = [info.column(c) for c in columns]
            self.add_log('app', f'INSERT INTO {ident(table)}  -- {len(rows)} rows')
            before = self.value('SELECT total_changes()')
            statements = {}

            def sql(used):                                  # one statement per set of filled columns
                if used not in statements:
                    into = f"({', '.join(ident(columns[i]) for i in used)}) VALUES ({', '.join('?' * len(used))})" if used else 'DEFAULT VALUES'
                    statements[used] = f'INSERT OR {conflict} INTO {ident(table)} {into}'
                return statements[used]

            every = tuple(range(width))
            for n, r in enumerate(rows, 1):
                if len(r) > width:
                    raise ValueError(T('Row {0} has {1} fields, but the table has {2} columns.', n, len(r), width))
                r = list(r) + [None] * (width - len(r))
                if fail_on_missing and any(r[i] in (None, '') and known[i] and known[i].notnull for i in every):
                    raise ValueError(T('Row {0}: a required value is missing.', n))
                used = tuple(i for i in every if r[i] not in (None, '') or not known[i] or known[i].dflt is None) if empty_as == 'default' else every
                try:
                    self.query(sql(used), [None if r[i] == '' and empty_as != 'text' else r[i] for i in used], log=False)
                except (sqlite3.Error, OverflowError) as e:
                    raise ValueError(T('Row {0}: {1}', n, e)) from e
            return self.value('SELECT total_changes()') - before

        return self.change(run, T('Import {0} rows into {1}', len(rows), table))

    @staticmethod
    def to_json(columns, rows, pretty=True):
        def cell(v):
            if isinstance(v, int) and abs(v) > 2 ** 53 - 1:     # other programs would lose digits
                return str(v)
            if isinstance(v, float) and not math.isfinite(v):
                return None
            return to_hex(v) if isinstance(v, bytes) else v
        return json.dumps([dict(zip(columns, map(cell, r))) for r in rows], ensure_ascii=False, indent=2 if pretty else None, separators=None if pretty else (',', ':'))

    # ---------------------------------------------------------------- Pragmas

    def pragma(self, name) -> Any:
        if name == 'journal_mode':
            return 'wal' if self.wal else 'delete'          # what the file says; in memory SQLite keeps no journal file
        return self.value(f'PRAGMA {name}')

    def set_pragma(self, name, value):
        if self.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        if name == 'journal_mode':
            self.wal = str(value).lower() == 'wal'
        elif name == 'page_size':                           # only takes effect when the file is built again
            data = self._through_file(f'PRAGMA page_size = {int(value)}', 'VACUUM')
            self.add_log('app', f'PRAGMA page_size = {int(value)}')
            self._reconnect(data)
        else:
            self.query(f'PRAGMA {name} = {value}')
            if name == 'auto_vacuum':
                self.query('VACUUM')
        if name in ('auto_vacuum', 'page_size', 'user_version', 'application_id', 'journal_mode'):
            self.unsaved, self.baseline = True, None
