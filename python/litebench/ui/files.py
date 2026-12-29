"""Importing and exporting files, and projects. The window calls the functions without an underscore; save(), busy(),
in_background() and Details are used by the Tools tab too."""
import base64
import codecs
import contextlib
import json
import re
import sqlite3
import threading
import time
from pathlib import Path

from PySide6.QtCore import QEventLoop, Qt
from PySide6.QtWidgets import QApplication, QFileDialog, QFrame, QPlainTextEdit, QVBoxLayout

from ..core import csvtext, xlsx
from ..core.database import Database, text_of
from ..core.i18n import T
from . import theme
from .grid import Grid, GridColumn
from .prefs import write_file
from .widgets import Dialog, Flow, ask, button, check, column, field, label, line_edit, replace_children, row, scroll, select

SEQUENCE = 'sqlite_sequence'


# ---------------------------------------------------------------- work that takes long

def _stopped():
    return ValueError(T('The query was stopped.'))


class _Uninterrupted:
    """Stands in for the database in window.working(): the window stays alive, but the running statement is not cut off."""

    def __init__(self, db=None):
        self.db = db

    def set_progress(self, handler, every=0):
        if self.db:
            self.db.set_progress(handler and (lambda: handler() and False), every)


@contextlib.contextmanager
def busy(window, db=None, writes=False):
    """window.working() with words for a stopped statement. writes: the work changes the database. SQLite ends the whole
    transaction when a writing statement is interrupted, and older pending changes would be lost with it. So if there are
    any, Stop takes effect between two statements, where only this action is undone."""
    db = db or window.db
    careful, told, query = writes and db.pending, False, db.query

    def checked(sql, *args, **options):
        nonlocal told
        if window.stopped and not told and not sql.startswith('PRAGMA'):
            told = True
            raise _stopped()
        return query(sql, *args, **options)
    if careful:
        db.query = checked
    try:
        with window.working(_Uninterrupted(db) if careful else db):
            yield
    except (ValueError, sqlite3.Error) as e:
        if window.stopped:
            raise _stopped() from e
        raise
    finally:
        if careful:
            del db.query


def in_background(window, fn, stop=None):
    """Runs fn in a thread and returns its result, while the window is painted and shows the Stop button. fn must not
    touch the screen. stop() makes fn end early; without it a stopped fn runs to its end unseen, so it must have no effects."""
    out = {}

    def run():
        try:
            out['value'] = fn()
        except BaseException as e:                          # noqa: BLE001 - raised again below
            out['error'] = e
    thread, start, shown = threading.Thread(target=run, daemon=True), time.monotonic(), False
    with window.working(_Uninterrupted()):
        thread.start()
        try:
            thread.join(.02)
            while thread.is_alive():
                if not shown and time.monotonic() - start > .2:
                    shown = True
                    QApplication.setOverrideCursor(Qt.BusyCursor)
                    window.busy_label.show()
                    window.stop_button.show()
                    window.state_label.hide()
                QApplication.processEvents(QEventLoop.AllEvents, 10)
                if window.stopped:
                    if not stop:
                        raise _stopped()
                    stop()
                thread.join(.01)
        finally:
            if shown:
                QApplication.restoreOverrideCursor()
    if window.stopped:
        raise _stopped()
    if 'error' in out:
        raise out['error']
    return out['value']


# ---------------------------------------------------------------- building blocks

class Details(QFrame):
    """A line that opens and closes what stands below it. beside: widgets on the same line."""

    def __init__(self, text, *body, opened=False, beside=(), frame=True):
        super().__init__()
        if frame:
            self.setProperty('role', 'card')
        self.button = button(text.replace('&', '&&'), self.toggle, 'plain')     # & marks a key in the text of a button
        self.button.setAccessibleName(text)
        self.body = column(*body)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(*([10, 6, 10, 6] if frame else [0] * 4))
        layout.addWidget(row(self.button, *beside, 'stretch'))
        layout.addWidget(self.body)
        self.opened = not opened
        self.toggle()

    def toggle(self):
        self.opened = not self.opened
        self.body.setVisible(self.opened)
        self.button.setIcon(theme.icon('chevron' if self.opened else 'right'))


