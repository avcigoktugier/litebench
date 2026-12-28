"""Colors, fonts, icons and the style sheet. The look is the one of the web version: a black bar, stone, and one brick red."""
from PySide6.QtCore import QByteArray, QRectF, Qt
from PySide6.QtGui import QColor, QFont, QFontDatabase, QGuiApplication, QIcon, QPainter, QPalette, QPixmap
from PySide6.QtSvg import QSvgRenderer

from ..core.i18n import DATA

FAMILY = 'Schibsted Grotesk'
MONO = 'Consolas'
BAR_INK, BAR_MUTE = '#f6f3ee', '#b9b2a8'        # text on the black bar, the same in both themes

LIGHT = dict(stone='#e7e4df', panel='#ffffff', soft='#f4f2ee', ink='#14120f', mute='#655f57', line='#cfcac2', brick='#b8321a', on_brick='#ffffff',
             bar='#14120f', pick='#f6ddd6', string='#2d6a3a', number='#7a4a00', blue='#1f6b9e', ochre='#a8740b', leaf='#3a7a4c', plum='#7b4b9c')
DARK = dict(stone='#171513', panel='#211e1b', soft='#2a2622', ink='#f1ede6', mute='#a9a197', line='#3d3832', brick='#e8664b', on_brick='#171513',
            bar='#0b0a09', pick='#4a2a21', string='#8cc795', number='#e0b063', blue='#6cb2e0', ochre='#e0b04a', leaf='#83c394', plum='#bf94dd')
colors = dict(LIGHT)
dark = False

_ICONS = {
    'search': "<circle cx='7' cy='7' r='4.5'/><path d='M10.5 10.5 14 14'/>",
    'undo': "<path d='M5.5 3 2.500 6l3 3M2.500 6H10a3.500 3.500 0 0 1 0 7H7'/>",
    'redo': "<path d='m10.500 3 3 3-3 3M13.500 6H6a3.500 3.500 0 0 0 0 7h3'/>",
    'moon': "<path d='M13.500 9.800A6 6 0 0 1 6.200 2.500a6 6 0 1 0 7.300 7.300Z'/>",
    'sun': "<circle cx='8' cy='8' r='2.800'/><path d='M8 1.500v1.200M8 13.300v1.200M1.500 8h1.200M13.300 8h1.200M3.400 3.400l.900.900M11.700 11.700l.900.900M12.600 3.400l-.900.900M4.300 11.700l-.900.900'/>",
    'panel': "<rect x='2' y='3' width='12' height='10' rx='1.500'/><path d='M10 3v10'/>",
    'chevron': "<path d='m4.500 6.500 3.500 3.500 3.500-3.500'/>",
    'up': "<path d='m4.500 9.500 3.500-3.500 3.500 3.500'/>",
    'right': "<path d='m6.500 4.500 3.500 3.500-3.500 3.500'/>",
    'close': "<path d='M4 4l8 8M12 4l-8 8'/>",
    'minimize': "<path d='M3.500 8h9'/>",
    'maximize': "<rect x='3.500' y='3.500' width='9' height='9'/>",
    'restore': "<path d='M5.500 5.500v-2h7v7h-2'/><rect x='3.500' y='5.500' width='7' height='7'/>",
    'chart': "<path d='M3.500 13V8M8 13V3M12.500 13V6'/>",
    'check': "<path d='m3.500 8.500 3 3 6-7'/>",
}


def color(name):
    return QColor(colors[name])


def _pixmap(name, tint, size, ratio=2):
    svg = f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='{tint}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'>{_ICONS[name]}</svg>"
    pixmap = QPixmap(size * ratio, size * ratio)
    pixmap.fill(Qt.transparent)
    painter = QPainter(pixmap)
    QSvgRenderer(QByteArray(svg.encode())).render(painter, QRectF(0, 0, size * ratio, size * ratio))
    painter.end()
    pixmap.setDevicePixelRatio(ratio)
    return pixmap


def icon(name, tint=None, size=16):
    """A line icon. tint is a color name of the theme or a color like '#fff'."""
    tint = colors.get(tint, tint) if tint else colors['ink']
    out = QIcon(_pixmap(name, tint, size))
    faded = QColor(tint)
    faded.setAlphaF(.4)
    out.addPixmap(_pixmap(name, faded.name(QColor.HexRgb), size) if faded.alphaF() == 1 else _faded(name, tint, size), QIcon.Disabled)
    return out


