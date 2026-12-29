"""One record as a form: a field for every column, with pickers for foreign keys, dates and yes/no values.

edit(data_window) opens the selected row of Browse Data, create(data_window) a new record. What the form knows about the columns
comes from core/recordform.py; here are only the controls, saving, and walking from row to row.
"""
import re
from datetime import datetime, time
from html import escape
from pathlib import Path

from PySide6.QtCore import QDate, QEvent, QLocale, QPoint, QRect, QSize, Qt, QTimer
from PySide6.QtGui import QIcon, QImage, QPixmap, QTextCharFormat, QTransform
from PySide6.QtWidgets import QCalendarWidget, QCheckBox, QDialog, QFileDialog, QFrame, QGridLayout, QHBoxLayout, QLabel, QLineEdit, QListWidget, QListWidgetItem, QPlainTextEdit, QStyle, QStyledItemDelegate, QToolButton, QVBoxLayout, QWidget

from ..core import i18n, recordform
from ..core.database import Database, lower, text_of
from ..core.i18n import T
from ..core.sqltext import ident, literal
from . import theme
from .execute import raw_text
from .grid import image_type
from .widgets import ERRORS, Dialog, Shortcut, button, column, label, later, line_edit, replace_children, row, scroll, set_kind, sql_block

MISSING = type('Missing', (), {'__repr__': lambda self: 'MISSING'})()       # a new record leaves this column out, so it gets its default
PAGE = 50                                                   # rows in the list of a foreign key
SHOWN = 200_000                                             # Qt lays out all lines of a text at once, so a longer one shows only its beginning


def edit(data_window):
    """Opens the selected row of a window of Browse Data."""
    rows = data_window.grid.selected_rows()
    if not data_window.page or not rows:
        data_window.app.toast(T('Select a row first.'))
        return
    cell = data_window.grid.cell
    _open(data_window, data_window.offset + rows[0], data_window.grid.columns[cell[1]].name if cell else None)


def create(data_window):
    """Opens the form for a new record."""
    if data_window.page and data_window.page.info.editable:
        _open(data_window)


def _open(data_window, at=None, focus=None):
    made = []
    if data_window.app.attempt(lambda: made.append(Form(data_window, at, focus))):
        form = made[0]
        form.exec()
        after = form.after or data_window.grid.setFocus
        form.deleteLater()
        after()


def soft(text):
    """Lets Qt break long words, which would make a label wider than the screen."""
    return re.sub(r'(\S{16})(?=\S)', '\\1\u200b', text)


def same(a, b):
    return a is b if a is MISSING or b is MISSING else recordform.same(a, b)


def shown(value):
    """The text that stands in an input."""
    return '' if value is None or value is MISSING else text_of(value)


# ---------------------------------------------------------------- the fields

class Field(QFrame):
    """Name, buttons for NULL and empty text, the control, and the rules of the column.
    value is what will be stored. typed is a text that is no value yet: half a date, or a search in another table."""
    textual, wide = False, False

    def __init__(self, form, c, old):
        super().__init__()
        self.form, self.c, self.old, self.value, self.first, self.typed = form, c, old, old, old, None
        self.locked, self.input = form.locked or c.generated, None
        self.setObjectName('recordField')
        self.setProperty('edited', False)
        name = label(soft(c.name.replace('&', '&&')), 'label')      # & marks a key in a label that belongs to an input
        name.setMinimumHeight(26)                           # as high as the small buttons, so that neighbours stand in one line
        head = QHBoxLayout()
        head.setSpacing(4)
        head.addWidget(name, 1)
        self.empty = self.mini(T('Empty text'), '', T('Store a text without letters in {0}', c.name)) if self.textual and not self.locked else None
        self.none = self.mini('NULL', None, T('Store no value in {0}', c.name)) if not (self.locked or c.notnull or c.auto) else None
        for b in filter(None, (self.empty, self.none)):
            head.addWidget(b)
        hint = recordform.hint(c, form.new)
        control, self.message = self.build(), label('', 'error')
        self.message.hide()
        if self.input:
            name.setBuddy(self.input)
            self.input.setAccessibleDescription(hint)
            if not self.input.accessibleName():
                self.input.setAccessibleName(c.name)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(8, 0, 0, 0)
        layout.setSpacing(3)
        layout.addLayout(head)
        for w in (control, self.message, label(soft(hint), 'hint') if hint else None):
            if w:
                layout.addWidget(w)
        layout.addStretch(1)

    def mini(self, text, value, tip):
        def toggle():
            self.set((MISSING if same(self.old, value) else self.old) if same(self.value, value) else value)
            self.show_value(self.value)
        b = button(text, toggle, 'mini', checkable=True)
        b.setToolTip(f'<span>{escape(tip)}</span>')
        b.setAccessibleDescription(tip)
        b.setAutoDefault(False)
        return b

    # what each kind of field defines
    def build(self):
        """Makes the control, and self.input, the widget that gets the focus."""

    def show_value(self, value):
        """Puts a value into the control. The value itself stays as it is."""

    def problem(self):
        """Why the field cannot be saved, or ''."""
        return ''

    def cleared(self):
        """What an emptied control means: the default in a new record, otherwise NULL, or empty text if there was text."""
        return MISSING if self.form.new else '' if self.textual and self.old is not None else None

    def set(self, value):
        if value is MISSING and not self.form.new:          # an old record has no default: a NULL that is switched off becomes empty
            value = '' if self.textual else None
        self.value, self.typed = value, None
        self.say('')
        self.refresh()

    def say(self, text):
        self.message.setText(text)
        self.message.setVisible(bool(text))

    def refresh(self):
        c, value = self.c, self.value
        if self.none:
            self.none.setChecked(value is None)
        if self.empty:
            self.empty.setChecked(value == '')
        if isinstance(self.input, (QLineEdit, QPlainTextEdit)):
            self.input.setPlaceholderText('NULL' if value is None else T('empty text') if value == '' else '' if value is not MISSING else T('default: {0}', c.dflt) if c.dflt is not None
                                          else T('automatic') if c.auto else T('required') if c.notnull else 'NULL')
        self.mark_invalid(False)
        if self.property('edited') != self.changed:
            set_kind(self, edited=self.changed)
        self.form.draw_sql()

    def mark_invalid(self, wrong):
        if self.input and bool(self.input.property('invalid')) != wrong:
            set_kind(self.input, invalid=wrong)

    @property
    def changed(self):
        return self.value is not MISSING and not same(self.value, self.old)

    @property
    def dirty(self):
        """Is there something to lose? What the form filled in by itself does not count."""
        return self.typed is not None or (self.changed and not same(self.value, self.first))

    @property
    def result(self):
        return self.value