class Chooser:
    """Ticks for a list of names."""

    def __init__(self, names, chosen):
        self.names, self.boxes = names, [check(Database.label(n).replace('&', '&&'), n in chosen) for n in names]
        area = scroll(column(*self.boxes, gap=2, stretch=True))
        area.setFixedHeight(min(220, 28 * len(names) + 8))
        self.widget = column(row(button(T('Select all'), lambda: self.all(True)), button(T('Select none'), lambda: self.all(False)), 'stretch'), area)

    def all(self, on):
        for b in self.boxes:
            b.setChecked(on)

    def get(self):
        return [n for n, b in zip(self.names, self.boxes) if b.isChecked()]


def file_name(text):
    """A name that Windows accepts, made from the name of a table."""
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', text).strip(' .') or 'litebench'


def base_name(window):
    return re.sub(r'\.\w+$', '', window.db.name)


def save(window, name, content, title=''):
    """Asks where to save and writes the file. content: text, bytes, or a function that makes them after the place was chosen.
    True when a file was written."""
    name = file_name(name)
    kind = Path(name).suffix
    path, _ = QFileDialog.getSaveFileName(window, title or T('Save'), str(window.path.parent / name) if window.path else name, f"{kind[1:].upper()} (*{kind});;{T('All files')} (*)")
    if not path:
        return False

    def run():
        data = content() if callable(content) else content
        write_file(path, data.encode('utf-8', 'replace') if isinstance(data, str) else data)
        window.toast(T('Saved to {0}.', Path(path).name))
    return window.attempt(run)


# ---------------------------------------------------------------- import: from bytes to rows

def guess_encoding(data):
    """Old Turkish files are rarely UTF-8, and then have bytes that UTF-8 does not allow."""
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return 'utf-16'
    try:
        data.decode('utf-8')
        return 'utf-8'
    except UnicodeDecodeError:
        return 'cp1254'


def decode(data, encoding=None):
    return data.decode(encoding or guess_encoding(data), 'replace').removeprefix('\ufeff')


def json_rows(data):
    """A list of objects as rows of text. The first row has the names."""
    def refuse(word):
        raise ValueError(word)                              # NaN and Infinity are not JSON
    try:
        found = json.loads(data.decode(json.detect_encoding(data), 'replace'), parse_constant=refuse)
    except RecursionError as e:
        raise ValueError(T('The file has no list of objects.')) from e
    if isinstance(found, dict):
        found = next((v for v in found.values() if isinstance(v, list)), None)
    if not isinstance(found, list) or not found or not all(isinstance(r, (dict, list)) for r in found):
        raise ValueError(T('The file has no list of objects.'))
    records = [r if isinstance(r, dict) else {str(i): v for i, v in enumerate(r)} for r in found]
    names = list(dict.fromkeys(k for r in records for k in r))

    def cell(v):
        if v is None:
            return ''
        if isinstance(v, (dict, list)):
            return json.dumps(v, ensure_ascii=False, separators=(',', ':'))
        return str(int(v)) if isinstance(v, bool) else text_of(v)
    return [names] + [[cell(r.get(k)) for k in names] for r in records]


_DECIMAL_COMMA = re.compile(r'-?[0-9]{1,3}(\.[0-9]{3})*(,[0-9]+)?|-?[0-9]+,[0-9]+')


def arrange(raw, header=True, trim=False, decimal=False, clean=False, detect=True):
    """(names, types, rows) for the table, from the rows of a file"""
    if not raw:
        raise ValueError(T('The file is empty.'))
    width, rows = max(map(len, raw)), raw[1:] if header else raw
    if trim:
        rows = [[v.strip() for v in r] for r in rows]
    if decimal:
        rows = [[v.replace('.', '').replace(',', '.') if _DECIMAL_COMMA.fullmatch(v) else v for v in r] for r in rows]
    names, used = [], set()
    for i in range(width):
        base = (raw[0][i].strip() if header and i < len(raw[0]) else '') or f'field{i + 1}'
        if clean:
            base = re.sub(r'\W', '_', base)
        name, n = base, 2
        while name.lower() in used:                         # names must be unique
            name, n = f'{base}_{n}', n + 1
        used.add(name.lower())
        names.append(name)
    types = [csvtext.infer_type([r[i] for r in rows if i < len(r)]) if detect else 'TEXT' for i in range(width)]
    return names, types, rows


