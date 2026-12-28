"""SQL practice: the student, the teacher who makes a set, the results of a class."""
import csv
import io
import json
import sqlite3

import pytest
import ui
from PySide6.QtCore import Qt, QTimer
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QCheckBox, QComboBox, QLabel, QLineEdit, QPlainTextEdit, QTableWidget

from litebench.core import practice as rules
from litebench.core import practiceset
from litebench.core.database import Database
from litebench.ui import practice

ENDLESS = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n'


@pytest.fixture
def window():
    w = ui.open_window()
    yield w
    ui.close_window(w)


@pytest.fixture
def school(tmp_path):
    db = Database()
    db.import_sql('''CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT NOT NULL);
        CREATE TABLE pupil (id INTEGER PRIMARY KEY, name TEXT NOT NULL, points INTEGER CHECK (points BETWEEN 0 AND 100), class_id INTEGER NOT NULL REFERENCES class (id));'''
                  + ''.join(f"INSERT INTO class VALUES ({i}, 'Room {i}');" for i in range(1, 5))
                  + ''.join(f"INSERT INTO pupil VALUES ({i}, '{'<b>Pupil 1</b>' if i == 1 else f'Pupil {i}'}', {i * 37 % 101}, {1 + i * 3 % 4});" for i in range(1, 25)))
    db.commit()
    path = tmp_path / 'school.db'
    path.write_bytes(db.to_bytes())
    return path


def exercise(title, task, solution, **k):
    return rules.Exercise(practiceset.new_id('e'), title, task, solution, change=practiceset.changes(solution), **k)


@pytest.fixture
def set_file(tmp_path, school):
    data = school.read_bytes()
    exercises = [exercise('Many points', 'Who has more than 60 points?', 'SELECT name, points FROM pupil WHERE points > 60', level='Pupils', columns=['name of the pupil', 'points']),
                 exercise('Move to class 4', 'All pupils of class 1 move to class 4.', 'UPDATE pupil SET class_id = 4 WHERE class_id = 1', level='Changes')]
    s = practiceset.ExerciseSet(practiceset.new_id('s'), 'School exercises', 'school.db', exercises, [data, practiceset.second(data, exercises)], derived=True)
    path = tmp_path / 'school.lbset'
    path.write_text(practiceset.pack(s), encoding='utf-8')
    return path


def show(window):
    """The practice page, in Tools when that tab offers it."""
    practice.open_page(window)
    ui.wait()
    view = practice.desk(window).view
    if view is None:                                        # Tools is not there yet: the page as a window of its own
        view = practice.Practice(window)
        view.resize(1000, 800)
        view.show()
        ui.wait()
    return view


def text(widget):
    return '\n'.join(w.text() for w in widget.findChildren(QLabel) if w.isVisible())


def part(widget, kind, name):
    return next(w for w in widget.findChildren(kind, name) if w.isVisible())


def answer(view, sql):
    view.input.setPlainText(sql)
    ui.click(view, 'Check answer')
    return view.message.text()


def cells(table):
    return [[table.item(r, c).text() for c in range(table.columnCount())] for r in range(table.rowCount())]


def state(window):
    return window.db.name, window.dirty, len(window.db.steps)


def checked(view):
    for _ in range(300):
        if view.desk.checks is not None:
            return ui.wait()
        ui.wait(30)
    raise AssertionError('the exercises were not checked')


def picks(monkeypatch, *paths):
    monkeypatch.setattr(practice.QFileDialog, 'getOpenFileName', lambda *a, **k: (str(paths[0]) if paths else '', ''))
    monkeypatch.setattr(practice.QFileDialog, 'getOpenFileNames', lambda *a, **k: ([str(p) for p in paths], ''))


def saves(monkeypatch, path):
    names = []
    monkeypatch.setattr(practice.QFileDialog, 'getSaveFileName', lambda parent, title, name='', *a, **k: (names.append(name), (str(path), ''))[1])
    return names