class TextField(Field):
    textual = True

    def build(self):
        self.input = line_edit()
        self.input.setMaxLength(100_000_000)                # the limit of Qt is 32767
        self.input.setReadOnly(self.locked)
        self.input.textEdited.connect(self.edited)
        return self.input

    def edited(self, text):
        self.set(text or self.cleared())

    def show_value(self, value):
        self.input.setText(shown(value))
        self.input.setCursorPosition(0)


class NumberField(TextField):
    """Not a spin box: that would round big integers."""
    textual = False

    def problem(self):
        return recordform.number_problem(self.value) if isinstance(self.value, str) and not recordform.keeps_type(self.c) else ''

    @property
    def result(self):
        typed = isinstance(self.value, str) and not recordform.number_problem(self.value)
        return recordform.number_value(self.c, self.value) if typed else self.value


class LongField(Field):
    textual = wide = True

    def build(self):
        self.input = QPlainTextEdit()
        self.input.setTabChangesFocus(True)
        self.input.setFixedHeight(112)
        # Qt only knows \n; the line ends of Windows are put back
        self.windows = isinstance(self.old, str) and '\r\n' in self.old and not re.search(r'(?<!\r)\n', self.old)
        self.input.textChanged.connect(self.edited)
        return self.input

    def edited(self):
        text = raw_text(self.input)
        self.set((text.replace('\n', '\r\n') if self.windows else text) or self.cleared())

    def show_value(self, value):
        text = shown(value)
        cut = len(text) > SHOWN
        self.input.blockSignals(True)
        self.input.setLineWrapMode(QPlainTextEdit.NoWrap if re.search(r'\S{20000}', text[:SHOWN]) else QPlainTextEdit.WidgetWidth)
        self.input.setPlainText(text[:SHOWN])
        self.input.setReadOnly(self.locked or cut)
        self.input.blockSignals(False)
        if cut:
            self.say(T('Only the beginning is shown. Save the value as a file to see all of it.'))


class BoolField(Field):
    def build(self):
        self.input = QCheckBox()
        self.input.setAccessibleName(self.c.name)
        self.input.setEnabled(not self.locked)
        self.input.clicked.connect(self.edited)
        return self.input

    def edited(self, *_):
        self.set(0 if shown(self.value) == '1' else 1)
        self.show_value(self.value)

    def refresh(self):
        super().refresh()
        self.show_value(self.value)

    def show_value(self, value):
        on = shown(value) == '1'
        self.input.setCheckState(Qt.PartiallyChecked if value is None or value is MISSING else Qt.Checked if on else Qt.Unchecked)
        self.input.setText(T('Default') if value is MISSING else T('No value') if value is None else T('Yes (1)') if on else T('No (0)'))


