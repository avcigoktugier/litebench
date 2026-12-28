"""The dialog "New database": an empty file, or one of the well-designed schemas of core/templates.py."""
import html

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QButtonGroup, QFrame, QLabel, QRadioButton, QScrollArea, QVBoxLayout

from ..core import templates as core
from ..core.database import Database
from ..core.i18n import T
from . import theme
from .widgets import Dialog, check, column, label, later, separator


class Card(QFrame):
    """One line of the list. A click anywhere on it chooses it."""

    def __init__(self, name, about, template=None):
        super().__init__()
        self.template, self.detail = template, None
        self.setObjectName('template')
        self.radio = QRadioButton(name)
        self.radio.setObjectName('template-' + (template.id if template else 'empty'))
        self.radio.setAccessibleDescription(about)
        text = label(about, 'hint')
        text.setIndent(26)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 8, 12, 10)
        layout.setSpacing(0)
        layout.addWidget(self.radio)
        layout.addWidget(text)

    def mousePressEvent(self, event):
        self.radio.setChecked(True)
        self.radio.setFocus()

    def show_detail(self, chosen, rows):
        """What the template teaches, its tables and relations. rows: the tick "Add example rows", which moves to the chosen card."""
        c = theme.colors
        self.setStyleSheet(f"#template {{ border: 1px solid {c['brick' if chosen else 'line']}; border-radius: 5px; }} QRadioButton {{ font-weight: 700; font-size: 15px; }}")
        if chosen and self.template:
            if not self.detail:
                self.detail = details(self.template)
                self.layout().addWidget(self.detail)
            self.detail.layout().addWidget(rows)
            rows.show()
        if self.detail:
            self.detail.setVisible(chosen)


def details(template):
    outline = core.outline(template)
    relations = ''.join(f'<tr><td>{html.escape(link.table)} → {html.escape(link.to)}</td><td style="padding-left: 12px; color: {theme.colors["mute"]}">{html.escape(core.rule(link))}</td></tr>'
                        for link in outline.links)
    tables, links = QLabel(f"<b>{html.escape(T('Tables: '))}</b>{html.escape(', '.join(outline.tables))}"), QLabel(f'<table cellspacing="2">{relations}</table>')
    for w in (tables, links):
        w.setTextFormat(Qt.RichText)
        w.setWordWrap(True)
    return column(separator(), label(template.shows), tables, label(T('Relations'), 'h3'), links, gap=8, margins=(0, 10, 0, 0))


def dialog(window):
    """Asks what the new database starts with. The empty one is chosen at first, so Enter is enough for it."""
    rows = check(T('Add example rows'), True)
    cards = [Card(T('Empty database'), T('No tables yet. You create them yourself.')), *(Card(t.name, t.about, t) for t in core.LIST)]
    group = QButtonGroup()

    def choose():
        for card in cards:
            card.show_detail(card.radio.isChecked(), rows)
        area = d.findChild(QScrollArea)
        chosen = next(c for c in cards if c.radio.isChecked())
        later(d, lambda: area.ensureWidgetVisible(chosen, 0, 4))
    rows.setParent(window)                                  # it needs a place until a template is chosen
    rows.hide()
    d = Dialog(window, T('New database'), label(T('Start with'), 'h3'), column(*cards, gap=6), ok=T('Create'))
    for card in cards:
        group.addButton(card.radio)
    cards[0].radio.setChecked(True)
    choose()
    group.buttonToggled.connect(lambda _, on: on and choose())
    cards[0].radio.setFocus()
    wanted = d.ask()
    t, filled = next(c for c in cards if c.radio.isChecked()).template, rows.isChecked()
    rows.setParent(d)
    d.deleteLater()
    if not wanted or not window.replace(lambda: core.make(t, filled) if t else Database()):
        return
    window.show_tab('diagram' if t else 'structure')        # a template is best understood from its picture
    if t:
        window.toast(T('{0} is ready. Database, Save As keeps it as a file.', t.file))
