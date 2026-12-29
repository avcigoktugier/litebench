"""What one column of a table contains: counts, range, distribution, most frequent values, and the filters that select them.

SQLite does all the counting. It calls the progress handler every few milliseconds, which keeps the screen alive without a second
thread, so pending changes are counted too.
"""
import calendar
import re
import sqlite3
from dataclasses import dataclass, field
from decimal import ROUND_FLOOR, Decimal
from typing import Any, NamedTuple, Optional

from .database import Database, text_of
from .i18n import T
from .sqltext import ident, literal

BARS = 12
DATE = r'^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])(?:[ T][0-9][0-9]:[0-9][0-9](?::[0-9][0-9](?:\.[0-9]+)?)?(?:Z|[+-][0-9][0-9]:?[0-9][0-9])?)?\Z'


class Value(NamedTuple):
    value: Any
    n: int = 0


@dataclass
class Bar:
    kind: str                   # numbers or dates
    n: int
    low: Any                    # both ends belong to the bar. Dates: '2026-01' or '2026'
    high: Any
    months: tuple = ()          # dates: first month, last month, the month after it
    short: bool = False         # dates: the column has days without a time ...
    long: bool = False          # ... and days with a time


@dataclass
class Numbers:
    n: int
    min: Any
    max: Any
    avg: Optional[float]
    median: Any
    bars: list


@dataclass
class Dates:
    n: int
    min: str
    max: str
    unit: str                   # what one bar stands for, in the language of the program
    bars: list


@dataclass
class Text:
    n: int
    min: int                    # length in characters
    max: int


@dataclass
class Blobs:
    n: int
    min: int                    # size in bytes
    max: int
    bytes: int


@dataclass
class Summary:
    rows: int = 0
    nulls: int = 0
    empty: int = 0              # texts without letters
    distinct: int = 0           # different values, NULL and BLOBs not counted
    numbers: Optional[Numbers] = None
    dates: Optional[Dates] = None
    text: Optional[Text] = None
    blobs: Optional[Blobs] = None
    parts: list = field(default_factory=list)   # [(numbers, dates, text or BLOBs, count)]: what the column really holds
    top: list = field(default_factory=list)     # the ten most frequent values, as Value


# Kinds of values. Dates in ISO form are recognized by GLOB where possible: calling Python for a million rows takes a second.
_DAY = '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'
_KIND = f"""CASE WHEN v IS NULL THEN 'null' WHEN b THEN 'BLOBs' WHEN typeof(v) <> 'text' THEN 'numbers' WHEN v = '' THEN 'empty'
    WHEN v GLOB '{_DAY}*' AND substr(v, 6, 2) BETWEEN '01' AND '12' AND substr(v, 9, 2) BETWEEN '01' AND '31' AND CASE length(v) WHEN 10 THEN 1
      WHEN 19 THEN v GLOB '{_DAY}[ T][0-9][0-9]:[0-9][0-9]:[0-9][0-9]' ELSE v REGEXP '{DATE}' END THEN 'dates' ELSE 'text' END"""


def read(db, table, column, filters=None, anywhere='', tick=None):
    """The Summary of a column. filters and anywhere are those of the grid.

    tick() is called every few milliseconds while SQLite works, and stops everything by returning True: the result is None then.
    It may draw and handle clicks, but must not use this database."""
    info = db.describe(table)
    if not any(c.name == column for c in info.columns):
        raise ValueError(T('There is no column {0}.', column))
    where, params, _ = Database.conditions(info, filters, anywhere, match_case=_match_case(db))
    name, source, stopped = ident(column), f'{Database.table(table)}{where}', False

    def progress():
        nonlocal stopped
        stopped = stopped or bool(tick())
        return stopped

    def ask(sql):
        return db.query(sql, params, log=False).rows

    if tick:
        db.set_progress(progress)
    try:
        if tick and progress():
            return None
        return _read(ask, name, source)
    except sqlite3.OperationalError:
        if stopped:
            return None
        raise
    finally:
        if tick:
            db.set_progress(None)