def test_built_in_exercises(window):
    view, before = show(window), state(window)
    assert '0 of 20 exercises solved.' in text(view) and 'the sample library' in text(view)
    ui.shot(window, 'practice-start')
    first = rules.exercises()[0]
    assert first.hint not in text(view) and 'One way to do it' not in text(view) and not view.stop_button.isVisible() and not view.message.isVisible()
    assert answer(view, '') == 'Write an answer first.'
    assert 'no such column: titel. Did you mean title?' in answer(view, 'SELECT titel, year FROM books')
    assert answer(view, 'SELECT title FROM books').startswith('Your answer has 1 column')
    ui.click(view, 'Show the expected result')
    assert 'Your result, ' in text(view)
    ui.shot(window, 'practice-wrong')
    assert answer(view, 'SELECT title, year FROM books') == 'Right!'
    assert '1 of 20 exercises solved.' in text(view) and ui.find(view, '1 ✓') and state(window) == before
    ui.click(view, 'Next')
    assert view.input.toPlainText() == '' and QApplication.focusWidget() is view.input
    ui.click(view, 'Hint')
    assert rules.exercises()[1].hint in text(view)
    ui.click(view, 'Solution')
    assert any(e.isReadOnly() and 'SELECT' in e.toPlainText() for e in view.findChildren(QPlainTextEdit) if e.isVisible())
    ui.click(view, 'Previous')
    assert view.input.toPlainText() == 'SELECT title, year FROM books'
    ui.in_dialog(lambda d: ui.click(d, 'Delete'), lambda: ui.click(view, 'Start over'))
    assert '0 of 20' in text(view) and view.input.toPlainText() == ''


def test_every_solution_is_accepted_by_the_screen(window):
    view = show(window)
    for n, e in enumerate(rules.exercises(), 1):
        view.go(n - 1)
        ui.wait(5)
        assert f'{n}. {e.title}' in text(view) and answer(view, e.solution) == 'Right!'
    assert 'All 20 exercises solved.' in text(view)


def test_keyboard_and_stop(window):
    view = show(window)
    view.go(0)
    ui.wait()
    QTest.keyClicks(view.input, 'SELECT title, year FROM books')
    QTest.keyClick(view.input, Qt.Key_Return, Qt.ControlModifier)
    assert view.message.text() == 'Right!' and '\n' not in view.input.toPlainText()
    seen = []

    def press():
        seen.append((view.stop_button.isVisible(), view.message.text()))
        QTest.mouseClick(view.input, Qt.LeftButton)         # everything else is locked meanwhile
        QTest.mouseClick(view.stop_button, Qt.LeftButton)
    QTimer.singleShot(500, press)
    assert answer(view, ENDLESS) == 'The query was stopped.'
    assert seen == [(True, 'Running …')] and not view.stop_button.isVisible() and not window.running
    assert answer(view, 'SELECT title, year FROM books') == 'Right!'