class DateField(Field):
    """The text in the format of the column, so nothing else can be stored, with a calendar beside it."""

    def build(self):
        self.input = line_edit()
        self.input.setReadOnly(self.locked)
        self.input.textEdited.connect(self.edited)
        if self.locked or not self.c.date.startswith('Y'):
            return self.input
        self.calendar_button = button('', self.open_calendar, tip=T('Calendar'), icon='chevron')
        self.calendar_button.setFixedWidth(34)
        self.calendar_button.setStyleSheet('padding: 0;')
        self.calendar_button.setAutoDefault(False)
        today = button(T('Today'), self.today)
        today.setToolTip(f"<span>{escape(T('Set {0} to today', self.c.name))}</span>")
        today.setAutoDefault(False)
        Shortcut(self.input, 'Alt+Down', self.open_calendar)
        return row(self.input, self.calendar_button, today, gap=6)

    def edited(self, text):
        text = text.strip()
        if not text:
            self.set(self.cleared())
        elif recordform.date_format(text) == self.c.date:
            self.set(text)
        else:
            self.typed = text
            self.say('')
            self.form.draw_sql()

    def show_value(self, value):
        self.input.setText(shown(value))
        self.input.setCursorPosition(0)

    def problem(self):
        return T('This date is not complete.') if self.typed is not None else ''

    def when(self):
        """The date and time that stand in the field, or None."""
        text = shown(self.value)
        return recordform.parse_date(text) if self.typed is None and recordform.date_format(text) == self.c.date else None

    def put(self, day, clock):
        """Another day. The time that was there stays."""
        old = self.when()
        self.set(recordform.write_date(self.c.date, datetime.combine(day, old.time() if old else clock)))
        self.show_value(self.value)
        self.input.setFocus()

    def today(self):
        now = datetime.now()
        self.put(now.date(), now.time())

    def open_calendar(self):
        popup = self.popup = QFrame(self, Qt.Popup)
        popup.setObjectName('calendar')
        popup.setAttribute(Qt.WA_DeleteOnClose)
        calendar = QCalendarWidget()
        calendar.setLocale(QLocale(QLocale.Turkish if i18n.current == 'tr' else QLocale.English))
        calendar.setFirstDayOfWeek(Qt.Monday)
        calendar.setVerticalHeaderFormat(QCalendarWidget.NoVerticalHeader)
        plain = QTextCharFormat()
        plain.setForeground(theme.color('ink'))
        for day in (Qt.Saturday, Qt.Sunday):                # Qt writes them in a red that cannot be read on dark
            calendar.setWeekdayTextFormat(day, plain)
        arrow = theme.icon('right', 'mute').pixmap(16, 16)
        for name, turn in (('qt_calendar_prevmonth', 180), ('qt_calendar_nextmonth', 0)):       # the ones of Qt are always black
            calendar.findChild(QToolButton, name).setIcon(QIcon(arrow.transformed(QTransform().rotate(turn))))
        old = self.when()
        if old:
            calendar.setSelectedDate(QDate(old.year, old.month, old.day))

        def pick(day):
            if popup.isVisible():                           # a double click sends two signals
                popup.close()
                self.put(day.toPython(), time())
        calendar.clicked.connect(pick)
        calendar.activated.connect(pick)
        layout = QVBoxLayout(popup)
        layout.setContentsMargins(4, 4, 4, 4)
        layout.addWidget(calendar)
        popup.adjustSize()
        place, screen = self.input.mapToGlobal(QPoint(0, self.input.height() + 3)), self.screen().availableGeometry()
        if place.y() + popup.height() > screen.bottom():
            place.setY(self.input.mapToGlobal(QPoint(0, 0)).y() - popup.height() - 3)
        popup.move(min(place.x(), screen.right() - popup.width()), max(place.y(), screen.top()))
        popup.show()
        calendar.setFocus()


class BlobField(Field):
    def build(self):
        self.picture, self.size_text = QLabel(), label('', 'hint')
        self.picture.setAccessibleName(T('Picture stored in this cell'))
        box = row(self.picture, self.size_text, 'stretch', gap=10)
        if self.locked:
            return box
        self.input = button(T('Load file'), self.load)
        self.input.setAutoDefault(False)
        names = [c.name for c in self.form.data.grid.columns]
        panel = button(T('Open in Edit Cell'), lambda: self.form.open_cell(names.index(self.c.name))) if not self.form.new and self.c.name in names else None
        if panel:
            panel.setAutoDefault(False)
        return column(box, row(self.input, panel, 'stretch', gap=6), gap=6)

    def show_value(self, value):
        blob = isinstance(value, bytes)
        self.size_text.setText(T('BLOB, {0} bytes', f'{len(value):,}') if blob else shown(value) or T('No value'))
        image = QImage.fromData(value) if blob and image_type(value) else QImage()
        self.picture.setVisible(not image.isNull())
        if not image.isNull():
            size = image.size().scaled(QSize(120, 90), Qt.KeepAspectRatio)
            grows = size.width() > image.width()            # small pictures stay sharp
            self.picture.setPixmap(QPixmap.fromImage(image.scaled(size, Qt.KeepAspectRatio, Qt.FastTransformation if grows else Qt.SmoothTransformation)))

    def load(self):
        path, _ = QFileDialog.getOpenFileName(self.form, T('Load file'))
        if path:
            def read():
                self.set(Path(path).read_bytes())
                self.show_value(self.value)
            self.form.guard(read)


