"""Importing, exporting and projects, through the real dialogs."""
import base64
import io
import json
import shutil
import subprocess
import time
import zipfile
from pathlib import Path

import pytest
import ui
from PySide6.QtCore import QTimer
from PySide6.QtWidgets import QApplication, QCheckBox, QComboBox, QLineEdit, QPlainTextEdit

from litebench.core import xlsx
from litebench.core.database import Database
from litebench.ui import files
from litebench.ui.grid import Grid


@pytest.fixture
def window():
    w = ui.open_window()
    yield w
    ui.close_window(w)


@pytest.fixture
def target(monkeypatch, tmp_path):
    """Every "save as" goes to this folder, under the name that was offered."""
    def answer(parent, title, name, filters=''):
        return str(tmp_path / Path(name).name), ''
    monkeypatch.setattr(files.QFileDialog, 'getSaveFileName', answer)
    return tmp_path


def pick(dialog, name, value):
    c = dialog.findChild(QComboBox, name)
    at = c.findData(value)
    assert at >= 0, f'{value!r} is not in {name}'
    c.setCurrentIndex(at)
    ui.wait(5)


def tick(dialog, text, on=True):
    next(c for c in dialog.findChildren(QCheckBox) if c.text() == text).setChecked(on)
    ui.wait(5)


def preview(dialog):
    grid = dialog.findChildren(Grid)[-1]
    return [c.name for c in grid.columns], [list(r) for r in grid.rows]


def import_with(window, path, act=lambda d: None):
    def run(d):
        act(d)
        ui.click(d, 'Import')
        assert not d.isVisible(), d.findChildren(QLineEdit) and d.error.text()
    ui.in_dialog(run, lambda: files.import_file(window, path))


def rows(window, sql):
    return window.db.query(sql, log=False).rows


# ---------------------------------------------------------------- import

def test_csv_becomes_a_new_table(window, tmp_path):
    path = tmp_path / 'öğrenciler.csv'
    path.write_text('no;ad;puan\n1; Ayşe ;"3,5"\n2;Çağrı;\n', encoding='utf-8-sig')

    def act(d):
        assert preview(d)[0] == ['no : INTEGER', 'ad : TEXT', 'puan : TEXT']
        ui.click(d, 'More options')
        tick(d, 'Decimal comma (1.234,5)')
        assert preview(d) == (['no : INTEGER', 'ad : TEXT', 'puan : REAL'], [['1', 'Ayşe', '3.5'], ['2', 'Çağrı', '']])
        ui.shot(d, 'import-csv')
    import_with(window, path, act)
    assert rows(window, 'SELECT * FROM "öğrenciler"') == [(1, 'Ayşe', 3.5), (2, 'Çağrı', None)]
    assert window.toasts[-1].text == '2 of 2 rows imported.' and window.db.pending
    window.undo()
    assert 'öğrenciler' not in window.db.table_names()


def test_separator_quote_header_names_and_width(window, tmp_path):
    path = tmp_path / 'x.txt'
    path.write_text("a b#a b#'c#d'\n1#2#3#4\n", encoding='utf-8')

    def act(d):
        pick(d, 'csvSeparator', 'other')
        d.findChild(QLineEdit, 'csvOther').setText('#')
        pick(d, 'csvQuote', "'")
        assert preview(d)[0] == ['a b : INTEGER', 'a b_2 : INTEGER', 'c#d : INTEGER', 'field4 : INTEGER']
        ui.click(d, 'More options')
        tick(d, 'Only letters and digits in column names')
        assert preview(d)[0][:3] == ['a_b : INTEGER', 'a_b_2 : INTEGER', 'c_d : INTEGER']
        tick(d, 'First row has the column names', False)
        tick(d, 'Detect numbers', False)
        assert preview(d)[0][0] == 'field1 : TEXT' and len(preview(d)[1]) == 2
        d.findChild(QLineEdit, 'csvName').setText('')
        ui.click(d, 'Import')
        assert 'Give the new table a name.' in d.error.text() and d.isVisible()
        d.findChild(QLineEdit, 'csvName').setText('neu')
    import_with(window, path, act)
    assert rows(window, 'SELECT count(*), max(typeof(field1)) FROM neu') == [(2, 'text')]


