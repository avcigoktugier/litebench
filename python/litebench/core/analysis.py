"""The tools DB Browser does not have: compare, profile, search, index advice, sample rows, documentation and
explained errors. Works on Database objects."""
import math
import re
import sqlite3
import statistics
import time
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Optional

from .database import Column, Database, fold
from .ddl import unquote
from .i18n import T
from .sqltext import ident, literal, tokenize

SEQUENCE = 'sqlite_sequence'            # SQLite's own table with the last AUTOINCREMENT numbers


def _rows(db, sql, params=()):
    return db.query(sql, params, log=False).rows


# ---------------------------------------------------------------- compare two databases

@dataclass
class SchemaChange:
    change: str                 # added, removed, changed
    type: str                   # table, index, view, trigger
    name: str
    before: Optional[str] = None
    after: Optional[str] = None


@dataclass
class RowChange:
    key: tuple
    before: Optional[tuple]     # None for an added row
    after: Optional[tuple]      # None for a removed row
    cells: list = field(default_factory=list)       # positions of the columns that differ


@dataclass
class TableDiff:
    name: str
    key: list = field(default_factory=list)         # names of the primary key, empty when rows are matched by rowid
    key_sql: list = field(default_factory=list)     # SQL expressions of the key
    columns: list = field(default_factory=list)
    added: list = field(default_factory=list)
    removed: list = field(default_factory=list)
    changed: list = field(default_factory=list)
    skipped: str = ''           # why the rows were not compared: 'size' (too many) or 'key' (they are addressed differently)
    is_new: bool = False        # the table does not exist in the first database


@dataclass
class Diff:
    schema: list
    tables: list


def compare(a, b, limit=200000):
    """Differences that lead from database a to database b. Rows are matched by primary key, or by rowid."""
    old, new = ({(o.type, o.name): o for o in db.objects() if o.sql and o.kind != 'shadow'} for db in (a, b))
    schema = [SchemaChange('removed', o.type, o.name, before=o.sql) for k, o in old.items() if k not in new]
    for k, o in new.items():
        if k not in old:
            schema.append(SchemaChange('added', o.type, o.name, after=o.sql))
        elif old[k].sql != o.sql:
            schema.append(SchemaChange('changed', o.type, o.name, old[k].sql, o.sql))
    tables = []
    for kind, name in dict.fromkeys([*old, *new]):
        if kind == 'table':
            t = compare_table(a if (kind, name) in old else None, b if (kind, name) in new else None, name, limit)
            if t.added or t.removed or t.changed or t.skipped:
                tables.append(t)
    # SQLite makes and removes this table itself; a statement that tries it fails.
    return Diff([s for s in schema if s.name != SEQUENCE], tables)


def compare_table(a, b, name, limit=200000):
    """The rows of one table. a or b is None when the table exists in one database only."""
    out = TableDiff(name, is_new=a is None)
    infos = [db.describe(name) for db in (a, b) if db]
    if max(db.value(f'SELECT count(*) FROM {ident(name)}') for db in (a, b) if db) > limit:
        out.skipped = 'size'
        return out
    names = [[c.name for c in info.columns if not c.generated] for info in infos]
    out.columns = [c for c in names[-1] if c in names[0]]
    keys = [[c.name for c in sorted((c for c in info.columns if c.pk), key=lambda c: c.pk)] for info in infos]
    same_rowid = infos[0].key == infos[-1].key and not infos[0].key[:1] == [ident(c) for c in keys[0][:1]]     # the key is the rowid in both

    def read(db):
        fields = ', '.join((out.key_sql or ['NULL']) + [ident(c) for c in out.columns])
        k = len(out.key_sql) or 1
        return [(r[:k], r[k:]) for r in _rows(db, f'SELECT {fields} FROM {ident(name)}')]

    def by_key(rows):
        return {tuple((type(v), v) for v in key): (key, row) for key, row in rows}      # 1 and 1.0 are different values

    if name == SEQUENCE:                                    # its rowids mean nothing
        keys = [['name']] * len(keys)
    if keys[0] and keys[0] == keys[-1]:
        out.key, out.key_sql = keys[0], [ident(c) for c in keys[0]]
    elif same_rowid or not (a and b):
        out.key_sql = infos[-1].key
    if not (a and b):
        rows = read(a or b)
        out.added = [RowChange(k, None, r) for k, r in rows] if b else []
        out.removed = [RowChange(k, r, None) for k, r in rows] if a else []
        return out
    if out.key_sql:
        lists = read(a), read(b)
        maps = [by_key(rows) for rows in lists]
        if any(len(m) < len(rows) for m, rows in zip(maps, lists)):     # a primary key may hold NULL more than once
            out.key, out.key_sql = [], infos[-1].key if same_rowid else []
            maps = [by_key(read(db)) for db in (a, b)] if out.key_sql else maps
    if not out.key_sql:
        out.skipped = 'key'
        return out
    old, new = maps
    out.removed = [RowChange(key, row, None) for k, (key, row) in old.items() if k not in new]
    for k, (key, row) in new.items():
        if k not in old:
            out.added.append(RowChange(key, None, row))
            continue
        before = old[k][1]
        cells = [i for i, (x, y) in enumerate(zip(before, row)) if x != y or type(x) is not type(y)]
        if cells:
            out.changed.append(RowChange(key, before, row, cells))
    return out


