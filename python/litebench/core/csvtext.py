"""Reading and writing CSV (RFC 4180). Differs from Python's csv module on purpose: a quote is only special at the
start of a field, blank lines are skipped, and empty text can be told from NULL when written."""
import re

from .i18n import T


def parse(text, delimiter=',', quote='"'):
    """Parses text into a list of rows, each a list of strings."""
    rows, row, field, quoted, started = [], [], [], False, False
    if text.startswith('\ufeff'):                           # byte order mark
        text = text[1:]

    def end_row():
        nonlocal row, field, started
        row.append(''.join(field))
        field, started = [], False
        if len(row) > 1 or row[0] != '':                    # skip blank lines
            rows.append(row)
        row = []

    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if quoted:
            if c != quote:
                j = text.find(quote, i)                     # everything up to the next quote at once
                j = n if j < 0 else j
                field.append(text[i:j])
                i = j
                continue
            if i + 1 < n and text[i + 1] == quote:          # "" means one quote
                field.append(quote)
                i += 1
            else:
                quoted = False
        elif quote and c == quote and not started:
            quoted = started = True
        elif c == delimiter:
            row.append(''.join(field))
            field, started = [], False
        elif c == '\n':
            end_row()
        elif c == '\r':
            if not (i + 1 < n and text[i + 1] == '\n'):
                end_row()
        else:
            field.append(c)
            started = True
        i += 1
    if quoted:
        raise ValueError(T('The file ends inside a quoted field. Check the quote character.'))
    if field or row:
        end_row()
    return rows


def detect_delimiter(text):
    """Picks the separator that appears most often in the first line."""
    line = re.split(r'\r?\n', text, maxsplit=1)[0]
    return max([',', ';', '\t', '|'], key=line.count)


_INT = re.compile(r'-?(0|[1-9]\d{0,17})')
_REAL = re.compile(r'-?(0|[1-9]\d{0,14})\.\d+([eE][+-]?\d+)?')


def infer_type(values):
    """Chooses INTEGER, REAL or TEXT for a list of strings. Empty strings are ignored.
    007 and 0532... stay text: as numbers they would lose their leading zeros."""
    used = [v for v in values if v != '']
    if not used:
        return 'TEXT'
    if all(_INT.fullmatch(v) for v in used):
        return 'INTEGER'
    return 'REAL' if all(_INT.fullmatch(v) or _REAL.fullmatch(v) for v in used) else 'TEXT'


def stringify(columns, rows, to_text=str, delimiter=',', quote='"', newline='\r\n', header=True):
    def cell(v):
        s = '' if v is None else to_text(v)
        if (s == '' and v is not None) or '\r' in s or '\n' in s or quote in s or delimiter in s:   # empty text differs from NULL
            return quote + s.replace(quote, quote + quote) + quote
        return s
    return newline.join(delimiter.join(map(cell, r)) for r in ([columns] if header else []) + list(rows)) + newline
