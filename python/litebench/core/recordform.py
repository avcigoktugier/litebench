"""One record as a form: what the screen has to know about every column, choosing rows for foreign keys, and saving."""
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Optional

from . import ddl
from .database import Column, Database, fold, text_of
from .i18n import T
from .sqltext import ident, literal, tokenize


@dataclass
class Link:
    """A foreign key of one column. When the picker cannot handle it, table is None and text says what it refers to."""
    table: Optional[str] = None
    column: Optional[str] = None
    labels: list = field(default_factory=list)      # columns that tell a person which row it is
    text: str = ''


@dataclass
class FormColumn(Column):
    link: Optional[Link] = None
    auto: bool = False                  # SQLite gives the value itself
    rules: list = field(default_factory=list)       # CHECK expressions
    unique: str = ''                    # text for the hint
    date: Optional[str] = None          # pattern, see date_format
    bool: bool = False
    number: bool = False
    long: bool = False                  # needs several lines


# ---------------------------------------------------------------- dates, numbers, yes/no

_DATE = re.compile(r'(?:(\d{4}-\d\d-\d\d)(?:([ T])(?=\d))?)?(?:((?:[01]\d|2[0-3]):[0-5]\d)(:[0-5]\d(\.\d{3})?)?)?', re.A)


def date_format(text):
    """The pattern a text is written in, like YYYY-MM-DD HH:MM:SS, or None when it is no real date."""
    m = _DATE.fullmatch(text) if isinstance(text, str) and text else None
    if not m or (m[1] and m[3] and not m[2]):
        return None
    if m[1]:
        try:
            date.fromisoformat(m[1])
        except ValueError:
            return None
    clock = 'HH:MM' + (':SS' if m[4] else '') + ('.SSS' if m[5] else '') if m[3] else ''
    return ('YYYY-MM-DD' if m[1] else '') + (m[2] or '') + clock


def date_column(column, samples):
    """The date pattern of a column. The values that are there decide, the declared type only when there are none."""
    if samples:
        pattern = date_format(samples[0])
        if not pattern or (pattern.startswith('HH') and not re.search('TIME', column.type, re.I)):     # 12:30 may also be a duration
            return None
        return pattern if all(date_format(v) == pattern for v in samples) else None
    by_default = {'CURRENT_DATE': 'YYYY-MM-DD', 'CURRENT_TIMESTAMP': 'YYYY-MM-DD HH:MM:SS', 'CURRENT_TIME': 'HH:MM:SS'}.get((column.dflt or '').upper())
    if by_default:
        return by_default
    if re.search('DATETIME|TIMESTAMP', column.type, re.I):
        return 'YYYY-MM-DD HH:MM:SS'
    m = re.match(r'(DATE|TIME)\b', column.type, re.I)
    return {'DATE': 'YYYY-MM-DD', 'TIME': 'HH:MM:SS'}[m[1].upper()] if m else None


def parse_date(text):
    """The datetime of a text that has a date_format. A time alone gets the day 1 January 2000."""
    return datetime.fromisoformat(text if '-' in text else '2000-01-01T' + text)


def write_date(pattern, when):
    """A datetime in the pattern of the column."""
    out = f'{when.year:04}' + when.strftime('-%m-%d') if pattern.startswith('Y') else ''
    if 'HH' in pattern:
        out += pattern[10] if out else ''
        out += when.isoformat(sep=' ', timespec='milliseconds' if '.' in pattern else 'seconds' if 'SS' in pattern else 'minutes').split(' ')[1]
    return out


def bool_column(column, samples):
    """Yes/no columns: declared BOOLEAN, a rule IN (0, 1), or a name like is_open that holds nothing but 0 and 1."""
    if not all(type(v) is int and v in (0, 1) for v in samples):
        return False
    return bool(re.match('BOOL', column.type, re.I) or any(re.search(r'\bIN\s*\(\s*(0\s*,\s*1|1\s*,\s*0)\s*\)', r, re.I) for r in column.rules)
                or (samples and re.match('(is|has|can)_', column.name, re.I)))


