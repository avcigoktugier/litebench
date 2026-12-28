"""The summary of a column in the side panel: counts, numbers, distribution and frequent values, each of them a filter.

open_column(data_window, name) shows it. One panel is kept per window of the program. It follows the window of Browse Data that is
in use, and reads the column again only when the rows it counts may be others."""
from html import escape
from typing import NamedTuple

import shiboken6
from PySide6.QtCore import QEvent, QObject, QRect, QSize, Qt, QTimer
from PySide6.QtGui import QFont, QPainter
from PySide6.QtWidgets import QAbstractButton, QApplication, QGridLayout, QHBoxLayout, QScrollArea, QVBoxLayout, QWidget

from ..core import summary
from ..core.database import text_of
from ..core.i18n import T
from ..core.summary import Value
from . import theme
from .form import soft
from .widgets import ERRORS, Shortcut, button, check, column, label, replace_children, row, select, separator


def open_column(data_window, name):
    """Shows what a column contains, in the side panel."""
    app = data_window.app
    data_window.tab.use(data_window)
    panel = app.dock.summary if isinstance(app.dock.summary, Panel) and shiboken6.isValid(app.dock.summary) else Panel(app)
    panel.open(name)


# ---------------------------------------------------------------- texts

def count(n):
    return f'{n:,}'


def plural(n, word):
    """'1 row', '1,200 rows'. word: row, filtered row, character or byte"""
    return f"{count(n)} {T(word if n == 1 else word + 's')}"


def text(v):
    """A value as text; decimals without the noise of the last digits."""
    return text_of(float(f'{v:.10g}')) if isinstance(v, float) and not v.is_integer() else text_of(v)


def short(v):
    s = text(v)
    return s[:60] + '…' if len(s) > 60 else s


def average(v):
    v = float(f'{v:.4g}') if abs(v) < 1 else round(v, 2)
    return text_of(int(v)) if v.is_integer() and abs(v) < 2 ** 53 else text_of(v)


# ---------------------------------------------------------------- the clickable drawings

class Mark(QAbstractButton):
    """A bar or a value that is a filter when it is clicked. on: it is the filter now. part: its length, 0 to 1."""

    def __init__(self, name, tip, part, on, enabled, fn):
        super().__init__()
        self.part, self.on = part, on
        self.setAccessibleName(name)
        self.setToolTip(f'<span>{escape(tip)}</span>')
        self.setEnabled(enabled)
        self.setCheckable(True)
        self.setChecked(on)
        self.setCursor(Qt.PointingHandCursor if enabled else Qt.ArrowCursor)
        self.setFocusPolicy(Qt.StrongFocus)
        self.setAttribute(Qt.WA_Hover)
        self.clicked.connect(lambda *_: fn())


class Bar(Mark):
    """One bar of a distribution. The whole height can be clicked, because small bars are hard to hit."""

    def sizeHint(self):
        return QSize(12, 84)

    def minimumSizeHint(self):
        return QSize(4, 84)

    def paintEvent(self, event):
        painter = QPainter(self)
        if self.on or (self.isEnabled() and self.underMouse()):
            painter.fillRect(self.rect(), theme.color('pick'))
        height = max(3, round(self.part * self.height())) if self.part else 0
        painter.fillRect(QRect(0, self.height() - height, self.width(), height), theme.color('brick' if self.on else 'blue'))
        if self.hasFocus():
            painter.setPen(theme.color('brick'))
            painter.drawRect(self.rect().adjusted(0, 0, -1, -1))
        painter.end()