def test_the_encoding_is_guessed_and_can_be_chosen(window, tmp_path):
    path = tmp_path / 'eski.csv'
    path.write_bytes('ad\nŞükrü İğdır\n'.encode('cp1254'))

    def act(d):
        assert preview(d)[1] == [['Şükrü İğdır']]
        pick(d, 'csvEncoding', 'latin-1')
        assert preview(d)[1] == [['Þükrü Ýðdýr']]
        pick(d, 'csvEncoding', 'cp1254')
    import_with(window, path, act)
    assert files.guess_encoding('ş'.encode('utf-16')) == 'utf-16' and files.guess_encoding('ş'.encode()) == 'utf-8'
    assert files.decode('ş'.encode('utf-16')) == files.decode('\ufeffş'.encode()) == 'ş'


def test_a_broken_file_is_explained_in_the_dialog(window, tmp_path):
    path = tmp_path / 'bad.csv'
    path.write_text('a,b\n"1,2\n', encoding='utf-8')

    def act(d):
        ui.click(d, 'Import')
        assert 'There is nothing to import.' in d.error.text()
        d.reject()
    ui.in_dialog(act, lambda: files.import_file(window, path))
    path.write_bytes(b'')
    ui.in_dialog(act, lambda: files.import_file(window, path))
    files.import_file(window, tmp_path / 'none.csv')
    assert 'none.csv' in window.toasts[-1].text


def test_add_to_a_table_conflicts_empty_and_missing(window, tmp_path):
    window.db.run_schema("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT DEFAULT 'none', x TEXT NOT NULL DEFAULT '-')", "INSERT INTO t VALUES (1, 'old', 'x')")
    path = tmp_path / 't.csv'
    path.write_text('ID,Name\n1,new\n2,\n', encoding='utf-8')

    def act(d):
        pick(d, 'csvTarget', 't')
        assert not d.findChild(QLineEdit, 'csvName').isVisible()
        ui.click(d, 'Import')
        assert 'Row 1' in d.error.text() and 'UNIQUE' in d.error.text() and d.isVisible()
        pick(d, 'csvConflict', 'REPLACE')
        pick(d, 'csvEmpty', 'default')
    import_with(window, path, act)
    assert rows(window, 'SELECT * FROM t') == [(1, 'new', '-'), (2, 'none', '-')]
    path.write_text('p,q\n5,6\n', encoding='utf-8')

    def wrong(d):
        pick(d, 'csvTarget', 't')
        ui.click(d, 'Import')
        assert 'The file has 2 columns, but t has 3.' in d.error.text()
        d.reject()
    ui.in_dialog(wrong, lambda: files.import_file(window, path))


def test_excel_and_json(window, tmp_path):
    book = tmp_path / 'book.xlsx'
    book.write_bytes(xlsx.write([('First', ['a'], [(1,)]), ('Second', ['b', 'c'], [(2, 'x'), (3, None)])]))

    def act(d):
        assert d.findChild(QLineEdit, 'csvName').text() == 'First' and d.findChild(QComboBox, 'csvSeparator') is None
        pick(d, 'xlsxSheet', 1)
        ui.shot(d, 'import-xlsx')
    import_with(window, book, act)
    assert rows(window, 'SELECT * FROM Second') == [(2, 'x'), (3, None)]
    data = tmp_path / 'data.json'
    data.write_text(json.dumps({'info': 1, 'list': [{'a': 1, 'b': True, 'c': {'x': [1]}}, {'a': 9007199254740993, 'd': None}]}), encoding='utf-8')
    import_with(window, data)
    assert rows(window, 'SELECT * FROM data') == [(1, 1, '{"x":[1]}', None), (9007199254740993, None, None, None)]
    for text in ('[]', '5', '{"a": 1}', '[1, 2]', '[{"a": NaN}]', 'x', '[' * 100000):
        data.write_text(text, encoding='utf-8')
        files.import_file(window, data)
        assert window.toasts[-1].text.startswith('data.json: ')
    book.write_bytes(b'PK nothing')
    files.import_file(window, book)
    assert 'This is not an .xlsx file.' in window.toasts[-1].text