def keeps_type(column):
    """Without affinity a column keeps the type it is given, so the form has to decide it."""
    return Database.affinity(column.type) == 'BLOB' or column.type.upper() == 'ANY'


def number_problem(text):
    """What is wrong with a number that was typed, or ''."""
    t = text.strip()
    if re.fullmatch(r'[+-]?\d+', t, re.A):
        digits = t.lstrip('+-').lstrip('0')
        fits = len(digits) < 20 and -2 ** 63 <= int(t) < 2 ** 63
        return '' if fits else T('This whole number has more than 64 bits, so SQLite would lose digits.')
    if re.fullmatch(r'[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?', t, re.I | re.A):
        return ''
    return T('Write decimals with a point, like 1.5.') if re.fullmatch(r'[+-]?\d+,\d+', t, re.A) else T('This is not a number.')


def number_value(column, text):
    """The value to store for typed digits. They stay text where SQLite turns them into a number itself and keeps all 64 bits."""
    t = text.strip()
    if not keeps_type(column):
        return t
    return int(t) if re.fullmatch(r'[+-]?\d+', t) else float(t)


# ---------------------------------------------------------------- foreign keys

def label_columns(columns, key, links=()):
    """The columns that tell a person which row this is. First a column with a usual name (name, title, ...), together with
    the last name if there is one, otherwise the first text column. Never the key itself or another foreign key."""
    free = [c for c in columns if c.name != key and c.name not in links and (Database.affinity(c.type) == 'TEXT' or not c.type)]

    def find(pattern):
        return next((c.name for c in free if re.search(pattern, fold(c.name))), None)

    first, last = find('^(first_?name|given_?name|ad|adi)$'), find('^(last_?name|family_?name|surname|soyad|soyadi)$')
    if first and last:
        return [first, last]
    one = find('^(full_?name|name|title|label|ad|adi|isim|baslik)$') or find('(name|title|adi)$') or next((c.name for c in free if c.type), None)
    return [one] if one else [c.name for c in free[:1]]


def links(db, table):
    """{column: Link} for the foreign keys of a table."""
    schema, _ = Database.split(table)
    groups, out = {}, {}
    for row in sorted(db.foreign_keys(table), key=lambda r: r[5:7]):
        groups.setdefault(row[5], []).append(row)
    names = db.table_names(views=False) if groups else []
    for g in groups.values():
        target, to = g[0][1], g[0][2]
        wanted = ('' if schema == 'main' else schema + Database.SEP) + target
        parent = next((n for n in names if n.lower() == wanted.lower()), None)
        info = db.describe(parent) if parent else None
        pk = [c for c in info.columns if c.pk] if info else []
        key = None if not info else info.column(to) if to else pk[0] if len(pk) == 1 else None
        text = T('refers to {0}', target) if len(g) == 1 else T('with {0}, refers to {1}', T(' and ').join(r[0] for r in g), target)
        for column in (r[0] for r in g):
            if column in out and out[column].table:         # a column may have two keys: the first that works is used
                continue
            out[column] = Link(text=text)
            if len(g) == 1 and key:
                out[column] = Link(parent, key.name, label_columns(info.columns, key.name, [r[0] for r in db.foreign_keys(parent)]))
    return out


def _label_sql(link):
    if len(link.labels) > 1:
        return 'trim(' + " || ' ' || ".join(f"coalesce({ident(c)}, '')" for c in link.labels) + ')'
    return f'CAST({ident(link.labels[0])} AS TEXT)' if link.labels else 'NULL'


def label(db, link, key):
    """The label of one key. '' when the row has none, None when there is no such row."""
    rows = db.query(f'SELECT {_label_sql(link)} FROM {Database.table(link.table)} WHERE {ident(link.column)} = ? LIMIT 1', [key], log=False).rows
    return (rows[0][0] or '') if rows else None