class Line(Mark):
    """A frequent value: the text on the left, the count on the right, and its share as a bar behind them."""

    def __init__(self, shown, n, faint, *rest):
        super().__init__(*rest)
        self.shown, self.n, self.faint = shown, count(n), faint

    def sizeHint(self):
        return QSize(120, 30)

    def paintEvent(self, event):
        painter = QPainter(self)
        area = self.rect().adjusted(8, 0, -8, 0)
        painter.fillRect(QRect(0, 0, round(self.part * self.width()), self.height()), theme.color('pick'))
        bold, plain = QFont(self.font()), QFont(self.font())
        bold.setBold(True)
        plain.setBold(self.on)
        plain.setItalic(self.faint)
        painter.setPen(theme.color('ink'))
        painter.setFont(bold)
        painter.drawText(area, Qt.AlignRight | Qt.AlignVCenter, self.n)
        area.setRight(area.right() - painter.fontMetrics().horizontalAdvance(self.n) - 12)
        painter.setFont(plain)
        painter.setPen(theme.color('mute' if self.faint else 'ink'))
        painter.drawText(area, Qt.AlignLeft | Qt.AlignVCenter, painter.fontMetrics().elidedText(self.shown.replace('\r\n', ' ↵ ').replace('\n', ' ↵ '), Qt.ElideRight, area.width()))
        if self.on or self.hasFocus() or self.underMouse():
            painter.setPen(theme.color('brick' if self.on or self.hasFocus() else 'line'))
            painter.drawRect(self.rect().adjusted(0, 0, -1, -1))
        painter.end()


class Facts(QWidget):
    """Names on the left, values on the right. pairs: (name, text or widget)"""

    def __init__(self, pairs):
        super().__init__()
        self.setObjectName('page')
        grid = QGridLayout(self)
        grid.setContentsMargins(0, 0, 0, 0)
        grid.setHorizontalSpacing(16)
        grid.setVerticalSpacing(3)
        grid.setColumnStretch(1, 1)
        for r, (name, value) in enumerate(pairs):
            grid.addWidget(label(name, wrap=False), r, 0)
            if isinstance(value, QWidget):
                grid.addWidget(value, r, 1, Qt.AlignRight)
            else:
                full, value = value, soft(value[:60] + '…' if len(value) > 60 else value)
                out = label(value)
                out.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
                if len(full) > 60:
                    out.setToolTip(f'<span>{escape(full)}</span>')
                grid.addWidget(out, r, 1)


class Tinted(QWidget):
    """A text and a button on a colored ground."""

    def __init__(self, words, action):
        super().__init__()
        layout = QHBoxLayout(self)
        layout.setContentsMargins(10, 4, 4, 4)
        layout.addWidget(words, 1)
        layout.addWidget(action)

    def paintEvent(self, event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.Antialiasing)
        painter.setPen(Qt.NoPen)
        painter.setBrush(theme.color('pick'))
        painter.drawRoundedRect(self.rect(), 5, 5)
        painter.end()


# ---------------------------------------------------------------- the panel

class Picked(NamedTuple):
    """The filter that was set from here, and the one it replaced."""
    table: str
    column: str
    key: str                    # which bar or value
    text: str
    before: str


class Typing(QObject):
    """While the column is read, the window takes no input. A key therefore ends the reading and is sent again afterwards."""

    def __init__(self, app):
        super().__init__()
        self.app, self.keys = app, []

    def eventFilter(self, watched, event):
        if event.type() == QEvent.KeyPress and watched.isWidgetType() and watched is not self.app.stop_button:
            self.keys.append((watched, event.clone()))
            self.app.stop()
            return True
        return False


