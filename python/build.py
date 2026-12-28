"""Makes the Windows program: dist/LiteBench-<version>-python.zip with LiteBench.exe and its folder. No installation is needed to run it.

    pip install -r requirements.txt pyinstaller
    python build.py
"""
import re
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
version = re.search(r"__version__ = '(.+?)'", (here / 'litebench' / '__init__.py').read_text(encoding='utf-8'))[1]
work = here / 'build'


def icon():
    """The icon is drawn by the program itself."""
    code = ("import sys; sys.path.insert(0, r'{0}');from PySide6.QtWidgets import QApplication; from litebench.ui import theme; a = QApplication([]); theme.load_fonts();"
            "theme.app_icon().pixmap(256, 256).save(r'{1}')").format(here, work / 'icon.ico')
    subprocess.run([sys.executable, '-c', code], check=True)
    return work / 'icon.ico'


def main():
    work.mkdir(exist_ok=True)
    unused = ['tkinter', 'PIL', 'numpy', 'PySide6.QtNetwork', 'PySide6.QtQml', 'PySide6.QtQuick', 'PySide6.QtOpenGL', 'PySide6.QtSql', 'PySide6.QtTest', 'PySide6.QtDesigner', 'PySide6.QtXml', 'pytest', 'openpyxl', 'fontTools']
    screens = [f'litebench.ui.{p.stem}' for p in (here / 'litebench' / 'ui').glob('*.py')]      # the window imports them by name
    subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--windowed', '--name', 'LiteBench', '--icon', str(icon()), '--paths', str(here), '--add-data', f"{here / 'litebench' / 'data'};litebench/data",
                    *(x for m in unused for x in ('--exclude-module', m)), *(x for m in screens for x in ('--hidden-import', m)),
                    '--distpath', str(here / 'dist'), '--workpath', str(work), '--specpath', str(work), str(here / 'litebench' / '__main__.py')], check=True, cwd=here)
    folder = here / 'dist' / 'LiteBench'
    for name in ('opengl32sw.dll', 'Qt6Quick.dll', 'Qt6Qml.dll', 'Qt6QmlModels.dll', 'Qt6QmlMeta.dll', 'Qt6QmlWorkerScript.dll', 'Qt6Pdf.dll', 'Qt6VirtualKeyboard.dll', 'Qt6Network.dll', 'Qt6OpenGL.dll'):
        for path in folder.rglob(name):                     # parts of Qt that this program never loads
            path.unlink()
    for path in folder.rglob('translations'):
        shutil.rmtree(path)
    print(shutil.make_archive(str(here / 'dist' / f'LiteBench-{version}-python'), 'zip', folder.parent, 'LiteBench'))


if __name__ == '__main__':
    main()