def patch(diff):
    """The SQL that turns the first database of compare() into the second."""
    out = [f'DROP {s.type.upper()} IF EXISTS {ident(s.name)};' for s in diff.schema if s.change == 'removed']
    for s in diff.schema:
        if s.type == 'table' and s.change == 'added':
            out.append(s.after + ';')
        elif s.type == 'table' and s.change == 'changed':
            out.append(f'-- The definition of table {s.name} differs. Use Modify Table to change it:\n-- ' + s.after.replace('\n', '\n-- '))
    gone = {s.name for s in diff.schema if s.type == 'table' and s.change == 'removed'}

    def where(t, key):
        return ' AND '.join(f'{c} IS {literal(v)}' for c, v in zip(t.key_sql, key))

    for t in diff.tables:
        if t.skipped:
            out.append(f'-- The rows of table {t.name} were not compared.')
        if t.skipped or t.name == SEQUENCE:
            continue
        with_key = not t.key and t.key_sql                  # the rowid is not among the columns
        columns = ', '.join((t.key_sql if with_key else []) + [ident(c) for c in t.columns])
        if t.name not in gone:
            out += [f'DELETE FROM {ident(t.name)} WHERE {where(t, r.key)};' for r in t.removed]
        for r in t.changed:
            sets = ', '.join(f'{ident(t.columns[i])} = {literal(r.after[i])}' for i in r.cells)
            out.append(f'UPDATE {ident(t.name)} SET {sets} WHERE {where(t, r.key)};')
        for r in t.added:
            values = ', '.join(map(literal, (r.key if with_key else ()) + r.after))
            out.append(f'INSERT INTO {ident(t.name)} ({columns}) VALUES ({values});')
    out += _patch_sequence(diff)
    for s in diff.schema:
        if s.type != 'table' and s.change != 'removed':
            out.append((f'DROP {s.type.upper()} {ident(s.name)};\n' if s.change == 'changed' else '') + s.after + ';')
    return '\n'.join(out)


def _patch_sequence(diff):
    """Inserting rows moves the AUTOINCREMENT numbers, so they are written after all rows, and never twice."""
    t = next((t for t in diff.tables if t.name == SEQUENCE and not t.skipped), None)
    makes_it = any(s.type == 'table' and s.change == 'added' and any(k.text.upper() == 'AUTOINCREMENT' for k in tokenize(s.after)) for s in diff.schema)
    if not t or (t.is_new and not makes_it):
        return []
    out = [f'DELETE FROM {SEQUENCE} WHERE name IS {literal(r.key[0])};' for r in t.removed + t.changed + t.added]
    return out + [f"INSERT INTO {SEQUENCE} (name, seq) VALUES ({', '.join(map(literal, r.after))});" for r in t.changed + t.added]


# ---------------------------------------------------------------- data quality

@dataclass
class ColumnProfile:
    column: Column
    filled: int
    nulls: int
    distinct: int
    min: Any
    max: Any
    avg: Optional[float]
    top: list                   # [(value, count)], values that occur more than once
    warnings: list
    histogram: Optional[list]   # rows in 12 equal steps from min to max

    @property
    def name(self):
        return self.column.name


@dataclass
class Profile:
    table: str
    total: int
    columns: list
    warnings: list