def _read(ask, name, source):
    number = f"typeof({name}) IN ('integer', 'real')"
    low, high, count, reals = ask(f"""SELECT min({name}) FILTER (WHERE {number}), max({name}) FILTER (WHERE {number}), count(*) FILTER (WHERE {number}),
        count(*) FILTER (WHERE typeof({name}) = 'real') FROM {source}""")[0]
    edges, step = _edges(low, high, not reals) if count else ([], None)
    bar = f"CASE {' '.join(f'WHEN x < {literal(e)} THEN {i}' for i, e in enumerate(edges[1:]))} ELSE {len(edges) - 1} END" if len(edges) > 1 else '0'
    # All values that are equal become one row of g, everything else is counted from g.
    # A BLOB is represented by its size, so its content is never loaded. CASE also drops the collation: A and a are two values.
    # 1 and 1.0 are the same value, and are shown as the integer when there is one.
    rows = ask(f"""WITH g AS MATERIALIZED (SELECT CASE WHEN max(whole) AND typeof(v) = 'real' THEN CAST(v AS INTEGER) ELSE v END AS x, count(*) AS n, {_KIND} AS kind
        FROM (SELECT CASE typeof({name}) WHEN 'blob' THEN length({name}) ELSE {name} END AS v, typeof({name}) = 'blob' AS b, typeof({name}) = 'integer' AS whole FROM {source}) GROUP BY v, b)
      SELECT 'kind', kind, sum(n), count(*), min(x), max(x), total(x * n) FROM g WHERE kind <> 'text' GROUP BY kind
      UNION ALL SELECT 'kind', 'text', sum(n), count(*), min(length(x)), max(length(x)), 0 FROM g WHERE kind = 'text'
      UNION ALL SELECT 'month', substr(x, 1, 7), sum(n), 0, max(length(x) = 10), max(length(x) > 10), 0 FROM g WHERE kind = 'dates' GROUP BY 2
      UNION ALL SELECT 'bar', {bar}, sum(n), 0, min(x), max(x), 0 FROM g WHERE kind = 'numbers' GROUP BY 2
      UNION ALL SELECT 'median', NULL, 0, 0, min(x) FILTER (WHERE seen > {(count - 1) // 2}), min(x) FILTER (WHERE seen > {count // 2}), 0
        FROM (SELECT x, sum(n) OVER (ORDER BY x ROWS UNBOUNDED PRECEDING) AS seen FROM g WHERE kind = 'numbers')
      UNION ALL SELECT * FROM (SELECT 'top', x, n, 0, 0, 0, 0 FROM g WHERE kind NOT IN ('null', 'BLOBs') ORDER BY n DESC, typeof(x) = 'text', x LIMIT 10)""")
    kinds = {r[1]: r[2:] for r in rows if r[0] == 'kind' and r[2]}
    out = Summary(rows=sum(k[0] for k in kinds.values()), distinct=sum(k[1] for name, k in kinds.items() if name not in ('null', 'BLOBs')),
                  nulls=kinds['null'][0] if 'null' in kinds else 0, empty=kinds['empty'][0] if 'empty' in kinds else 0)
    if 'numbers' in kinds:
        n, _, low, high, total = kinds['numbers']
        a, b = next(r[4:6] for r in rows if r[0] == 'median')
        out.numbers = Numbers(n, low, high, total / n if total is not None else None, a if a == b else (a + b) / 2,
                              _number_bars({r[1]: r for r in rows if r[0] == 'bar'}, edges, step, low, high, not reals))
    if 'dates' in kinds:
        n, _, low, high, _ = kinds['dates']
        out.dates = Dates(n, low, high, *_periods(low, high, [r for r in rows if r[0] == 'month']))
    if 'text' in kinds:
        n, _, low, high, _ = kinds['text']
        out.text = Text(n, low, high)
    if 'BLOBs' in kinds:
        n, _, low, high, total = kinds['BLOBs']
        out.blobs = Blobs(n, low, high, int(total))
    out.parts = [(k, kinds[k][0]) for k in ('numbers', 'dates', 'text', 'BLOBs') if k in kinds]
    out.top = [Value(r[1], r[2]) for r in rows if r[0] == 'top']
    return out


def _edges(low, high, whole):
    """Where the bars begin, and their width: 1, 2 or 5 times a power of ten. Decimal numbers, so that 0.3 is 0.3 and 64 bits stay exact."""
    a, b = Decimal(repr(low)), Decimal(repr(high))
    if not (a.is_finite() and b.is_finite() and b > a):
        return [], None
    span = b - a
    power = Decimal(1).scaleb((span / BARS).adjusted())
    step = next(m * power for m in (1, 2, 5, 10) if span / (m * power) <= BARS)
    if whole:
        step = max(Decimal(1), step)
    first, last = (int((v / step).to_integral_value(ROUND_FLOOR)) for v in (a, b))
    return [(int if whole else float)(i * step) for i in range(first, last + 1)], step


