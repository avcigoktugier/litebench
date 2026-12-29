"""Reads and writes Excel files. An .xlsx file is a zip archive of XML files. A workbook may come from anybody, so it is
read with limits: on the unpacked size, on the number of cells, and without the parts of XML that can grow or load files."""
import io
import math
import posixpath
import re
import zipfile
import zlib
from datetime import datetime, timedelta
from decimal import Decimal
from typing import NamedTuple
from xml.etree import ElementTree
from xml.sax.saxutils import escape

from .database import text_of
from .i18n import T

MAX_UNPACKED = 256 * 1024 * 1024        # bytes of XML in one workbook
MAX_CELLS = 20_000_000                  # XML elements, and cells including the empty ones in between
MAX_COLUMNS = 16384                     # of Excel


class Sheet(NamedTuple):
    name: str
    rows: list                          # lists of strings, not all of the same length


# ---------------------------------------------------------------- writing

def zip_files(files):
    """Joins files into a zip archive. files: [(name, text or bytes)]"""
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for name, data in files:
            entry = zipfile.ZipInfo(name, (2025, 1, 1, 0, 0, 0))        # a fixed date: the same content gives the same file
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)
    return out.getvalue()


_FORBIDDEN = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]')        # not allowed in XML at all


def _xml(text):
    return escape(_FORBIDDEN.sub('', text), {'"': '&quot;'})


def _letters(n):
    """0 -> A, 26 -> AA"""
    s = ''
    n += 1
    while n:
        n, rest = divmod(n - 1, 26)
        s = chr(65 + rest) + s
    return s


def _sheet_names(names):
    """Excel allows 31 characters, forbids some, and does not tell capitals from small letters."""
    out, used = [], set()
    for n in names:
        base = re.sub(r"[\\/?*\[\]:]|^'|'$", '_', _FORBIDDEN.sub('', n))[:28] or 'Sheet'
        name, i = base, 2
        while name.lower() in used:
            name, i = f'{base}_{i}', i + 1
        used.add(name.lower())
        out.append(name)
    return out


def _cut(text, limit=32767):
    """The longest text Excel allows in a cell. It counts letters outside the basic plane, such as emoji, twice."""
    if len(text) * 2 <= limit:
        return text
    return text.encode('utf-16-le', 'replace')[:limit * 2].decode('utf-16-le', 'ignore')


def _cell(v, ref, style):
    if v is None:
        return ''
    if (isinstance(v, int) and len(str(v)) <= 15) or (isinstance(v, float) and math.isfinite(v)):      # Excel keeps 15 digits
        return f'<c r="{ref}"{style}><v>{v}</v></c>'
    return f'<c r="{ref}"{style} t="inlineStr"><is><t xml:space="preserve">{_xml(_cut(text_of(v)))}</t></is></c>'


_X = '<?xml version="1.0" encoding="UTF-8"?>'
_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
_P = 'http://schemas.openxmlformats.org/package/2006'
_M = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
_STYLES = (f'{_X}<styleSheet xmlns="{_MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
           '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill>'
           '<fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>'
           '<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs>'
           '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')


def _sheet(columns, rows):
    letters = [_letters(i) for i in range(len(columns))]
    out = [f'{_X}<worksheet xmlns="{_MAIN}"><sheetViews><sheetView workbookViewId="0">'
           '<pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><sheetData>']
    style = ' s="1"'                                        # the first row is bold
    for i, row in enumerate([columns, *rows], 1):
        out.append(f'<row r="{i}">' + ''.join(_cell(v, f'{c}{i}', style) for c, v in zip(letters, row)) + '</row>')
        style = ''
    return ''.join(out) + '</sheetData></worksheet>'