def profile(db, table):
    """Facts and warnings for each column of a table."""
    source, info = db.table(table), db.describe(table)
    total = _rows(db, f'SELECT count(*) FROM {source}')[0][0]
    columns = [_profile_column(db, source, c, total) for c in info.columns]
    warnings, data = [], [ident(c.name) for c in info.columns if not c.pk]
    if total and data:
        copies = _rows(db, f"SELECT coalesce(sum(n - 1), 0) FROM (SELECT count(*) AS n FROM {source} GROUP BY {', '.join(data)} HAVING count(*) > 1)")[0][0]
        if copies:
            warnings.append(T('{0} rows repeat another row in every column except the key.', copies))
    if info.kind == 'table':
        if not any(c.pk for c in info.columns):
            warnings.append(T('The table has no primary key.'))
        indexed = _leading_columns(db, table) | {c.name for c in info.columns if c.pk}
        warnings += [T('The foreign key {0} (to {1}) has no index, which slows down joins and deletes.', fk[0], fk[1])
                     for fk in db.foreign_keys(table) if fk[0] not in indexed]
    return Profile(table, total, columns, warnings)


def _leading_columns(db, table):
    """The first column of every index of a table: only that one can be searched alone."""
    schema, t = db.split(table)
    return {r[0] for r in _rows(db, 'SELECT (SELECT name FROM pragma_index_info(l.name, ?2) WHERE seqno = 0) FROM pragma_index_list(?1, ?2) l', [t, schema])}


def _profile_column(db, source, c, total):
    n, affinity = ident(c.name), db.affinity(c.type)
    filled, distinct, low, high, avg, texts, numbers, blobs, spaces, blank, numeric = _rows(db, f'''SELECT count({n}), count(DISTINCT {n}), min({n}), max({n}),
        avg(CASE WHEN typeof({n}) IN ('integer', 'real') THEN {n} END), sum(typeof({n}) = 'text'), sum(typeof({n}) IN ('integer', 'real')), sum(typeof({n}) = 'blob'),
        sum(typeof({n}) = 'text' AND {n} <> trim({n})), sum(typeof({n}) = 'text' AND trim({n}) = ''),
        sum(typeof({n}) = 'text' AND {n} <> '' AND {n} NOT GLOB '*[^0-9.]*' AND {n} NOT GLOB '0[0-9]*') FROM {source}''')[0]
    top = [] if blobs else _rows(db, f'SELECT {n}, count(*) FROM {source} WHERE {n} IS NOT NULL GROUP BY {n} HAVING count(*) > 1 ORDER BY 2 DESC, 1 LIMIT 5')
    warnings, nulls = [], total - filled
    if total and not filled:
        warnings.append(T('Every value is empty.'))
    elif nulls and nulls / total > 0.5:
        warnings.append(T('{0}% of the values are empty.', math.floor(100 * nulls / total + 0.5)))
    if texts and numbers:
        warnings.append(T('Text and numbers are mixed ({0} text, {1} number).', texts, numbers))
    if affinity in ('INTEGER', 'REAL') and texts:
        warnings.append(T('{0} values are text in a number column.', texts))
    if spaces:
        warnings.append(T('{0} values start or end with a space.', spaces))
    if blank:
        warnings.append(T('{0} values are blank text instead of NULL.', blank))
    if affinity == 'TEXT' and numeric and numeric == texts and total > 2:
        warnings.append(T('All values are numbers, but the type is text: sorting puts 10 before 9.'))
    if filled > 2 and distinct == 1:
        warnings.append(T('Every row has the same value.'))
    if texts and not blobs and 1 < distinct < 5000:
        folded = _rows(db, f'SELECT count(DISTINCT fold(trim({n}))) FROM {source}')[0][0]
        if folded < distinct:
            warnings.append(T('{0} values differ from another one only in case, accents or spaces.', distinct - folded))
    histogram = None
    if numbers and not texts and not blobs and distinct > 5 and not c.pk and math.isfinite(high - low) and high > low:
        histogram = [0] * 12
        step = f'min(11, CAST(({n} - {literal(low)}) * 12.0 / ({literal(high)} - {literal(low)}) AS INTEGER))'
        for b, k in _rows(db, f'SELECT {step}, count(*) FROM {source} WHERE {n} IS NOT NULL GROUP BY 1'):
            histogram[b] = k
    return ColumnProfile(c, filled, nulls, distinct, low, high, avg, top, warnings, histogram)


# ---------------------------------------------------------------- search in every table

@dataclass
class Found:
    table: str
    column: str
    count: int
    samples: list


