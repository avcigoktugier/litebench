"""The data table used by Browse Data and Execute SQL: a Qt table with sort, filter and summary controls in its header."""
import re

from PySide6.QtCore import QAbstractTableModel, QEvent, QItemSelection, QItemSelectionModel, QModelIndex, QRect, QSize, Qt, Signal
from PySide6.QtGui import QColor, QFont, QImage, QKeySequence, QPixmap
from PySide6.QtWidgets import QAbstractItemView, QApplication, QHeaderView, QLineEdit, QStyledItemDelegate, QTableView

from ..core import csvtext
from ..core.database import Database, text_of
from ..core.i18n import T
from ..core.sqltext import ident, literal
from . import theme

FILTER_HEIGHT = 34


class GridColumn:
    """at: position of the value in a row; get: a function of the row number instead (rowid)"""

    def __init__(self, name, at=0, type='', pk=0, fk=None, width=0, no_filter=False, generated=False, get=None):
        self.name, self.at, self.type, self.pk, self.fk = name, at, type, pk, fk
        self.width, self.no_filter, self.generated, self.get = width, no_filter, generated, get


class GridModel(QAbstractTableModel):
    def __init__(self, grid):
        super().__init__()
        self.grid, self.columns, self.rows, self.shown, self.first = grid, [], [], None, 1

    def rowCount(self, parent=QModelIndex()):
        return 0 if parent.isValid() else len(self.rows)

    def columnCount(self, parent=QModelIndex()):
        return 0 if parent.isValid() else len(self.columns)

    def value(self, r, c):
        column = self.columns[c]
        return column.get(r) if column.get else self.rows[r][column.at]

    def text(self, r, c):
        v, prefs, name = self.value(r, c), self.grid.prefs, self.columns[c].name
        if self.shown and name in self.shown[r]:
            v = self.shown[r][name]
        if v is None:
            return prefs['nullText']
        if isinstance(v, bytes):
            return prefs['blobText'] or T('BLOB, {0} bytes', f'{len(v):,}')
        text, limit = text_of(v), prefs['symbolLimit']
        return text[:limit] + '…' if len(text) > limit else text

    def data(self, index, role=Qt.DisplayRole):
        r, c = index.row(), index.column()
        if role == Qt.DisplayRole:
            v = self.value(r, c)
            if self.grid.prefs['images'] and isinstance(v, bytes) and image_type(v):
                return None
            text = self.text(r, c)
            return text if self.grid.prefs['wrapCells'] else re.sub(r'[\r\n]+', ' ↵ ', text)
        if role not in (Qt.ForegroundRole, Qt.BackgroundRole, Qt.FontRole, Qt.TextAlignmentRole, Qt.DecorationRole, Qt.EditRole, Qt.ToolTipRole):
            return None
        v, style = self.value(r, c), self.grid.style_of(r, c)
        kind = 'null' if v is None else 'blob' if isinstance(v, bytes) else 'text'
        if role == Qt.EditRole:
            return '' if v is None else text_of(v)
        if role == Qt.TextAlignmentRole:
            side = (style or {}).get('align') or ('right' if isinstance(v, (int, float)) else 'left')
            return int(Qt.AlignVCenter | {'left': Qt.AlignLeft, 'right': Qt.AlignRight, 'center': Qt.AlignHCenter, 'justify': Qt.AlignJustify}[side])
        if role == Qt.ForegroundRole:
            chosen = (style or {}).get('color') or self.grid.prefs[kind + 'Color']
            return QColor(chosen) if chosen else theme.color('mute') if kind != 'text' else theme.color('blue') if self.columns[c].fk else None
        if role == Qt.BackgroundRole:
            chosen = (style or {}).get('background') or self.grid.prefs[kind + 'Back']
            return QColor(chosen) if chosen else None
        if role == Qt.FontRole:
            font = QFont(self.grid.font())
            font.setItalic(kind != 'text' or bool((style or {}).get('italic')))
            font.setBold(bool((style or {}).get('bold')))
            font.setUnderline(bool((style or {}).get('underline')) or (self.columns[c].fk is not None and v is not None))
            return font
        if role == Qt.DecorationRole and self.grid.prefs['images'] and isinstance(v, bytes) and image_type(v):
            image = QImage.fromData(v)
            return QPixmap.fromImage(image.scaled(120, 48, Qt.KeepAspectRatio, Qt.SmoothTransformation)) if not image.isNull() else None
        return None

    def headerData(self, n, orientation, role=Qt.DisplayRole):
        if orientation == Qt.Vertical:
            return f'{self.first + n}' if role == Qt.DisplayRole else int(Qt.AlignRight | Qt.AlignVCenter) if role == Qt.TextAlignmentRole else None
        column = self.columns[n]
        if role == Qt.DisplayRole:
            return column.name + self.grid.arrow(column.name)
        if role == Qt.ToolTipRole:
            return ', '.join(filter(None, [column.type, column.pk and T('primary key'), column.fk and T('refers to {0}', column.fk)]))
        if role == Qt.TextAlignmentRole:
            return int(Qt.AlignLeft | Qt.AlignVCenter)
        return None

    def flags(self, index):
        return Qt.ItemIsEnabled | Qt.ItemIsSelectable | Qt.ItemIsEditable

    def setData(self, index, value, role=Qt.EditRole):
        if role != Qt.EditRole:
            return False
        v = self.value(index.row(), index.column())
        if value != ('' if v is None else text_of(v)):
            self.grid.on_edit(index.row(), index.column(), value)
        return True


