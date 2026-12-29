"""The record form: fields, saving, foreign keys, dates, walking through the rows."""
from datetime import date

import pytest
import ui
from litebench.core.database import Database
from litebench.core.sqltext import split_statements
from litebench.ui import form
from litebench.ui.form import MISSING, Form
from PySide6.QtCore import QDate, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QCalendarWidget

BIG = 9007199254740993                          # one more than a float can hold


@pytest.fixture
def window():
    w = ui.open_window(filterDelay=0)
    Form.show_sql = False
    w.open_table('members')
    yield w
    ui.close_window(w)


def script(w, sql):
    for s in split_statements(sql):
        w.db.execute(s)
    w.changed(True)


def data(w):
    return w.tabs['browse'].active


def f(d, name):
    return next(x for x in d.fields if x.c.name == name)


def write(field, text):
    """Replaces what stands in a field, with the keyboard."""
    field.input.setFocus()
    field.input.selectAll()
    QTest.keyClick(field.input, Qt.Key_Delete)
    ui.type_text(field.input, text)


def in_front(act):
    def run(d):
        d.activateWindow()                      # nobody else does that without a screen
        ui.wait()
        try:
            act(d)
            assert not d.isVisible(), f'the form is still open: {d.error.text()}'
        except BaseException:
            d.fields = []                       # otherwise closing it asks about the edits, and the test never ends
            raise
    return run


def edit(w, act, r=0, c=0):
    data(w).grid.select(r, c)
    return ui.in_dialog(in_front(act), lambda: form.edit(data(w)))


def create(w, act):
    return ui.in_dialog(in_front(act), lambda: form.create(data(w)))


def test_edits_one_record_in_one_step(window):
    db = window.db

    def act(d):
        assert d.windowTitle() == 'Edit record in members' and d.place.text() == 'Row 3 of 60' and QApplication.focusWidget() is f(d, 'name').input
        assert not f(d, 'name').property('edited') and not d.dirty
        write(f(d, 'name'), 'Göktuğ')
        write(f(d, 'department'), 'Law')
        assert f(d, 'name').property('edited') and d.dirty
        ui.click(d, 'Show the SQL')
        ui.shot(d, 'form')
        assert "'Göktuğ', \"department\" = 'Law' WHERE" in d.preview.layout().itemAt(0).widget().toPlainText()
        ui.click(d, 'Save')
    edit(window, act, 2, 1)
    assert db.query('SELECT name, department FROM members WHERE id = 3').rows == [('Göktuğ', 'Law')] and len(db.steps) == 1
    assert data(window).grid.cell == (2, 1) and data(window).grid.value(2, 1) == 'Göktuğ' and window.write_button.isEnabled()
    window.undo()
    assert db.value('SELECT name FROM members WHERE id = 3') != 'Göktuğ'


def test_null_empty_text_and_back(window):
    def act(d):
        phone = f(d, 'phone')
        old = phone.input.text()
        phone.none.click()
        assert phone.value is None and phone.input.text() == '' and phone.input.placeholderText() == 'NULL' and phone.none.isChecked()
        phone.empty.click()
        assert phone.value == '' and phone.empty.isChecked() and not phone.none.isChecked() and phone.input.placeholderText() == 'empty text'
        phone.empty.click()
        assert phone.input.text() == old and not phone.changed
        assert f(d, 'name').none is None and f(d, 'id').none is None        # NOT NULL, and given by SQLite
        write(phone, '')
        assert phone.value == ''
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.value('SELECT phone FROM members WHERE id = 1') == ''


def test_errors_stay_in_the_form(window):
    script(window, "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT NOT NULL UNIQUE, n INTEGER CHECK (n > 0)); INSERT INTO t VALUES (1, 'x', 1), (2, 'y', 2)")
    window.open_table('t')
    steps = len(window.db.steps)

    def act(d):
        write(f(d, 'a'), 'y')
        write(f(d, 'n'), '1,5')
        ui.click(d, 'Save')
        assert d.error.isVisible() and 'Write decimals with a point' in d.error.text() and f(d, 'n').input.property('invalid') and QApplication.focusWidget() is f(d, 'n').input
        write(f(d, 'n'), '7')
        assert not f(d, 'n').input.property('invalid')
        ui.click(d, 'Save')
        assert 'Another row already has this value in t.a' in d.error.text() and f(d, 'a').input.text() == 'y' and f(d, 'a').input.property('invalid')
        ui.shot(d, 'form-error')
        write(f(d, 'a'), 'z')
        write(f(d, 'n'), '-1')
        ui.click(d, 'Save')
        assert 'CHECK' in d.error.text() and 'rule' in d.error.text()
        write(f(d, 'n'), str(BIG))
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.query('SELECT a, n FROM t WHERE id = 1').rows == [('z', BIG)] and len(window.db.steps) == steps + 1