# ---------------------------------------------------------------- import: the dialogs

def import_table(window):
    paths, _ = QFileDialog.getOpenFileNames(window, T('CSV, Excel or JSON file'), str(window.path.parent) if window.path else '', f"CSV, Excel, JSON (*.csv *.tsv *.txt *.xlsx *.json);;{T('All files')} (*)")
    for path in paths:
        import_file(window, path)


def import_file(window, path):
    path, data = Path(path), []
    if window.attempt(lambda: data.append(path.read_bytes())):
        _import(window, path.name, data[0])


def import_clipboard(window):
    area = QPlainTextEdit(QApplication.clipboard().text())
    area.setPlaceholderText(T('Paste rows here, for example from Excel'))
    area.setAccessibleName(T('Import from clipboard'))
    area.setTabChangesFocus(True)
    area.setLineWrapMode(QPlainTextEdit.NoWrap)
    area.setFont(theme.mono(13))
    area.setFixedHeight(200)

    def check_text():
        if not area.toPlainText().strip():
            raise ValueError(T('There is nothing to import.'))
    if ask(window, T('Import from clipboard'), area, ok=T('Next'), on_ok=check_text):
        _import(window, 'clipboard.csv', area.toPlainText().encode('utf-8', 'replace'))


def _import(window, name, data):
    """CSV, Excel and JSON share one dialog."""
    found = re.search(r'\.(xlsx|json)$', name.lower())
    kind, source = found[1] if found else 'csv', None
    try:
        if kind == 'xlsx':
            source = in_background(window, lambda: xlsx.read(data))
            if not source:
                raise ValueError(T('The workbook is empty.'))
        elif kind == 'json':
            source = in_background(window, lambda: json_rows(data))
    except ValueError as e:
        window.toast(f'{name}: {e}', True)
        return
    _Import(window, name, data, kind, source).ask()