def test_a_set_as_a_student(window, set_file, school, tmp_path, monkeypatch):
    before = state(window)
    bad = tmp_path / 'bad.lbset'
    bad.write_text('{"litebenchSet": 1}')
    picks(monkeypatch, bad)
    practice.pick(window)
    assert window.toasts[-1].text.startswith('bad.lbset: The id of the set is not valid')
    window.open_any(str(set_file))
    view = show(window)
    page = text(view)
    assert '0 of 2 exercises solved.' in page and 'name of the pupil, points' in page and state(window) == before
    assert window.toasts[-1].text == 'School exercises was added.'
    names = {b.text() for b in view.findChildren(type(view.stop_button)) if b.isVisible()}
    assert not names & {'Hint', 'Solution'}                 # there is no hint, and the teacher keeps the solutions
    ui.click(view, 'Tables and rows')
    ui.click(view, 'pupil')
    assert cells(next(t for t in view.findChildren(QTableWidget) if t.isVisible()))[0][1] == '<b>Pupil 1</b>'
    ui.shot(window, 'practice-set')
    con = sqlite3.connect(school)
    typed = ', '.join(f"('{n}', {p})" for n, p in con.execute('SELECT name, points FROM pupil WHERE points > 60'))
    con.close()
    assert 'other rows' in answer(view, 'VALUES ' + typed) and 'no such column' in answer(view, 'SELECT nam FROM pupil')
    assert answer(view, 'SELECT p.name, p.points FROM pupil p WHERE 60 < p.points ORDER BY 1') == 'Right!'
    ui.click(view, 'Next')
    assert 'table pupil' in answer(view, 'UPDATE pupil SET class_id = 4') and state(window) == before

    result = tmp_path / 'ada.lbresult'
    proposed = saves(monkeypatch, result)
    ui.click(view, 'Save result file')
    assert window.toasts[-1].text.startswith('Enter your name first.') and not result.exists()
    part(view, QLineEdit, 'studentName').setText('Ada Öz')
    ui.click(view, 'Save result file')
    assert proposed == ['School-exercises-Ada-Öz.lbresult']
    report = practiceset.parse_result(result.read_bytes())
    assert [(e.solved, e.tries) for e in report.exercises] == [(True, 3), (False, 1)] and report.student_name == 'Ada Öz'
    ui.click(view, 'Copy summary')
    assert 'School exercises: Ada Öz' in QApplication.clipboard().text()

    part(view, QComboBox, 'practiceSet').setCurrentIndex(0)
    ui.wait()
    assert '0 of 20 exercises solved.' in text(view)
    practice.load(window, set_file)
    ui.wait()
    assert '1 of 2 exercises solved.' in text(view) and 'your progress is kept' in window.toasts[-1].text
    ui.in_dialog(lambda d: ui.click(d, 'Remove'), lambda: ui.click(view, 'Remove this set'))
    assert '0 of 20' in text(view) and part(view, QComboBox, 'practiceSet').count() == 1


def test_progress_is_there_after_a_new_start(set_file, tmp_path):
    home = tmp_path / 'home'
    home.mkdir()
    w = ui.open_window(home=home)
    practice.load(w, set_file)
    view = show(w)
    answer(view, 'SELECT name, points FROM pupil WHERE points > 60')
    part(view, QLineEdit, 'studentName').setText('Ada')
    ui.close_window(w)
    w = ui.open_window(home=home)
    view = show(w)
    assert '1 of 2 exercises solved.' in text(view) and part(view, QLineEdit, 'studentName').text() == 'Ada' and 'points > 60' in view.input.toPlainText()
    ui.close_window(w)


def write_exercise(view, title, solution, columns=(), level='Pupils', name=''):
    """Fills in the form and saves it."""
    def fill(d):
        part(d, QLineEdit, 'exTitle').setText(title)
        part(d, QLineEdit, 'exLevel').setText(level)
        part(d, QPlainTextEdit, 'exTask').setPlainText('Do it.')
        part(d, QPlainTextEdit, 'exSolution').setPlainText(solution)
        ui.wait(600)
        for i, c in enumerate(columns):
            part(d, QLineEdit, f'exColumn{i}').setText(c)
        ui.shot(d, 'practice-form' + name)
        seen = text(d)
        ui.click(d, 'Save exercise')
        if d.isVisible():
            seen = 'ERROR ' + d.error.text() + '\n' + seen
            d.reject()
        return seen
    return ui.in_dialog(fill, lambda: ui.click(view, 'Add exercise'))