def search(db, link, text='', limit=50):
    """One page of rows to choose from: [(key, label)]. Exact hits come first, then beginnings. Accents only matter if that finds something."""
    key = ident(link.column)
    shown = _label_sql(link) if link.labels else f'CAST({key} AS TEXT)'

    def run(where, order, params):
        return db.query(f"""SELECT k, {'l' if link.labels else 'NULL'} FROM (SELECT {key} AS k, {shown} AS l FROM {Database.table(link.table)})
            WHERE k IS NOT NULL{where} ORDER BY {order}{'l COLLATE NOCASE, ' if link.labels else ''}k LIMIT {int(limit)}""", params, log=False).rows

    if not text:
        return run('', '', [])
    anywhere = Database.contains_pattern(text)
    return (run(' AND (l GLOB ?1 OR CAST(k AS TEXT) GLOB ?1)', 'CAST(k AS TEXT) = ?4 DESC, l GLOB ?2 DESC, l GLOB ?3 DESC, ', [anywhere, anywhere[1:-1], anywhere[1:], text])
            or run(' AND instr(fold(l), ?)', '', [fold(text)]))


# ---------------------------------------------------------------- columns

def _uses(sql, name):
    return any(t.kind in ('word', 'name', 'keyword') and ddl.unquote(t.text).lower() == name.lower() for t in tokenize(sql))


def columns(db, info):
    """Everything the form has to know about the columns of a table or view, as a list of FormColumn. info: Database.describe(table)"""
    schema, table = Database.split(info.name)
    is_view, source, d, keys, unique = info.kind == 'view', Database.table(info.name), ddl.TableDef(table), {}, []
    if not is_view:
        keys = links(db, info.name)
        try:
            d = ddl.parse(db.value(f"SELECT sql FROM {ident(schema)}.sqlite_master WHERE type = 'table' AND name = ?", [table]) or '')
        except (ValueError, IndexError):                    # a virtual table has no such definition
            pass
        unique = db.query("""SELECT l.name, i.name FROM pragma_index_list(?1, ?2) l, pragma_index_info(l.name, ?2) i
            WHERE l."unique" AND NOT l.partial AND l.origin <> 'pk'""", [table, schema], log=False).rows
    checks = [m[1] for c in d.constraints if (m := re.fullmatch(r'(?:CONSTRAINT\s+\S+\s+)?CHECK\s*\(([\s\S]*)\)', c, re.I))]
    pk = [c for c in info.columns if c.pk]

    def cut(c):                                             # enough to see what it is, without loading long values
        n = ident(c.name)
        return f"CASE typeof({n}) WHEN 'text' THEN substr({n}, 1, 81) WHEN 'blob' THEN x'' ELSE {n} END"

    some = db.query(f"SELECT {', '.join(map(cut, info.columns))} FROM {source} LIMIT 300", log=False).rows
    out = []
    for i, c in enumerate(info.columns):
        n = ident(c.name)
        samples = [r[i] for r in some if r[i] is not None]
        if not samples and len(some) == 300 and not is_view:
            samples = [r[0] for r in db.query(f'SELECT {cut(c)} FROM (SELECT {n} FROM {source} LIMIT 20000) WHERE {n} IS NOT NULL LIMIT 50', log=False).rows]
        f = next((f for f in d.fields if f.name.lower() == c.name.lower()), ddl.Field(c.name))
        extra = re.search(r'CHECK\s*\(([\s\S]*)\)', f.extra, re.I)
        sets = [[col for index, col in unique if index == name] for name in dict.fromkeys(index for index, col in unique if col == c.name)]
        fc = FormColumn(**vars(c), link=keys.get(c.name))
        fc.auto = not is_view and not (info.key and info.key[0].startswith('"')) and len(pk) == 1 and bool(c.pk) and c.type.upper() == 'INTEGER'
        fc.rules = [r for r in [f.check, extra and extra[1], *(k for k in checks if _uses(k, c.name))] if r]
        if any(len(s) == 1 for s in sets):
            fc.unique = T('unique')
        elif sets:
            fc.unique = T('unique together with {0}', ', '.join(str(x) for x in sets[0] if x != c.name))
        fc.date, fc.bool = date_column(c, samples), bool_column(fc, samples)
        fc.number = all(isinstance(v, (int, float)) for v in samples) and (bool(samples) if keeps_type(c) else Database.affinity(c.type) != 'TEXT')
        fc.long = any(isinstance(v, str) and _is_long(v) for v in samples)
        out.append(fc)
    return out


