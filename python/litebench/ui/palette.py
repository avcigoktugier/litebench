"""The command palette: Ctrl+K finds and runs every command, table, exercise and SQL editor."""
from PySide6.QtCore import QEvent, QPoint, QSize, Qt
from PySide6.QtWidgets import QDialog, QFrame, QListWidget, QListWidgetItem, QPushButton, QStyle, QStyledItemDelegate, QToolButton, QVBoxLayout, QWidget

from ..core import practice
from ..core.database import Database
from ..core.i18n import T
from ..core.palette import Command, search, words
from . import theme
from .widgets import label, later, line_edit

LIMIT, REMEMBERED = 60, 8


def _keys():
    """Only shortcuts that the tooltip of a button does not already give."""
    return {T('Undo'): 'Ctrl+Z', T('Redo'): 'Ctrl+Y', T('Open'): 'Ctrl+O', T('Save As'): 'Ctrl+Shift+S', T('Edit in form'): 'F4', T('Find and replace'): 'Ctrl+F', T('Comment or uncomment'): 'Ctrl+/', T('Execute All'): 'Ctrl+Enter', T('Execute Current'): 'Shift+F5'}


def _reason(window, text):
    """Why a button is disabled, as far as the program knows it."""
    if window.db.read_only and text not in (T('Undo'), T('Redo'), T('Revert Changes'), T('Browse Table')):
        return T('The database is read-only')
    return {T('Write Changes'): T('No changes to write'), T('Revert Changes'): T('No pending changes'), T('Undo'): T('Nothing to undo'), T('Redo'): T('Nothing to redo')}.get(text, T('Not possible for what is selected'))


def _buttons(window, root, group):
    """Commands from the buttons that are really there, so a new menu entry is found without being listed here."""
    out, known = [], _keys()
    skip = {'search', 'minimizeWindow', 'maximizeWindow', 'closeWindow', 'closeData'}
    for b in root.findChildren(QToolButton) + root.findChildren(QPushButton):
        if b.objectName() in skip or b.isHidden() and not isinstance(b, QToolButton):
            continue
        if isinstance(b, QToolButton):
            if not b.menu():
                continue
            b.menu().aboutToShow.emit()                     # some menus are filled when they open
            entries = [(b.accessibleName(), a.text().replace('&&', '&'), a.isEnabled(), a) for a in b.menu().actions() if not a.isSeparator()]
        else:
            entries = [('', b.accessibleName() or b.text(), b.isEnabled(), b)]
        for menu, text, enabled, target in entries:
            if text:
                path = ' › '.join(filter(None, [group, menu]))
                out.append((path, text, '' if enabled else _reason(window, text), known.get(text, ''), target))
    return out


def _toolbar(page):
    page = getattr(page, 'active', None) or page            # Browse Data can show several windows: the one in use
    return page.findChild(QWidget, 'tools')


def collect(window):
    """Everything that can be chosen now."""
    items = [Command(path, text, keys=keys, off=off, run=lambda t=t: t.trigger() if hasattr(t, 'trigger') else t.click()) for path, text, off, keys, t in _buttons(window, window.header, '')]
    names = list(window.tabs)
    items += [Command(T('Tab'), window.tabs[n].title, keys=f'Alt+{i}', run=lambda n=n: window.show_tab(n)) for i, n in enumerate(names, 1)]

    def press(name, path, text):
        """Shows the tab and clicks the button itself. It is looked up again, because the tab may have built it anew."""
        window.show_tab(name)
        bar = _toolbar(window.tabs[name])
        for p, t, off, _, target in _buttons(window, bar, window.tabs[name].title) if bar else ():
            if (p, t) == (path, text):
                if off:
                    window.toast(f'{text}: {off}.')
                elif hasattr(target, 'trigger'):
                    target.trigger()
                else:
                    target.click()
                return
        window.toast(f"{text}: {T('Not available right now')}.")
    for name in names:
        bar = _toolbar(window.tabs[name]) if name != 'tools' else None
        if bar:
            items += [Command(path, text, keys=keys, off=off, run=lambda n=name, p=path, t=text: press(n, p, t)) for path, text, off, keys, _ in _buttons(window, bar, window.tabs[name].title)]
    tools = window.tabs['tools']
    items += [Command(T('Tools'), text, run=lambda i=i: tools.open(i)) for i, text in getattr(tools, 'LIST', ())]

    def side(id):
        if window.tab.needs_room:                           # Diagram and Tools hide the side panel
            window.show_tab('browse')
        window.dock.show(id)
    items += [Command(T('Side panel'), text, run=lambda i=i: side(i)) for i, text in (('cell', T('Edit Cell')), ('plot', T('Plot')), ('log', T('SQL Log')), ('schema', T('Schema')), ('history', T('History')), ('summary', T('Summary')))]

    def structure(o):
        page = window.tabs['structure']
        page.select(o.type, o.name)
        window.show_tab('structure')
    for schema in ['main'] + [a.schema for a in window.db.attached]:
        for o in window.db.objects(schema):
            if o.type in ('table', 'view') and o.kind != 'shadow':
                name, group = Database.label(o.name), T('View') if o.type == 'view' else T('Table')
                items += [Command(group, T('Browse {0}', name), name, run=lambda o=o: window.open_table(o.name)), Command(group, T('Structure of {0}', name), name, run=lambda o=o: structure(o))]
    editor = window.tabs['execute']
    for i, e in enumerate((editor.state() or {}).get('editors', []) if hasattr(editor, 'open') else []):
        items.append(Command(T('SQL editor'), e['name'], key=f"SQL editor › {i} {e['name']}", run=lambda i=i: (window.show_tab('execute'), editor.open(i))))

    def exercise(number):
        tools.open('practice')
        tools.exercises.go(number)
    items += [Command(f"{T('SQL practice')} › {e.level}", e.title, run=lambda n=n: exercise(n)) for n, e in enumerate(practice.exercises(), 1)]
    return items


