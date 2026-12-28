"""Browse Data: filters, sorting, editing, formats, foreign keys, several windows."""
import re

import pytest
import ui
from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QLineEdit

from litebench.core.sqltext import split_statements
from litebench.ui import browse


@pytest.fixture
def window():
    w = ui.open_window(filterDelay=0)
    w.open_table('members')
    yield w
    ui.close_window(w)


def shown(w):
    return [r[1] for r in w.tabs['browse'].page.rows]


def test_shows_rows_pages_and_goes_to_a_row(window):
    t = window.tabs['browse']
    assert len(t.page.rows) == 60 and t.grid.columns[0].pk
    window.open_table('loans')
    assert len(t.grid.rows) == 200 and '1–200' in ' '.join(x.text() for x in t.active.pages.findChildren(browse.label('').__class__))
    ui.click(window, 'Next page')
    assert t.page.rows[0][0] == 201
    t.active.go_to(415)
    assert t.grid.value(*t.grid.cell) == 415
    ui.shot(window, 'browse')


def test_filters(window):
    t = window.tabs['browse']
    box = t.grid.horizontalHeader().boxes[1]
    ui.type_text(box, 'öztürk')
    ui.wait(60)
    assert t.page.total == 6 and all('Öztürk' in n for n in shown(window)) and box is t.grid.horizontalHeader().boxes[1]
    ui.click(window, 'Clear Filters')
    assert t.page.total == 60
    ui.type_text(t.active.anywhere, 'biology')
    ui.wait(60)
    assert t.page.total == 10


def test_sorting(window):
    t = window.tabs['browse']
    t.active._sort(2, False)
    t.active._sort(1, True)
    assert t.active.s['sort'] == [('department', False), ('name', False)] and t.grid.arrow('name') == ' ▲2'
    t.active._sort(1, True)
    t.active._sort(1, True)
    assert t.active.s['sort'] == [('department', False)] and t.page.rows[0][2] == 'Architecture'


def test_edit_by_keyboard_copy_paste_and_delete(window):
    t, db = window.tabs['browse'], window.db
    t.grid.select(0, 1)
    t.grid.setFocus()
    QTest.keyClick(t.grid, Qt.Key_Return)
    editor = t.grid.findChild(QLineEdit, options=Qt.FindChildrenRecursively) and QApplication.focusWidget()
    assert isinstance(editor, QLineEdit)
    editor.setText('Göktuğ')
    QTest.keyClick(editor, Qt.Key_Return)
    ui.wait(200)
    assert db.value('SELECT name FROM members WHERE id = 1') == 'Göktuğ' and len(db.steps) == 1
    t.grid.select_block(0, 1, 1, 2)
    QTest.keyClick(t.grid, Qt.Key_C, Qt.ControlModifier)
    assert QApplication.clipboard().text().startswith('Göktuğ\t')
    t.grid.select(4, 1)
    QTest.keyClick(t.grid, Qt.Key_V, Qt.ControlModifier)
    assert db.value('SELECT name FROM members WHERE id = 5') == 'Göktuğ' and len(db.steps) == 2
    t.grid.select(0, 3)
    QTest.keyClick(t.grid, Qt.Key_Delete)
    assert db.value('SELECT phone FROM members WHERE id = 1') is None
    assert 'INSERT INTO "members" ("phone") VALUES (NULL);' == t.grid.selection_text('insert')


def test_records(window):
    t, db = window.tabs['browse'], window.db
    t.grid.select(0, 0)
    ui.choose(window, 'Record', 'Duplicate row')
    assert db.value('SELECT count(*) FROM members') == 61
    t.grid.select(0, 0)
    ui.click(window, 'Delete Record')
    assert db.value('SELECT count(*) FROM members WHERE id = 1') == 0 and 'Undo' in window.toasts[-1].text


def test_foreign_keys_both_ways(window):
    t = window.tabs['browse']
    window.open_table('loans')
    assert t.grid.columns[1].fk == 'books'
    t.active.follow(0, 1)
    assert t.table == 'books' and t.page.total == 1
    t.grid.select(0, 0)
    ui.in_dialog(lambda d: next(b for b in d.findChildren(browse.button('', lambda: 0).__class__) if 'loans.book_id' in b.text()).click(), t.active.referring)
    assert t.table == 'loans' and t.page.total > 0