def search(db, text):
    """Finds text anywhere, ignoring case and accents."""
    out, needle = [], fold(text)
    for table in db.table_names(views=False):
        source, columns = db.table(table), [c.name for c in db.describe(table).columns]
        if not columns:
            continue
        counts = _rows(db, f"SELECT {', '.join(f'sum(instr(fold({ident(c)}), ?1) > 0)' for c in columns)} FROM {source}", [needle])[0]
        for c, count in zip(columns, counts):
            if count:
                samples = _rows(db, f'SELECT DISTINCT {ident(c)} FROM {source} WHERE instr(fold({ident(c)}), ?1) > 0 LIMIT 3', [needle])
                out.append(Found(table, c, count, [r[0] for r in samples]))
    return out


# ---------------------------------------------------------------- index advice

@dataclass
class IndexAdvice:
    table: str
    column: str
    sql: str


@dataclass
class Advice:
    before: float               # milliseconds
    after: float
    plan_before: list
    plan_after: list
    indexes: list


def advise_indexes(db, sql):
    """Tries indexes for a SELECT and keeps those SQLite would really use. Nothing is left behind."""
    if db.read_only:
        raise ValueError(T('This needs a database that is not read-only.'))
    words = {unquote(t.text).lower() for t in tokenize(sql) if t.kind in ('word', 'name')}

    def plan():
        return [r[3] for r in _rows(db, 'EXPLAIN QUERY PLAN ' + sql)]

    def measure():
        times = []
        for _ in range(3):
            start = time.perf_counter()
            _rows(db, sql)
            times.append((time.perf_counter() - start) * 1000)
        return statistics.median(times)

    was_pending, tried = db.pending, {}
    db.begin_pending()
    db.run('SAVEPOINT advice')                              # the query runs inside too: WITH ... DELETE would change data
    try:
        before, before_ms = plan(), measure()
        used = ' '.join(before).lower()                     # a view in the query names its tables only in the plan
        for t in db.objects():
            if t.type != 'table' or t.kind != 'table' or t.name == SEQUENCE or (t.name.lower() not in words and t.name.lower() not in used):
                continue
            leading = _leading_columns(db, t.name)
            for c in db.describe(t.name).columns:
                if c.name.lower() not in words or c.name in leading or (c.pk and c.type.upper() == 'INTEGER'):
                    continue
                name = f'litebench_advice_{len(tried) + 1}'
                db.run(f'CREATE INDEX {name} ON {ident(t.name)} ({ident(c.name)})')
                tried[name] = (t.name, c.name)
        mentioned = set(re.findall(r'\blitebench_advice_\d+\b', ' '.join(plan())))
        for name in tried:
            if name not in mentioned:
                db.run(f'DROP INDEX {name}')
        good = {name: tried[name] for name in tried if name in mentioned}
        after = [re.sub(r'\blitebench_advice_\d+\b', lambda m: '{}_by_{}'.format(*tried[m[0]]) if m[0] in tried else m[0], line) for line in plan()]
        after_ms = measure() if good else before_ms
    finally:
        db.run('ROLLBACK TO advice', 'RELEASE advice')
        if not was_pending:
            db._end_pending()
    indexes = [IndexAdvice(t, c, db.create_index_sql(f'{t}_by_{c}', t, [(c, False, False)])) for t, c in good.values()]
    return Advice(before_ms, after_ms, before, after, indexes)


# ---------------------------------------------------------------- sample rows

FIRST = 'Elif Mert Zeynep Emre Defne Kerem Selin Burak Deniz Ozan Derya Arda Ceren Umut Melis Onur Emma Liam Noah Mia Lucas Ada'.split()
LAST = 'Yılmaz Kaya Demir Çelik Şahin Aydın Arslan Koç Kurt Polat Smith Garcia Miller Rossi Novak Weber'.split()
CITIES = 'İstanbul Ankara İzmir Bursa Antalya Adana Trabzon Berlin Paris London Madrid Rome'.split()
COUNTRIES = 'Türkiye Germany France Italy Spain'.split()
WORDS = 'blue quick river paper light stone garden music winter summer small open silver north bright simple early quiet'.split()


def _generator(seed):
    """random() of the JavaScript version: the same seed invents the same rows."""
    def random():
        nonlocal seed
        seed = (seed * 1664525 + 1013904223) & 0xffffffff
        return seed / 2 ** 32
    return random