def write(tables):
    """tables: [(name, columns, rows)] -> bytes of an .xlsx file with one sheet for each"""
    tables = list(tables)
    names = _sheet_names(t[0] for t in tables)
    numbers = range(1, len(names) + 1)
    types = ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{_M}worksheet+xml"/>' for i in numbers)
    sheets = ''.join(f'<sheet name="{_xml(n)}" sheetId="{i}" r:id="rId{i}"/>' for i, n in zip(numbers, names))
    links = ''.join(f'<Relationship Id="rId{i}" Type="{_R}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in numbers)
    return zip_files([
        ('[Content_Types].xml', f'{_X}<Types xmlns="{_P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         f'<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{_M}sheet.main+xml"/>'
         f'<Override PartName="/xl/styles.xml" ContentType="{_M}styles+xml"/>{types}</Types>'),
        ('_rels/.rels', f'{_X}<Relationships xmlns="{_P}/relationships"><Relationship Id="rId1" Type="{_R}/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
        ('xl/workbook.xml', f'{_X}<workbook xmlns="{_MAIN}" xmlns:r="{_R}"><sheets>{sheets}</sheets></workbook>'),
        ('xl/_rels/workbook.xml.rels', f'{_X}<Relationships xmlns="{_P}/relationships">{links}'
         f'<Relationship Id="rId{len(names) + 1}" Type="{_R}/styles" Target="styles.xml"/></Relationships>'),
        ('xl/styles.xml', _STYLES),
        *((f'xl/worksheets/sheet{i}.xml', _sheet(columns, rows)) for i, (_, columns, rows) in zip(numbers, tables))])


# ---------------------------------------------------------------- reading

def _local(tag):
    return tag.rpartition('}')[2]


def _tags(node, name):
    return [n for n in node.iter() if _local(n.tag) == name]


def _too_large():
    return ValueError(T('The workbook is too large.'))


class _Builder(ElementTree.TreeBuilder):
    """Builds the tree, but hands over and forgets each row as soon as it is complete."""

    def __init__(self, book, on_row):
        super().__init__()
        self.book, self.on_row = book, on_row

    def doctype(self, *_):                                  # entities are declared here; Excel never writes any
        raise ValueError(T('The workbook contains a document type definition, which is not safe to read.'))

    def start(self, tag, attributes):
        self.book.count(1)
        return super().start(tag, attributes)

    def end(self, tag):
        node = super().end(tag)
        if self.on_row and _local(tag) == 'row':
            self.on_row(node)
            node.clear()
        return node


class _Workbook:
    def __init__(self, archive):
        self.archive, self.names = archive, set(archive.namelist())
        self.unpacked = self.cells = 0

    def count(self, n):
        self.cells += n
        if self.cells > MAX_CELLS:
            raise _too_large()

    def parse(self, name, on_row=None):
        """The XML file `name` as a tree, or an empty one if there is no such file."""
        if name not in self.names:
            return ElementTree.Element('x')
        parser = ElementTree.XMLParser(target=_Builder(self, on_row))
        with self.archive.open(name) as f:                  # the sizes written in the archive may lie, so count what comes out
            while chunk := f.read(1 << 16):
                self.unpacked += len(chunk)
                if self.unpacked > MAX_UNPACKED:
                    raise _too_large()
                parser.feed(chunk)
        return parser.close()

    def read(self):
        if 'xl/workbook.xml' not in self.names:
            raise ValueError(T('This is not an .xlsx file.'))
        self.strings = [_plain(n) for n in _tags(self.parse('xl/sharedStrings.xml'), 'si')]
        styles = self.parse('xl/styles.xml')
        formats = {f.get('numFmtId'): f.get('formatCode') or '' for f in _tags(styles, 'numFmt')}
        self.is_date = [_is_date(x.get('numFmtId') or '0', formats) for xfs in _tags(styles, 'cellXfs')[:1] for x in _tags(xfs, 'xf')]
        book = self.parse('xl/workbook.xml')
        old_mac = any(p.get('date1904') in ('1', 'true') for p in _tags(book, 'workbookPr'))
        self.epoch = datetime(1904, 1, 1) if old_mac else datetime(1899, 12, 30)
        targets = {r.get('Id'): r.get('Target') or '' for r in _tags(self.parse('xl/_rels/workbook.xml.rels'), 'Relationship')}
        out = []
        for s in _tags(book, 'sheet'):
            link = next((v for k, v in s.items() if k.endswith('}id')), None)
            sheet = Sheet(s.get('name') or '', [])
            self.parse(posixpath.normpath(posixpath.join('/xl', targets.get(link, ''))).lstrip('/'), lambda row: self.add_row(sheet.rows, row))
            if sheet.rows:
                out.append(sheet)
        return out

    def add_row(self, rows, row):
        out = []
        for c in _tags(row, 'c'):
            m = re.match('[A-Z]+', c.get('r') or '')
            column = _column(m[0]) if m else len(out)
            if column >= MAX_COLUMNS:
                raise _too_large()
            if column >= len(out):
                self.count(column + 1 - len(out))
                out += [''] * (column + 1 - len(out))
            out[column] = self.value(c)
        if any(out):
            rows.append(out)

    def value(self, c):
        """The value of a cell as text, dates as 2026-01-31"""
        kind = c.get('t') or 'n'
        if kind == 'inlineStr':
            return _plain(c)
        raw = next((v.text or '' for v in c.iter() if _local(v.tag) == 'v'), '')
        if kind == 's':
            i = int(raw) if re.fullmatch('[0-9]{1,9}', raw) else len(self.strings)
            return self.strings[i] if i < len(self.strings) else ''
        if kind == 'e':                                     # an error such as #DIV/0!
            return ''
        if kind != 'n' or not raw:
            return raw
        style = c.get('s') or '0'
        try:
            if style.isdecimal() and int(style) < len(self.is_date) and self.is_date[int(style)]:
                return self.date(float(raw))
            return _shorten(float(raw)) if re.search(r'[eE]|\.\d{12,}', raw) else raw
        except (ValueError, OverflowError):                 # no number, or a date outside the calendar
            return raw

    def date(self, days):
        t = self.epoch + timedelta(seconds=math.floor(days * 86400 + 0.5))
        if days < 1:
            return f'{t:%H:%M:%S}'
        return t.date().isoformat() if t.time() == datetime.min.time() else t.isoformat(' ')


def _column(letters):
    """A -> 0, AA -> 26. More than three letters are more than Excel has."""
    n = 0
    for x in letters[:4]:
        n = n * 26 + ord(x) - 64
    return n - 1


def _plain(node):
    """The text of a cell without its formats. rPh is a reading aid for Japanese and not a part of the text."""
    return ''.join(t.text or '' for parent in node.iter() if _local(parent.tag) != 'rPh' for t in parent if _local(t.tag) == 't')


def _is_date(number, formats):
    if number.isdecimal() and (14 <= int(number) <= 22 or 45 <= int(number) <= 47):
        return True
    return re.search('[dmyhs]', re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', '', formats.get(number, '')), re.I) is not None


def _shorten(v):
    """0.1 is stored as 0.10000000000000001"""
    v = float(f'{v:.15g}')
    if not 1e-15 < abs(v) < 1e21:
        return '0' if v == 0 else repr(v)
    return str(int(v)) if v.is_integer() else format(Decimal(repr(v)), 'f')


def read(data):
    """bytes -> [Sheet] with every value as text. Sheets without rows are left out."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            return _Workbook(archive).read()
    except (zipfile.BadZipFile, zlib.error, ElementTree.ParseError, EOFError, NotImplementedError, RuntimeError, LookupError, OSError) as e:
        raise ValueError(T('This is not an .xlsx file.')) from e
