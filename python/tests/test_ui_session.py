"""The session comes back at the next start, and the command palette."""
import pytest
import ui
from PySide6.QtCore import Qt
from PySide6.QtTest import QTest

from litebench.core.sqltext import split_statements
from litebench.ui import palette


def again(window, home):
    window.session.save_now()
    ui.close_window(window)
    return ui.open_window(home=home)


@pytest.fixture
def home(tmp_path):
    return tmp_path / 'home'


@pytest.fixture
def start(home):
    home.mkdir()
    windows = []

    def go():
        if windows:
            ui.close_window(windows.pop())
        windows.append(ui.open_window(home=home))
        return windows[-1]
    yield go
    ui.close_window(windows.pop())


def test_untouched_sample_leaves_no_session(start):
    start()
    w = start()
    assert w.session.bar is None and w.db.name == 'library.db'


def test_pending_changes_filters_and_tab_come_back(start):
    w = start()
    w.open_table('loans', {'fine': '>10'})
    w.db.update_cell(w.db.describe('members'), [1], 'name', 'Göktuğ')
    w.db.run_schema('CREATE TABLE extra(a)')
    w.changed(True)
    w = start()
    assert w.db.pending and [s.label for s in w.db.steps][0].startswith('Edit name') and w.db.value('SELECT name FROM members WHERE id = 1') == 'Göktuğ'
    assert w.session.bar.isVisible() and '2 pending changes are back too' in w.session.bar.findChild(type(w.file_name)).text()
    assert w.tab.id == 'browse' and w.tab.table == 'loans' and w.tab.active.s['filters'] == {'fine': '>10'} and w.tab.page.total < 420
    ui.shot(w, 'session')
    w.undo(2)
    assert w.db.value('SELECT name FROM members WHERE id = 1') == 'Burak Aydın' and not w.db.pending


def test_the_link_to_the_file_is_kept_unless_the_file_changed(start, tmp_path):
    w = start()
    path = tmp_path / 'a.db'
    path.write_bytes(w.db.to_bytes())
    w.open_file(path)
    w.db.run_schema('CREATE TABLE one(a)')
    w.changed(True)
    w = start()
    assert w.path == path.resolve()
    w.write()
    assert not w.dirty and b'CREATE TABLE one' in path.read_bytes()
    w.db.run_schema('CREATE TABLE two(a)')
    w.changed(True)
    w.session.save_now()
    path.write_bytes(path.read_bytes())                     # somebody else writes the file
    __import__('os').utime(path, (1, 1))
    w = start()
    assert w.path is None and 'a.db has changed' in w.session.bar.findChild(type(w.file_name)).text()


def test_forget_and_encrypted(start, home):
    w = start()
    w.db.run_schema('CREATE TABLE secret(a)')
    w.changed(True)
    w.session.save_now()
    assert w.session.keeps()
    w.db.commit()
    w.password = 'x'
    w.changed(True)
    assert not w.session.keeps() and not any(b'CREATE TABLE secret' in f.read_bytes() for f in (home / 'session').rglob('*') if f.is_file() and f.stat().st_size)
    w = start()
    assert w.session.bar is None and 'secret' not in w.db.table_names()


def test_restart_for_another_language_keeps_the_work(start, monkeypatch):
    from litebench.core import i18n
    from litebench.ui import app
    started = []
    monkeypatch.setattr(app.QProcess, 'startDetached', lambda *a: started.append(a))
    w = start()
    w.db.update_cell(w.db.describe('members'), [1], 'name', 'x')
    w.changed()
    ui.in_dialog(lambda d: ui.click(d, 'Restart'), lambda: w.set_language('tr'))
    try:
        assert started and not w.isVisible()
        w = start()
        assert w.db.pending and w.tabs['browse'].title == 'Verilere Göz At'
        ui.shot(w, 'session-tr')
    finally:
        i18n.use('en')


def lines(p):
    return [p.list.item(i).text() for i in range(p.list.count())]


def test_palette_finds_and_runs(start):
    w = start()
    w.open_palette()
    p = w.palette_
    assert 'Tab › Browse Data' in lines(p)
    for text, want in [('csv exp', 'Export › Tables as CSV'), ('prefer', 'Database › Preferences'), ('dark', 'Dark mode'), ('dup row', 'Browse Data › Record › Duplicate row'), ('data qual', 'Tools › Data quality'), ('browse books', 'Table › Browse books')]:
        p.input.setText(text)
        assert want in lines(p)[:3], (text, lines(p)[:5])
    ui.shot(p, 'palette')
    p.input.setText('structure loans')
    QTest.keyClick(p.input, Qt.Key_Return)
    ui.wait(60)
    assert w.tab.id == 'structure' and w.prefs['commands'] == ['Table › Structure of loans']
    w.db.execute(split_statements('CREATE TABLE "Yaşar & Co"(a)')[0])
    w.changed(True)
    w.open_palette()
    w.palette_.input.setText('yasar')
    assert 'Table › Browse Yaşar & Co' in lines(w.palette_)
    w.palette_.input.setText('undo')
    w.palette_.choose()
    ui.wait(60)
    assert not w.db.pending
    w.open_palette()
    w.palette_.input.setText('write changes')
    w.palette_.choose()
    assert 'No changes to write' in w.palette_.hint.text()
    w.palette_.close()


def test_every_command_of_the_palette_can_be_collected(start):
    items = palette.collect(start())
    keys = [i.key for i in items]
    assert len(keys) > 110 and len(set(keys)) == len(keys), sorted(k for k in keys if keys.count(k) > 1)


def test_palette_opens_an_exercise(start):
    w = start()
    w.open_palette()
    w.palette_.input.setText('no phone number')
    w.palette_.choose()
    ui.wait(100)
    assert w.tab.id == 'tools' and w.tab.current == 'practice' and '4. No phone number' in ' '.join(x.text() for x in w.tab.findChildren(type(w.file_name)) if x.isVisible())