def test_new_records(window):
    db = window.db

    def act(d):
        assert d.windowTitle() == 'New record in members' and f(d, 'id').input.placeholderText() == 'automatic' and f(d, 'joined').input.placeholderText() == 'default: CURRENT_DATE'
        ui.shot(d, 'form-new')
        ui.click(d, 'Insert')
        assert 'members.name needs a value' in d.error.text()
        write(f(d, 'name'), 'One')
        ui.click(d, 'Insert and add another')
        assert d.isVisible() and d.place.text() == '1 record added.' and f(d, 'name').value is MISSING and f(d, 'name').input.text() == ''
        write(f(d, 'name'), 'Two')
        QTest.keyClick(f(d, 'name').input, Qt.Key_Return)
    create(window, act)
    assert db.query('SELECT name, phone, length(joined) FROM members WHERE id > 60').rows == [('One', None, 10), ('Two', None, 10)] and len(db.steps) == 2
    assert data(window).page.total == 62


def test_foreign_keys_are_chosen_by_name(window):
    window.open_table('loans')
    db = window.db
    book = db.value('SELECT book_id FROM loans WHERE id = 1')

    def act(d):
        x = f(d, 'book_id')
        assert x.input.text() == db.value('SELECT title FROM books WHERE id = ?', [book]) and x.key.text() == str(book)
        QTest.mouseClick(x.input, Qt.LeftButton)
        assert d.list.isVisible() and d.list.list.count() == min(50, db.value('SELECT count(*) FROM books'))
        ui.shot(d, 'form-link')
        QTest.keyClick(x.input, Qt.Key_Escape)
        assert not d.list.isVisible() and d.isVisible()
        x = f(d, 'member_id')
        write(x, 'yildiz')                      # accents do not matter
        ui.wait(180)
        assert d.list.isVisible() and all('Yıldız' in name for _, name in x.rows) and d.list.active == 0
        QTest.keyClick(x.input, Qt.Key_Down)
        wanted = x.rows[1][0]
        QTest.keyClick(x.input, Qt.Key_Return)
        assert x.value == wanted and x.key.text() == str(wanted) and d.isVisible()
        write(x, 'nobody')
        ui.click(d, 'Save')
        assert d.isVisible() and 'member_id: Choose a row of members from the list.' in d.error.text()
        write(x, '7')                           # a key is enough
        ui.click(d, 'Save')
    edit(window, act)
    assert db.value('SELECT member_id FROM loans WHERE id = 1') == 7 and len(db.steps) == 1


def test_a_click_in_the_list_and_null(window):
    script(window, """CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO a VALUES (1, 'Ada'), (2, '<b>Ece</b>');
        CREATE TABLE b (id INTEGER PRIMARY KEY, a INTEGER REFERENCES a, x INTEGER REFERENCES a); INSERT INTO b VALUES (1, NULL, NULL)""")
    window.open_table('b')

    def act(d):
        x = f(d, 'a')
        assert x.input.placeholderText() == 'NULL' and x.none.isChecked()
        QTest.mouseClick(x.input, Qt.LeftButton)
        items = d.list.list
        QTest.mouseClick(items.viewport(), Qt.LeftButton, Qt.NoModifier, items.visualItemRect(items.item(1 if items.item(1).text().startswith('<') else 0)).center())
        assert x.value == 2 and x.input.text() == '<b>Ece</b>' and not d.list.isVisible()
        write(f(d, 'x'), 'ada')
        f(d, 'a').input.setFocus()              # leaving the field settles it
        assert f(d, 'x').value == 1 and f(d, 'x').key.text() == '1'
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.query('SELECT a, x FROM b').rows == [(2, 1)]
    edit(window, lambda d: (f(d, 'a').none.click(), ui.click(d, 'Save')))
    assert window.db.query('SELECT a, x FROM b').rows == [(None, 1)]