class LinkField(Field):
    """A search box with a list. The text is the label of the row, the key stands beside it."""

    def build(self):
        self.link, self.table = self.c.link, Database.label(self.c.link.table)
        self.rows = []
        self.input = line_edit()
        self.input.setReadOnly(self.locked)
        self.input.textEdited.connect(self.edited)
        self.input.installEventFilter(self)
        self.key = label('', 'hint', wrap=False)
        self.key.setFont(theme.mono(13))
        self.key.setMaximumWidth(130)
        self.key.hide()
        self.timer = QTimer(self, singleShot=True, interval=120)
        self.timer.timeout.connect(self.typed_enough)
        return row(self.input, self.key, gap=6)

    @property
    def list(self):
        """The list is shared by all fields of the form. None while another field uses it."""
        return self.form.list if self.form.list.owner is self else None

    def show_value(self, value):
        there = value is not None and value is not MISSING
        name = recordform.label(self.form.db, self.link, value) if there else None
        self.input.setText(name or shown(value))
        self.input.setCursorPosition(0)
        self.show_key(text_of(value) if name else '')
        self.say(T('No row of {0} has this key.', self.table) if there and name is None else '')

    def show_key(self, text):
        self.key.setText(text if len(text) < 16 else text[:15] + '…')
        self.key.setVisible(bool(text))

    def edited(self, text):
        self.show_key('')
        if text.strip():
            self.typed = text
            self.say('')
            self.form.draw_sql()
        else:
            self.set(self.cleared())
        self.timer.start()

    def typed_enough(self):
        if self.form.app.running:                           # SQLite is in the middle of another statement
            self.timer.start()
        elif self.input.hasFocus():
            self.open(self.input.text().strip())

    def open(self, text=''):
        def read():
            self.rows = recordform.search(self.form.db, self.link, text, PAGE)
        if self.locked or not self.form.guard(read):
            return
        end = T('The first 50 rows. Type to find others.') if len(self.rows) == PAGE else '' if self.rows else T('Nothing found.') if text else T('{0} has no rows yet.', self.table)
        self.form.list.open(self, [(name or text_of(k), text_of(k) if name else '') for k, name in self.rows], end, T('Rows of {0}', self.table))
        if text and self.rows:
            self.form.list.mark(0)

    def choose(self, chosen):
        self.timer.stop()
        self.form.list.hide()
        self.set(chosen[0])
        self.show_value(chosen[0])

    def settle(self):
        """Typing a full label or key and leaving the field is enough, as long as only one row fits."""
        self.timer.stop()
        if self.typed is None:
            return
        text = self.typed.strip()
        hits = [(k, name) for k, name in recordform.search(self.form.db, self.link, text, PAGE) if text_of(k) == text or (name is not None and lower(name) == lower(text))]
        if len(hits) == 1:
            self.choose(hits[0])
        else:
            self.say(T('Choose a row of {0} from the list.', self.table))

    def problem(self):
        self.settle()
        return self.message.text() if self.typed is not None else ''

    def eventFilter(self, watched, event):
        kind = event.type()
        if kind == QEvent.MouseButtonRelease and event.button() == Qt.LeftButton and not self.list and not self.locked:
            self.input.selectAll()
            self.open()
        elif kind == QEvent.FocusOut and event.reason() not in (Qt.ActiveWindowFocusReason, Qt.PopupFocusReason):
            if self in self.form.fields:                    # not while the form changes to another record
                self.form.guard(self.settle)
                if self.list:
                    self.list.hide()
        elif kind == QEvent.KeyPress and not self.locked:
            return self.pressed(event)
        return False

    def pressed(self, event):
        key, plain, step = event.key(), not event.modifiers() & Qt.ControlModifier, {Qt.Key_Down: 1, Qt.Key_Up: -1}.get(event.key())
        enter = key in (Qt.Key_Return, Qt.Key_Enter)
        if enter and plain and self.timer.isActive() and self.typed is not None:        # faster than the list
            self.timer.stop()
            self.open(self.typed.strip())
            if self.rows:
                self.choose(self.rows[0])
        elif step and not self.list:
            self.open((self.typed or '').strip())
        elif step and self.rows:
            self.list.mark((self.list.active + step) % len(self.rows) if self.list.active >= 0 else 0 if step > 0 else len(self.rows) - 1)
        elif enter and plain and self.list and self.list.active >= 0:
            self.choose(self.rows[self.list.active])
        elif key == Qt.Key_Escape and self.list:
            self.list.hide()
        else:
            return False
        return True


