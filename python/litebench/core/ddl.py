"""Reads and writes CREATE TABLE statements, so that a table can be edited without losing anything."""
import re
from dataclasses import dataclass, field, replace
from typing import Optional

from .i18n import T
from .sqltext import ident, literal, tokenize

_STARTS = {'CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS'}


@dataclass
class Reference:
    table: str
    column: str = ''
    rest: str = ''              # ON DELETE CASCADE ...


@dataclass
class Field:
    name: str
    type: str = ''
    notnull: bool = False
    pk: bool = False
    ai: bool = False
    unique: bool = False
    dflt: str = ''
    check: str = ''
    collate: str = ''
    fk: Optional[Reference] = None
    extra: str = ''             # what has no box of its own in the dialog: named constraints, generated columns
    original: Optional[str] = None      # the old name, when an existing table is edited


@dataclass
class TableDef:
    name: str
    fields: list = field(default_factory=list)
    constraints: list = field(default_factory=list)
    without_rowid: bool = False
    strict: bool = False


def _up(tokens, i=0):
    if not 0 <= i < len(tokens) or tokens[i].kind in ('name', 'string'):
        return ''
    return tokens[i].text.upper()


def unquote(text):
    """"a""b"  [a b]  `a`  'a'  ->  the plain name"""
    q = text[:1]
    if q == '[':
        return text[1:-1]
    return text[1:-1].replace(q + q, q) if q in ('"', '`', "'") and q else text


def _split_items(tokens):
    """Splits tokens at top-level commas."""
    items, depth = [[]], 0
    for t in tokens:
        depth += (t.text == '(') - (t.text == ')')
        if t.text == ',' and depth == 0:
            items.append([])
        else:
            items[-1].append(t)
    return [i for i in items if i]


def _closing(tokens, i):
    """Index after the bracket that closes the one at i."""
    depth = 0
    while i < len(tokens):
        if tokens[i].text == '(':
            depth += 1
        elif tokens[i].text == ')':
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise ValueError(T('A bracket is not closed.'))


def _solid(sql):
    return [t for t in tokenize(sql) if t.kind not in ('space', 'comment')]


def _texter(sql):
    return lambda part: sql[part[0].start:part[-1].start + len(part[-1].text)] if part else ''


def _reference(part, text):
    """REFERENCES table (column) ON DELETE CASCADE"""
    has_column = len(part) > 2 and part[2].text == '('
    return Reference(unquote(part[1].text), unquote(part[3].text) if has_column else '', text(part[5 if has_column else 2:]))


def _parse_field(item, text):
    i = 1
    while i < len(item) and _up(item, i) not in _STARTS:
        i = _closing(item, i) if item[i].text == '(' else i + 1
    f = Field(unquote(item[0].text), text(item[1:i]))
    while i < len(item):
        start, named = i, False
        if _up(item, i) == 'CONSTRAINT':
            named = True
            i += 2
        kind = _up(item, i)
        i += 1
        if kind == 'DEFAULT':
            if i < len(item) and item[i].text == '(':
                i = _closing(item, i)
            else:
                i += 2 if item[i].text in '+-' else 1
        elif kind == 'CHECK':
            i = _closing(item, i)
        elif kind in ('COLLATE', 'GENERATED', 'NOT'):       # GENERATED ALWAYS: the AS that follows is a part of its own
            i += 1
        if kind == 'AS':
            i = _closing(item, i)
        if kind == 'REFERENCES':
            i += 1
            if i < len(item) and item[i].text == '(':
                i = _closing(item, i)
            while i < len(item) and (_up(item, i) in ('ON', 'MATCH', 'DEFERRABLE') or (_up(item, i) == 'NOT' and _up(item, i + 1) == 'DEFERRABLE')):
                w = _up(item, i)
                if w == 'ON':
                    i += 2
                    i += 2 if _up(item, i) in ('SET', 'NO') else 1
                elif w == 'MATCH':
                    i += 2
                else:
                    i += 2 if w == 'NOT' else 1
                    if _up(item, i) == 'INITIALLY':
                        i += 2
        else:
            while i < len(item) and _up(item, i) not in _STARTS:    # ASC, AUTOINCREMENT, ON CONFLICT x, STORED
                i += 1
        part = item[start:i]
        words, raw = ' '.join(_up(part, k) for k in range(len(part))), text(part)
        if not named and words in ('PRIMARY KEY', 'PRIMARY KEY AUTOINCREMENT') and not f.pk:
            f.pk, f.ai = True, words.endswith('AUTOINCREMENT')
        elif not named and words == 'NOT NULL':
            f.notnull = True
        elif not named and words == 'NULL':
            pass                                            # allowed and without meaning
        elif not named and words == 'UNIQUE':
            f.unique = True
        elif not named and kind == 'DEFAULT' and not f.dflt:
            f.dflt = text(part[1:])
        elif not named and kind == 'CHECK' and not f.check and 'ON CONFLICT' not in words:
            f.check = text(part[2:-1])
        elif not named and kind == 'COLLATE' and not f.collate:
            f.collate = unquote(part[1].text)
        elif not named and kind == 'REFERENCES' and not f.fk:
            f.fk = _reference(part, text)
        else:
            f.extra = (f.extra + ' ' + raw).strip()
    return f