def test_a_teacher_makes_a_set(window, school, tmp_path, monkeypatch):
    window.open_file(school)
    before, view = state(window), show(window)
    ui.click(view, 'Make a set')
    part(view, QLineEdit, 'setTitle').setText('School exercises')
    assert 'after the first exercise' in text(view)
    seen = write_exercise(view, 'Many points', 'SELECT name, points FROM pupil WHERE points > 60', ['name of the pupil'])
    assert 'Expected result, 9 rows' in seen
    seen = write_exercise(view, 'x', 'SELECT nme FROM pupil')
    assert seen.startswith('ERROR') and 'Did you mean name?' in seen
    seen = write_exercise(view, 'Move to class 4', 'UPDATE pupil SET class_id = 4 WHERE class_id = 1', level='Changes', name='-change')
    assert 'What the solution changes' in seen
    checked(view)
    page = text(view)
    assert 'catches typed-in answers in 2 of 2' in page and page.count('typed-in answers fail') == 2 and state(window) == before
    ui.shot(window, 'practice-make')
    ui.click(view, 'Move Move to class 4 up')
    assert [e.title for e in view.desk.draft.exercises] == ['Move to class 4', 'Many points'] and window.focusWidget().accessibleName() == 'Move Move to class 4 down'
    ui.click(view, 'Move Move to class 4 down')

    ui.click(view, 'Try as a student')
    assert '0 of 2' in text(view) and answer(view, 'SELECT name, points FROM pupil WHERE points > 60') == 'Right!'
    ui.click(view, 'Back to editing')
    file = tmp_path / 'made.lbset'
    assert saves(monkeypatch, file) == []
    ui.click(view, 'Save set file')
    raw = file.read_text(encoding='utf-8')
    made = practiceset.parse(file.read_bytes())
    assert 'SELECT' not in raw and len(made.databases) == 2 and made.exercises[0].columns == ['name of the pupil', 'points'] and not made.solutions

    other, mine = tmp_path / 'other.db', tmp_path / 'mine.db'
    con = sqlite3.connect(other)
    con.executescript('CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT)')
    con.close()
    mine.write_bytes(school.read_bytes())
    con = sqlite3.connect(mine)
    con.executescript('DELETE FROM pupil WHERE id % 3 = 0; UPDATE pupil SET points = 61, class_id = 1 WHERE id = 1')
    con.close()
    picks(monkeypatch, other)
    part(view, QComboBox, 'secondMode').setCurrentIndex(1)
    assert 'second database has no table pupil' in window.toasts[-1].text and view.mode.currentData() == 'auto'
    picks(monkeypatch, mine)
    part(view, QComboBox, 'secondMode').setCurrentIndex(1)
    checked(view)
    assert view.mode.currentText() == 'My own file: mine.db' and 'in 2 of 2' in text(view)
    picks(monkeypatch, file)
    ui.in_dialog(lambda d: ui.click(d, 'Replace'), lambda: ui.click(view, 'Edit a set file'))
    checked(view)
    assert view.mode.currentData() == 'auto' and len(view.desk.draft.exercises) == 2
    ui.in_dialog(lambda d: ui.click(d, 'Delete'), lambda: ui.click(view, 'Delete Many points'))
    checked(view)
    next(c for c in view.findChildren(QCheckBox) if c.isVisible()).setChecked(True)
    view.desk.flush()
    kept = view.desk.storage.draft()
    assert [e.title for e in kept.exercises] == ['Move to class 4'] and kept.solutions and kept.title == 'School exercises' and state(window) == before


def test_editing_keeps_what_was_typed(window, school):
    window.open_file(school)
    view = show(window)
    ui.click(view, 'Make a set')
    write_exercise(view, 'One', 'SELECT name, points FROM pupil', ['who'])
    old = view.desk.draft.exercises[0]

    def edit(d):
        ui.wait(100)
        assert part(d, QLineEdit, 'exColumn0').text() == 'who'
        box = part(d, QPlainTextEdit, 'exSolution')
        box.setPlainText('SELECT points, name FROM pupil')
        ui.wait(600)
        assert [part(d, QLineEdit, f'exColumn{i}').text() for i in range(2)] == ['points', 'who']
        next(c for c in d.findChildren(QCheckBox) if c.isVisible()).setChecked(True)
        ui.click(d, 'Save exercise')
    ui.in_dialog(edit, lambda: ui.click(view, 'Edit One'))
    new = view.desk.draft.exercises[0]
    assert new.columns == ['points', 'who'] and new.ordered and new.id != old.id     # another solution is another question


