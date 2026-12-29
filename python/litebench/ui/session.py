"""Keeps the open database and what is on the screen for the next start. The hard part, pending changes, is in core/session.py."""
import os
from datetime import datetime
from pathlib import Path

from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QHBoxLayout, QWidget

from ..core.i18n import T
from ..core.session import Store
from .prefs import add_function, home
from .widgets import ERRORS, button, label


class SessionKeeper:
    def __init__(self, window):
        self.window, self.restored, self.bar, self.told = window, None, None, None
        self.store = Store(home() / 'session')
        self.timer = QTimer(window)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(self._due)
        self.problem, self.stamp = '', None

    # ---------------------------------------------------------------- at the start

    def _prepare(self, db):
        for f in self.window.prefs['functions']:
            try:
                add_function(db, f['name'], f['code'])
            except ERRORS:
                pass                                        # the action that needs it then says so

    def restore(self):
        """The database of the last time, or None."""
        try:
            self.restored = self.store.restore(self._prepare)
        except ERRORS as e:
            self.problem = str(e)
            return None
        if not self.restored:
            return None
        path = self._linked(self.restored.extra)
        self.window.path = path
        self.linked()
        return self.restored.db

    @staticmethod
    def _linked(extra):
        """The file that Write Changes writes to: kept only when nobody has changed the file in the meantime."""
        path, stamp = (extra or {}).get('path'), (extra or {}).get('stamp')
        try:
            return Path(path) if path and stamp and os.stat(path).st_mtime_ns == stamp else None
        except OSError:
            return None

    def linked(self):
        """The file was just read or written: from now on a later change of it comes from somebody else."""
        try:
            self.stamp = os.stat(self.window.path).st_mtime_ns if self.window.path else None
        except OSError:
            self.stamp = None

    def show_notice(self, restored):
        """Brings back what was on the screen, and says what was reopened."""
        w = self.window
        if self.problem:
            w.toast(self.problem, True)
        if not restored:
            return
        r, extra = self.restored, self.restored.extra or {}
        self.restored = None
        for name, state in (extra.get('tabs') or {}).items():
            if name in w.tabs and name != 'execute' and state is not None:      # the SQL editors keep their own text
                w.attempt(lambda name=name, state=state: w.tabs[name].restore(state))
        w.show_tab(extra.get('tab') if extra.get('tab') in w.tabs else 'structure')
        n, many = r.count, T('change') if r.count == 1 else T('changes')
        parts = [T('{0} was reopened.', r.db.name) + T(' Saved {0} on {1}. {2}', T('on this computer'), r.time.strftime('%d.%m.%Y, %H:%M') if isinstance(r.time, datetime) else r.time, '').rstrip()]
        if n and not r.lost:
            parts.append(T('Its {0} pending changes are back as one action: undo, write or revert them together.', n) if r.joined and n > 1 else T('{0} pending {1} {2} back too.', n, many, T('is') if n == 1 else T('are')))
        if r.lost:
            parts.append(T('{0} {1} that {2} not written could not be brought back. You see the last written state.', r.lost, T('change') if r.lost == 1 else T('changes'), T('was') if r.lost == 1 else T('were')))
        if extra.get('path') and not w.path:
            parts.append(T('The file {0} has changed or is gone, so Write Changes asks for a place.', Path(extra['path']).name))
        if extra.get('attached'):
            parts.append(T('Attached databases have to be attached again.'))
        self.bar = QWidget()
        self.bar.setObjectName('sessionBar')
        self.bar.setAttribute(Qt.WA_StyledBackground)
        self.bar.setAccessibleName(T('Saved session'))
        layout = QHBoxLayout(self.bar)
        layout.setContentsMargins(16, 7, 12, 7)
        layout.addWidget(label(' '.join(parts)), 1)
        layout.addWidget(button(T('Open the sample instead'), self._sample))
        layout.addWidget(button(T('Close'), self.hide, 'plain'))
        w.notices.addWidget(self.bar)
        self.told = w.db

    def _sample(self):
        if self.window.replace(self.window.sample):
            self.hide()

    def hide(self):
        if self.bar:
            self.bar.setParent(None)
            self.bar.deleteLater()
            self.bar = None

    # ---------------------------------------------------------------- while the program runs

    def _extra(self):
        w = self.window
        tabs = {name: t.state() for name, t in w.tabs.items()} if hasattr(w, 'tabs') else {}
        return {'path': str(w.path) if w.path else None, 'stamp': self.stamp, 'tab': w.tab.id if w.tab else 'structure', 'tabs': tabs, 'attached': bool(w.db.attached)}

    def touch(self):
        """Something has changed: save soon. A large database takes longer and is therefore saved less often."""
        if self.window.password:
            self.save_now()                                 # a readable copy must go away at once
        elif not self.timer.isActive():
            self.timer.start(int(max(.6, 10 * (self.store.cost or 0)) * 1000))

    def _due(self):
        if self.window.running:
            self.timer.start(500)
        else:
            self.save_now()

    def save_now(self):
        self.timer.stop()
        w = self.window
        why = self.store.save(w.db, self._extra(), encrypted=bool(w.password))
        message = self.store.message(why) if why else ''
        if message and self.told is not w.db and self.bar is None:
            self.told = w.db                                # once for each database
            w.toast(message)
        return why

    def keeps(self):
        """True when the open database will be there at the next start."""
        return not self.store.refusal(self.window.db, bool(self.window.password))

    def forget(self):
        def run():
            self.timer.stop()
            self.store.forget(self.window.db)
            self.hide()
            self.window.toast(T('The saved session was deleted. The open database is not kept for the next start any more.'))
        self.window.attempt(run)

    def close(self):
        self.timer.stop()
        self.store.close()