def test_find_and_replace(window):
    t, w = window.tabs['browse'], window.tabs['browse'].active
    assert w.find_next(re.compile('Yıldız'), False) and 'Yıldız' in t.grid.value(*t.grid.cell)
    first = t.grid.cell
    w.find_next(re.compile('Yıldız'), False)
    assert t.grid.cell != first
    n = window.db.value("SELECT count(*) FROM members WHERE name LIKE '%Kaya'")
    w.find.text.setText('kaya')
    w.find.run(2, 'KAYA')
    assert window.db.value("SELECT count(*) FROM members WHERE name GLOB '*KAYA'") == n > 0 and len(window.db.steps) == 1


def test_formats_rules_hidden_and_frozen_columns(window):
    t = window.tabs['browse']
    window.open_table('loans')
    s = t.active.s
    s['formats']['fine'], s['rules']['fine'] = "printf('%.2f', %1)", [{'when': '>10', 'background': '#ff0000', 'bold': True}]
    s['hidden'], s['freeze'], s['rowid'] = ['returned_on'], 2, True
    t.active.load(True)
    names = [c.name for c in t.grid.columns]
    assert names == ['rowid', 'id', 'book_id', 'member_id', 'loaned_on', 'fine'] and t.grid.model_.text(5, 5) == '17.50' and t.grid.frozen.isVisible()
    assert t.grid.model_.data(t.grid.model_.index(5, 5), Qt.BackgroundRole).name() == '#ff0000' and t.grid.model_.data(t.grid.model_.index(0, 5), Qt.BackgroundRole) is None
    ui.shot(window, 'browse-formats')
    assert t.active.visible()[1][5][-1] == '17.50'
    again = t.state()
    t.restore(again)
    t.refresh()
    assert [c.name for c in t.grid.columns] == names and t.state() == again


def test_dialogs(window):
    w = window.tabs['browse'].active

    def bad(d):
        d.findChild(QLineEdit, 'formatSql').setText('nonsense(%1)')
        ui.click(d, 'OK')
        assert d.isVisible() and 'nonsense' in d.error.text()
        d.findChild(QLineEdit, 'formatSql').setText('upper(%1)')
        ui.click(d, 'OK')
    ui.in_dialog(bad, lambda: w.format_dialog('name'))
    assert window.tabs['browse'].grid.model_.text(0, 1).startswith('BURAK')
    ui.in_dialog(lambda d: (ui.shot(d, 'browse-rules'), ui.click(d, 'Add rule'), ui.click(d, 'OK')), lambda: w.rules_dialog('name'))
    assert len(w.s['rules']['name']) == 2
    w.s['filters'] = {'department': '=History', 'name': "a?'"}
    w.load(True)
    ui.in_dialog(lambda d: (d.findChild(QLineEdit, 'viewName').setText('v'), ui.click(d, 'Save')), w.save_view)
    assert "'%a?''%'" in window.db.value("SELECT sql FROM sqlite_master WHERE name = 'v'") and window.db.value('SELECT count(*) FROM v') == 0


def test_text_encoding(window):
    window.db.execute(split_statements("CREATE TABLE old(t TEXT); ")[0])
    window.db.change(lambda: window.db.query("INSERT INTO old VALUES (CAST(x'FE656B6572' AS TEXT))"))
    window.changed(True)
    window.open_table('old')
    w = window.tabs['browse'].active
    w._set('encoding', 'cp1254')
    assert w.grid.model_.text(0, 0) == 'şeker'


def test_several_windows(window):
    t = window.tabs['browse']
    ui.choose(window, 'View', 'New data window')
    assert len(t.windows) == 2 and t.active is t.windows[1] and t.table == 'members'
    t.active._chosen('books')
    t.active.s['filters'] = {'genre': 'Satire'}
    t.active.load(True)
    assert t.windows[0].table == 'members' and t.windows[0].page.total == 60 and t.page.total == 2
    ui.shot(window, 'browse-two')
    state = t.state()
    ui.find(window, 'Close this window').click()
    assert len(t.windows) == 1 and t.table == 'members'
    t.restore(state)
    t.refresh()
    assert len(t.windows) == 2 and t.windows[1].page.total == 2
    window.replace(window.sample)
    assert len(t.windows) == 1


def test_empty_database_and_read_only(window):
    from litebench.core.database import Database
    data = window.db.to_bytes()
    window.replace(Database)
    w = window.tabs['browse'].active
    window.show_tab('browse')
    assert w.nothing.isVisible() and not w.add_button.isEnabled()
    window.replace(lambda: Database(data, 'x.db', read_only=True))
    assert not w.add_button.isEnabled() and not w.can_edit(1) and 'read-only' in window.toasts[-1].text