def test_dates(window):
    script(window, "CREATE TABLE t (id INTEGER PRIMARY KEY, d DATE, at DATETIME); INSERT INTO t VALUES (1, '2026-01-31', '2026-01-31T10:20')")
    window.open_table('t')

    def act(d):
        day, at = f(d, 'd'), f(d, 'at')
        write(day, '2026-02-3')
        ui.click(d, 'Save')
        assert 'd: This date is not complete.' in d.error.text()
        ui.click(day, 'Calendar')
        popup = day.popup
        calendar = popup.findChild(QCalendarWidget)
        ui.shot(popup, 'form-calendar')
        calendar.clicked.emit(QDate(2026, 2, 28))
        assert day.value == day.input.text() == '2026-02-28'
        ui.click(day, 'Today')
        assert day.value == date.today().isoformat()
        ui.click(at, 'Calendar')
        assert at.popup.findChild(QCalendarWidget).selectedDate() == QDate(2026, 1, 31)
        at.popup.findChild(QCalendarWidget).activated.emit(QDate(2025, 12, 1))
        assert at.value == '2025-12-01T10:20'
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.query('SELECT d, at FROM t').rows == [(date.today().isoformat(), '2025-12-01T10:20')]


def test_check_boxes_long_text_numbers_and_generated_columns(window):
    script(window, f"""CREATE TABLE t (id INTEGER PRIMARY KEY, done BOOLEAN, note TEXT, n INTEGER, any, twice GENERATED ALWAYS AS (n * 2));
        INSERT INTO t VALUES (1, NULL, 'a' || char(13, 10) || 'b', {BIG}, 5)""")
    window.open_table('t')

    def act(d):
        assert [type(x).__name__ for x in d.fields] == ['NumberField', 'BoolField', 'LongField', 'NumberField', 'NumberField', 'NumberField']
        done, note = f(d, 'done'), f(d, 'note')
        assert f(d, 'n').input.text() == str(BIG) and f(d, 'twice').input.isReadOnly() and not d.dirty
        assert done.input.checkState() == Qt.PartiallyChecked and done.input.text() == 'No value'
        done.input.click()
        assert done.value == 1 and done.input.text() == 'Yes (1)'
        done.input.click()
        assert done.value == 0 and done.input.text() == 'No (0)'
        note.input.setPlainText('a\nbc')
        write(f(d, 'any'), '6')
        ui.shot(d, 'form-kinds')
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.query('SELECT done, note, n, any, typeof(any) FROM t').rows == [(0, 'a\r\nbc', BIG, 6, 'integer')]


def test_blobs(window, tmp_path, monkeypatch):
    path = tmp_path / 'x.bin'
    path.write_bytes(b'\x00\x01' * 50)
    monkeypatch.setattr(form.QFileDialog, 'getOpenFileName', lambda *a: (str(path), ''))

    def act(d):
        x = f(d, 'avatar')
        assert x.picture.isVisible() and x.size_text.text().startswith('BLOB, ')
        ui.click(x, 'Load file')
        assert not x.picture.isVisible() and x.size_text.text() == 'BLOB, 100 bytes'
        ui.click(d, 'Show the SQL')
        assert "...'" in d.preview.layout().itemAt(0).widget().toPlainText()
        ui.click(d, 'Save')
    edit(window, act)
    assert window.db.value('SELECT avatar FROM members WHERE id = 1') == path.read_bytes()
    edit(window, lambda d: (monkeypatch.setattr(form.QFileDialog, 'getOpenFileName', lambda *a: (str(tmp_path / 'none'), '')), ui.click(d, 'Load file'), d.error.isVisible() or 1 / 0, ui.click(d, 'Open in Edit Cell')))
    assert data(window).grid.cell == (0, 5) and window.dock.current == 'cell' and window.focusWidget().objectName() == 'cellText'


def test_walks_over_page_borders_in_filter_and_order(window):
    window.prefs['pageSize'] = 10
    w = data(window)
    w.s['filters'], w.s['sort'] = {'id': '>5'}, [('name', False), ('id', True)]
    w.load(True)
    order = [r[0] for r in window.db.query('SELECT id FROM members WHERE id > 5 ORDER BY name, id DESC').rows]

    def act(d):
        assert not d.back.isEnabled()
        seen = [d.key[0]]
        for _ in range(12):
            ui.click(d, 'Next')
            seen.append(d.key[0])
        assert seen == order[:13] and w.offset == 10 and w.grid.cell[0] == 2 and d.place.text() == 'Row 13 of 55' and QApplication.focusWidget() is d.next
        for _ in range(5):
            ui.click(d, 'Previous')
        assert d.key[0] == order[7] and w.offset == 0
        d.reject()
    edit(window, act)