def _faded(name, tint, size):
    source = _pixmap(name, tint, size)
    out = QPixmap(source.size())
    out.setDevicePixelRatio(source.devicePixelRatio())
    out.fill(Qt.transparent)
    painter = QPainter(out)
    painter.setOpacity(.4)
    painter.drawPixmap(0, 0, source)
    painter.end()
    return out


def app_icon():
    """LB with a brick red line, drawn here so that no picture file is needed."""
    out = QIcon()
    for size in (16, 24, 32, 48, 64, 128, 256):
        pixmap = QPixmap(size, size)
        pixmap.fill(Qt.transparent)
        p = QPainter(pixmap)
        p.setRenderHint(QPainter.Antialiasing)
        p.setPen(Qt.NoPen)
        p.setBrush(QColor('#14120f'))
        p.drawRoundedRect(QRectF(0, 0, size, size), size * .18, size * .18)
        p.setBrush(QColor('#e8664b'))
        p.drawRoundedRect(QRectF(size * .2, size * .7, size * .6, size * .08), size * .04, size * .04)
        font = QFont(FAMILY)
        font.setPixelSize(int(size * .48))
        font.setBold(True)
        p.setFont(font)
        p.setPen(QColor(BAR_INK))
        p.drawText(QRectF(0, 0, size, size * .82), Qt.AlignCenter, 'LB')
        p.end()
        out.addPixmap(pixmap)
    return out


def mono(size=14):
    """The font of SQL and code, size in pixels."""
    font = QFont(MONO)
    font.setStyleHint(QFont.Monospace)
    font.setPixelSize(size)
    return font


def load_fonts():
    for path in DATA.glob('SchibstedGrotesk-*.ttf'):
        QFontDatabase.addApplicationFont(str(path))


def system_is_dark():
    return QGuiApplication.styleHints().colorScheme() == Qt.ColorScheme.Dark


def apply(app, choice, prefs=None):
    """choice: '' follows the system, 'light' or 'dark'."""
    global dark
    hints = app.styleHints()
    hints.unsetColorScheme()
    dark = system_is_dark() if not choice else choice == 'dark'
    if choice:
        hints.setColorScheme(Qt.ColorScheme.Dark if dark else Qt.ColorScheme.Light)
    colors.update(DARK if dark else LIGHT)
    c = colors
    palette = QPalette()
    for role, name in [(QPalette.Window, 'panel'), (QPalette.WindowText, 'ink'), (QPalette.Base, 'panel'), (QPalette.AlternateBase, 'soft'), (QPalette.Text, 'ink'), (QPalette.Button, 'panel'),
                       (QPalette.ButtonText, 'ink'), (QPalette.Highlight, 'pick'), (QPalette.HighlightedText, 'ink'), (QPalette.ToolTipBase, 'ink'), (QPalette.ToolTipText, 'panel'), (QPalette.PlaceholderText, 'mute'),
                       (QPalette.Mid, 'line'), (QPalette.Link, 'blue'), (QPalette.Accent, 'brick')]:
        palette.setColor(role, QColor(c[name]))
    for role in (QPalette.Text, QPalette.WindowText, QPalette.ButtonText):
        palette.setColor(QPalette.Disabled, role, QColor(c['mute']))
    app.setPalette(palette)
    font = QFont(FAMILY)
    font.setPixelSize(14)
    font.setHintingPreference(QFont.PreferNoHinting)
    app.setFont(font)
    app.setStyleSheet(_style(c))


def _icon_file(name, tint):
    """Style sheets can only name files, so the few icons they need are written once to a temporary folder."""
    import tempfile
    from pathlib import Path
    folder = Path(tempfile.gettempdir()) / 'litebench-icons'
    folder.mkdir(exist_ok=True)
    path = folder / f"{name}-{tint.lstrip('#')}.png"
    if not path.exists():
        _pixmap(name, tint, 16, 1).save(str(path))
        _pixmap(name, tint, 16, 2).save(str(path.with_name(path.stem + '@2x.png')))
    return path.as_posix()


