"""Helpers that work on SQL as text. No database."""
import math
import re
from typing import NamedTuple

from .i18n import T

KEYWORDS = frozenset('''ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT
    BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS
    CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH
    DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXISTS EXPLAIN FAIL FILTER FOLLOWING FOR FOREIGN FROM FULL
    GENERATED GLOB GROUP HAVING IF IGNORE IMMEDIATE IN INDEX INNER INSERT INSTEAD INTERSECT INTO IS ISNULL
    JOIN KEY LEFT LIKE LIMIT MATCH NATURAL NOT NOTHING NOTNULL NULL OF OFFSET ON OR ORDER OUTER OVER
    PARTITION PLAN PRAGMA PRIMARY QUERY RAISE RECURSIVE REFERENCES REINDEX RELEASE RENAME REPLACE RESTRICT
    RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TO TRANSACTION TRIGGER
    UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT'''.split())


class Token(NamedTuple):
    kind: str       # comment, string, name (quoted), number, word, keyword, space, other
    text: str
    start: int


class Statement(NamedTuple):
    sql: str
    start: int
    end: int
    line: int
    keyword: str    # the first word in capitals


# Each group is one kind of token. Unclosed strings and comments run to the end of the text.
_TOKEN = re.compile(r'''
    (?P<comment>--[^\n]*|/\*[\s\S]*?(?:\*/|$(?![\s\S])))
  | (?P<string>[xX]?'(?:[^']|'')*(?:'|$(?![\s\S])))
  | (?P<name>"(?:[^"]|"")*(?:"|$(?![\s\S]))|`(?:[^`]|``)*(?:`|$(?![\s\S]))|\[[^\]]*(?:\]|$(?![\s\S])))
  | (?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<word>[^\W\d][\w$]*)
  | (?P<space>\s+)
  | (?P<other>[\s\S])''', re.X)


def tokenize(sql):
    """Splits SQL into tokens. Joining their texts gives the input back."""
    out = []
    for m in _TOKEN.finditer(sql):
        kind = m.lastgroup
        if kind == 'word' and m[0].upper() in KEYWORDS:
            kind = 'keyword'
        out.append(Token(kind, m[0], m.start()))
    return out


def split_statements(script):
    """Splits a script into statements.

    A semicolon inside a string, a comment or a trigger body does not end a statement.
    A trigger ends at the sequence  ; END ;  (the same rule sqlite3_complete() uses).
    """
    out, words, first, last, before_last, end = [], [], None, '', '', 0

    def flush():
        nonlocal words, first, last, before_last
        if first is not None:
            out.append(Statement(script[first:end], first, end, script.count('\n', 0, first) + 1, words[0] if words else ''))
        words, first, last, before_last = [], None, '', ''

    for t in tokenize(script):
        if t.kind in ('space', 'comment'):
            continue
        up = t.text.upper()
        if up == ';':
            if first is None:
                continue                                    # empty statement
            trigger = re.match(r'(EXPLAIN )?(QUERY PLAN )?CREATE (TEMP |TEMPORARY )?TRIGGER', ' '.join(words))
            if not trigger or (last == 'END' and before_last == ';'):
                flush()
                continue
        if first is None:
            first = t.start
        if len(words) < 6:
            words.append(up)
        before_last, last, end = last, up, t.start + len(t.text)
    flush()
    return out


def ident(name):
    """Quotes a table or column name:  my"col  ->  "my""col"  """
    return '"' + str(name).replace('"', '""') + '"'


def real_text(n):
    """REAL values keep a decimal point, so 2.0 is never confused with the integer 2."""
    if math.isinf(n):
        return 'Infinity' if n > 0 else '-Infinity'
    s = repr(float(n))
    if 'e' in s and 1e16 <= abs(n) < 1e21:                  # large whole numbers are written out
        s = f'{n:.1f}'
    return s


def literal(v):
    """Writes a value as an SQL literal."""
    if v is None:
        return 'NULL'
    if isinstance(v, bool):
        return str(int(v))
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return ('9e999' if v > 0 else '-9e999') if math.isinf(v) else real_text(v)
    if isinstance(v, (bytes, bytearray, memoryview)):
        return "X'" + to_hex(v) + "'"
    return "'" + str(v).replace("'", "''") + "'"


def to_hex(data):
    return bytes(data).hex().upper()


def from_hex(text):
    try:
        return bytes.fromhex(re.sub(r'\s+', '', text))
    except ValueError:
        raise ValueError(T('Not valid hexadecimal: use pairs of 0-9 and A-F.')) from None


_BREAK = frozenset('SELECT FROM WHERE GROUP HAVING ORDER LIMIT UNION EXCEPT INTERSECT VALUES SET RETURNING LEFT RIGHT INNER CROSS FULL NATURAL JOIN ON AND OR'.split())
_JOINS = frozenset('LEFT RIGHT INNER CROSS FULL NATURAL OUTER'.split())


def format_sql(sql):
    """Lays out SQL: one clause per line, one column per line in long lists, keywords in capitals."""
    return '\n\n'.join(_format_one(s) for s in split_statements(sql)) + '\n'


def _format_one(s):
    if s.keyword == 'CREATE':
        return s.sql + ';'                                  # definitions are kept as they were written
    out, depth, before, between, stack = '', 0, '', False, []

    def line(extra=0):
        nonlocal out
        out = out.rstrip() + '\n' + '  ' * (len(stack) + extra)

    for t in tokenize(s.sql):
        if t.kind == 'space':
            if out and not re.search(r'[\s(]$', out):
                out += ' '
            continue
        word = t.text.upper() if t.kind == 'keyword' else ''
        if t.kind == 'comment':
            out += t.text
            if t.text.startswith('--'):
                line()
            continue
        if word == 'BETWEEN':
            between = True
        if t.text == '(':
            depth += 1
            out += '('
            before = '('
            continue
        if t.text == ')':
            if stack and stack[-1] == depth:
                stack.pop()
                line()
            depth -= 1
            out = re.sub(r' $', '', out) + ')'
            before = ')'
            continue
        in_brackets = depth > (stack[-1] if stack else 0)
        if word == 'SELECT' and before == '(':
            stack.append(depth)
            line()
        elif (word in _BREAK and out.strip() and not in_brackets and not (word == 'AND' and between)
              and not (word == 'JOIN' and before in _JOINS) and not (word == 'ON' and before == 'CONFLICT')
              and not (word == 'FROM' and before == 'DISTINCT') and before != 'BY'):
            if not (word == 'SELECT' and before in ('EXPLAIN', 'PLAN', 'ALL', 'AS')) and word != 'ON':
                line(1 if word in ('AND', 'OR') else 0)
        if word == 'AND':
            between = False
        out += word or t.text
        if t.text == ',' and not in_brackets:
            line(1)
        before = word or t.text
    return out.rstrip() + ';'