def image_type(data):
    """png, jpeg, gif, webp or bmp by the first bytes, or None"""
    for start, name in ((b'\x89PNG', 'png'), (b'\xff\xd8\xff', 'jpeg'), (b'GIF8', 'gif'), (b'BM', 'bmp')):
        if data[:len(start)] == start:
            return name
    return 'webp' if data[:4] == b'RIFF' and data[8:12] == b'WEBP' else None


class GridHeader(QHeaderView):
    """Column titles: a click sorts, the small chart opens the summary, and a line of filter boxes stands below."""

    def __init__(self, grid):
        super().__init__(Qt.Horizontal, grid)
        self.grid, self.boxes, self.hover = grid, [], -1
        self.setSectionsClickable(True)
        self.setHighlightSections(False)
        self.setMouseTracking(True)
        self.setDefaultAlignment(Qt.AlignLeft | Qt.AlignVCenter)
        self.sectionResized.connect(self.place)
        grid.horizontalScrollBar().valueChanged.connect(self.place)

    def sizeHint(self):
        size = super().sizeHint()
        return QSize(size.width(), 32 + (FILTER_HEIGHT if self.grid.on_filter else 0))

    def set_filters(self, filters):
        for b in self.boxes:
            b.setParent(None)
            b.deleteLater()
        self.boxes = []
        if self.grid.on_filter:
            for i, c in enumerate(self.grid.model_.columns):
                b = QLineEdit(filters.get(c.name) or '', self)
                b.setPlaceholderText(T('Filter'))
                b.setAccessibleName(T('Filter ') + c.name)
                b.setVisible(not c.no_filter)
                b.setStyleSheet('min-height: 22px; font-size: 13px; font-weight: 400; padding: 0 5px;')
                b.textEdited.connect(lambda text, i=i: self.grid.on_filter(i, text))
                self.boxes.append(b)
        self.place()

    def place(self, *_):
        for i, b in enumerate(self.boxes):
            b.setGeometry(QRect(self.sectionViewportPosition(i) + 4, 32 + 4, self.sectionSize(i) - 9, 25))

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self.place()

    def icon_rect(self, i):
        return QRect(self.sectionViewportPosition(i) + self.sectionSize(i) - 25, 6, 20, 20)

    def paintSection(self, painter, rect, i):
        painter.save()
        painter.fillRect(rect, theme.color('soft'))
        painter.setPen(theme.color('line'))
        painter.drawLine(rect.bottomLeft(), rect.bottomRight())
        painter.drawLine(rect.topRight(), rect.bottomRight())
        column = self.grid.model_.columns[i]
        font = QFont(self.font())
        font.setBold(True)
        painter.setFont(font)
        painter.setPen(theme.color('ink'))
        space = 30 if self.grid.on_summary and not column.no_filter else 8
        area = QRect(rect.left() + 9, rect.top(), rect.width() - 9 - space, 32)
        text = painter.fontMetrics().elidedText(self.grid.model_.headerData(i, Qt.Horizontal), Qt.ElideRight, area.width())
        painter.drawText(area, Qt.AlignVCenter | Qt.AlignLeft, text)
        if column.pk:                                       # the primary key is underlined
            width = min(painter.fontMetrics().horizontalAdvance(column.name), area.width())
            painter.fillRect(QRect(area.left(), area.center().y() + 9, width, 2), theme.color('brick'))
        if space == 30:
            painter.setOpacity(1 if self.hover == i or self.grid.summary_column == column.name else .45)
            theme.icon('chart', 'brick' if self.grid.summary_column == column.name else 'mute').paint(painter, self.icon_rect(i).adjusted(2, 2, -2, -2))
        painter.restore()

    def mouseMoveEvent(self, event):
        i = self.logicalIndexAt(event.position().toPoint())
        if i != self.hover:
            self.hover = i
            self.viewport().update()
        super().mouseMoveEvent(event)

    def leaveEvent(self, event):
        self.hover = -1
        self.viewport().update()
        super().leaveEvent(event)

    def mouseReleaseEvent(self, event):
        point = event.position().toPoint()
        i, moved = self.logicalIndexAt(point), self.cursor().shape() == Qt.SplitHCursor
        super().mouseReleaseEvent(event)
        if i < 0 or moved or event.button() != Qt.LeftButton:
            return
        column = self.grid.model_.columns[i]
        if self.grid.on_summary and not column.no_filter and self.icon_rect(i).contains(point):
            self.grid.on_summary(column.name)
        elif self.grid.on_sort and not column.no_filter:
            self.grid.on_sort(i, bool(event.modifiers() & (Qt.ControlModifier | Qt.ShiftModifier)))

    def contextMenuEvent(self, event):
        i = self.logicalIndexAt(event.pos())
        if i >= 0 and self.grid.on_menu:
            self.grid.on_menu(i, event.globalPos())