class _Import:
    def __init__(self, window, name, data, kind, source):
        self.window, self.file, self.data, self.kind, self.source = window, name, data, kind, source
        self.names, self.types, self.rows = [], [], []
        tables = [o.name for o in window.db.objects() if o.type == 'table' and o.kind == 'table' and o.name != SEQUENCE]
        encoding, sheets = guess_encoding(data) if kind == 'csv' else '', source if kind == 'xlsx' else []

        def again(*_):
            self.refresh()
        self.name = line_edit(sheets[0].name if len(sheets) > 1 else re.sub(r'\.[^.]*$', '', name), name='csvName')
        self.target = select([('', T('New table'))] + [(t, T('Add to {0}', t)) for t in tables], '', lambda v: self.name_field.setHidden(bool(v)), 'csvTarget')
        self.sheet = select([(i, s.name) for i, s in enumerate(sheets)], 0, self.choose_sheet, 'xlsxSheet')
        self.separator = select([(',', T('Comma')), (';', T('Semicolon')), ('\t', T('Tab')), ('|', T('Pipe')), ('other', T('Other'))], csvtext.detect_delimiter(decode(data[:5000], encoding)) if kind == 'csv' else ',', again, 'csvSeparator')
        self.other = line_edit(on_change=again, name='csvOther')
        self.other.setMaxLength(1)
        self.quote = select([('"', T('Double "')), ("'", T("Single '")), ('', T('None'))], '"', again, 'csvQuote')
        self.encoding = select([('utf-8', 'UTF-8'), ('cp1254', T('Windows-1254 (Turkish)')), ('cp1252', 'Windows-1252'), ('latin-1', 'ISO-8859-1'), ('utf-16', 'UTF-16')], encoding, again, 'csvEncoding')
        self.header, self.trim = check(T('First row has the column names'), True, again), check(T('Remove spaces around values'), kind == 'csv', again)
        self.detect, self.decimal = check(T('Detect numbers'), True, again), check(T('Decimal comma (1.234,5)'), False, again)
        self.clean = check(T('Only letters and digits in column names'), False, again)
        self.empty = select([('null', 'NULL'), ('default', T('Default of the column')), ('text', T('Empty text'))], 'null', name='csvEmpty')
        self.conflict = select([('ABORT', T('Stop the import')), ('IGNORE', T('Skip the row')), ('REPLACE', T('Replace the old row'))], 'ABORT', name='csvConflict')
        self.missing = check(T('Stop when a required value is missing'))
        self.name_field, self.other_field, self.preview = field(T('Table name'), self.name), field(T('Other separator'), self.other), column()
        csv = kind == 'csv'
        fields = [field(T('Import into'), self.target), self.name_field, field(T('Sheet'), self.sheet) if sheets else None]
        if csv:
            fields += [field(T('Separator'), self.separator), self.other_field, field(T('Quote'), self.quote), field(T('Encoding'), self.encoding)]
        for f in filter(None, fields):
            f.setMinimumWidth(150)
        self.name.setMinimumWidth(190)
        more = Details(T('More options'), Flow(field(T('Empty fields become'), self.empty), field(T('If a key exists already'), self.conflict), gap=14), self.decimal, self.clean, self.missing, frame=False)
        self.refresh()
        self.dialog = Dialog(window, T('Import {0}', name), Flow(*fields, gap=14), Flow(self.header if kind != 'json' else None, self.trim, self.detect, gap=22), more, self.preview, ok=T('Import'), wide=True, on_ok=self.run)
        self.dialog.resize(self.dialog.width(), min(self.dialog.height() + 60, window.screen().availableGeometry().height() - 90))
        self.other_field.setVisible(csv and self.separator.currentData() == 'other')

    def choose_sheet(self, at):
        self.name.setText(self.source[at].name)
        self.refresh()

    def raw(self):
        """A function that gives the rows of the file as they are, for a thread: it reads no widget."""
        if self.kind != 'csv':
            rows = self.source if self.kind == 'json' else self.source[self.sheet.currentData()].rows
            return lambda: rows
        data, encoding, quote, separator = self.data, self.encoding.currentData(), self.quote.currentData(), self.separator.currentData()
        separator = (self.other.text() or ',') if separator == 'other' else separator
        return lambda: csvtext.parse(decode(data, encoding), separator, quote)

    def refresh(self):
        self.other_field.setVisible(self.separator.currentData() == 'other')
        options = {'header': self.kind == 'json' or self.header.isChecked(), 'trim': self.trim.isChecked(), 'decimal': self.decimal.isChecked(), 'clean': self.clean.isChecked(), 'detect': self.detect.isChecked()}
        raw = self.raw()
        try:
            self.names, self.types, self.rows = in_background(self.window, lambda: arrange(raw(), **options))
        except ValueError as e:
            self.names, self.types, self.rows = [], [], []
            replace_children(self.preview, label(e, 'error'))
            return
        grid, width = Grid(self.window.prefs), len(self.names)
        first = [r + [None] * (width - len(r)) for r in self.rows[:8]]
        grid.set_columns([GridColumn(f'{n} : {t}', i) for i, (n, t) in enumerate(zip(self.names, self.types))])
        grid.set_rows(first)
        grid.setAccessibleName(self.file)
        grid.setFixedHeight(32 + max(1, len(first)) * grid.verticalHeader().defaultSectionSize() + 16)
        replace_children(self.preview, label(T('{0} rows, {1} columns. First rows:', f'{len(self.rows):,}', width)), grid)

    def run(self):
        if not self.names:
            raise ValueError(T('There is nothing to import.'))
        db, target, names, types = self.window.db, self.target.currentData(), self.names, None
        if not target:
            target, types = self.name.text().strip(), self.types
            if not target:
                raise ValueError(T('Give the new table a name.'))
        else:                                               # match by name when the header fits, otherwise by position
            own = [c.name for c in db.describe(target).columns if not c.generated]
            if not {n.lower() for n in names} <= {n.lower() for n in own}:
                if len(names) != len(own):
                    raise ValueError(T('The file has {0} columns, but {1} has {2}.', len(names), target, len(own)))
                names = own
        with busy(self.window, writes=True):
            self.added = db.import_rows(target, names, self.rows, types, self.empty.currentData(), self.conflict.currentData(), self.missing.isChecked())

    def ask(self):
        if self.dialog.ask():
            self.window.changed(True)
            self.window.toast(T('{0} of {1} rows imported.', f'{self.added:,}', f'{len(self.rows):,}'))


