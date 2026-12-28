"""Session recovery: keeps a working copy of the open database in a folder, so that a crash or a closed window loses nothing.

A copy is the database file as it was last written, plus a record of every pending action. The file alone is not enough:
pending changes live in an open SQLite transaction, and serialize() does not see them once a database was loaded from a file.
So the statements of each action are recorded while they run, and run again on restore. They become pending actions again, with
Undo, Revert and Review Changes. An action that would answer differently the second time (chance, today's date, functions of
the user) is stored as its result, the content of the database after it.

Stored files are only ever read as data: JSON, with BLOBs in base64, and the bytes of the database file. SQLite runs what they contain.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from collections import namedtuple
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import cached_property, lru_cache
from pathlib import Path
from typing import Any, Optional

from .database import Database
from .i18n import T
from .sqltext import ident, tokenize

MB = 2 ** 20
LOG_LIMIT = 20 * MB             # statements and values of one action; beyond this its result is stored
RESULT_LIMIT = 8 * MB           # results of all pending actions together; beyond this they come back as one action
CHECK_LIMIT = 16 * MB           # larger databases are not read through completely for the check value
SIZE_LIMIT = 50 * MB            # larger databases are not kept: the copy is written again after every Write Changes

_CLOCK = {'date', 'time', 'datetime', 'julianday', 'unixepoch', 'strftime', 'timediff'}
_CHANCE = {'random', 'randomblob', 'changes', 'total_changes', 'last_insert_rowid'}
_READS = re.compile(r'\s*(SELECT|VALUES|EXPLAIN)\b|\s*PRAGMA\s+(\w+\.)?(\w+\s*;?\s*$|foreign_key_check\b)', re.I)
_PLAIN = {type(None), bool, int, float, str, bytes, bytearray}
_PRAGMAS = ('foreign_keys', 'recursive_triggers', 'ignore_check_constraints', 'legacy_alter_table', 'reverse_unordered_selects', 'user_version', 'application_id')


# ---------------------------------------------------------------- recording

@dataclass
class _Notes:
    """What this module remembers about one database, in db.session."""
    early: list = field(default_factory=list)   # steps that Database.step joined, see Database.MAX_STEPS
    now: Optional[float] = None                 # the time inside an action


def _notes(db):
    if not hasattr(db, 'session'):
        db.session = notes = _Notes()
        # The clock stands still during an action, so that CURRENT_TIMESTAMP gives the same value when it runs again.
        for name, pattern in (('current_timestamp', '%Y-%m-%d %H:%M:%S'), ('current_date', '%Y-%m-%d'), ('current_time', '%H:%M:%S')):
            db.con.create_function(name, 0, lambda p=pattern: datetime.fromtimestamp(time.time() if notes.now is None else notes.now, timezone.utc).strftime(p))
    return db.session


@dataclass
class Record:
    """How to do one action again. ops: [[sql, [parameters, ...]], ...], None when it cannot be repeated and its result was too large."""
    now: float
    settings: dict
    changes: int
    schema: str
    ops: Optional[list]
    result: Optional[dict] = None               # {tables: [[sql, insert, rows]], sequence: rows, rest: [sql], check: text}

    @cached_property
    def data(self):
        return json.dumps({k: getattr(self, k) for k in ('now', 'settings', 'changes', 'schema', 'ops', 'result')}, default=_encode, separators=(',', ':')).encode()

    @cached_property
    def id(self):
        return _digest(self.data)


def _encode(v):
    return {'b64': base64.b64encode(v).decode('ascii')}


def _decode(d):
    return base64.b64decode(d['b64'], validate=True) if d.keys() == {'b64'} else d


def _digest(data):
    return hashlib.sha256(data).hexdigest()


class _Cursor(sqlite3.Cursor):
    """Notes every statement after it ran."""
    def __init__(self, con, action):
        super().__init__(con)
        self.action = action

    def execute(self, sql, params=()):
        self.action.look(sql)
        try:
            super().execute(sql, params)
        except BaseException:
            self.action.failed |= not self.action.reading   # OR FAIL keeps half of a statement, and the action may go on
            raise
        self.action.keep(sql, params)
        return self

    def executemany(self, sql, rows):
        rows = list(rows)
        self.action.look(sql)
        try:
            super().executemany(sql, rows)
        except BaseException:
            self.action.failed = True
            raise
        for r in rows:
            self.action.keep(sql, r)
        return self


class _Connection:
    """Stands in for db.con while an action runs."""
    def __init__(self, con, action):
        self._con, self._action = con, action

    def __getattr__(self, name):
        return getattr(self._con, name)

    def cursor(self):
        return self._con.cursor(lambda con: _Cursor(con, self._action))

    def execute(self, sql, params=()):
        return self.cursor().execute(sql, params)

    def executemany(self, sql, rows):
        return self.cursor().executemany(sql, rows)


class Action:
    """An action with a recorder around it. The record stays with the action, in db.steps[i].redo.record."""
    def __init__(self, db, fn):
        self.db, self.fn, self.record = db, fn, None

    def look(self, sql):
        """Before a statement runs. What the program itself reads does not matter: it reaches the database as parameters."""
        if sql != self.last:
            self.last, self.reading, self.new = sql, _READS.match(sql) is not None, True

    def keep(self, sql, params):
        if self.reading or self.failed:
            return
        if self.new:
            self.new = False
            self.size += len(sql)
            self.ops.append([sql, []])
        row = tuple(params) if isinstance(params, (tuple, list)) else None
        if row is None or not _PLAIN.issuperset(map(type, row)):
            self.failed = True
            return
        self.ops[-1][1].append(row)
        self.size += 50 + sum(len(v) for v in row if isinstance(v, (str, bytes, bytearray)))
        if self.size > LOG_LIMIT:
            self.ops, self.failed = [], True

    def _authorize(self, code, first, second, schema, source):
        """SQLite names here every function and table of a statement, also those inside triggers and views."""
        if self.reading:
            pass
        elif code == sqlite3.SQLITE_FUNCTION:
            self.functions.add(second.lower())
        elif code == sqlite3.SQLITE_INSERT:
            self.filled.add(first)
        return sqlite3.SQLITE_OK

    def __call__(self):
        db, notes = self.db, _notes(self.db)
        if isinstance(db.con, _Connection):                 # an action inside an action
            return self.fn()
        self.ops, self.size, self.last, self.reading, self.new, self.failed, self.functions, self.filled = [], 0, None, False, True, False, set(), set()
        con, before, settings, schema = db.con, _total(db), read_settings(db), _schema(db)
        now = notes.now = getattr(self.fn, 'now', None) or time.time()
        db.con = _Connection(con, self)
        con.set_authorizer(self._authorize)
        try:
            result = self.fn()
        finally:
            con.set_authorizer(None)
            db.con, notes.now = con, None
        after, changes = _schema(db), _total(db) - before
        self.record = Record(now, settings, changes, after, self.ops)
        if not self._repeatable():
            self.record.ops = []
            if changes or after != schema:                  # otherwise nothing happened: a SELECT, for example
                self.record.ops, self.record.result = None, self._result()
        self.ops = None
        return result

    def _repeatable(self):
        db, own = self.db, {n.lower() for n in self.db.functions}
        if self.failed or db.attached or self.functions & (_CLOCK | _CHANCE | own) or db.value('SELECT count(*) FROM sqlite_temp_master'):
            return False
        # Default values are the one place whose functions SQLite does not name.
        tables = (db.value("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [t]) for t in self.filled)
        return not any(_called(sql) & (_CLOCK | _CHANCE | own) for sql in tables if sql)

    def _result(self):
        db = self.db
        used = sum(len(s.redo.record.data) for s in db.session.early + db.steps if s.redo.record.result)
        if used + _size(db) > RESULT_LIMIT:
            return None
        return content(db)


@lru_cache(500)
def _called(sql):
    """Names of the functions in a table definition."""
    t = [t for t in tokenize(sql) if t.kind not in ('space', 'comment')]
    return frozenset(a.text.strip('"`[]').lower() for a, b in zip(t, t[1:]) if b.text == '(')


def record(db, fn):
    """The hook of Database.step."""
    notes = _notes(db)
    if not db.pending:
        notes.early = []
    elif len(db.steps) >= db.MAX_STEPS:
        notes.early = notes.early + db.steps                # step() joins these now
    return fn if isinstance(fn, Action) else Action(db, fn)


def _total(db):
    return db.value('SELECT total_changes()')


def _schema(db):
    return _digest(repr(db.query('SELECT type, name, sql FROM sqlite_master ORDER BY 1, 2', log=False).rows).encode())


def _size(db):
    return db.value('PRAGMA page_count') * db.value('PRAGMA page_size')


def read_settings(db):
    """What an action may depend on besides the content. Read before every action, so that it runs again under the same rules."""
    return {p: db.value(f'PRAGMA {p}') for p in _PRAGMAS} | {'case_sensitive_like': int(not db.value("SELECT 'a' LIKE 'A'"))}


def apply_settings(db, wanted):
    now = read_settings(db)
    db.run(*(f'PRAGMA {p} = {int(wanted[p])}' for p in now if p in wanted and wanted[p] != now[p]))


def content(db):
    """The whole main database as plain data."""
    objects = [o for o in db.objects() if o.kind != 'shadow']
    out = {'tables': [], 'sequence': [], 'rest': [o.sql for kind in ('index', 'view', 'trigger') for o in objects if o.type == kind and o.sql]}
    for o in objects:
        if o.name == 'sqlite_sequence':
            out['sequence'] = db.query('SELECT name, seq FROM sqlite_sequence', log=False).rows
        elif o.type == 'table':
            info = db.describe(o.name)
            pk = [c for c in info.columns if c.pk]
            hidden = info.key if len(info.key) == 1 and not info.key[0].startswith('"') and not (len(pk) == 1 and pk[0].type.upper() == 'INTEGER') else []
            columns = hidden + [ident(c.name) for c in info.columns if not c.generated]
            insert = f"INSERT INTO {ident(o.name)} ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})"
            out['tables'].append([o.sql, insert, db.query(f"SELECT {', '.join(columns)} FROM {ident(o.name)}", log=False).rows])
    out['check'] = check(db)
    return out


def check(db):
    """A check value of the whole content: the schema, and sums over every column. SQLite adds them up itself, which is fast."""
    objects = [o for o in db.objects() if o.kind != 'shadow']
    out = sorted(repr((o.type, o.name, o.table, o.sql)) for o in objects)
    for o in objects:
        if o.type != 'table':
            continue
        info = db.describe(o.name)
        sums = [s.replace('?', ident(c.name)) for c in info.columns
                for s in ('count(?)', 'total(length(CAST(? AS BLOB)))', 'total(unicode(?))', 'total(?)')]
        sums += [f'total({k})' for k in info.key if not k.startswith('"')]
        source = ident(o.name) + (' NOT INDEXED' if o.kind == 'table' else '')     # adding in another order may round differently
        for i in range(0, len(sums), 400):
            out.append(repr((o.name, db.query(f"SELECT count(*), {', '.join(sums[i:i + 400])} FROM {source}", log=False).rows)))
    return _digest('\n'.join(out).encode('utf-8', 'replace'))


# ---------------------------------------------------------------- a copy, and the database built from it

class _Replay:
    """A recorded action as a function that Database.step can run."""
    def __init__(self, db, part):
        self.db, self.now, self.ops, self.result = db, part['now'], part['ops'], part['result']

    def __call__(self):
        if self.result:
            self._content(**self.result)
        for sql, rows in self.ops or ():
            self._run(sql, rows)

    def _run(self, sql, rows):
        if len(rows) > 1 and re.match(r'(INSERT|REPLACE)\b(?![\s\S]*\bRETURNING\b)', sql, re.I):
            self.db.con.executemany(sql, rows).close()
        else:
            for r in rows:
                self.db.query(sql, r, log=False)

    def _content(self, tables, sequence, rest, check):
        db, strict = self.db, self.db.value('PRAGMA ignore_check_constraints')
        db.run('PRAGMA defer_foreign_keys = ON', 'PRAGMA ignore_check_constraints = ON')
        try:
            for kind in ('trigger', 'view', 'table'):
                for o in db.objects():
                    if o.type == kind and o.kind != 'shadow' and o.name != 'sqlite_sequence':
                        db.run(f'DROP {kind} {ident(o.name)}')
            db.run(*(sql for sql, _, _ in tables))
            for _, insert, rows in tables:
                self._run(insert, rows)
            if db.value("SELECT count(*) FROM sqlite_master WHERE name = 'sqlite_sequence'"):
                db.run('DELETE FROM sqlite_sequence')
                self._run('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', sequence)
            db.run(*rest)                                   # triggers come last, so that they do not fire
        finally:
            db.run(f'PRAGMA ignore_check_constraints = {int(strict)}', 'PRAGMA defer_foreign_keys = OFF')


Copy = namedtuple('Copy', 'meta parts')
Copy.__doc__ = 'meta: a dictionary for JSON. parts: {name: bytes}, the written file and one part per action.'


@dataclass
class Restored:
    db: Database
    count: int                  # pending actions that the copy had
    lost: int                   # all of them when they could not be brought back, otherwise 0. Never something between
    joined: bool                # they came back as one action
    problem: str                # why they were lost
    time: datetime              # when the copy was written
    extra: Any                  # what the caller gave to Store.save


def capture(db, extra=None):
    """Everything needed to build this database again."""
    steps = db.session.early + db.steps if db.pending else []
    base = db.baseline if db.pending else db.to_bytes()
    listed = [(s.label, s.time, s.redo.record) for s in steps]
    joined = False
    if any(r.ops is None and r.result is None for _, _, r in listed):   # a result was too large: the content as it is now replaces all
        label, when, last = listed[-1]
        joined = len(steps) > 1
        listed = [(T('Restored changes ({0})', len(steps)) if joined else label, when, Record(last.now, listed[0][2].settings, 0, _schema(db), None, content(db)))]
    name = _digest(base)
    meta = {'format': 1, 'name': db.name, 'time': datetime.now().isoformat(), 'unsaved': db.unsaved, 'base': name, 'count': len(steps), 'joined': joined,
            'steps': [{'part': r.id, 'label': label, 'time': when.isoformat()} for label, when, r in listed],
            'check': check(db) if steps and _size(db) <= CHECK_LIMIT else None, 'settings': read_settings(db), 'extra': extra}
    return Copy(meta, {name: base} | {r.id: r.data for _, _, r in listed})


def rebuild(copy, prepare=None):
    """Builds a database from a copy. prepare(db) adds the functions of the user before the actions run again.
    Either all pending actions come back or none. Raises when not even the written state can be opened."""
    meta, parts = copy

    def part(name):
        if name not in parts or _digest(parts[name]) != name:
            raise ValueError(T('A part of the record is missing.'))
        return parts[name]

    def open_base():
        db = Database(part(meta['base']), meta['name'])
        if prepare:
            prepare(db)
        # The two numbers stand in the file itself. While they are pending, they belong to the actions.
        apply_settings(db, {k: v for k, v in meta['settings'].items() if k not in ('user_version', 'application_id')})
        db.unsaved = bool(meta['unsaved'])
        return db

    db, count, problem = open_base(), meta['count'], ''
    if count:
        db.muted = True
        try:
            if len(meta['steps']) != (1 if meta['joined'] else count):
                raise ValueError(T('A part of the record is missing.'))
            for step in meta['steps']:
                _replay(db, step, json.loads(part(step['part']), object_hook=_decode))
            apply_settings(db, meta['settings'])
            if meta['check'] is not None and check(db) != meta['check']:
                raise ValueError(T('The content is not the same.'))
        except Exception as e:                              # never show half of the changes: start again from the written state
            problem = str(e) or type(e).__name__
            db.close()
            db = open_base()
        db.muted = False
    return Restored(db, count, count if problem else 0, meta['joined'] and not problem, problem, datetime.fromisoformat(meta['time']), meta['extra'])


def _replay(db, step, part):
    """Runs a recorded action again, as a new pending action, and compares what it did."""
    apply_settings(db, part['settings'])
    db.step(_Replay(db, part), step['label'])
    db.steps[-1].time = datetime.fromisoformat(step['time'])
    done = db.steps[-1].redo.record
    if part['result']:
        same = check(db) == part['result']['check']
    else:
        same = done.schema == part['schema']
        if done.changes != part['changes']:
            raise ValueError(T('{0} changed {1} rows instead of {2}.', step['label'], done.changes, part['changes']))
    if not same:
        raise ValueError(T('The content is not the same.'))


# ---------------------------------------------------------------- the folder

def _try_lock(path):
    """Opens and locks a file. The system lets go of it when the program ends, also after a crash. None when another one has it."""
    f = open(path, 'ab')
    try:
        if os.name == 'nt':
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return f
    except OSError:
        f.close()
        return None


class Store:
    """The copies in a folder. Every running program has its own copy and holds a lock on it, so that two windows never take the same one.

    A copy <id> is <id>.json (what it consists of), <id>.<hash>.part (the contents) and <id>.lock. Parts are written first and
    the JSON file last, each to a temporary file that is then renamed: at every moment the JSON file names parts that are complete.
    """
    OLD = 5                     # copies of closed programs that are kept

    def __init__(self, folder):
        self.folder = Path(folder)
        self.id = self._lock = None
        self._written = None    # parts that are known to be in the folder. None: not known
        self._last = None       # the last JSON file without its time
        self._kept = None       # the database that the copy belongs to
        self.cost = 0           # seconds that the last save() took: a screen waits longer before the next one when this is much
        self._paused = None     # the user asked not to keep this database

    # ------------------------------------------------ what the program calls

    def restore(self, prepare=None):
        """Takes the newest copy that no other program uses and builds its database. None when there is no copy.
        Raises ValueError with a text for the user when the copy is damaged; it is deleted then."""
        self.close()
        try:
            if not self._find():
                return None
        except OSError:                                     # no access to the folder: work without it
            return None
        name = '?'
        try:
            meta = json.loads(self._file('json').read_bytes())
            name = meta['name']
            parts = {}
            for part in {meta['base'], *(s['part'] for s in meta['steps'])}:
                if not re.fullmatch('[0-9a-f]{64}', part):
                    raise ValueError(T('A part of the record is missing.'))
                if self._file(part + '.part').exists():
                    parts[part] = self._file(part + '.part').read_bytes()
            restored = rebuild(Copy(meta, parts), prepare)
        except OSError:                                     # whatever is stored there may still be readable next time
            self.close()
            return None
        except Exception as e:
            self.drop()
            raise ValueError(T('The saved copy of {0} is damaged and cannot be opened: {1}', name, e)) from e
        self._kept = restored.db
        return restored

    def save(self, db, extra=None, encrypted=False):
        """Writes the copy. extra: anything JSON can hold, given back by restore(), for example the open tab.
        Returns '' or why there is no copy, see refusal() and message(). Never raises."""
        why, start = self.refusal(db, encrypted), time.perf_counter()
        try:
            if why:
                self.drop()
                return why
            if not self.id:
                self._fresh()
            self._write(db, *capture(db, extra))
            self.cost = time.perf_counter() - start
        except Exception:
            self._written = self._last = None               # the next attempt writes everything
            if self._kept is not db and not why:            # never bring back the database before this one
                try:
                    self.drop()
                except OSError:
                    pass
            return why or 'full'
        return ''

    def refusal(self, db, encrypted=False):
        """Why a database gets no copy, or ''. A program that opens the sample notes db.untouched = db.fingerprint()."""
        if encrypted:                                       # never a readable copy
            return 'encrypted'
        if db.read_only:
            return 'read-only'
        if self._paused is db:
            return 'forgotten'
        if getattr(db, 'untouched', None) is not None and db.untouched == db.fingerprint():
            return 'sample'
        if not db.pending and not db.value('SELECT count(*) FROM sqlite_master'):
            return 'empty'
        return 'large' if max(_size(db), len(db.baseline or b'')) > SIZE_LIMIT else ''

    @staticmethod
    def message(why):
        """What to tell the user, once per database. '' when there is nothing to say."""
        if why == 'encrypted':
            return T('This database is encrypted, so no readable copy is kept for the next start. Write your changes before you close the program.')
        if why == 'large':
            return T('This database is larger than {0} MB, so no copy is kept for the next start. Write your changes before you close the program.', SIZE_LIMIT // MB)
        return T('No copy of this database could be kept. Write your changes before you close the program.') if why == 'full' else ''

    def drop(self):
        """Deletes the copy of this program."""
        if self.id and self._written != set():
            self._delete(self.id)
            self._written = set()
        self._last = self._kept = None

    def forget(self, db):
        """Deletes every copy that no other program is using, and keeps none of db until it is opened again. May raise OSError."""
        self._paused = db
        self._written = None
        self.drop()
        for i in self._ids():
            if i != self.id and (lock := _try_lock(self._file('lock', i))):
                self._delete(i)
                self._unlock(i, lock)

    def close(self):
        """Lets other programs have the copy. Call it when the program ends."""
        if self._lock:
            self._unlock(self.id, self._lock)
        self.id = self._lock = self._written = self._last = self._kept = None

    # ------------------------------------------------ files

    def _file(self, end, id=None):
        return self.folder / f'{id or self.id}.{end}'

    def _ids(self):
        """Every copy, newest first. Files with other names are not ours and stay alone."""
        found = {}
        for f in self.folder.iterdir():
            if m := re.fullmatch(r'([0-9a-f]{16})\.(json|lock|[0-9a-f]{64}\.part|[0-9a-f.]+(json|part)\.tmp|json\.tmp)', f.name):
                try:
                    found[m[1]] = max(found.get(m[1], 0), f.stat().st_mtime_ns if m[2] == 'json' else 0)
                except FileNotFoundError:
                    pass
        return sorted(found, key=found.get, reverse=True)

    def _find(self):
        if not self.folder.is_dir():
            return False
        for n, i in enumerate(self._ids()):
            if self.id and n < self.OLD and self._file('json', i).exists():
                continue
            lock = _try_lock(self._file('lock', i))
            if not lock:
                continue
            if not self.id and self._file('json', i).exists():
                self.id, self._lock = i, lock
                continue
            self._delete(i)                                 # too old, or what a crash left before the first copy was complete
            self._unlock(i, lock)
        return self.id is not None

    def _fresh(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        i = secrets.token_hex(8)
        lock = _try_lock(self._file('lock', i))
        if not lock:
            raise OSError(T('The storage does not answer.'))
        self.id, self._lock, self._written = i, lock, None

    def _unlock(self, i, lock):
        lock.close()
        if not self._file('json', i).exists():
            try:
                self._file('lock', i).unlink()
            except OSError:                                 # another program took it in this moment
                pass

    def _delete(self, i):
        self._file('json', i).unlink(missing_ok=True)       # first: without it the parts mean nothing
        for f in self.folder.glob(i + '.*'):
            if f.suffix in ('.part', '.tmp'):
                f.unlink(missing_ok=True)

    def _put(self, end, data):
        path, temp = self._file(end), self._file(end + '.tmp')
        with open(temp, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(5):
            try:
                os.replace(temp, path)
                return
            except PermissionError:                         # Windows: a virus scanner may be looking at the file
                if attempt == 4:
                    raise
                time.sleep(0.02)

    def _write(self, db, meta, parts):
        text = json.dumps(meta)
        key = json.dumps(meta | {'time': ''})
        if key == self._last and self._kept is db:
            return
        for name, data in parts.items():
            if name not in (self._written or ()):
                self._put(name + '.part', data)
        self._put('json', text.encode())
        self._written, self._last, self._kept = set(parts), key, db
        for f in self.folder.glob(self.id + '.*'):          # only now nothing names the older parts any more
            if f.suffix == '.tmp' or (f.suffix == '.part' and f.name.split('.')[1] not in parts):
                try:
                    f.unlink(missing_ok=True)
                except OSError:                             # tried again next time
                    pass


Database.recorder = record