def parse(sql):
    """Reads a CREATE TABLE statement into a TableDef."""
    tokens, text = _solid(sql), _texter(sql)
    start = next((i for i, t in enumerate(tokens) if t.text == '('), -1)
    if start < 1 or _up(tokens) != 'CREATE':
        raise ValueError(T('This is not a CREATE TABLE statement.'))
    end = _closing(tokens, start)
    options = ' '.join(_up(tokens, i) for i in range(end, len(tokens)))
    out = TableDef(unquote(tokens[start - 1].text), without_rowid='WITHOUT ROWID' in options, strict='STRICT' in options)
    constraints = []
    for item in _split_items(tokens[start + 1:end - 1]):
        if _up(item) in ('CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN'):
            constraints.append(text(item))
        else:
            out.fields.append(_parse_field(item, text))
    out.constraints = [c for c in constraints if not _absorb(c, out.fields)]
    return out


def _absorb(constraint, fields):
    """Simple table constraints are shown as ticks and boxes of their columns. True when that was possible."""
    t = _solid(constraint)
    texts = [x.text for x in t]
    if '(' not in texts:
        return False
    inside = t[texts.index('(') + 1:texts.index(')')]
    chosen = [next((f for f in fields if f.name.lower() == unquote(x.text).lower()), None) for x in inside if x.text != ',']
    if None in chosen:
        return False
    order = [next(i for i, f in enumerate(fields) if f is c) for c in chosen]
    if _up(t) == 'PRIMARY' and t[-1].text == ')' and order == sorted(set(order)) and texts.count('(') == 1:
        for f in chosen:
            f.pk = True
        return True
    if _up(t) == 'FOREIGN' and len(chosen) == 1 and not chosen[0].fk:
        at = next(i for i in range(len(t)) if _up(t, i) == 'REFERENCES')
        chosen[0].fk = _reference(t[at:], _texter(constraint))
        return True
    return False


_PLAIN_DEFAULT = re.compile(r'''([+-]?\d+(\.\d+)?|x?'([^']|'')*'|"[^"]*"|\([\s\S]*\)|NULL|TRUE|FALSE|CURRENT_(DATE|TIME|TIMESTAMP))''', re.I)


def default_sql(text):
    """Accepts  0   'text'   (expression)   CURRENT_DATE   and quotes everything else as text."""
    t = text.strip()
    return t if _PLAIN_DEFAULT.fullmatch(t) else literal(t)


def build(name, fields, constraints=(), without_rowid=False, strict=False):
    pk = [f for f in fields if f.pk]
    ai = next((f for f in fields if f.ai), None)
    if ai and (len(pk) != 1 or not ai.pk or ai.type.upper() != 'INTEGER'):
        raise ValueError(T('Auto-increment needs an INTEGER column that is the only primary key.'))
    if ai and without_rowid:
        raise ValueError(T('Auto-increment does not work in a WITHOUT ROWID table.'))
    lines = ['\t' + ' '.join(filter(None, [
        ident(f.name), f.type, f.notnull and 'NOT NULL', f.ai and 'PRIMARY KEY AUTOINCREMENT', f.unique and 'UNIQUE',
        f.dflt and 'DEFAULT ' + default_sql(f.dflt), f.check and f'CHECK ({f.check})', f.collate and 'COLLATE ' + f.collate, f.extra])) for f in fields]
    if pk and not ai:
        lines.append(f"\tPRIMARY KEY ({', '.join(ident(f.name) for f in pk)})")
    for f in fields:
        if f.fk:
            column = f' ({ident(f.fk.column)})' if f.fk.column else ''
            lines.append(f"\tFOREIGN KEY ({ident(f.name)}) REFERENCES {ident(f.fk.table)}{column}{' ' + f.fk.rest if f.fk.rest else ''}")
    lines += ['\t' + c.strip() for c in constraints if c.strip()]
    options = ', '.join(filter(None, [without_rowid and 'WITHOUT ROWID', strict and 'STRICT']))
    return f'CREATE TABLE {ident(name)} (\n' + ',\n'.join(lines) + '\n)' + (' ' + options if options else '')


def build_def(d, name=None):
    return build(name or d.name, d.fields, d.constraints, d.without_rowid, d.strict)


def rename_in(text, names):
    """Replaces column names inside an expression. names: {old: new}"""
    lower = {k.lower(): v for k, v in names.items()}
    return ''.join(ident(lower[unquote(t.text).lower()]) if t.kind in ('word', 'name') and unquote(t.text).lower() in lower else t.text for t in tokenize(text))


__all__ = ['Field', 'Reference', 'TableDef', 'parse', 'build', 'build_def', 'default_sql', 'unquote', 'rename_in', 'replace']