KINDS = {'text': TextField, 'number': NumberField, 'long': LongField, 'bool': BoolField, 'date': DateField, 'blob': BlobField, 'link': LinkField}


class PickLine(QStyledItemDelegate):
    """The label on the left, the key on the right."""

    def sizeHint(self, option, index):
        return QSize(100, 31)

    def paint(self, painter, option, index):
        painter.save()
        if option.state & (QStyle.State_Selected | QStyle.State_MouseOver):
            painter.fillRect(option.rect, theme.color('pick'))
        area, key = option.rect.adjusted(8, 0, -8, 0), index.data(Qt.UserRole)
        if key:
            painter.setFont(theme.mono(13))
            painter.setPen(theme.color('mute'))
            key = painter.fontMetrics().elidedText(key, Qt.ElideRight, int(area.width() * .45))
            painter.drawText(area, Qt.AlignRight | Qt.AlignVCenter, key)
            area.setRight(area.right() - painter.fontMetrics().horizontalAdvance(key) - 12)
        painter.setFont(option.font)
        painter.setPen(theme.color('ink'))
        painter.drawText(area, Qt.AlignLeft | Qt.AlignVCenter, painter.fontMetrics().elidedText(re.sub(r'[\r\n]+', ' ↵ ', index.data(Qt.DisplayRole)), Qt.ElideRight, area.width()))
        painter.restore()


class PickList(QFrame):
    """The rows to choose from, over the form and below the search box. The keyboard stays in the search box."""

    def __init__(self, form):
        super().__init__(form)
        self.owner = None
        self.setObjectName('pickList')
        self.list, self.end = QListWidget(), label('', 'hint')
        self.list.setFocusPolicy(Qt.NoFocus)
        self.list.setMouseTracking(True)
        self.list.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.list.setItemDelegate(PickLine(self.list))
        self.list.itemClicked.connect(lambda item: self.owner.choose(self.owner.rows[self.list.row(item)]))
        self.end.setContentsMargins(8, 4, 8, 4)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(4, 4, 4, 4)
        layout.setSpacing(0)
        layout.addWidget(self.list, 1)
        layout.addWidget(self.end)
        self.hide()

    @property
    def active(self):
        return self.list.currentRow()

    def mark(self, i):
        self.list.setCurrentRow(i)

    def open(self, owner, lines, end, name):
        self.owner = owner
        self.list.setAccessibleName(name)
        self.list.clear()
        for text, key in lines:
            item = QListWidgetItem(text)
            item.setData(Qt.UserRole, key)
            item.setData(Qt.AccessibleTextRole, f'{text} {key}'.strip())
            self.list.addItem(item)
        self.list.setCurrentRow(-1)
        self.list.setVisible(bool(lines))
        self.end.setText(end)
        self.end.setVisible(bool(end))
        form, width = self.parentWidget(), owner.input.width()
        top = owner.input.mapTo(form, QPoint(0, 0))
        below, above = form.height() - top.y() - owner.input.height() - 9, top.y() - 9
        height = min(230, 31 * len(lines) + (self.end.heightForWidth(width - 10) if end else 0) + 12)
        up = height > below and above > below
        height = min(height, above if up else below)
        self.setGeometry(QRect(top.x(), top.y() - height - 3 if up else top.y() + owner.input.height() + 3, width, height))
        self.show()
        self.raise_()

    def hideEvent(self, event):
        super().hideEvent(event)
        self.owner = None


# ---------------------------------------------------------------- the form