def _style(c):
    chevron, tick = _icon_file('chevron', c['mute']), _icon_file('check', c['on_brick'])
    return f'''
* {{ outline: 0; }}
QToolTip {{ background: {c['ink']}; color: {c['panel']}; border: 0; padding: 4px 7px; }}
#root, #footer, #tabs {{ background: {c['stone']}; }}
#view, #dock, QDialog {{ background: {c['panel']}; }}
QLabel {{ background: transparent; }}
QLabel[role=hint] {{ color: {c['mute']}; font-size: 13px; }}
QLabel[role=h2] {{ font-size: 20px; font-weight: 700; }}
QLabel[role=h3] {{ font-size: 14px; font-weight: 700; }}
QLabel[role=label] {{ font-weight: 700; font-size: 13px; }}
QLabel[role=error] {{ color: {c['brick']}; font-weight: 700; }}
QLabel[role=good] {{ color: {c['string']}; font-weight: 700; }}
QLabel[role=notice] {{ background: {c['pick']}; padding: 8px 10px; border-radius: 5px; }}

QPushButton, QToolButton {{ background: {c['panel']}; color: {c['ink']}; border: 1px solid {c['line']}; border-radius: 5px; padding: 0 11px; min-height: 30px; }}
QPushButton:hover, QToolButton:hover {{ border-color: {c['ink']}; }}
QPushButton:focus, QToolButton:focus {{ border: 2px solid {c['brick']}; padding: 0 10px; min-height: 28px; }}
QPushButton:disabled, QToolButton:disabled {{ color: {c['mute']}; border-color: {c['line']}; }}
QToolButton::menu-indicator {{ image: url({chevron}); subcontrol-position: right center; right: 5px; width: 14px; height: 14px; }}
QToolButton[popupMode="2"] {{ padding-right: 22px; }}
QPushButton[kind=primary], QPushButton[kind=danger] {{ background: {c['brick']}; color: {c['on_brick']}; border-color: {c['brick']}; font-weight: 700; }}
QPushButton[kind=primary]:hover, QPushButton[kind=danger]:hover {{ background: {QColor(c['brick']).darker(112).name()}; }}
QPushButton[kind=primary]:focus, QPushButton[kind=danger]:focus {{ border-color: {c['ink']}; }}
QPushButton[kind=primary]:disabled {{ background: {c['line']}; border-color: {c['line']}; color: {c['mute']}; }}
QPushButton[kind=lead] {{ font-weight: 700; }}
QPushButton[kind=quiet], QToolButton[kind=quiet], QPushButton[kind=plain] {{ background: transparent; border-color: transparent; padding-left: 8px; }}
QPushButton[kind=quiet]:hover, QToolButton[kind=quiet]:hover, QToolButton[kind=quiet]:open {{ background: {c['soft']}; border-color: transparent; }}
QToolButton[kind=quiet][popupMode="2"] {{ padding-left: 5px; padding-right: 13px; }}
QPushButton[kind=plain]:hover {{ background: {c['soft']}; }}
QPushButton[kind=quiet]:focus, QToolButton[kind=quiet]:focus, QPushButton[kind=plain]:focus {{ border: 2px solid {c['brick']}; padding-left: 7px; }}
QPushButton[kind=choice] {{ text-align: left; min-height: 34px; }}
QPushButton:checked {{ background: {c['pick']}; font-weight: 700; }}

QLineEdit, QComboBox, QSpinBox, QDoubleSpinBox, QDateEdit, QDateTimeEdit, QPlainTextEdit, QTextEdit {{ background: {c['panel']}; color: {c['ink']}; border: 1px solid {c['line']}; border-radius: 5px;
  selection-background-color: {c['pick']}; selection-color: {c['ink']}; }}
QLineEdit, QComboBox, QSpinBox, QDoubleSpinBox, QDateEdit, QDateTimeEdit {{ padding: 0 7px; min-height: 30px; }}
QLineEdit:focus, QComboBox:focus, QSpinBox:focus, QDateEdit:focus, QDateTimeEdit:focus, QPlainTextEdit:focus, QTextEdit:focus {{ border: 2px solid {c['brick']}; }}
QLineEdit:focus, QComboBox:focus, QSpinBox:focus, QDateEdit:focus, QDateTimeEdit:focus {{ padding: 0 6px; min-height: 28px; }}
QLineEdit:disabled, QComboBox:disabled, QPlainTextEdit[readOnly=true] {{ color: {c['mute']}; }}
QComboBox::drop-down, QDateEdit::drop-down, QDateTimeEdit::drop-down {{ border: 0; width: 24px; }}
QComboBox::down-arrow, QDateEdit::down-arrow, QDateTimeEdit::down-arrow {{ image: url({chevron}); width: 16px; height: 16px; }}
QComboBox QAbstractItemView {{ background: {c['panel']}; border: 1px solid {c['line']}; selection-background-color: {c['pick']}; selection-color: {c['ink']}; padding: 3px; }}
QSpinBox::up-button, QSpinBox::down-button {{ border: 0; width: 20px; background: transparent; subcontrol-origin: border; }} QSpinBox::up-button {{ subcontrol-position: top right; top: 3px; }} QSpinBox::down-button {{ subcontrol-position: bottom right; bottom: 3px; }}
QSpinBox::up-arrow {{ image: url({_icon_file('up', c['mute'])}); width: 12px; height: 12px; }} QSpinBox::down-arrow {{ image: url({chevron}); width: 12px; height: 12px; }}
QCheckBox, QRadioButton {{ spacing: 8px; min-height: 26px; background: transparent; }}
QCheckBox::indicator {{ width: 16px; height: 16px; border: 1px solid {c['mute']}; border-radius: 3px; background: {c['panel']}; }}
QCheckBox::indicator:checked {{ background: {c['brick']}; border-color: {c['brick']}; image: url({tick}); }}
QCheckBox:focus, QRadioButton:focus {{ text-decoration: underline; }}
QRadioButton::indicator {{ width: 14px; height: 14px; border: 1px solid {c['mute']}; border-radius: 8px; background: {c['panel']}; }}
QRadioButton::indicator:checked {{ border: 5px solid {c['brick']}; width: 6px; height: 6px; }}

QMenu {{ background: {c['panel']}; color: {c['ink']}; border: 1px solid {c['line']}; border-radius: 5px; padding: 4px; }}
QMenu::item {{ padding: 6px 26px 6px 12px; border-radius: 4px; }}
QMenu::item:selected {{ background: {c['pick']}; }}
QMenu::item:disabled {{ color: {c['mute']}; }}
QMenu::separator {{ height: 1px; background: {c['line']}; margin: 4px 8px; }}

QTableView, QTreeView, QListView {{ background: {c['panel']}; border: 0; gridline-color: {c['line']}; selection-background-color: {c['pick']}; selection-color: {c['ink']}; }}
QTableView::item {{ padding: 0 6px; }}
QTreeView::item, QListView::item {{ padding: 5px 6px; border-radius: 5px; }}
QTreeView::item:hover, QListView::item:hover {{ background: {c['soft']}; }}
QTreeView::item:selected, QListView::item:selected {{ background: {c['pick']}; color: {c['ink']}; }}
QTreeView::branch {{ background: transparent; }}
QTreeView::branch:has-children:closed {{ image: url({_icon_file('right', c['mute'])}); }}
QTreeView::branch:has-children:open {{ image: url({chevron}); }}
QHeaderView {{ background: {c['soft']}; border: 0; }}
QHeaderView::section {{ background: {c['soft']}; color: {c['ink']}; border: 0; border-right: 1px solid {c['line']}; border-bottom: 1px solid {c['line']}; padding: 4px 8px; font-weight: 700; }}
QHeaderView::section:vertical {{ color: {c['mute']}; font-weight: 400; font-size: 12px; }}
QTableCornerButton::section {{ background: {c['soft']}; border: 0; border-right: 1px solid {c['line']}; border-bottom: 1px solid {c['line']}; }}

QScrollBar {{ background: transparent; border: 0; }}
QScrollBar:vertical {{ width: 11px; }} QScrollBar:horizontal {{ height: 11px; }}
QScrollBar::handle {{ background: {c['line']}; border-radius: 4px; margin: 2px; min-height: 26px; min-width: 26px; }}
QScrollBar::handle:hover {{ background: {c['mute']}; }}
QScrollBar::add-line, QScrollBar::sub-line, QScrollBar::add-page, QScrollBar::sub-page {{ background: none; border: 0; width: 0; height: 0; }}
QScrollArea {{ background: transparent; border: 0; }} #page {{ background: transparent; }}
QSplitter::handle {{ background: {c['line']}; }} #body::handle {{ background: transparent; }}
QFrame[role=line] {{ background: {c['line']}; max-height: 1px; border: 0; }}
QFrame[role=card] {{ border: 1px solid {c['line']}; border-radius: 5px; }}
QProgressBar {{ border: 0; background: {c['line']}; border-radius: 3px; max-height: 6px; }} QProgressBar::chunk {{ background: {c['brick']}; border-radius: 3px; }}

#tools {{ border-bottom: 1px solid {c['line']}; }} #foot {{ border-top: 1px solid {c['line']}; }}
#findBar {{ background: {c['soft']}; border-bottom: 1px solid {c['line']}; }}
#footer QLabel {{ color: {c['mute']}; font-size: 13px; }} #footer #state {{ color: {c['ink']}; font-weight: 700; }}

#header {{ background: {c['bar']}; }}
#header QLabel {{ color: {BAR_MUTE}; }} #header #logo {{ color: {BAR_INK}; font-size: 20px; font-weight: 700; }}
#header QPushButton, #header QToolButton {{ background: transparent; color: {BAR_INK}; border: 1px solid transparent; font-size: 15px; min-height: 32px; padding: 0 10px; }}
#header QToolButton[popupMode="2"] {{ padding-right: 22px; }} #header QToolButton::menu-indicator {{ image: url({_icon_file('chevron', BAR_MUTE)}); }}
#header QPushButton:hover, #header QToolButton:hover, #header QToolButton:open {{ background: #35322e; }}
#header QPushButton:focus, #header QToolButton:focus {{ border: 1px solid {BAR_MUTE}; }}
#header QPushButton:disabled {{ color: #716b63; }}
#header #search {{ background: #2b2925; color: #d8d2c9; padding: 0 12px; }} #header #search:hover {{ background: #3a3732; }}
#header #write[accent=true] {{ background: {c['brick']}; color: {c['on_brick']}; font-weight: 700; }}
#header [kind=window] {{ border-radius: 0; min-width: 46px; max-width: 46px; min-height: 50px; padding: 0; border: 0; }}
#header #closeWindow:hover {{ background: #c42b1c; }}

#tabs QPushButton {{ background: transparent; border: 0; border-radius: 0; border-top: 3px solid transparent; color: {c['mute']}; font-size: 15px; padding: 0 14px; min-height: 32px; }}
#tabs QPushButton:hover {{ color: {c['ink']}; }}
#tabs QPushButton:focus {{ text-decoration: underline; }}
#tabs QPushButton:checked {{ background: {c['panel']}; color: {c['ink']}; font-weight: 700; border-top: 3px solid {c['brick']}; border-top-left-radius: 5px; border-top-right-radius: 5px; }}
#dockTabs {{ border-bottom: 1px solid {c['line']}; }}
#dockTabs QPushButton {{ background: transparent; border: 0; border-bottom: 3px solid transparent; border-radius: 0; color: {c['mute']}; font-size: 13px; padding: 0 5px; min-height: 32px; }}
#dockTabs QPushButton:hover {{ color: {c['ink']}; }} #dockTabs QPushButton:focus {{ text-decoration: underline; }}
#dockTabs QPushButton:checked {{ color: {c['ink']}; font-weight: 700; border-bottom: 3px solid {c['brick']}; }}
#toast {{ background: {c['ink']}; border-radius: 7px; }} #toast QLabel {{ color: {c['panel']}; }} #toast QPushButton {{ color: {c['panel']}; background: transparent; border: 0; }}
#toast[error=true] {{ background: {c['brick']}; }} #toast[error=true] QLabel, #toast[error=true] QPushButton {{ color: {c['on_brick']}; }}
#sessionBar {{ background: {c['panel']}; border-bottom: 1px solid {c['line']}; }}
'''