def test_several_files_and_the_clipboard(window, tmp_path, monkeypatch):
    paths = [tmp_path / 'one.csv', tmp_path / 'two.csv']
    for p in paths:
        p.write_text('a\n1\n', encoding='utf-8')
    monkeypatch.setattr(files.QFileDialog, 'getOpenFileNames', lambda *a, **k: ([str(p) for p in paths], ''))

    def first(d):
        QTimer.singleShot(150, lambda: ui.click(QApplication.activeModalWidget(), 'Import'))
        ui.click(d, 'Import')
    ui.in_dialog(first, lambda: files.import_table(window))
    assert {'one', 'two'} <= set(window.db.table_names())
    QApplication.clipboard().setText('x\ty\n1\t2\n')

    def paste(d):
        area = d.findChild(QPlainTextEdit)
        text = area.toPlainText()
        area.setPlainText(' ')
        ui.click(d, 'Next')
        assert 'nothing to import' in d.error.text()
        area.setPlainText(text)
        QTimer.singleShot(150, lambda: ui.click(QApplication.activeModalWidget(), 'Import'))
        ui.click(d, 'Next')
    ui.in_dialog(paste, lambda: files.import_clipboard(window))
    assert rows(window, 'SELECT x, y FROM clipboard') == [(1, 2)]


def test_reading_in_the_background_keeps_the_window_alive_and_stops(window):
    seen = []

    def slow():
        time.sleep(.6)
        return 7
    QTimer.singleShot(350, lambda: seen.append(window.stop_button.isVisible()))
    assert files.in_background(window, slow) == 7 and seen == [True]
    assert not window.stop_button.isVisible() and QApplication.overrideCursor() is None and not window.running
    QTimer.singleShot(300, window.stop_button.click)
    with pytest.raises(ValueError, match='stopped'):
        files.in_background(window, slow)
    with pytest.raises(ZeroDivisionError):
        files.in_background(window, lambda: 1 / 0)


def test_stop_during_an_import_keeps_older_changes(window):
    db = window.db
    db.run_schema('CREATE TABLE mine(a)')
    QTimer.singleShot(60, window.stop)
    with pytest.raises(ValueError, match='stopped'), files.busy(window, writes=True):
        db.import_rows('big', ['a'], [['1']] * 400000, ['INTEGER'])
    assert 'mine' in db.table_names() and 'big' not in db.table_names() and db.pending and len(db.steps) == 1
    assert 'query' not in vars(db) and db.value('PRAGMA defer_foreign_keys') == 0


def test_sql_file_here_and_in_a_new_database(window, tmp_path):
    path = tmp_path / 'my.script.sql'
    path.write_text("CREATE TABLE made(a); INSERT INTO made VALUES ('ş');", encoding='utf-8-sig')
    ui.in_dialog(lambda d: ui.click(d, 'Import'), lambda: files.run_sql_file(window, path))
    assert rows(window, 'SELECT * FROM made') == [('ş',)] and window.toasts[-1].text == '2 statements from my.script.sql were run.'
    window.db.revert()

    def new(d):
        pick(d, 'sqlTarget', 'new')
        ui.click(d, 'Import')
    ui.in_dialog(new, lambda: files.run_sql_file(window, path))
    assert window.db.name == 'my.script.db' and window.db.table_names() == ['made']
    path.write_text('CREATE TABLE y(a); nonsense;', encoding='utf-8')
    ui.in_dialog(lambda d: ui.click(d, 'Import'), lambda: files.run_sql_file(window, path))
    assert 'Line 1' in window.toasts[-1].text and window.db.table_names() == ['made']


# ---------------------------------------------------------------- export

def test_export_tables(window, target):
    window.db.run_schema('CREATE TABLE "a/b"(x, y)', "INSERT INTO \"a/b\" VALUES (1, 'ş;'), (NULL, '')", 'CREATE TABLE "a?b"(z)')
    window.commit = window.db.commit()

    def one(d):
        ui.shot(d, 'export-csv')
        ui.click(d, 'Select none')
        ui.click(d, 'Export')
        assert 'Tick at least one table.' in d.error.text()
        tick(d, 'a/b')
        pick(d, 'outSeparator', ';')
        ui.click(d, 'Export')
    ui.in_dialog(one, lambda: files.export_tables(window, 'csv'))
    assert (target / 'a_b.csv').read_bytes().decode('utf-8') == '\ufeffx;y\r\n1;"ş;"\r\n;""\r\n'

    def two(d):
        ui.click(d, 'Select none')
        tick(d, 'a/b')
        tick(d, 'a?b')
        ui.click(d, 'Export')
    ui.in_dialog(two, lambda: files.export_tables(window, 'json'))
    with zipfile.ZipFile(target / 'library-json.zip') as z:
        assert z.namelist() == ['a_b.json', 'a_b_2.json'] and json.loads(z.read('a_b.json')) == [{'x': 1, 'y': 'ş;'}, {'x': None, 'y': ''}]
    ui.in_dialog(two, lambda: files.export_tables(window, 'xlsx'))
    assert [s.name for s in xlsx.read((target / 'library.xlsx').read_bytes())] == ['a_b', 'a_b_2']
    assert window.toasts[-1].text == 'Saved to library.xlsx.'