def _is_long(text):
    return len(text) > 80 or '\n' in text or '\r' in text


def hint(c, is_new):
    """The small line under a field."""
    return ', '.join(filter(None, [
        c.type.lower(), c.pk and T('primary key'),
        (is_new and T('given automatically')) if c.auto else T('calculated') if c.generated else c.notnull and c.dflt is None and T('required'),
        c.dflt is not None and T('default: {0}', c.dflt), c.unique, *(T('rule: {0}', r) for r in c.rules),
        c.link and (c.link.text or T('refers to {0}', Database.label(c.link.table))),
        c.date and c.type.upper() != 'DATE' and not c.generated and T('stored as {0}', c.date)]))


def kind(c, v=None):
    """Which control shows this value: blob, link, bool, date, number, long or text.
    A value that does not suit its column falls back to plain text, so nothing is lost."""
    if isinstance(v, bytes) or (v is None and 'BLOB' in c.type.upper()):
        return 'blob'
    text = None if v is None else text_of(v)
    if c.link and c.link.table:
        return 'link'
    if c.bool and text in (None, '0', '1'):
        return 'bool'
    if c.date and (text is None or date_format(v) == c.date):
        return 'date'
    if c.number and not isinstance(v, str):
        return 'number'
    return 'long' if c.long or (text is not None and _is_long(text)) else 'text'


def same(a, b):
    """True when a field was not changed: typed digits equal the number."""
    if a is None or b is None or isinstance(a, bytes) or isinstance(b, bytes):
        return type(a) is type(b) and a == b
    return text_of(a) == text_of(b)


# ---------------------------------------------------------------- saving

def sql(info, key, changes, write=literal):
    """One UPDATE for all fields, or one INSERT when key is None: rules over two columns must not see half of a change.
    changes: {column: value}. write(value) gives the text for a value."""
    t = Database.table(info.name)
    if key is not None:
        assign = ', '.join(f'{ident(n)} = {write(v)}' for n, v in changes.items())
        return f"UPDATE {t} SET {assign} WHERE {' AND '.join(f'{k} IS {write(v)}' for k, v in zip(info.key, key))}"
    if not changes:
        return f'INSERT INTO {t} DEFAULT VALUES'
    return f"INSERT INTO {t} ({', '.join(map(ident, changes))}) VALUES ({', '.join(map(write, changes.values()))})"


def save(db, info, key, changes):
    """Writes the changed fields as one action that can be undone. key None: a new record."""
    if key is not None and not changes:
        return
    params = []
    statement = sql(info, key, changes, lambda v: params.append(v) or '?')

    def run():
        db.query(statement, params)
        if key is not None and info.kind != 'view' and db.changes() != 1:
            raise ValueError(T('This row no longer exists. Refresh the table.'))

    table = Database.label(info.name)
    db.change(run, T('New record in {0}', table) if key is None else T('Edit {0} in {1}', next(iter(changes)) if len(changes) == 1 else T('record'), table))


def key_after(info, key, changes):
    """How the row is addressed after the change: the key itself may have been edited."""
    pk = [c for c in info.columns if c.pk]
    own = pk[0].name if len(pk) == 1 and pk[0].type.upper() == 'INTEGER' else None
    names = [next((c.name for c in info.columns if ident(c.name) == k), None) if k.startswith('"') else own for k in info.key]
    return tuple(v if changes.get(n) is None else changes[n] for n, v in zip(names, key))


def same_key(a, b):
    return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