def invent(column, n, random):
    """Invents a value that suits the name and type of a column. random() gives a number from 0 to 1."""
    name, affinity = column.name.lower(), Database.affinity(column.type)

    def pick(choices):
        return choices[int(random() * len(choices))]

    def between(a, b):
        return a + int(random() * (b - a + 1))

    def has(*words):
        return any(w in name for w in words)

    def day():
        return (date(2024, 1, 1) + timedelta(between(0, 1000))).isoformat()

    if affinity == 'INTEGER':
        if has('year', 'yil'):
            return between(1950, 2026)
        if has('age', 'yas'):
            return between(18, 80)
        if re.search(r'^(is|has)_|active|aktif', name):
            return between(0, 1)
        return between(0, 200) if has('stock', 'quantity', 'count', 'copies', 'adet') else between(1, 1000)
    if affinity in ('REAL', 'NUMERIC'):
        if re.search('DATE|TIME', column.type, re.I):
            return day()
        return between(0, 100) / 10 if has('rate', 'score', 'puan') else between(100, 50000) / 100
    if affinity == 'BLOB' and column.type:
        return bytes(between(0, 255) for _ in range(8))
    if has('mail'):
        return f'{fold(pick(FIRST))}.{fold(pick(LAST))}{n}@example.com'
    if has('phone', 'tel', 'gsm'):
        return f'0555 000 {n % 10000:04}'
    if has('date', 'tarih', 'created', 'updated', 'joined', '_at', '_on', 'birth'):
        return day()
    if has('city', 'sehir', 'town'):
        return pick(CITIES)
    if has('country', 'ulke'):
        return pick(COUNTRIES)
    if has('url', 'web', 'site'):
        return f'https://example.com/{pick(WORDS)}-{n}'
    if has('first', 'ad_'):
        return pick(FIRST)
    if has('last', 'surname', 'soyad'):
        return pick(LAST)
    if has('title', 'subject', 'baslik', 'product'):
        return f'{pick(WORDS)} {pick(WORDS)}'.capitalize()
    if has('name', 'isim', 'author'):
        return f'{pick(FIRST)} {pick(LAST)}'
    if has('note', 'comment', 'text', 'desc', 'message', 'yorum'):
        return ' '.join(pick(WORDS) for _ in range(between(4, 9)))
    return f'{pick(WORDS)} {n}'


def add_sample_rows(db, table, count, seed=1):
    """Adds invented rows as one action and returns their number. Foreign keys get values that exist; rows that break
    a rule are tried again."""
    info, schema = db.describe(table), db.split(table)[0]
    parents = {}
    for name, parent, to, *_ in db.foreign_keys(table):
        full = parent if schema == 'main' else schema + db.SEP + parent
        target = to or next((c.name for c in db.describe(full).columns if c.pk), None)
        values = [r[0] for r in _rows(db, f'SELECT {ident(target)} FROM {db.table(full)} LIMIT 5000')] if target else []
        if not values and info.column(name).notnull and full != table:
            raise ValueError(T('Fill the table {0} first: {1} refers to it.', parent, name))
        parents[name] = values
    pk = [c for c in info.columns if c.pk]
    # SQLite numbers the rows itself, except in a WITHOUT ROWID table, whose key is made of its columns
    auto = pk[0].name if len(pk) == 1 and pk[0].type.upper() == 'INTEGER' and info.key != [ident(pk[0].name)] else None
    columns = [c for c in info.columns if not c.generated and c.name != auto]
    into = f"({', '.join(ident(c.name) for c in columns)}) VALUES ({', '.join('?' * len(columns))})" if columns else 'DEFAULT VALUES'
    start = db.value(f'SELECT count(*) FROM {db.table(table)}')

    def run():
        random, done, failed = _generator(seed), 0, 0       # made here, so that Redo adds the same rows again

        def value(c):
            if c.name not in parents:
                return invent(c, start + done + failed + 1, random)
            values = parents[c.name]
            return values[int(random() * len(values))] if values else None

        while done < count:
            row = [value(c) for c in columns]
            try:
                db.con.execute(f'INSERT INTO {db.table(table)} {into}', row).close()
                done += 1
            except sqlite3.Error as e:
                failed += 1
                if failed > count * 5 + 50:
                    raise ValueError(T('Only {0} rows fit the rules of this table. {1}', done, e)) from e
        return done

    return db.change(run, T('Add {0} sample rows to {1}', count, db.label(table)))


# ---------------------------------------------------------------- documentation

@dataclass
class Link:
    column: str
    table: str                  # the parent table
    to: Optional[str]           # its column
    on_delete: str
    on_update: str


@dataclass
class ModelTable:
    name: str
    sql: str
    columns: list
    links: list


