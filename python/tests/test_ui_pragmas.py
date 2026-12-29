import pytest
from PySide6.QtCore import QPoint, QPointF, Qt
from PySide6.QtGui import QWheelEvent
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QLabel, QTableWidget
from ui import click, close_window, find, open_window, wait


@pytest.fixture
def window():
    w = open_window()
    w.show_tab('pragmas')
    wait()
    yield w
    close_window(w)


def texts(root):
    return [x.text() for x in root.findChildren(QLabel) if x.isVisible()]


def toast(window):
    return window.toasts[-1].text


def type_into(tab, name, text):
    w = tab.inputs[name]
    w.setFocus()
    w.selectAll()
    QTest.keyClicks(w, text)
    QTest.keyClick(w, Qt.Key_Return)
    wait()


def choose(tab, name, value):
    w = tab.inputs[name]
    w.setCurrentIndex(w.findData(value))
    wait()


def test_facts_and_values(window):
    tab = window.tabs['pragmas']
    assert '18 of 4096 bytes' in texts(tab) and '72 KiB' in texts(tab) and 'UTF-8' in texts(tab) and 'none' in texts(tab)
    assert tab.inputs['foreign_keys'].currentData() == '1' and tab.inputs['journal_mode'].currentData() == 'delete' and tab.inputs['user_version'].text() == '0'
    assert all(w.currentIndex() >= 0 for w in tab.inputs.values() if hasattr(w, 'currentIndex'))


def test_change_settings(window):
    tab, db = window.tabs['pragmas'], window.db
    choose(tab, 'foreign_keys', '0')
    assert db.pragma('foreign_keys') == 0 and toast(window) == 'foreign_keys is now 0.'
    type_into(tab, 'user_version', '42')
    assert db.pragma('user_version') == 42 and db.unsaved
    choose(tab, 'auto_vacuum', '1')
    assert db.pragma('auto_vacuum') == 1
    choose(tab, 'journal_mode', 'wal')
    assert db.wal
    choose(tab, 'journal_mode', 'truncate')
    assert toast(window) == 'SQLite keeps journal_mode at delete.' and tab.inputs['journal_mode'].currentData() == 'delete'


def test_page_size(window):
    tab, db = window.tabs['pragmas'], window.db
    choose(tab, 'page_size', '8192')
    assert db.pragma('page_size') == 8192 and any('of 8192 bytes' in t for t in texts(tab)) and db.value('SELECT count(*) FROM loans') == 420
    window.show_tab('structure')
    assert window.tabs['structure'].objects


def test_like_is_read_from_its_effect(window):
    tab = window.tabs['pragmas']
    choose(tab, 'case_sensitive_like', '1')
    assert window.db.value("SELECT 'a' LIKE 'A'") == 0
    window.db.query('PRAGMA case_sensitive_like = 0')
    tab.refresh()
    assert tab.inputs['case_sensitive_like'].currentData() == '0'


@pytest.mark.parametrize('text', ['x', '', '3000000000', '1.5'])
def test_wrong_numbers(window, text):
    tab = window.tabs['pragmas']
    if text:
        type_into(tab, 'user_version', text)
    else:
        tab.inputs['user_version'].clear()
        tab.inputs['user_version'].editingFinished.emit()
    assert toast(window).startswith('Enter a whole number from -2147483648 to 2147483647.') and tab.inputs['user_version'].text() == '0' and not window.db.unsaved


def test_large_numbers(window):
    type_into(window.tabs['pragmas'], 'max_page_count', '4000000000')
    assert window.db.pragma('max_page_count') == 4000000000


def test_locked_while_changes_are_pending(window):
    tab, notice = window.tabs['pragmas'], 'Write or revert the pending changes to edit these settings.'
    assert notice not in texts(tab)
    window.db.run_schema('CREATE TABLE t (a)')
    window.changed(True)
    assert notice in texts(tab) and not any(w.isEnabled() for w in tab.inputs.values()) and not find(tab, 'Compact Database').isEnabled()
    window.undo()
    assert notice not in texts(tab) and all(w.isEnabled() for w in tab.inputs.values())


def test_the_wheel_changes_nothing(window):
    w = window.tabs['pragmas'].inputs['page_size']
    centre = QPointF(w.rect().center())
    QApplication.sendEvent(w, QWheelEvent(centre, w.mapToGlobal(centre), QPoint(), QPoint(0, -120), Qt.NoButton, Qt.NoModifier, Qt.NoScrollPhase, False))
    assert w.currentData() == '4096'


def test_checks(window):
    tab = window.tabs['pragmas']
    for name, good in (('Integrity Check', 'Integrity check: ok.'), ('Quick Check', 'Quick check: ok.'), ('Foreign-Key Check', 'Every foreign key points to an existing row.'), ('Optimize', 'SQLite optimized what it found useful.')):
        click(tab, name)
        assert good in texts(tab)
    window.db.set_pragma('foreign_keys', 0)
    window.db.query('UPDATE loans SET book_id = 999 WHERE id < 4')
    click(tab, 'Foreign-Key Check')
    table = tab.result.findChild(QTableWidget)
    assert '3 problems found.' in texts(tab) and table.rowCount() == 3 and table.item(0, 0).text() == 'loans'


def test_analyze_and_compact(window):
    tab = window.tabs['pragmas']
    click(tab, 'Analyze')
    assert window.db.value('SELECT count(*) FROM sqlite_stat1') and window.db.pending
    window.db.commit()
    window.db.run_schema('DELETE FROM loans')
    window.db.commit()
    window.changed(True)
    click(tab, 'Compact Database')
    assert toast(window).startswith('Compacted from ') and toast(window).endswith(' KiB.') and window.db.pragma('freelist_count') == 0


def test_everything_fits_a_small_window(window):
    window.resize(980, 520)
    wait()
    tab = window.tabs['pragmas']
    assert all(w.mapTo(tab, QPoint(w.width(), 0)).x() <= tab.width() for w in tab.inputs.values())