def test_leaving_with_unsaved_edits(window):
    w = data(window)
    w.s['sort'] = [('name', False)]
    w.load(True)
    second, third = w.page.rows[1], w.page.rows[2]

    def act(d):
        write(f(d, 'name'), 'zzz')
        ui.in_dialog(lambda q: ui.click(q, 'Cancel'), lambda: ui.click(d, 'Next'))
        assert f(d, 'name').input.text() == 'zzz' and d.at == 0
        ui.in_dialog(lambda q: ui.click(q, 'Discard edits'), lambda: ui.click(d, 'Next'))
        assert f(d, 'name').input.text() == second[1] and not window.db.steps
        write(f(d, 'name'), 'zzz')              # this row moves to the end, and Next still means the row that came after it
        ui.in_dialog(lambda q: ui.click(q, 'Save'), lambda: ui.click(d, 'Next'))
        assert d.key[0] == third[0] and d.at == 1 and len(window.db.steps) == 1
        write(f(d, 'name'), 'x')
        ui.in_dialog(lambda q: ui.click(q, 'Cancel'), lambda: QTest.keyClick(f(d, 'name').input, Qt.Key_Escape))
        assert d.isVisible()
        ui.in_dialog(lambda q: ui.click(q, 'Discard edits'), lambda: QTest.keyClick(f(d, 'name').input, Qt.Key_Escape))
        assert not d.isVisible()
    edit(window, act)
    assert window.db.value('SELECT name FROM members WHERE id = ?', [second[0]]) == 'zzz' and len(window.db.steps) == 1


def test_the_saved_row_is_found_on_another_page(window):
    window.prefs['pageSize'] = 10
    script(window, '''CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); CREATE INDEX by_name ON t (name);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60) INSERT INTO t SELECT i, 100 - i FROM n''')
    window.open_table('t')
    w = data(window)
    edit(window, lambda d: (write(f(d, 'id'), '999'), ui.click(d, 'Save')))
    assert w.page.keys[w.grid.cell[0]] == (999,) and w.offset == 50
    w.s['filters'] = {'id': '=999'}
    w.offset = 0
    w.load(True)
    edit(window, lambda d: (write(f(d, 'id'), '998'), ui.in_dialog(lambda q: ui.click(q, 'Save'), d.reject)))      # it does not fit the filter any more
    assert w.page.total == 0


def test_views_and_read_only_databases(window):
    script(window, 'CREATE VIEW v AS SELECT name, joined FROM members')
    window.open_table('v')

    def act(d):
        assert d.windowTitle() == 'Record in v' and all(x.locked and x.input.isReadOnly() for x in d.fields) and not d.sql_button.isVisible()
        first = f(d, 'name').input.text()
        ui.click(d, 'Next')
        assert f(d, 'name').input.text() != first
        ui.shot(d, 'form-view')
        ui.click(d, 'Done')
    edit(window, act)
    window.db.commit()
    window.db.unsaved = False
    bytes_ = window.db.to_bytes()
    window.replace(lambda: Database(bytes_, 'x.db', read_only=True))
    window.open_table('loans')

    def look(d):
        QTest.mouseClick(f(d, 'book_id').input, Qt.LeftButton)
        assert not d.list.isVisible() and f(d, 'book_id').key.text()
        QTest.keyClick(d, Qt.Key_Escape)
    edit(window, look)
    form.create(data(window))                   # nothing happens
    data(window).grid.clearSelection()


def test_narrow_and_dark(window):
    window.toggle_theme()

    def act(d):
        ui.shot(d, 'form-dark')
        ui.click(f(d, 'joined'), 'Calendar')
        ui.shot(f(d, 'joined').popup, 'form-calendar-dark')
        f(d, 'joined').popup.close()
        d.resize(430, 480)
        ui.wait()
        assert d.two is False and d.grid_widget.width() <= d.area.viewport().width()
        ui.shot(d, 'form-narrow')
        d.reject()
    edit(window, act)
    window.toggle_theme()