def test_export_sql_and_rows(window, target):
    def act(d):
        ui.click(d, 'Select none')
        tick(d, 'authors')
        pick(d, 'sqlWhat', 'schema')
        pick(d, 'sqlExists', 'drop')
        ui.click(d, 'Export')
    ui.in_dialog(act, lambda: files.export_sql(window))
    text = (target / 'library.sql').read_text(encoding='utf-8')
    assert 'DROP TABLE IF EXISTS "authors";' in text and 'books"' not in text and 'INSERT' not in text
    ui.in_dialog(lambda d: ui.click(d, 'Export'), lambda: files.export_sql(window))
    db = Database()
    db.import_sql((target / 'library.sql').read_text(encoding='utf-8'))
    assert db.value('SELECT count(*) FROM books') == window.db.value('SELECT count(*) FROM books') and len(db.objects()) == len(window.db.objects())
    assert files.export_rows(window, 'csv', 'main.t', ['a'], [(1.5,), (None,)])
    assert (target / 'main.t.csv').read_text(encoding='utf-8-sig') == 'a\n1.5\n\n'
    files.export_rows(window, 'json', 'r', ['a'], [(1,)])
    files.export_rows(window, 'xlsx', 'r', ['a'], [(1,)])
    assert json.loads((target / 'r.json').read_text()) == [{'a': 1}] and xlsx.read((target / 'r.xlsx').read_bytes())[0].rows == [['a'], ['1']]


def test_nothing_is_written_without_a_place(window, monkeypatch):
    monkeypatch.setattr(files.QFileDialog, 'getSaveFileName', lambda *a, **k: ('', ''))
    assert files.save(window, 'x.csv', lambda: pytest.fail('made for nothing')) is False


# ---------------------------------------------------------------- projects

BROWSE = {'table': 'books', 'settings': {'books': {'filters': {'title': 'a'}, 'anywhere': '', 'sort': [{'name': 'title', 'descending': True}], 'hidden': ['id'], 'freeze': 1, 'widths': {'title': 180}, 'formats': {'title': 'upper(%1)'},
                                                   'rules': {}, 'rowid': True, 'viewKey': None, 'encoding': 'windows-1254'}}, 'more': [{'table': 'authors', 'settings': {}}], 'stacked': True}


class Part:
    """A screen that only remembers. The real ones are tested in their own files."""

    def __init__(self, state):
        self.value = state

    def state(self):
        return self.value

    def restore(self, state):
        self.value = state


@pytest.fixture
def screens(window, monkeypatch):
    browse = {**BROWSE, 'settings': {'books': {**BROWSE['settings']['books'], 'encoding': 'cp1254'}}}
    parts = {'execute': Part({'active': 0, 'editors': [{'name': 'SQL 1', 'text': "SELECT 'ş';"}]}), 'browse': Part(browse), 'diagram': Part({'books': [10.0, 20.0]})}
    for name in ('execute', 'browse', 'diagram'):
        for method in ('state', 'restore'):
            monkeypatch.setattr(window.tabs[name], method, getattr(parts[name], method))
    monkeypatch.setattr(window.dock, 'plot', {'x': 'title', 'ys': ['year'], 'type': 'line', 'shape': 'none'}, raising=False)
    return parts


def test_project_has_the_shape_of_the_javascript_version(window, screens, target):
    ui.in_dialog(lambda d: ui.click(d, 'Save'), lambda: files.save_project(window))
    p = json.loads((target / 'library.lbproj').read_text(encoding='utf-8'))
    assert list(p) == ['litebench', 'name', 'data', 'editors', 'browse', 'diagram', 'plot'] and p['litebench'] == 1 and p['name'] == 'library.db'
    assert p['browse'] == BROWSE and p['editors'] == [{'name': 'SQL 1', 'text': "SELECT 'ş';"}] and p['diagram'] == {'books': [10, 20]} and p['plot']['ys'] == ['year']
    before = {k: json.loads(json.dumps(v.value)) for k, v in screens.items()}
    for v in screens.values():
        v.value = None
    plot = dict(window.dock.plot)
    window.dock.plot.update(x='', ys=[], type='bar', shape='circle')
    window.replace(Database)
    files.open_project(window, target / 'library.lbproj')
    assert window.db.value('SELECT count(*) FROM books') and window.toasts[-1].text == 'Project opened.'
    assert {k: v.value for k, v in screens.items()} == before and window.dock.plot == plot