class Line(QStyledItemDelegate):
    """group › label on the left, the shortcut or the reason on the right"""

    def sizeHint(self, option, index):
        return QSize(100, 32)

    def paint(self, painter, option, index):
        item = index.data(Qt.UserRole)
        painter.save()
        if option.state & QStyle.State_Selected:
            painter.setPen(Qt.NoPen)
            painter.setBrush(theme.color('pick'))
            painter.setRenderHint(painter.RenderHint.Antialiasing)
            painter.drawRoundedRect(option.rect.adjusted(4, 1, -4, -1), 5, 5)
        area, metrics = option.rect.adjusted(14, 0, -14, 0), painter.fontMetrics()
        right = item.off or item.keys
        painter.setPen(theme.color('mute'))
        painter.drawText(area, Qt.AlignRight | Qt.AlignVCenter, right)
        area.setRight(area.right() - (metrics.horizontalAdvance(right) + 16 if right else 0))
        group = item.group + ' › ' if item.group else ''
        painter.drawText(area, Qt.AlignVCenter, metrics.elidedText(group, Qt.ElideRight, area.width()))
        area.setLeft(area.left() + metrics.horizontalAdvance(group))
        painter.setPen(theme.color('mute' if item.off else 'ink'))
        if area.width() > 20:
            painter.drawText(area, Qt.AlignVCenter, metrics.elidedText(item.label, Qt.ElideRight, area.width()))
        painter.restore()


class Palette(QDialog):
    def __init__(self, window):
        super().__init__(window, Qt.Popup if window.isActiveWindow() else Qt.Dialog)
        self.window_, self.items, self.hits = window, collect(window), []
        self.setObjectName('palette')
        self.setAccessibleName(T('Search commands'))
        self.setAttribute(Qt.WA_DeleteOnClose)
        self.input = line_edit(placeholder=T('Type a command, table or exercise'), on_change=self.refresh, name='paletteInput')
        self.input.installEventFilter(self)
        self.list = QListWidget()
        self.list.setItemDelegate(Line(self.list))
        self.list.setFocusPolicy(Qt.NoFocus)
        self.list.setAccessibleName(T('Commands'))
        self.list.setMouseTracking(True)
        self.list.itemEntered.connect(self.list.setCurrentItem)
        self.list.itemClicked.connect(lambda *_: self.choose())
        self.hint = label('', 'hint')
        frame = QFrame()
        frame.setProperty('role', 'card')
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(frame)
        inner = QVBoxLayout(frame)
        inner.setContentsMargins(12, 12, 12, 10)
        inner.setSpacing(8)
        for w in (self.input, self.list, self.hint):
            inner.addWidget(w)
        self.lines = max(4, (min(520, window.height() - 90) - 110) // 32)
        layout.setSizeConstraint(QVBoxLayout.SetFixedSize)
        self.input.setFixedWidth(min(640, window.width() - 40) - 26)
        self.move(window.mapToGlobal(QPoint((window.width() - min(640, window.width() - 40)) // 2, 70)))
        self.refresh()
        self.input.setFocus()

    def refresh(self, *_):
        text, known, used = self.input.text(), {i.key: i for i in self.items}, self.window_.prefs['commands']
        recent = [known[k] for k in used if k in known]
        typed = bool(words(text))
        found = search(self.items, text, used) if typed else list({i.key: i for i in recent + [i for i in self.items if i.group == T('Tab')]}.values())
        self.hits = found[:LIMIT]
        self.list.clear()
        for h in self.hits:
            item = QListWidgetItem(h.key)
            item.setData(Qt.UserRole, h)
            self.list.addItem(item)
        self.list.setCurrentRow(0)
        self.list.setFixedHeight(max(1, min(len(self.hits), self.lines)) * 32 + 4)      # the box is as high as its content
        self.hint.setText(T('{0}Type part of a name, in any order: csv exp', T('Recently used first. ') if recent else '') if not typed else T('Nothing found. Try fewer letters.') if not found
                          else T('{0} found, the best {1} are shown.', len(found), LIMIT) if len(found) > LIMIT else T('{0} found. Enter runs the marked one.', len(found)))

    def eventFilter(self, watched, event):
        if event.type() == QEvent.KeyPress and self.hits:
            n, at = len(self.hits), self.list.currentRow()
            to = {Qt.Key_Down: (at + 1) % n, Qt.Key_Up: (at - 1) % n, Qt.Key_PageDown: min(n - 1, at + 8), Qt.Key_PageUp: max(0, at - 8)}.get(event.key())
            if to is not None:
                self.list.setCurrentRow(to)
                return True
            if event.key() in (Qt.Key_Return, Qt.Key_Enter):
                self.choose()
                return True
        return False

    def choose(self):
        item = self.hits[self.list.currentRow()] if self.hits else None
        if item is None:
            return
        if item.off:
            self.hint.setText(f'{item.label}: {item.off}.')
            return
        prefs, window = self.window_.prefs, self.window_
        prefs['commands'] = [item.key] + [k for k in prefs['commands'] if k != item.key][:REMEMBERED - 1]
        prefs.save()
        self.close()
        later(window, lambda: window.attempt(item.run))     # after the box has closed, because the command may open a dialog


def open(window):
    """Not while a query runs, and not over another dialog: Qt keeps the key from the window then."""
    if not window.running:
        window.palette_ = Palette(window)
        window.palette_.show()
        window.palette_.input.setFocus()