def import_sql(window):
    path, _ = QFileDialog.getOpenFileName(window, T('SQL file'), str(window.path.parent) if window.path else '', f"SQL (*.sql *.txt);;{T('All files')} (*)")
    if path:
        run_sql_file(window, path)


def run_sql_file(window, path):
    path, text = Path(path), []
    if not window.attempt(lambda: text.append(decode(path.read_bytes()))):
        return
    into = select([('here', T('The open database ({0})', window.db.name)), ('new', T('A new database'))], 'here', name='sqlTarget')
    if not ask(window, T('Import {0}', path.name), field(T('Run the SQL in'), into), ok=T('Import')):
        return
    if into.currentData() == 'new':
        def make():
            db = Database(name=re.sub(r'\.\w+$', '', path.name) + '.db')
            try:
                with busy(window, db):
                    db.import_sql(text[0])
            except BaseException:
                db.close()
                raise
            return db
        window.replace(make)
        return

    def run():
        with busy(window, writes=True):
            n = window.db.import_sql(text[0])
        window.changed(True)
        window.toast(T('{0} statements from {1} were run.', n, path.name))
    window.attempt(run)


# ---------------------------------------------------------------- export

def table_in_use(window):
    """The table that the open tab shows, or None."""
    if window.tab is window.tabs['browse']:
        return getattr(window.tab, 'table', None)
    return getattr(getattr(window.tabs['structure'], 'selected', None), 'name', None)


def export_tables(window, kind):
    """kind: csv, json or xlsx"""
    names = window.db.table_names()
    if not names:
        window.toast(T('There is no table to export yet.'), True)
        return
    used = table_in_use(window)
    chosen, csv = Chooser(names, [used if used in names else names[0]]), kind == 'csv'
    header, bom, pretty = check(T('Column names in the first line'), True), check(T('Mark as UTF-8 for Excel'), True), check(T('Pretty print'), True)
    separator = select([(',', T('Comma')), (';', T('Semicolon')), ('\t', T('Tab')), ('|', T('Pipe'))], ',', name='outSeparator')
    quote = select([('"', T('Double "')), ("'", T("Single '"))], '"')
    lines = select([('\r\n', T('Windows')), ('\n', T('Linux, macOS'))], '\r\n')

    def check_choice():
        if not chosen.get():
            raise ValueError(T('Tick at least one table.'))
    title = T('Export tables as {0}', {'csv': 'CSV', 'json': 'JSON', 'xlsx': T('Excel')}[kind])
    if not ask(window, title, chosen.widget, Flow(field(T('Separator'), separator), field(T('Quote'), quote), field(T('Line ends'), lines), gap=14) if csv else None, header if csv else None, bom if csv else None,
               pretty if kind == 'json' else None, label(T('Several tables are saved as one .zip file.'), 'hint') if kind != 'xlsx' else None, ok=T('Export'), on_ok=check_choice):
        return
    names, single = chosen.get(), len(chosen.get()) == 1
    options = {'delimiter': separator.currentData(), 'quote': quote.currentData(), 'newline': lines.currentData(), 'header': header.isChecked()}
    mark, indent = '\ufeff' if bom.isChecked() else '', pretty.isChecked()

    def text(columns, rows):
        return mark + csvtext.stringify(columns, rows, text_of, **options) if csv else Database.to_json(columns, rows, indent)

    def content():
        with busy(window):
            pages = [(Database.label(n), window.db.browse(n, limit=None)) for n in names]
        tables = [(n, [c.name for c in p.info.columns], p.rows) for n, p in pages]

        def make():
            if kind == 'xlsx':
                return xlsx.write(tables)
            if single:
                return text(*tables[0][1:])
            out, taken = [], set()
            for n, columns, rows in tables:
                base = name = file_name(n)
                i = 2
                while name.lower() in taken:                # a/b and a?b would get the same file name
                    name, i = f'{base}_{i}', i + 1
                taken.add(name.lower())
                out.append((f'{name}.{kind}', text(columns, rows)))
            return xlsx.zip_files(out)
        return in_background(window, make)
    if single:
        save(window, f'{Database.label(names[0])}.{kind}', content, title)
    else:
        save(window, f'{base_name(window)}.xlsx' if kind == 'xlsx' else f'{base_name(window)}-{kind}.zip', content, title)