def model(db):
    """Columns, keys and links of all tables: the input of the diagram and of the documentation."""
    tables = [ModelTable(o.name, o.sql, db.describe(o.name).columns, [Link(f[0], f[1], f[2], f[4], f[3]) for f in db.foreign_keys(o.name)])
              for o in db.objects() if o.type == 'table' and o.kind in ('table', 'virtual') and o.name != SEQUENCE]
    by_name = {t.name.lower(): t for t in tables}
    for link in (link for t in tables for link in t.links):
        target = by_name.get(link.table.lower())
        if target:
            link.table = target.name
            link.to = link.to or next((c.name for c in target.columns if c.pk), None)
    return tables


def documentation(db):
    """The structure of the database as Markdown."""
    def cell(v):
        return str(v or '').replace('|', '\\|').replace('\n', ' ')

    tables = model(db)
    out = [f'# {db.name}', '', T('{0} tables. Generated by LiteBench.', len(tables)), '']
    for t in tables:
        count = db.value(f'SELECT count(*) FROM {ident(t.name)}')
        out += [f'## {t.name}', '', f"{count} {T('rows')}", '', T('| Column | Type | Key | Required | Default | Refers to |'), '| --- | --- | --- | --- | --- | --- |']
        for c in t.columns:
            link = next((x for x in t.links if x.column == c.name), None)
            refers = '.'.join(filter(None, [link.table, link.to])) if link else ''
            cells = [cell(c.name), cell(c.type), T('primary') if c.pk else '', T('yes') if c.notnull else '', cell(c.dflt), cell(refers)]
            out.append(f"| {' | '.join(cells)} |")
        out.append('')
    objects = db.objects()
    for kind, title in (('index', T('Indices')), ('view', T('Views')), ('trigger', T('Triggers'))):
        found = [o for o in objects if o.type == kind and o.sql]
        if found:
            out += [f'## {title}', '']
            for o in found:
                out += [f'**{o.name}**', '', '```sql', o.sql, '```', '']
    return '\n'.join(out)


# ---------------------------------------------------------------- explained errors

def _distance(a, b):
    """How many letters must be added, removed or replaced to turn a into b."""
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        following = [i]
        for j, y in enumerate(b, 1):
            following.append(min(row[j] + 1, following[-1] + 1, row[j - 1] + (x != y)))
        row = following
    return row[-1]


def _near(word, names):
    best = min(((_distance(word.lower(), n.lower()), i, n) for i, n in enumerate(names)), default=None)
    return best[2] if best and best[0] <= max(1, math.ceil(len(word) / 3)) else None


def _column_names(db):
    for t in db.table_names():
        try:
            yield from (c.name for c in db.describe(t).columns)
        except sqlite3.Error:                               # a view whose table is gone
            pass


def explain(db, message):
    """What an error of SQLite means and, for a misspelt name, what was probably meant. '' when there is nothing to add."""
    message = str(message)

    def found(pattern):
        m = re.search(pattern, message)
        return m and (m[1] if m.re.groups else m[0])

    if m := found(r'no such table: (?:\w+\.)?(.+)'):
        n = _near(m, [db.label(t) for t in db.table_names()])
        return T('Did you mean {0}?', n) if n else T('See Database Structure for the tables of this file.')
    if m := found(r'no such column: (?:[^.]+\.)?(.+)'):
        word = unquote(re.sub(' - .*', '', m))              # newer versions of SQLite add advice and quotes
        n = _near(word, _column_names(db))
        return T('Did you mean {0}?', n) if n and n != word else T("If this is text, put it in single quotes: 'text'.")
    if found('FOREIGN KEY constraint failed'):
        return T('The row refers to a row that does not exist, or other rows still refer to it.')
    if m := found(r'UNIQUE constraint failed: (.+)'):
        return T('Another row already has this value in {0}.', m)
    if m := found(r'NOT NULL constraint failed: (.+)'):
        return T('{0} needs a value.', m)
    if m := found(r'CHECK constraint failed: (.+)'):
        return T('The value breaks this rule: {0}', m)
    if m := found(r'ambiguous column name: (.+)'):
        return T('More than one table has this column. Write table.{0}.', m)
    if found('incomplete input'):
        return T('The statement stops too early. Is a bracket or a quote still open?')
    if m := found(r'near "(.+)": syntax error'):
        return T('Look just before {0}: a comma, a keyword or a quote may be missing.', m)
    if found('misuse of aggregate'):
        return T('Conditions on count(), sum() and the like belong in HAVING, not in WHERE.')
    return ''
