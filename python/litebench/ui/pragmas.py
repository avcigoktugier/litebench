"""The Edit Pragmas tab: settings of the database file, facts about it, and checks."""
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QComboBox, QGridLayout, QVBoxLayout, QWidget

from ..core.i18n import T
from ..core.sqltext import split_statements
from . import theme
from .app import Tab
from .structure import no_wheel
from .widgets import Flow, button, column, label, line_edit, plain_table, replace_children, scroll, select, separator

INT = 2 ** 31


class Columns(QWidget):
    """Blocks side by side, in as many columns as there is room for."""
    WIDTH, GAP = 300, 36

    def __init__(self, *blocks):
        super().__init__()
        self.setObjectName('page')
        self.blocks, self.number = blocks, 0
        self.grid = QGridLayout(self)
        self.grid.setContentsMargins(16, 16, 16, 16)
        self.grid.setHorizontalSpacing(self.GAP)
        self.grid.setVerticalSpacing(24)
        self.setMinimumWidth(self.WIDTH + 32)
        self.arrange(1)

    def arrange(self, number):
        if number == self.number:
            return
        for i in range(max(self.number, number)):
            self.grid.setColumnStretch(i, 1 if i < number else 0)
        self.number = number
        for i, b in enumerate(self.blocks):
            self.grid.addWidget(b, i // number, i % number, Qt.AlignTop)
        self.grid.setRowStretch(len(self.blocks), 1)

    def resizeEvent(self, event):
        super().resizeEvent(event)
        self.arrange(max(1, min(len(self.blocks), (self.width() - 32 + self.GAP) // (self.WIDTH + self.GAP))))


class Pragmas(Tab):
    def __init__(self, window):
        super().__init__(window)
        self.title = T('Edit Pragmas')
        on_off = [('0', T('Off')), ('1', T('On'))]
        groups = [
            (T('Rules'), [
                ('foreign_keys', on_off, T('Check foreign keys. Applies while the file is open here.')),
                ('ignore_check_constraints', on_off, T('Skip CHECK rules when rows are written.')),
                ('recursive_triggers', on_off, T('Let a trigger start itself again.')),
                ('case_sensitive_like', on_off, T('Make LIKE tell a from A.')),
                ('automatic_index', on_off, T('Let SQLite build temporary indexes for slow queries.'))]),
            (T('File'), [
                ('page_size', ['512', '1024', '2048', '4096', '8192', '16384', '32768', '65536'], T('Bytes per page. Changing it rebuilds the file.')),
                ('auto_vacuum', [('0', T('None')), ('1', T('Full')), ('2', T('Incremental'))], T('Give free pages back. Changing it rebuilds the file.')),
                ('max_page_count', range(1, 4294967295), T('Largest number of pages the file may have.')),
                ('user_version', range(-INT, INT), T('A number for your own program, stored in the file.')),
                ('application_id', range(-INT, INT), T('Identifies the program the file belongs to.')),
                ('secure_delete', [('0', T('Off')), ('1', T('On')), ('2', T('Fast'))], T('Overwrite deleted content with zeros.'))]),
            (T('Writing'), [
                ('journal_mode', ['delete', 'truncate', 'persist', 'memory', 'wal', 'off'], T('How SQLite protects a write. WAL is stored in the file.')),
                ('journal_size_limit', range(-1, INT), T('Largest journal in bytes, -1 for no limit.')),
                ('wal_autocheckpoint', range(0, INT), T('Pages in the WAL before they are moved to the file.')),
                ('synchronous', [('0', T('Off')), ('1', T('Normal')), ('2', T('Full')), ('3', T('Extra'))], T('How carefully SQLite waits for the disk.')),
                ('fullfsync', on_off, T('Stronger waiting on macOS.')),
                ('checkpoint_fullfsync', on_off, T('The same during WAL checkpoints.')),
                ('locking_mode', ['normal', 'exclusive'], T('Keep the file locked between writes.')),
                ('temp_store', [('0', T('Default')), ('1', T('File')), ('2', T('Memory'))], T('Where temporary tables live.'))])]
        self.inputs, self.facts = {}, column(gap=6)
        self.locked = label(T('Write or revert the pending changes to edit these settings.'), 'notice')
        self.analyze = button(T('Analyze'), self.run_analyze)
        self.optimize = button(T('Optimize'), self.run_optimize)
        self.compact_button = button(T('Compact Database'), self.compact)
        self.result = column(gap=6)
        this_file = column(label(T('This file'), 'h3'), self.facts, label(T('Maintenance'), 'h3'),
                           Flow(button(T('Integrity Check'), lambda: self.check('PRAGMA integrity_check', T('Integrity check: ok.'))), button(T('Quick Check'), lambda: self.check('PRAGMA quick_check', T('Quick check: ok.'))),
                                button(T('Foreign-Key Check'), lambda: self.check('PRAGMA foreign_key_check', T('Every foreign key points to an existing row.'))), self.analyze, self.optimize, self.compact_button),
                           self.result, gap=10)
        blocks = [column(label(title, 'h3'), self.locked if i == 0 else None, *(self._line(*entry) for entry in entries), gap=10) for i, (title, entries) in enumerate(groups)]
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(scroll(Columns(this_file, *blocks)))

    def _line(self, name, options, help):
        if isinstance(options, range):
            w = line_edit(name=f'p-{name}')
            w.editingFinished.connect(lambda: self._typed(name, options))
        else:
            w = no_wheel(select(options, on_change=lambda v: self.set(name, v), name=f'p-{name}'))
            w.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
        w.setFixedWidth(122)
        w.setAccessibleName(name)
        w.setAccessibleDescription(help)
        self.inputs[name] = w
        title = label(name, wrap=False)
        title.setFont(theme.mono(13))
        title.setBuddy(w)
        out = QWidget()
        out.setObjectName('page')
        grid = QGridLayout(out)
        grid.setContentsMargins(0, 0, 0, 0)
        grid.setVerticalSpacing(4)
        grid.setColumnStretch(0, 1)
        grid.addWidget(title, 0, 0)
        grid.addWidget(w, 0, 1)
        grid.addWidget(label(help, 'hint'), 1, 0, 1, 2)
        grid.addWidget(separator(), 2, 0, 1, 2)
        return out

    # ---------------------------------------------------------------- reading and writing

    def value(self, name):
        """The state of a setting as text."""
        db = self.app.db
        if name == 'case_sensitive_like':                   # this PRAGMA cannot be read, but its effect can be seen
            return str(int(not db.value("SELECT 'a' LIKE 'A'")))
        v = db.pragma(name)
        return '' if v is None else str(v).lower()

    def refresh(self, schema=True):
        app, db = self.app, self.app.db
        locked = db.pending or db.read_only
        for name, w in self.inputs.items():
            w.blockSignals(True)
            v = self.value(name)
            if isinstance(w, QComboBox):
                w.setCurrentIndex(w.findData(v))
            elif w.text() != v:
                w.setText(v)
            w.setEnabled(not locked)
            w.blockSignals(False)
        self.locked.setVisible(db.pending)
        self.analyze.setEnabled(not db.read_only)
        self.optimize.setEnabled(not db.read_only)
        self.compact_button.setEnabled(not locked)
        pages, size = db.pragma('page_count'), db.pragma('page_size')
        cipher = (T('SQLCipher, custom settings') if app.cipher['version'] == 'custom' else f"SQLCipher {app.cipher['version']}") if app.password else T('none')
        facts = [(T('File size'), f'{self._kib(pages * size)} KiB'), (T('Pages'), T('{0} of {1} bytes', pages, size)), (T('Free pages'), self.value('freelist_count')), (T('Text encoding'), self.value('encoding').upper()),
                 (T('Encryption'), cipher), (T('SQLite version'), db.value('SELECT sqlite_version()'))]
        page = QWidget()
        page.setObjectName('page')
        grid = QGridLayout(page)
        grid.setContentsMargins(0, 0, 0, 0)
        grid.setColumnStretch(1, 1)
        grid.setHorizontalSpacing(18)
        for r, (name, v) in enumerate(facts):
            grid.addWidget(label(name, 'hint', wrap=False), r, 0, Qt.AlignTop)
            grid.addWidget(label(v), r, 1)
        replace_children(self.facts, page)
        replace_children(self.result)                       # it may not be true any more

    def reset(self):
        replace_children(self.result)

    @staticmethod
    def _kib(size):
        return f'{size / 1024:,.1f}'.removesuffix('.0')

    def set(self, name, value):
        def run():
            self.app.db.set_pragma(name, value)
            now = self.value(name)
            self.app.toast(T('SQLite keeps {0} at {1}.', name, now) if now and now != str(value).lower() else T('{0} is now {1}.', name, value))
        self.app.attempt(run)
        self.app.changed()                                  # also after an error: the input goes back to the real value

    def _typed(self, name, allowed):
        w, now = self.inputs[name], self.value(name)
        text = w.text().strip()
        if text == now:
            return
        try:
            number = int(text)
        except ValueError:
            number = None
        if number is None or number not in allowed:
            w.setText(now)
            self.app.toast(T('Enter a whole number from {0} to {1}.', allowed[0], allowed[-1]), True)
        elif str(number) == now:
            w.setText(now)
        else:
            self.set(name, number)

    # ---------------------------------------------------------------- maintenance

    def show_result(self, columns, rows, good):
        ok = not rows or (len(rows) == 1 and rows[0][0] == 'ok')
        replace_children(self.result, label(good, 'good') if ok else label(T('{0} problems found.', len(rows)), 'error'), None if ok else plain_table(columns, rows[:200], 10))

    def check(self, sql, good):
        db = self.app.db

        def run():
            with self.app.working(db):
                r = db.query(sql)
            self.show_result(r.columns, r.rows, good)
        replace_children(self.result)
        self.app.attempt(run)

    def _execute(self, sql):
        with self.app.working(self.app.db):
            return self.app.db.execute(split_statements(sql)[0])

    def run_analyze(self):
        if self.app.attempt(lambda: self._execute('ANALYZE')):
            self.app.toast(T('Statistics for the query planner were collected.'))
            self.app.changed(True)

    def run_optimize(self):
        def run():
            r = self._execute('PRAGMA optimize')
            self.app.changed(True)                          # it may have written statistics into the file
            self.show_result(r.columns, r.rows, T('SQLite optimized what it found useful.'))
        self.app.attempt(run)

    def compact(self):
        db = self.app.db

        def size():
            return db.pragma('page_count') * db.pragma('page_size')

        def run():
            before = size()
            self._execute('VACUUM')
            self.app.toast(T('Compacted from {0} to {1} KiB.', self._kib(before), self._kib(size())))
        if self.app.attempt(run):
            self.app.changed()