class Panel(QWidget):
    def __init__(self, app):
        super().__init__()
        self.app, self.column, self.whole, self.picked = app, None, False, None
        self.result, self.result_for, self.problem, self.counting = None, None, '', False
        self.db, self.read_key, self.drawn = None, None, None
        self.known = []                                     # windows of Browse Data that tell when they change
        self.setObjectName('summary')
        self.setAccessibleName(T('Column summary'))
        self.body = column(gap=12)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.body)
        layout.addStretch(1)                                # shorter content stays at the top
        self.timer = QTimer(self, singleShot=True)
        self.timer.timeout.connect(self.follow)
        self.slow = QTimer(self, singleShot=True, interval=150)
        self.slow.timeout.connect(self._show_counting)
        Shortcut(self, 'Escape', self.close_panel)
        app.view.currentChanged.connect(self.soon)
        QApplication.instance().focusChanged.connect(self._focus)

    @property
    def data(self):
        return self.app.tabs['browse'].active

    # The side panel takes this widget out and puts it back, and Qt then keeps the height for a width of the content before.
    # So the panel gives its height as a plain size.
    def hasHeightForWidth(self):
        return False

    def sizeHint(self):
        return QSize(270, self.body.heightForWidth(self.width()) if self.body.hasHeightForWidth() else self.body.sizeHint().height())

    def minimumSizeHint(self):
        return QSize(150, self.sizeHint().height())

    def resizeEvent(self, event):
        super().resizeEvent(event)
        if event.size().width() != event.oldSize().width():
            self.updateGeometry()

    def open(self, name):
        if self.column != name:
            self.whole = False
        self.column = name
        self.app.dock.set_summary(self)
        self.app.dock.show('summary')
        self.follow()
        choice = self.findChild(QWidget, 'summaryColumn')
        if choice:
            choice.setFocus()

    def close_panel(self):
        self.app.dock.show('cell')
        self.data.grid.setFocus()

    # ---------------------------------------------------------------- following the table

    def soon(self, *_):
        """Something changed. The rows are only there after the current event."""
        if not self.timer.isActive():
            self.timer.start(0)

    def _focus(self, *_):
        if shiboken6.isValid(self.app) and self.isVisible() and self.data not in self.known:
            self.soon()

    def _watch(self):
        """Every window of Browse Data that was opened in the meantime is watched too."""
        windows = self.app.tabs['browse'].windows
        for w in windows:
            if w not in self.known:
                w.grid.model_.modelReset.connect(self.soon)
                w.destroyed.connect(self.soon)
                w.installEventFilter(self)
        self.known = list(windows)

    def eventFilter(self, watched, event):
        if event.type() == QEvent.StyleChange:      # another window is the one in use now
            self.soon()
        return False

    def showEvent(self, event):
        super().showEvent(event)
        self.soon()

    def hideEvent(self, event):
        super().hideEvent(event)
        self._mark(None)

    def _mark(self, name):
        """The small chart in the title of the column is red while the summary is open."""
        if not shiboken6.isValid(self.app):
            return
        for w in self.known:
            wanted = name if w is self.data else None
            if shiboken6.isValid(w) and w.grid.summary_column != wanted:
                w.grid.summary_column = wanted
                w.grid.horizontalHeader().viewport().update()

    def scope(self):
        """(set from here, filters are active, arguments for reading). The filter that was set from the panel is left out, so that the
        other values stay in reach."""
        s, name, p = self.data.s, self.column, self.picked
        now = s['filters'].get(name) or ''
        mine = p is not None and (p.table, p.column, p.text) == (self.data.table, name, now)
        used = {k: v for k, v in {**s['filters'], name: p.before if mine else now}.items() if v}
        active = bool(s['anywhere'] or used)
        return mine, active, {'filters': {}, 'anywhere': ''} if self.whole or not active else {'filters': used, 'anywhere': s['anywhere']}

    def follow(self):
        """Brings the panel up to date. Reads the column only when the rows may differ."""
        if not shiboken6.isValid(self.app) or not self.isVisible():
            return
        if self.app.running:
            self.timer.start(100)
            return
        self._watch()
        data, db = self.data, self.app.db
        there = self.app.tab is self.app.tabs['browse'] and data.page and data.page.info.name == data.table
        if not there or not any(c.name == self.column for c in data.page.info.columns):
            self.read_key = self.drawn = None
            self._mark(None)
            replace_children(self.body, label(T('Press the small chart in a column title to see what the column contains.') if there else T('Open a table in Browse Data to see what its columns contain.'), 'hint'))
            return
        self._mark(self.column)
        options = self.scope()[2]
        key = data.table, self.column, repr(sorted(options['filters'].items())), options['anywhere'], db.fingerprint(), db.pending, len(db.steps), len(db.undone)
        if key != self.read_key or db is not self.db:
            if db is not self.db or self.result_for != key[:2]:
                self.result = None
            self.db, self.read_key = db, key
            self._read(options)
        state = self.read_key, id(self.result), self.problem, data.s['filters'].get(self.column), data.page.total, self.whole, self.app.prefs['nullText']
        if state != self.drawn:
            self.draw()
            self.drawn = state

    def _read(self, options):
        app, typing, self.problem, self.drawn = self.app, Typing(self.app), '', None
        self.slow.start()
        try:
            with app.working():
                QApplication.instance().installEventFilter(typing)
                self.result = summary.read(self.db, self.data.table, self.column, **options)
                self.result_for = self.data.table, self.column
        except ERRORS as e:
            self.result, self.problem = None, T('Stopped.') if app.stopped else str(e)
        finally:
            QApplication.instance().removeEventFilter(typing)
            self.slow.stop()
            self.counting = False
        if typing.keys:                                     # the keys go first, then the column is read again
            self.problem, self.read_key = '', None
            self.timer.start(500)
            for widget, event in typing.keys:
                if shiboken6.isValid(widget):
                    QApplication.sendEvent(widget, event)

    def _show_counting(self):
        self.counting = True
        self.draw()

    # ---------------------------------------------------------------- filters

    def pick(self, item, key, pressed):
        """Sets or removes the filter of this column in the table."""
        filters, name, table, mine = self.data.s['filters'], self.column, self.data.table, self.scope()[0]
        before = self.picked.before if mine else filters.get(name) or ''
        if pressed:
            self._set(before if mine else '')
            return
        found = []

        def run():
            with self.app.working():
                found.append(summary.filter_for(self.app.db, table, name, item))
        if self.app.attempt(run):
            self.picked = Picked(table, name, key, found[0], before)
            self._set(found[0], self.picked)
        else:
            self.draw()                                     # the button must not look pressed

    def _set(self, wanted, picked=None):
        data, self.picked = self.data, picked
        if wanted:
            data.s['filters'][self.column] = wanted
        else:
            data.s['filters'].pop(self.column, None)
        data.timer.stop()
        data.offset = 0
        data.grid.clearSelection()                          # the same place is another row now
        data.grid.setCurrentIndex(data.grid.model_.index(-1, -1))
        data.load(True)
        self.follow()

    def _choose_column(self, name):
        self.column = name
        self.follow()
        self.findChild(QWidget, 'summaryColumn').setFocus()

    def _whole(self, on):
        self.whole = on
        self.follow()

    def _again(self):
        self.read_key = None
        self.follow()

    # ---------------------------------------------------------------- content

    def draw(self):
        """Builds the content again. The keyboard stays on the same control, and the panel where it was scrolled to."""
        focus, area = QApplication.focusWidget() or self.window().focusWidget(), self.parentWidget()
        name = focus.objectName() if focus is not None and self.isAncestorOf(focus) else ''
        while area is not None and not isinstance(area, QScrollArea):
            area = area.parentWidget()
        bar = area.verticalScrollBar() if area else None
        top = bar.value() if bar else 0
        self.setUpdatesEnabled(False)
        replace_children(self.body, *self.content())
        self.body.updateGeometry()
        self.layout().activate()
        self.updateGeometry()
        if bar:
            area.widget().layout().activate()
            bar.setValue(top)
        self.setUpdatesEnabled(True)
        again = next((w for w in self.body.findChildren(QWidget) if name and w.objectName() == name and w.parent() is not None), None)
        if again:
            again.setFocus()

    def content(self):
        r, data, name = self.result, self.data, self.column
        now, (mine, active, _) = data.s['filters'].get(name) or '', self.scope()
        choice = select([c.name for c in data.page.info.columns], name, self._choose_column, name='summaryColumn')
        choice.setAccessibleName(T('Column to summarize'))
        choice.setSizeAdjustPolicy(choice.SizeAdjustPolicy.AdjustToMinimumContentsLengthWithIcon)
        policy = choice.sizePolicy()
        policy.setHorizontalStretch(1)
        choice.setSizePolicy(policy)
        yield row(choice, button(T('Close'), self.close_panel, 'plain', name='summaryClose'))
        if self.counting:
            yield label(T('Counting'), 'hint')
        if self.problem:
            yield label(self.problem)
            yield row(button(T('Count again'), self._again, name='summaryAgain'), 'stretch')
        if not r:
            return

        def marked(item, key):
            """Is this value or bar the filter now?"""
            return bool(now) and (self.picked.key == key if mine else now in summary.choice(name, item).texts)

        def rows(n, v, key):
            if not n:
                return '0'
            on = marked(Value(v), key)
            b = button(count(n), lambda: self.pick(Value(v), key, on), tip=T('Show these rows'), name=key, checkable=True)
            b.setChecked(on)
            b.setAccessibleName(T('{0}, use as filter', plural(n, 'row')))
            return b

        def chart(bars, unit=''):
            if len(bars) < 2:
                return None
            title, high, marks = T('Rows per {0}', unit) if unit else T('Distribution'), max(b.n for b in bars), []
            for i, b in enumerate(bars):
                key = f'{b.kind}{i}'
                on = b.n > 0 and marked(b, key)
                tip = f"{text(b.low) if b.low == b.high else T('{0} to {1}', short(b.low), short(b.high))}: {plural(b.n, 'row')}"
                mark = Bar(tip, tip, b.n / high, on, b.n > 0, lambda b=b, key=key, on=on: self.pick(b, key, on))
                mark.setObjectName(key)
                marks.append(mark)
            line = row(*marks, gap=2)
            line.setAccessibleName(title)
            return column(label(title, 'h3'), line, separator(), row(label(short(bars[0].low), 'hint', wrap=False), 'stretch', label(short(bars[-1].high), 'hint', wrap=False)), gap=4)

        whole = check(T('Whole table'), self.whole, self._whole) if active else None
        if whole:
            whole.setObjectName('summaryWhole')
        yield row(label(T('Of the {0}.', plural(r.rows, 'filtered row')) if active and not self.whole else T('Of all {0}.', plural(r.rows, 'row'))), whole)
        if now:
            words = label(soft(T('Filter {0}: {1} in the grid', now[:60] + '…' if len(now) > 60 else now, plural(data.page.total, 'row'))))
            words.setToolTip(f'<span>{escape(now)}</span>')
            box = Tinted(words, button(T('Clear filter'), lambda: self._set(''), 'plain', name='summaryClear'))
            yield box

        if len(r.parts) > 1:
            one = {'numbers': 'number', 'dates': 'date', 'BLOBs': 'BLOB'}
            parts = [f"{count(n)} {(T('other text') if r.dates else T('text')) if kind == 'text' else T(one[kind] if n == 1 else kind)}" for kind, n in r.parts]
            yield label(T('Mixed: {0}.', ', '.join(parts)), 'notice')
        elif r.parts:
            yield label({'numbers': T('Numbers'), 'dates': T('Dates'), 'text': T('Text'), 'BLOBs': 'BLOBs'}[r.parts[0][0]], 'h3')
        pairs = [(T('Empty ({0})', self.app.prefs['nullText'] or 'NULL'), rows(r.nulls, None, 'null'))]
        if r.distinct or not r.blobs:
            pairs += [(T('Empty text'), rows(r.empty, '', 'empty')), (T('Different values, without BLOBs') if r.blobs else T('Different values'), count(r.distinct))]
        yield Facts(pairs)
        if r.numbers:
            n = r.numbers
            yield Facts([(T('Minimum'), text(n.min)), (T('Maximum'), text(n.max))] + ([(T('Average'), average(n.avg))] if n.avg is not None else []) + ([(T('Median'), text(n.median))] if n.median is not None else []))
            yield chart(n.bars)
        if r.dates:
            yield Facts([(T('Earliest'), r.dates.min), (T('Latest'), r.dates.max)])
            yield chart(r.dates.bars, r.dates.unit)
        if r.text:
            yield Facts([(T('Shortest'), plural(r.text.min, 'character')), (T('Longest'), plural(r.text.max, 'character'))])
        if r.blobs:
            yield Facts([(T('Smallest BLOB'), plural(r.blobs.min, 'byte')), (T('Largest BLOB'), plural(r.blobs.max, 'byte')), (T('All BLOBs'), plural(r.blobs.bytes, 'byte'))])
        if r.top and r.top[0].n == 1 and r.distinct > 10:
            yield label(T('No value occurs twice.'))
        elif r.top:
            lines = []
            for item in r.top:
                v, key = item.value, f'value{type(item.value).__name__}{text(item.value)}'
                on, title = marked(item, key), short(v) if v != '' else T('Empty text')
                line = Line(short(v) if v != '' else T('empty text'), item.n, v == '', f"{title}: {plural(item.n, 'row')}", text(v) if v != '' else title, item.n / r.top[0].n, on, True,
                            lambda item=item, key=key, on=on: self.pick(item, key, on))
                line.setObjectName(key)
                lines.append(line)
            yield column(label(T('Most frequent values'), 'h3'), *lines, gap=3)