class Form(QDialog):
    """data: the window of Browse Data. at: position of the row in the filtered and sorted table, None for a new record."""
    show_sql = False                                        # remembered while the program runs

    def __init__(self, data, at=None, focus=None):
        super().__init__(data.app)
        info = data.page.info
        self.data, self.app, self.at, self.new, self.locked = data, data.app, at, at is None, not info.editable
        self.fields, self.key, self.after, self.added, self.two, self.drawing, self.sized = [], None, None, 0, None, True, False
        self.columns = recordform.columns(self.db, info)
        title = T('{0} in {1}', T('New record') if self.new else T('Record') if self.locked else T('Edit record'), Database.label(info.name))
        why = (T('This database was opened read-only.') if self.db.read_only else T('Views are read-only. See View, Unlock view editing.') if info.kind == 'view'
               else T('SQLite gives this table no key for its rows, so they cannot be edited here.'))
        self.setWindowTitle(title)
        self.setObjectName('record')
        self.setStyleSheet(self.style_())
        self.list = PickList(self)
        self.place, self.error = label('', 'hint', wrap=False), label('', 'error')
        self.error.hide()
        self.grid_widget = QWidget()
        self.grid_widget.setObjectName('page')
        self.grid = QGridLayout(self.grid_widget)
        self.grid.setContentsMargins(0, 0, 0, 0)
        self.grid.setHorizontalSpacing(20)
        self.grid.setVerticalSpacing(16)
        self.sql_button = button(T('Show the SQL'), self.toggle_sql, 'plain', checkable=True, name='showSql')
        self.sql_button.setChecked(Form.show_sql)
        self.sql_button.setAutoDefault(False)
        self.preview = column()
        sql = None if self.locked else column(row(self.sql_button, 'stretch'), self.preview, gap=6)
        self.area = scroll(column(self.grid_widget, sql, gap=14, margins=(0, 2, 10, 2), stretch=True))
        self.area.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.area.verticalScrollBar().valueChanged.connect(self.list.hide)
        self.back = self.next = self.another = None
        if self.new:
            self.another = button(T('Insert and add another'), self.add_another)
        else:
            self.back, self.next = button(T('Previous'), lambda: self.move_by(-1)), button(T('Next'), lambda: self.move_by(1))
        self.ok_button = button(T('Done') if self.locked else T('Insert') if self.new else T('Save'), self.accept, 'primary')
        layout = QVBoxLayout(self)
        layout.setContentsMargins(20, 18, 20, 16)
        layout.setSpacing(10)
        layout.addWidget(row(_grow(label(soft(title), 'h2')), self.place, gap=16))
        layout.addWidget(label(why if self.locked else T('Fields left empty get their default value or NULL. NULL means that there is no value.') if self.new else T('NULL means that there is no value.'), 'hint'))
        layout.addWidget(self.area, 1)
        layout.addWidget(self.error)
        layout.addWidget(row(self.another, self.back, self.next, 'stretch', None if self.locked else button(T('Cancel'), super().reject), self.ok_button))
        self.ok_button.setDefault(True)                     # only now, because the dialog has to know the button
        Shortcut(self, ['Ctrl+Return', 'Ctrl+Enter'], self.accept)
        self.setMinimumSize(430, 380)
        self.resize(min(780, data.app.screen().availableGeometry().width() - 40), 480)
        self.draw(focus)

    def showEvent(self, event):
        """As high as its fields. Their size is only known now."""
        super().showEvent(event)
        if not self.sized:
            self.sized = True
            screen, old = self.screen().availableGeometry(), self.geometry()
            height = max(380, min(self.area.widget().sizeHint().height() + self.height() - self.area.height() + 6, screen.height() - 90))
            self.setGeometry(old.x(), max(screen.top() + 40, old.center().y() - height // 2), old.width(), height)

    @property
    def db(self):
        return self.app.db

    @staticmethod
    def style_():
        c = theme.colors
        return f'''
#recordField {{ border: 0; border-left: 3px solid transparent; }} #recordField[edited=true] {{ border-left-color: {c['brick']}; }}
QPushButton[kind=mini], QPushButton[kind=mini]:focus {{ font-size: 12px; font-weight: 400; min-height: 22px; padding: 0 7px; color: {c['mute']}; background: transparent; border: 1px solid transparent; }}
QPushButton[kind=mini]:hover {{ background: {c['soft']}; }} QPushButton[kind=mini]:focus {{ border-color: {c['brick']}; }}
QPushButton[kind=mini]:checked {{ color: {c['ink']}; background: {c['pick']}; }}
#recordField QLineEdit[readOnly=true], #recordField QPlainTextEdit[readOnly=true] {{ background: {c['soft']}; color: {c['ink']}; }}
QLineEdit[invalid=true], QPlainTextEdit[invalid=true], QPushButton[invalid=true] {{ border: 2px solid {c['brick']}; }}
QCheckBox::indicator:indeterminate {{ background: {c['line']}; }}
#pickList, #calendar {{ background: {c['panel']}; border: 1px solid {c['mute']}; border-radius: 5px; }}
#calendar QToolButton {{ border: 0; background: transparent; }} #calendar QToolButton:hover {{ background: {c['soft']}; }} #calendar QToolButton::menu-indicator {{ image: none; }}
#calendar #qt_calendar_navigationbar {{ background: {c['panel']}; }} #calendar QSpinBox {{ min-width: 60px; }} #calendar QTableView::item {{ padding: 0; }}
'''

    def changeEvent(self, event):
        super().changeEvent(event)
        if event.type() == QEvent.PaletteChange and self.styleSheet() != self.style_():      # the system changed to dark
            self.setStyleSheet(self.style_())

    def guard(self, fn):
        """Runs fn and shows its error inside the form. True when it worked."""
        try:
            fn()
            return True
        except ERRORS as e:
            return self.fail(str(e))

    # ---------------------------------------------------------------- content

    def draw(self, focus=None):
        """Fills the form with the current record, or with nothing for a new one. focus: a column, or False to leave the keyboard alone."""
        data = self.data
        r = None if self.new else self.at - data.offset
        old_fields, self.fields = self.fields, []
        self.list.hide()
        for f in old_fields:
            f.hide()
            f.setParent(None)
            f.deleteLater()
        self.key, fields = None if self.new else data.page.keys[r], []
        for i, c in enumerate(self.columns):
            if self.new and c.generated:
                continue
            old = MISSING if self.new else data.page.rows[r][i]
            if isinstance(old, str) and data.s['encoding'] and not data.s['formats'].get(c.name) and data.page.shown:
                old = data.page.shown[r].get(c.name, old)   # text of old files, see Text encoding
            fields.append(KINDS[recordform.kind(c, None if old is MISSING else old)](self, c, old))
        self.fields, self.drawing = fields, True
        self.arrange(True)
        for f in fields:
            if self.new and isinstance(f, BoolField) and f.c.notnull and f.c.dflt is None:
                f.value = f.first = 0
            f.show_value(f.value)
            f.refresh()
        self.drawing = False
        self.draw_sql()
        self.error.hide()
        if not self.new:
            total = data.page.total
            self.place.setText(T('Row {0} of {1}', f'{self.at + 1:,}', f'{total:,}'))
            self.back.setEnabled(self.at > 0)
            self.next.setEnabled(self.at + 1 < total)
        self.area.verticalScrollBar().setValue(0)
        if focus is not False:
            ready = [f for f in fields if f.input]
            f = next((f for f in ready if f.c.name == focus), None) or next((f for f in ready if not f.locked and not f.c.auto), None) or (ready or [None])[0]
            if f:
                f.input.setFocus()
                later(f, lambda: self.area.ensureWidgetVisible(f, 0, 4))        # when the sizes are known

    def arrange(self, force=False):
        """Two fields side by side when there is room. A long text takes the whole line."""
        two = self.width() >= 620
        if two == self.two and not force:
            return
        self.two, r, c = two, 0, 0
        while self.grid.count():
            self.grid.takeAt(0)
        for f in self.fields:
            wide = two and f.wide
            if wide and c:
                r, c = r + 1, 0
            self.grid.addWidget(f, r, c, 1, 2 if wide else 1)
            f.show()
            c += 1
            if wide or not two or c == 2:
                r, c = r + 1, 0
        self.grid.setColumnStretch(0, 1)
        self.grid.setColumnStretch(1, 1 if two else 0)
        self.grid.setColumnMinimumWidth(1, 0)

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self.list.hide()
        self.arrange()

    def changes(self):
        return {f.c.name: f.result for f in self.fields if f.changed}

    @property
    def dirty(self):
        return not self.locked and any(f.dirty for f in self.fields)

    def toggle_sql(self):
        Form.show_sql = self.sql_button.isChecked()
        self.draw_sql()
        if Form.show_sql:
            later(self, lambda: self.area.ensureWidgetVisible(self.preview, 0, 0))

    def draw_sql(self):
        if self.locked or self.drawing:
            return
        self.preview.setVisible(Form.show_sql)
        if not Form.show_sql:
            return
        changes = self.changes()

        def write(v):
            return literal(v[:24])[:-1] + "...'" if isinstance(v, bytes) and len(v) > 24 else literal(v)
        if not self.new and not changes:
            replace_children(self.preview, label(T('Nothing has been changed yet.'), 'hint'))
            return
        block = sql_block(recordform.sql(self.data.page.info, self.key, changes, write), self.app.prefs)
        letters = max(20, (self.area.viewport().width() - 40) // block.fontMetrics().horizontalAdvance('m'))
        lines = sum(len(line) // letters + 1 for line in block.toPlainText()[:4000].split('\n'))
        block.setFixedHeight(min(150, (lines + 1) * block.fontMetrics().lineSpacing() + 14))
        block.setTabChangesFocus(True)
        replace_children(self.preview, block)

    # ---------------------------------------------------------------- saving

    def fail(self, message, field=None):
        """Shows an error in the form and marks the field it is about."""
        self.error.setText(soft('. '.join(filter(None, [message.rstrip('.') if self.app.explain(message) else message, self.app.explain(message)]))))
        self.error.show()

        def about(f):
            return re.search(rf'(?:constraint failed: (?:.*, )?[^,]*|cannot store \w+ value in \w+ column [^,]*)\.{re.escape(f.c.name)}(,|$)', message)
        field = field or next((f for f in self.fields if about(f)), None)
        if field and field.input:
            field.mark_invalid(True)
            field.input.setFocus()
            later(field, lambda: self.area.ensureWidgetVisible(field, 0, 4))
        return False

    def save(self):
        """Writes the record as one action. False, with everything still in the form, when SQLite refuses."""
        self.error.hide()
        found = []
        for f in self.fields:
            if not f.locked and (f.changed or f.typed is not None):
                if not self.guard(lambda: found.append(f.problem())):
                    return False
                if found[-1]:
                    return self.fail(f'{f.c.name}: {found[-1]}', f)
        data, changes, was_pending = self.data, self.changes(), self.db.pending
        info = data.page.info
        try:
            recordform.save(self.db, info, self.key, changes)
        except ERRORS as e:
            if was_pending and not self.db.pending:         # a rule with ON CONFLICT ROLLBACK took back the other changes too
                self.app.changed()
            return self.fail(str(e))
        if self.new:
            data.to_end()
        elif changes:
            self.key = recordform.key_after(info, self.key, changes)
            self.app.changed()
            at = self.position(self.key)                    # sorting may have moved the row, or the filter no longer fits
            if at is not None:
                self.at = at
                self.select()
        return True

    def add_another(self):
        if self.save():
            self.draw()
            self.added += 1
            self.place.setText(T('1 record added.') if self.added == 1 else T('{0} records added.', self.added))

    def accept(self):
        if self.locked or self.save():
            super().accept()

    def reject(self):
        """Escape and the close button of the window."""
        if self.leave():
            super().reject()

    def leave(self):
        """Asks what to do with unsaved edits. True when the record may be left."""
        if not self.dirty:
            return True
        drop = []

        def discard():
            drop.append(True)
            d.reject()
        d = Dialog(self, T('Unsaved edits'), label(T('This record has edits that are not saved.')), row(button(T('Discard edits'), discard), 'stretch'), ok=T('Insert') if self.new else T('Save'))
        saved = d.ask()
        d.deleteLater()
        return self.save() if saved else bool(drop)

    # ---------------------------------------------------------------- walking

    def select(self):
        """Shows the row of the form in the table, on another page if needed."""
        data, c = self.data, self.data.grid.cell[1] if self.data.grid.cell else 0
        r = self.at - data.offset
        if 0 <= r < len(data.page.rows):
            data.grid.select(r, c)
        else:
            data.go_to(self.at + 1)

    def move_by(self, step):
        """Goes to the row before or after this one, in the order of the table."""
        self.guard(lambda: self._move(step))

    def _move(self, step):
        data, at = self.data, self.at + step
        if not 0 <= at < data.page.total:
            return
        r = at - data.offset
        target = data.page.keys[r] if 0 <= r < len(data.page.keys) else next(iter(self.db.browse(data.table, **{**data.options(), 'limit': 1, 'offset': at}).keys), None)
        edited = self.dirty
        if not self.leave():
            return
        if edited:                                          # saving may have moved rows, so look for the neighbour itself
            found = self.position(target) if target else None
            at = min(at, data.page.total - 1) if found is None else found
        if at < 0:
            super().reject()
            self.app.toast(T('No row fits the filter any more.'))
            return
        self.at = at
        self.select()
        self.draw(False)                                    # the focus stays on the button, or goes to the other one at the end
        same_, other = (self.next, self.back) if step > 0 else (self.back, self.next)
        (same_ if same_.isEnabled() else other).setFocus()

    def position(self, key):
        """The position of a key in the filtered and sorted table, or None."""
        data = self.data
        page = data.page
        r = next((i for i, k in enumerate(page.keys) if key and recordform.same_key(k, key)), None)
        if r is not None:
            return data.offset + r
        if not key or data.offset == 0 and page.total <= len(page.rows):
            return None
        o = data.options()
        where, params, order = Database.conditions(page.info, o['filters'], o['anywhere'], o['sort'], not self.db.value("SELECT 'a' LIKE 'A'"))
        # All columns are named, because SQLite may read the keys alone from an index, in another order than the table shows
        every = ' + '.join(f'({ident(c.name)} IS NULL)' for c in page.info.columns)
        rows = self.db.query(f"SELECT {', '.join(page.info.key)}, {every} FROM {Database.table(data.table)}{where}{order}", params, log=False).rows
        return next((i for i, k in enumerate(rows) if recordform.same_key(k[:-1], key)), None)

    def open_cell(self, c):
        """Leaves the form for the side panel, where a value can be seen and changed in many ways."""
        if not self.leave():
            return
        data, r = self.data, self.at - self.data.offset

        def after():
            data.grid.select(r, c)
            self.app.dock.show('cell')
            text = self.app.dock.findChild(QPlainTextEdit, 'cellText')
            (text or data.grid).setFocus()
        self.after = after
        super().reject()


def _grow(widget):
    policy = widget.sizePolicy()
    policy.setHorizontalStretch(1)
    widget.setSizePolicy(policy)
    return widget