def test_what_a_project_refuses(window, target):
    window.db.run_schema('CREATE TABLE z(a)')

    def pending(d):
        ui.click(d, 'Save')
        assert 'Write or revert the pending changes first.' in d.error.text()
        tick(d, 'Put the database inside the project file', False)
        ui.click(d, 'Save')
    ui.in_dialog(pending, lambda: files.save_project(window))
    assert json.loads((target / 'library.lbproj').read_text(encoding='utf-8'))['data'] is None
    window.db.revert()
    window.password = 'x'

    def encrypted(d):
        ui.click(d, 'Save')
        assert 'An encrypted database is not put into a project file' in d.error.text()
        d.reject()
    ui.in_dialog(encrypted, lambda: files.save_project(window))


def test_damaged_projects_do_no_harm(window, tmp_path):
    path = tmp_path / 'p.lbproj'
    for text in ('x', '[1]', '{}', '[' * 100000):
        path.write_text(text, encoding='utf-8')
        files.open_project(window, path)
        assert 'This is not a LiteBench project.' in window.toasts[-1].text
    path.write_text(json.dumps({'litebench': 1, 'name': 'a.db', 'data': 'eHl6'}), encoding='utf-8')
    files.open_project(window, path)
    assert window.db.name == 'library.db'
    strange = {'litebench': 9, 'name': 'later.db', 'data': None, 'new': 1, 'editors': [5, {}], 'browse': {'table': 7, 'settings': {'books': {'sort': 'x', 'filters': {'a': 1}, 'formats': [], 'rules': {'a': 3}, 'widths': {'a': 'b'}, 'encoding': []}, 'c': None}, 'more': 'abc'},
               'diagram': {'books': [1], 'authors': 'xy', 'loans': [None, 2]}, 'plot': {'x': [], 'ys': 3, 'type': 'pie', 'shape': []}}
    path.write_text(json.dumps(strange), encoding='utf-8')
    files.open_project(window, path)
    assert window.toasts[-1].text == 'Project opened. Now open the database later.db.'
    for name in window.tabs:
        window.show_tab(name)


@pytest.mark.skipif(not shutil.which('node'), reason='needs Node')
def test_the_javascript_version_reads_the_database_of_a_project(window, screens, target):
    ui.in_dialog(lambda d: ui.click(d, 'Save'), lambda: files.save_project(window))
    code = 'const p = JSON.parse(new TextDecoder().decode(require("fs").readFileSync(process.argv[1]))); process.stdout.write(Buffer.from(Uint8Array.from(atob(p.data), c => c.charCodeAt(0))));'
    data = subprocess.run(['node', '-e', code, str(target / 'library.lbproj')], capture_output=True, check=True).stdout
    assert data == window.db.to_bytes() and base64.b64encode(data).decode() == json.load(io.open(target / 'library.lbproj', encoding='utf-8'))['data']


def test_a_project_of_the_real_screens_comes_back(window, target):
    """Whatever screens are there now: what they remember is the same after saving and opening."""
    browse = window.tabs['browse']
    if not hasattr(browse, 'settings'):
        pytest.skip('the screens are not written yet')
    files.restore_project(window, {'browse': BROWSE, 'editors': [{'name': 'mine', 'text': 'SELECT 1'}], 'diagram': {'books': [5, 6]}, 'plot': {'x': 'title', 'ys': ['year'], 'type': 'line'}})
    window.show_tab('browse')
    before = files.project_state(window)
    assert before['browse'] == {**BROWSE, 'settings': {**before['browse']['settings'], **BROWSE['settings']}, 'more': before['browse']['more']} and before['editors'] == [{'name': 'mine', 'text': 'SELECT 1'}]
    assert browse.settings['books']['encoding'] == 'cp1254' and browse.settings['books']['sort'] == [('title', True)]
    ui.in_dialog(lambda d: ui.click(d, 'Save'), lambda: files.save_project(window))
    window.replace(Database)
    files.open_project(window, target / 'library.lbproj')
    assert files.project_state(window) == before and window.dock.plot['ys'] == ['year']
