"""The dialog "New database"."""
import pytest
import ui
from PySide6.QtWidgets import QCheckBox, QLabel, QRadioButton

from litebench.core import templates as core
from litebench.ui import templates


@pytest.fixture
def window():
    w = ui.open_window()
    yield w
    ui.close_window(w)


def radio(d, name):
    return next(r for r in d.findChildren(QRadioButton) if r.objectName() == 'template-' + name)


def text(d):
    return '\n'.join(w.text() for w in d.findChildren(QLabel) if w.isVisible())


def test_empty_database_is_the_first_choice(window):
    def act(d):
        assert radio(d, 'empty').isChecked() and len(d.findChildren(QRadioButton)) == len(core.LIST) + 1
        assert not [c for c in d.findChildren(QCheckBox) if c.isVisible()]
        ui.shot(d, 'templates')
        ui.click(d, 'Create')
    ui.in_dialog(act, lambda: templates.dialog(window))
    assert window.db.objects() == [] and window.tab.id == 'structure'


@pytest.mark.parametrize('rows', [True, False])
def test_a_template_with_and_without_rows(window, rows):
    t = core.LIST[1]

    def act(d):
        radio(d, core.LIST[0].id).click()
        radio(d, t.id).click()
        ui.wait()
        outline, seen = core.outline(t), text(d)
        assert t.shows in seen and core.LIST[0].shows not in seen and ', '.join(outline.tables) in seen and core.rule(outline.links[0]) in seen
        ticks = [c for c in d.findChildren(QCheckBox) if c.isVisible()]
        assert len(ticks) == 1 and ticks[0].isChecked()
        ticks[0].setChecked(rows)
        ui.shot(d, 'templates-chosen')
        ui.click(d, 'Create')
    ui.in_dialog(act, lambda: templates.dialog(window))
    assert window.db.name == t.file and window.tab.id == 'diagram' and not window.dirty and window.path is None
    assert bool(window.db.value(f'SELECT count(*) FROM "{core.outline(t).tables[0]}"')) == rows
    assert t.file in window.toasts[-1].text


def test_cancel_changes_nothing(window):
    ui.in_dialog(lambda d: (radio(d, core.LIST[0].id).click(), ui.click(d, 'Cancel')), lambda: templates.dialog(window))
    assert window.db.name == 'library.db' and window.tab.id == 'structure'


def test_dark_and_turkish():
    from litebench.core import i18n
    w = ui.open_window(theme='dark', language='tr')
    try:
        def act(d):
            radio(d, core.LIST[2].id).click()
            ui.wait()
            ui.shot(d, 'templates-dark')
            d.reject()
        ui.in_dialog(act, lambda: templates.dialog(w))
    finally:
        ui.close_window(w)
        i18n.use('en')