def export_sql(window):
    names = [n for n in window.db.table_names(views=False, all=False) if n != SEQUENCE]
    chosen = Chooser(names, names)
    what = select([('both', T('Structure and rows')), ('schema', T('Structure only')), ('data', T('Rows only'))], 'both', name='sqlWhat')
    exists = select([('', T('Stop with an error')), ('keep', T('Keep it (IF NOT EXISTS)')), ('drop', T('Replace it (DROP before CREATE)'))], '', name='sqlExists')
    columns, several = check(T('Write column names in INSERT'), True), check(T('Several rows per INSERT'))

    def check_choice():
        if names and not chosen.get():
            raise ValueError(T('Tick at least one table.'))
    if not ask(window, T('Export as SQL'), chosen.widget, field(T('Export'), what), field(T('If a table exists already'), exists), columns, several, ok=T('Export'), on_ok=check_choice):
        return
    only, part, rule = chosen.get(), what.currentData(), exists.currentData()

    def content():
        with busy(window):
            return window.db.dump(only=None if len(only) == len(names) else only, schema=part != 'data', data=part != 'schema', names=columns.isChecked(), multi=100 if several.isChecked() else 1, if_not_exists=rule == 'keep', drop=rule == 'drop')
    save(window, base_name(window) + '.sql', content, T('Export as SQL'))


def export_rows(window, kind, name, columns, rows):
    """Rows that a screen shows: the filtered table or the result of a query. kind: csv, json or xlsx"""
    def make():
        if kind == 'csv':
            return '\ufeff' + csvtext.stringify(columns, rows, text_of)
        return xlsx.write([(name, columns, rows)]) if kind == 'xlsx' else Database.to_json(columns, rows)
    return save(window, f'{name}.{kind}', lambda: in_background(window, make))


# ---------------------------------------------------------------- projects

# The browser knows encodings by other names than Python, and a project file uses those of the browser.
_ENCODINGS = {'windows-1254': 'cp1254', 'iso-8859-9': 'iso8859-9', 'windows-1252': 'cp1252', 'iso-8859-1': 'latin-1', 'windows-1251': 'cp1251'}


def _dict(v):
    return v if isinstance(v, dict) else {}


def _browse_state(state, encodings):
    """The state of Browse Data with other names for the encodings. A file may hold anything, so settings of the wrong kind are left out."""
    def one(part):
        part, settings = _dict(part), {}
        for table, s in _dict(part.get('settings')).items():
            s = dict(_dict(s))
            for k in ('filters', 'formats'):
                s[k] = {n: v for n, v in _dict(s.get(k)).items() if isinstance(v, str)}
            s['widths'] = {n: int(v) for n, v in _dict(s.get('widths')).items() if isinstance(v, (int, float)) and 0 < v < 10000}
            s['rules'] = {n: [r for r in v if isinstance(r, dict)] for n, v in _dict(s.get('rules')).items() if isinstance(v, list)}
            encoding = s.get('encoding')
            s['encoding'] = encodings.get(encoding, encoding) if isinstance(encoding, str) else ''
            settings[table] = s
        return {'table': part.get('table') if isinstance(part.get('table'), str) else None, 'settings': settings}
    state = _dict(state)
    more = state.get('more')
    return {**one(state), 'more': [one(m) for m in more] if isinstance(more, list) else [], 'stacked': bool(state.get('stacked'))}