def test_an_endless_solution_is_stopped(window, school, monkeypatch):
    monkeypatch.setattr(practice, 'SECONDS', .4)
    view = show(window)
    ui.click(view, 'Make a set')
    assert 'The solution takes too long.' in write_exercise(view, 'x', ENDLESS)

    monkeypatch.setattr(practice, 'SECONDS', 30)

    def type_on(d):                                         # typing goes on while the old solution still runs
        box = part(d, QPlainTextEdit, 'exSolution')
        box.setPlainText(ENDLESS)
        QTimer.singleShot(900, lambda: box.setPlainText('SELECT 5 AS five'))
        ui.wait(1700)
        assert 'Expected result, 1 row' in text(d)
        box.setPlainText(ENDLESS)
        QTimer.singleShot(900, d.reject)
    ui.in_dialog(type_on, lambda: ui.click(view, 'Add exercise'))
    ui.wait(100)
    assert not view.desk.draft.exercises


def test_a_set_needs_a_saved_and_open_database(window):
    view = show(window)
    window.password = 'x'
    ui.click(view, 'Make a set')
    assert 'encrypted database' in window.toasts[-1].text and view.desk.page == 'student'
    window.password = ''
    ui.click(view, 'Make a set')
    ui.click(view, 'Save set file')
    assert 'Add an exercise first.' in window.toasts[-1].text


def test_results_of_a_class(window, set_file, tmp_path, monkeypatch):
    s = practiceset.parse(set_file.read_bytes())
    p = practiceset.Progress()
    for ok in (False, True):
        practiceset.note(p, s.exercises[0].id, 'SELECT name, points FROM pupil WHERE 60 < points', ok)
    practiceset.note(p, s.exercises[1].id, 'x', False)
    a, b = tmp_path / 'ada.lbresult', tmp_path / 'bo.lbresult'
    a.write_text(practiceset.pack_result(practiceset.result(s, p, 'p-1', 'Ada Öz')), encoding='utf-8')
    other = json.loads(a.read_text(encoding='utf-8'))
    other['student'] = {'id': 'p-2', 'name': 'Bo'}
    other['exercises'][1]['solved'] = True
    b.write_text(json.dumps(other), encoding='utf-8')
    view = show(window)
    ui.click(view, 'Class results')
    assert not ui.find(view, 'Export as CSV').isEnabled()
    picks(monkeypatch, a, b)
    ui.click(view, 'Load result files')
    table = part(view, QTableWidget, 'results')
    assert cells(table) == [['Ada Öz', '1 of 2', '✓ 2', '✗ 1'], ['Bo', '2 of 2', '✓ 2', '✓ 1']]
    ui.shot(window, 'practice-results')

    def look(d):
        ui.shot(d, 'practice-result')
        assert 'Solved, 2 attempts, first right answer on' in text(d) and any('60 < points' in e.toPlainText() for e in d.findChildren(QPlainTextEdit))
        ui.click(d, 'Done')
    ui.in_dialog(look, lambda: table.cellClicked.emit(0, 2))
    out = tmp_path / 'r.csv'
    assert saves(monkeypatch, out) == []
    ui.click(view, 'Export as CSV')
    rows = list(csv.reader(io.StringIO(out.read_bytes().decode('utf-8-sig'), newline='')))
    assert rows[1][0] == 'Ada Öz' and rows[1][3:5] == ['yes', '2'] and rows[1][8:10] == ['no', '1']
    ui.click(view, 'Clear the table')
    assert not [t for t in view.findChildren(QTableWidget) if t.isVisible()]


def test_small_dark_and_turkish(set_file):
    from litebench.core import i18n
    w = ui.open_window(theme='dark', language='tr')
    try:
        w.resize(980, 520)
        practice.load(w, set_file)
        view = show(w)
        ui.wait()
        assert view.area.horizontalScrollBar().maximum() == 0
        ui.shot(w, 'practice-dark-set')
        practice.desk(w).choose()
        ui.wait()
        assert view.area.horizontalScrollBar().maximum() == 0
        ui.shot(w, 'practice-dark')
        view.start_draft()
        checked(view)
        assert view.area.horizontalScrollBar().maximum() == 0
        ui.shot(w, 'practice-dark-make')
        w.toggle_theme()
        ui.wait()
        ui.shot(w, 'practice-to-light')
    finally:
        ui.close_window(w)
        i18n.use('en')