class Editor(QStyledItemDelegate):
    def createEditor(self, parent, option, index):
        e = QLineEdit(parent)
        e.setFrame(False)
        e.setStyleSheet(f"border: 2px solid {theme.colors['brick']}; border-radius: 0; padding: 0 5px; min-height: 0;")
        return e

    def paint(self, painter, option, index):
        super().paint(painter, option, index)
        view = option.widget
        if view is not None and index == view.currentIndex():
            pen = painter.pen()
            painter.setPen(theme.color('brick'))
            painter.drawRect(option.rect.adjusted(0, 0, -1, -1))
            painter.drawRect(option.rect.adjusted(1, 1, -2, -2))
            painter.setPen(pen)


class Grid(QTableView):
    """Functions that a screen may set: on_select(row, col), on_edit(row, col, text), can_edit(col), on_sort(col, add), on_filter(col, text),
    on_paste(row, col, matrix), on_clear(cells), on_menu(col, position), on_follow(row, col), on_resize(col, width), on_range(text),
    on_summary(column name), style_of(row, col) -> dict with color, background, bold, italic, underline, align."""
    resized = Signal()

    def __init__(self, prefs, **functions):
        super().__init__()
        self.prefs = prefs
        self.on_select = self.on_edit = self.can_edit = self.on_sort = self.on_filter = self.on_paste = self.on_clear = None
        self.on_menu = self.on_follow = self.on_resize = self.on_range = self.on_summary = None
        self.style_of = lambda r, c: None
        self.name = lambda: 'table_name'
        self.__dict__.update(functions)
        self.sort, self.freeze, self.summary_column, self.quiet = [], 0, None, False
        self.model_ = GridModel(self)
        self.setModel(self.model_)
        self.setHorizontalHeader(GridHeader(self))
        self.setItemDelegate(Editor(self))
        self.setSelectionMode(QAbstractItemView.ExtendedSelection)
        self.setEditTriggers(QAbstractItemView.DoubleClicked)
        self.setVerticalScrollMode(QAbstractItemView.ScrollPerPixel)
        self.setHorizontalScrollMode(QAbstractItemView.ScrollPerPixel)
        self.setWordWrap(False)
        self.setTabKeyNavigation(False)
        self.setCornerButtonEnabled(False)
        self.verticalHeader().setDefaultSectionSize(29)
        self.verticalHeader().setSectionResizeMode(QHeaderView.Fixed)
        self.horizontalHeader().sectionResized.connect(self._sized)
        self.selectionModel().currentChanged.connect(self._current)
        self.selectionModel().selectionChanged.connect(self._range)
        self.frozen = None

    # ---------------------------------------------------------------- content

    @property
    def columns(self):
        return self.model_.columns

    @property
    def rows(self):
        return self.model_.rows

    def value(self, r, c):
        return self.model_.value(r, c)

    @property
    def cell(self):
        """(row, column) of the current cell, or None"""
        i = self.currentIndex()
        return (i.row(), i.column()) if i.isValid() else None

    def arrow(self, name):
        for n, (column, descending) in enumerate(self.sort, 1):
            if column == name:
                return (' ▼' if descending else ' ▲') + (str(n) if len(self.sort) > 1 else '')
        return ''

    def set_columns(self, columns, sort=(), filters=None, freeze=0):
        """Another table or other columns. The rows must be set afterwards."""
        self.quiet = True
        self.model_.beginResetModel()
        self.model_.columns, self.model_.rows, self.model_.shown = list(columns), [], None
        self.sort, self.freeze = list(sort), freeze
        self.model_.endResetModel()
        self.horizontalHeader().set_filters(filters or {})
        self.quiet = False
        self._fresh = True

    def set_rows(self, rows, first=1, shown=None):
        keep, scrolled = self.cell, self.verticalScrollBar().value()
        self.quiet = True
        self.model_.beginResetModel()
        self.model_.rows, self.model_.first, self.model_.shown = rows, first, shown
        self.model_.endResetModel()
        font = QFont(theme.FAMILY)
        font.setPixelSize(self.prefs['gridSize'])
        self.setFont(font)
        self.verticalHeader().setDefaultSectionSize(max(24, self.prefs['gridSize'] + 15))
        self.setWordWrap(self.prefs['wrapCells'])
        if getattr(self, '_fresh', False):
            self._widths()
            self._fresh = False
        if self.prefs['wrapCells'] or self.prefs['images']:
            self.resizeRowsToContents()
        self._freeze()
        if keep and keep[0] < len(rows) and keep[1] < len(self.columns):
            self.setCurrentIndex(self.model_.index(*keep))
            self.verticalScrollBar().setValue(scrolled)
        self.quiet = False
        if self.on_range:
            self.on_range('')

    def _widths(self):
        """As wide as the first rows need, but no column takes the whole screen."""
        metrics, header = self.fontMetrics(), self.horizontalHeader()
        for i, c in enumerate(self.columns):
            if not c.width:
                texts = [self.model_.text(r, i)[:80] for r in range(min(len(self.rows), 60))]
                title = metrics.horizontalAdvance(c.name) * 1.12 + 50
                c.fitted = int(min(320, max([title, 104 if self.on_filter else 60] + [metrics.horizontalAdvance(t.replace('\n', ' ')) + 24 for t in texts])))
            header.resizeSection(i, c.width or c.fitted)

    def _sized(self, i, old, new):
        if not self.quiet and i < len(self.columns) and QApplication.mouseButtons() & Qt.LeftButton:
            self.columns[i].width = new
            if self.on_resize:
                self.on_resize(i, new)
        if self.frozen:
            self._freeze()

    # ---------------------------------------------------------------- frozen columns

    def _freeze(self):
        """The first columns are shown a second time in a table on top that does not scroll sideways."""
        if not self.freeze:
            if self.frozen:
                self.frozen.deleteLater()
                self.frozen = None
            return
        if not self.frozen:
            self.frozen = QTableView(self)
            self.frozen.setModel(self.model_)
            self.frozen.setSelectionModel(self.selectionModel())
            self.frozen.setItemDelegate(Editor(self.frozen))
            self.frozen.setFocusPolicy(Qt.NoFocus)
            self.frozen.verticalHeader().hide()
            self.frozen.horizontalHeader().hide()
            self.frozen.setEditTriggers(QAbstractItemView.NoEditTriggers)
            self.frozen.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
            self.frozen.setVerticalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
            self.frozen.setVerticalScrollMode(QAbstractItemView.ScrollPerPixel)
            self.frozen.setStyleSheet(f"QTableView {{ border-right: 2px solid {theme.colors['mute']}; }}")
            self.verticalScrollBar().valueChanged.connect(self._follow_scroll)
        self.frozen.setFont(self.font())
        self.frozen.verticalHeader().setDefaultSectionSize(self.verticalHeader().defaultSectionSize())
        width = 0
        for i in range(len(self.columns)):
            self.frozen.setColumnHidden(i, i >= self.freeze)
            if i < self.freeze:
                self.frozen.setColumnWidth(i, self.columnWidth(i))
                width += self.columnWidth(i)
        self.frozen.setGeometry(self.verticalHeader().width(), self.horizontalHeader().height(), min(width + 2, self.viewport().width()), self.viewport().height())
        self.frozen.show()
        self._follow_scroll()

    def _follow_scroll(self, *_):
        if self.frozen:
            self.frozen.verticalScrollBar().setValue(self.verticalScrollBar().value())

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self._freeze()

    # ---------------------------------------------------------------- selection

    def _current(self, current, _):
        if current.isValid() and not self.quiet and self.on_select:
            self.on_select(current.row(), current.column())
        self.viewport().update()

    def _range(self, *_):
        if self.on_range and not self.quiet:
            self.on_range(self.summary() if len(self.selectedIndexes()) > 1 else '')

    def select(self, r, c):
        if 0 <= r < len(self.rows) and 0 <= c < len(self.columns):
            index = self.model_.index(r, c)
            self.selectionModel().setCurrentIndex(index, QItemSelectionModel.ClearAndSelect)
            self.scrollTo(index)

    def select_block(self, r1, c1, r2, c2):
        self.selectionModel().select(QItemSelection(self.model_.index(r1, c1), self.model_.index(r2, c2)), QItemSelectionModel.ClearAndSelect)

    def cells(self):
        return sorted((i.row(), i.column()) for i in self.selectedIndexes())

    def selected_rows(self):
        """Row numbers that "Delete Record" applies to."""
        return sorted({r for r, _ in self.cells()}) or ([self.cell[0]] if self.cell else [])

    def selection_text(self, kind='plain'):
        """The selection for the clipboard: tab-separated, as INSERT statements, or with column names."""
        cells = self.cells()
        if not cells:
            return ''
        across, down = sorted({c for _, c in cells}), sorted({r for r, _ in cells})
        names, rows = [self.columns[c].name for c in across], [[self.value(r, c) for c in across] for r in down]
        if kind == 'insert':
            into = f"INSERT INTO {Database.table(self.name() or 'table_name')} ({', '.join(map(ident, names))}) VALUES "
            return '\n'.join(into + f"({', '.join(map(literal, r))});" for r in rows)
        single = len(rows) * len(names) == 1

        def text(v):
            s = '' if v is None else text_of(v)
            return '"' + s.replace('"', '""') + '"' if not single and re.search(r'[\t\r\n"]', s) else s
        return '\n'.join('\t'.join(map(text, r)) for r in ([names] if kind == 'names' else []) + rows)

    def summary(self):
        """Count, sum, average, minimum and maximum of the selected cells."""
        values = [self.value(r, c) for r, c in self.cells()]
        numbers = [v for v in values if isinstance(v, (int, float))]

        def f(n):
            return f'{n:,.4f}'.rstrip('0').rstrip('.') if isinstance(n, float) else f'{n:,}'
        out = T('{0} cells', len(values))
        return out + (T(', sum {0}, average {1}, min {2}, max {3}', f(sum(numbers)), f(sum(numbers) / len(numbers)), f(min(numbers)), f(max(numbers))) if numbers else '')

    # ---------------------------------------------------------------- keyboard, mouse, editing

    def edit(self, index, trigger=QAbstractItemView.AllEditTriggers, event=None):
        """Qt calls this for every way to start editing."""
        if trigger not in (QAbstractItemView.DoubleClicked, QAbstractItemView.AllEditTriggers) or not index.isValid() or not self.on_edit:
            return False
        if self.can_edit and not self.can_edit(index.column()):
            return False
        v = self.value(index.row(), index.column())
        if isinstance(v, bytes) or (isinstance(v, str) and re.search(r'[\r\n]', v)):
            self.window().toast(T('Use the Edit Cell panel for this value.'))
            return False
        return super().edit(index, trigger, event)

    def start_edit(self, typed=None):
        if self.edit(self.currentIndex()) is not False and typed is not None:
            editor = QApplication.focusWidget()
            if isinstance(editor, QLineEdit):
                editor.setText(typed)

    def keyPressEvent(self, event):
        key, text, control = event.key(), event.text(), bool(event.modifiers() & (Qt.ControlModifier | Qt.AltModifier))
        if event.matches(QKeySequence.Copy):
            QApplication.clipboard().setText(self.selection_text())
        elif event.matches(QKeySequence.Paste) and self.on_paste and self.cell:
            cells = self.cells() or [self.cell]
            self.on_paste(cells[0][0], min(c for _, c in cells), csvtext.parse(QApplication.clipboard().text(), '\t'))
        elif key in (Qt.Key_Return, Qt.Key_Enter, Qt.Key_F2) and self.cell and not control:
            self.start_edit()
        elif key in (Qt.Key_Delete, Qt.Key_Backspace) and self.on_clear and self.cell:
            self.on_clear(self.cells())
        elif text and text.isprintable() and not control and self.on_edit and self.cell:
            self.start_edit(text)
        else:
            super().keyPressEvent(event)

    def mousePressEvent(self, event):
        index = self.indexAt(event.position().toPoint())
        if event.modifiers() & Qt.ControlModifier and event.button() == Qt.LeftButton and index.isValid() and self.columns[index.column()].fk and self.on_follow:
            self.on_follow(index.row(), index.column())
            return
        super().mousePressEvent(event)

    def changeEvent(self, event):
        super().changeEvent(event)
        if event.type() == QEvent.PaletteChange:
            self.viewport().update()