def project_state(window):
    """The parts of a project that come from the screens, in the JSON shape of the JavaScript version."""
    tabs = window.tabs
    editors = _dict(tabs['execute'].state()).get('editors', [])
    return {'editors': [{'name': str(e['name']), 'text': str(e['text'])} for e in editors], 'browse': _browse_state(tabs['browse'].state(), {v: k for k, v in _ENCODINGS.items()}),
            'diagram': _dict(tabs['diagram'].state()), 'plot': dict(getattr(window.dock, 'plot', {}))}


def restore_project(window, p):
    editors, tabs = p.get('editors'), window.tabs
    editors = [{'name': str(e.get('name', 'SQL')), 'text': str(e.get('text', ''))} for e in editors if isinstance(e, dict)] if isinstance(editors, list) else []
    tabs['execute'].restore({'active': 0, 'editors': editors or [{'name': 'SQL 1', 'text': ''}]})
    tabs['browse'].restore(_browse_state(p.get('browse'), _ENCODINGS))
    places = {t: [float(x) for x in at] for t, at in _dict(p.get('diagram')).items() if isinstance(at, list) and len(at) == 2 and all(isinstance(x, (int, float)) and abs(x) < 1e6 for x in at)}
    tabs['diagram'].restore(places)
    if hasattr(window.dock, 'plot'):
        fits = {'x': lambda v: isinstance(v, str), 'ys': lambda v: isinstance(v, list) and all(isinstance(y, str) for y in v),
                'type': lambda v: v in ('bar', 'line', 'step', 'point'), 'shape': lambda v: v in ('circle', 'square', 'none')}
        window.dock.plot.update({k: v for k, v in _dict(p.get('plot')).items() if k in fits and fits[k](v)})


def save_project(window):
    """A project keeps the database together with the SQL editors and the view settings."""
    include = check(T('Put the database inside the project file'), True)

    def check_choice():
        if include.isChecked() and window.db.pending:
            raise ValueError(T('Write or revert the pending changes first.'))
        if include.isChecked() and window.password:
            raise ValueError(T('An encrypted database is not put into a project file, because it would be readable there.'))
    if not ask(window, T('Save project'), label(T('A project remembers your SQL editors, filters, sorting, formats and diagram.')), include, ok=T('Save'), on_ok=check_choice):
        return

    def content():
        data = base64.b64encode(window.db.to_bytes()).decode('ascii') if include.isChecked() else None
        return json.dumps({'litebench': 1, 'name': window.db.name, 'data': data, **project_state(window)}, ensure_ascii=False, separators=(',', ':'))
    save(window, base_name(window) + '.lbproj', content, T('Save project'))


def open_project(window, path=None):
    if not path:
        path, _ = QFileDialog.getOpenFileName(window, T('Open project'), str(window.path.parent) if window.path else '', f"LiteBench (*.lbproj *.json);;{T('All files')} (*)")
    if not path:
        return
    p = {}

    def read():
        try:
            p.update(_dict(json.loads(decode(Path(path).read_bytes(), 'utf-8'))))
        except (json.JSONDecodeError, RecursionError) as e:
            raise ValueError(T('This is not a LiteBench project.')) from e
        if not p.get('litebench'):
            raise ValueError(T('This is not a LiteBench project.'))
    if not window.attempt(read):
        return
    name = str(p.get('name') or 'untitled.db')
    if p.get('data') and not window.replace(lambda: Database(base64.b64decode(str(p['data'])), name)):
        return

    def restore():
        restore_project(window, p)
        window.changed(True)
        window.toast(T('Project opened.') if p.get('data') else T('Project opened. Now open the database {0}.', name))
    window.attempt(restore)