def _number_bars(found, edges, step, low, high, whole):
    """Both ends of a range filter are included, so a bar ends at a value that is really there, or at the last whole number."""
    bars = []
    for i, edge in enumerate(edges):
        n, _, a, b = found[i][2:6] if i in found else (0, 0, edge, float(Decimal(repr(edge)) + step))
        if whole:
            a, b = max(edge, low), min(edge + int(step) - 1, high)
        bars.append(Bar('numbers', n, a, b))
    return bars


def _periods(low, high, rows):
    """(unit, bars) for dates: per month up to two years, otherwise per year or per several years."""
    def number(month):
        return int(month[:4]) * 12 + int(month[5:7]) - 1

    def month(m):
        return f'{m // 12:04}-{m % 12 + 1:02}'

    a, b = number(low), number(high)
    years = b // 12 - a // 12 + 1
    each = 1 if b - a < 24 else 12 * next((y for y in (1, 2, 5, 10, 20, 50, 100, 200, 500) if years / y <= 24), 1000)
    short, long = any(r[4] for r in rows), any(r[5] for r in rows)
    bars = []
    for start in range(a // each * each, b + 1, each):
        end = start + each - 1
        shown = (month(start), month(end)) if each == 1 else (f'{start // 12:04}', f'{end // 12:04}')
        bars.append(Bar('dates', 0, *shown, (month(start), month(end), month(end + 1)), short, long))
    for r in rows:
        bars[(number(r[1]) - a // each * each) // each].n += r[2]
    return T('month') if each == 1 else T('year') if each == 12 else T('{0} years', each // 12), bars


# ---------------------------------------------------------------- from a value to the text of a filter

class Choice(NamedTuple):
    texts: list                 # possible filter texts, best first
    sql: str                    # the condition they must be equal to
    params: list


def _match_case(db):
    return not db.value("SELECT 'a' LIKE 'A'")


def plain(v):
    """A number without exponent, because ranges in the filter language know only digits and a point. None for infinity."""
    d = Decimal(repr(v))
    return format(d, 'f').removesuffix('.0') if d.is_finite() else None


def choice(column, item):
    """What selecting a value or a bar means. item: a Value or a Bar of the Summary; Value(None) stands for NULL.
    =x is not always right: it cuts leading spaces, reads NULL as empty, and in a column without a type takes '5' for the number 5."""
    name = ident(column)
    number, text = f"typeof({name}) IN ('integer', 'real')", f"typeof({name}) = 'text'"
    if isinstance(item, Bar) and item.kind == 'numbers':
        a, b = plain(item.low), plain(item.high)
        return Choice([] if a is None or b is None else [f'{a}~{b}'], f'{number} AND {name} BETWEEN {literal(item.low)} AND {literal(item.high)}', [])
    if isinstance(item, Bar):
        first, last, after = item.months
        year, month = int(last[:4]), int(last[5:])
        days = calendar.monthrange(year or 4, month)[1]     # the year 0 had a leap day like the year 4
        texts = []
        if not item.long:
            texts.append(f'{first}-01~{last}-{days}')
        elif not item.short:
            texts.append(f'{first}-01~{after}-01')          # 31 January 10:00 comes after 31 January
        if item.low == item.high:
            texts.append(f'/^{item.low}-/')
        texts.append(f'{first}-01~{last}-99')
        return Choice(texts, f'{text} AND substr({name}, 1, 7) BETWEEN ? AND ? AND {name} REGEXP ?', [first, last, DATE])
    v = item.value
    if v is None:
        return Choice(['=NULL'], f'{name} IS NULL', [])
    if not isinstance(v, str):
        return Choice(list(dict.fromkeys(['=' + text_of(v), '=' + literal(v)])), f'{number} AND {name} = {literal(v)}', [])
    pattern = re.sub(r'[\\^$.*+?()[\]{}|/]', r'\\\g<0>', v).replace('\n', '\\n').replace('\r', '\\r')
    patterns = [f'/^{pattern}$/', f'/^{pattern}\\Z/']       # $ also stands before a line break at the end
    return Choice([*patterns, '=' + v] if re.search(r'[\r\n]', v) else ['=' + v, *patterns], f'{text} AND {name} COLLATE BINARY = ?', [v])


def filter_for(db, table, column, item):
    """The first filter text that selects exactly the rows meant, tried on the table itself. ValueError when the filter language has none."""
    c, wanted = db.describe(table).column(column), choice(column, item)
    for text in wanted.texts:
        sql, params = Database.filter(c, text, _match_case(db))
        if not db.value(f'SELECT EXISTS (SELECT 1 FROM {Database.table(table)} WHERE coalesce({sql}, 0) <> coalesce({wanted.sql}, 0))', [*params, *wanted.params]):
            return text
    raise ValueError(T('A filter cannot tell these rows from others that look the same.'))
