"""Turkish, several data windows, encryption settings, colors and small options. Run with:  python tests/browser_extras.py [folder for pictures]"""
import pathlib, re, sys, tempfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
steps = 0
def step(name): global steps; steps += 1; print("  ok   ", name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1360, "height": 820}, accept_downloads=True); page.set_default_timeout(8000)
    page.add_init_script("delete window.showOpenFilePicker; delete window.showSaveFilePicker")
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    shot = lambda name: shots and page.screenshot(path=str(shots / f"{name}.png"))
    start = lambda: (page.goto((root / "index.html").as_uri()), page.wait_for_selector("#tabs button"))
    btn = lambda name, where=None: (where or page).get_by_role("button", name=name, exact=True)
    item = lambda menu, name, where=None: (btn(menu, where).click(), page.get_by_role("menuitem", name=name, exact=True).click())
    ok = lambda name: (page.locator("dialog").get_by_role("button", name=name, exact=True).click(), page.wait_for_timeout(200))
    tab = lambda name: page.get_by_role("tab", name=name, exact=True).click()
    win = lambda n: page.locator(".browse").nth(n)
    start()

    # ---- several data windows
    tab("Browse Data"); page.select_option("#browseTable", "books"); item("View", "New data window")
    assert page.locator(".browse").count() == 2; win(1).locator("select").select_option("authors"); page.wait_for_timeout(100)
    assert page.input_value("#browseTable") == "books" and page.evaluate("Browse.table") == "authors"; shot("windows"); step("two tables stand side by side")
    win(1).locator("tbody td").nth(1).dblclick(); page.keyboard.type("Edited here")
    win(0).locator("tbody tr").nth(2).locator("td").nth(1).click(); page.wait_for_timeout(150)
    assert page.evaluate("String(App.db.value('SELECT count(*) FROM authors WHERE name = \\'Edited here\\''))") == "1" and page.evaluate("App.db.steps.length") == 1; step("an edit that ends with a click into the other window is written to the right table")
    assert page.evaluate("Browse.table") == "books" and "title, row 3" in page.locator("#dock").inner_text(); step("the side panel follows the window in use")
    win(1).get_by_label("Filter name").fill("Edited"); page.wait_for_timeout(450); assert win(1).locator("tbody tr").count() == 1 and win(0).locator("tbody tr").count() > 5; step("each window has its own filters")
    item("View", "New data window", win(0)); win(2).locator("select").select_option("books"); page.wait_for_timeout(100)
    win(2).locator("tbody td").nth(1).dblclick(); page.keyboard.type("Same table"); page.keyboard.press("Enter"); page.wait_for_timeout(150)
    assert win(0).locator("tbody td").nth(1).inner_text() == "Same table"; step("a change shows in every window of the same table")
    page.keyboard.press("Control+k"); page.keyboard.type("windows one above"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
    assert win(1).bounding_box()["y"] > win(0).bounding_box()["y"] + 50 and page.evaluate("document.querySelector('.stacked') !== null"); step("windows one above the other, chosen by the command search")
    page.wait_for_timeout(1500); page.reload(); page.wait_for_selector("#tabs button"); page.wait_for_timeout(300)
    assert page.locator(".browse").count() == 3 and page.evaluate("Browse.windows.map(w => w.table).join()") == "books,authors,books" and win(1).locator("tbody tr").count() == 1; step("after a reload the windows are back")
    btn("Close this window", win(2)).click(); btn("Close this window", win(1)).click(); assert page.locator(".browse").count() == 1 and page.evaluate("Browse.table") == "books"; step("windows can be closed, the first one stays")

    # ---- colors, SQL editor, table dialog
    item("Database", "Preferences")
    for name, value in (("NULL, background", "#ffff00"), ("SQL keywords", "#0000ff")): page.locator(f"dialog input[type=color][aria-label='{name}']").fill(value)
    page.check("#pref-sqlBeside"); page.check("#pref-wrapSql"); page.fill("#pref-fieldType", "REAL"); page.fill("#pref-blobText", "(binary)"); shot("preferences"); ok("Save")
    page.select_option("#browseTable", "members"); color = lambda q, k: page.evaluate(f"getComputedStyle(document.querySelector('{q}')).{k}")
    assert color("td.null", "backgroundColor") == "rgb(255, 255, 0)"; tab("Execute SQL"); assert color(".editor .tok-keyword", "color") == "rgb(0, 0, 255)"; step("colors of NULL and of SQL keywords")
    btn("Execute All").click(); page.wait_for_selector(".execute .grid tbody tr"); left, right = page.locator(".editor").bounding_box(), page.locator(".execute .grid-wrap").bounding_box()
    assert right["x"] >= left["x"] + left["width"] - 1 and abs(left["height"] - right["height"]) < 120; shot("beside"); step("the result stands beside the SQL")
    page.fill("#sql", "SELECT '" + "long text " * 60 + "';"); assert page.evaluate("(() => { const a = document.querySelector('#sql'), c = document.querySelector('.colors'); return a.scrollWidth <= a.clientWidth && a.clientWidth === c.clientWidth && Math.abs(a.scrollHeight - c.scrollHeight) < 45; })()"); step("long lines wrap, colors and text stay in step")
    tab("Database Structure"); btn("Create Table").click(); page.fill("#tableName", "t"); btn("Add column", page.locator("dialog")).click(); page.locator("dialog").get_by_label("Column name").last.fill("z")
    page.locator("dialog").get_by_label("Move to the top").last.click(); assert page.locator("dialog").get_by_label("Column name").first.input_value() == "z" and '"z" REAL' in page.locator("dialog pre.sql").inner_text().replace("\t", " "); ok("Cancel"); step("a column moves to the top, and new columns get the chosen type")

    # ---- encryption with settings of the user
    btn("Write Changes").click() if page.evaluate("App.dirty") else None; page.wait_for_timeout(300)
    item("Database", "Encryption"); page.fill("#newPassword", "gizli"); page.fill("#repeatPassword", "gizli"); page.select_option("#cipherVersion", "custom"); page.select_option("#cipherPage", "8192"); page.fill("#cipherIterations", "5000"); page.select_option("#cipherMac", "SHA-256"); shot("cipher"); ok("Set")
    file = pathlib.Path(tempfile.mkdtemp()) / "custom.db"
    with page.expect_download() as d: item("Export", "Database file (.db)")
    d.value.save_as(file)
    with page.expect_file_chooser() as c: btn("Open").click()
    c.value.set_files(str(file)); page.fill("#password", "gizli"); ok("Open"); page.wait_for_timeout(1500); assert "Wrong password" in page.locator("dialog").inner_text()
    page.select_option("#cipherVersion", "custom"); page.select_option("#cipherPage", "8192"); page.fill("#cipherIterations", "5000"); page.select_option("#cipherMac", "SHA-256"); ok("Open"); page.wait_for_timeout(300)
    if page.locator("dialog").count(): ok("Discard")
    page.wait_for_function("document.querySelector('#fileName').textContent === 'custom.db'"); assert page.evaluate("App.cipher.version") == "custom" and page.evaluate("String(App.db.value('SELECT count(*) FROM loans'))") == "420"; step("a file with custom encryption settings is written and opened again")

    # ---- Turkish
    page.evaluate("localStorage.clear()"); page.close(); page = b.new_context(viewport={"width": 1360, "height": 820}).new_page(); page.set_default_timeout(8000); page.on("pageerror", lambda e: errors.append(str(e)))
    start(); page.evaluate("void Welcome.dialog()"); btn("Türkçe").click(); page.wait_for_function("document.documentElement.lang === 'tr'"); page.wait_for_selector("#tabs button")
    assert page.locator("#tabs button").all_inner_texts() == ["Veritabanı Yapısı", "Verilere Göz At", "Pragmaları Düzenle", "SQL Çalıştır", "Diyagram", "Araçlar"]; step("one click in the welcome dialog changes the language")
    if page.locator("dialog").count(): page.keyboard.press("Escape")
    # Reads every text on every tab, tool, menu and dialog, and looks for English words. Names and values of the database are English and are left out.
    english = re.compile(r"\b(the|this|and|with|from|save|open|table|column|rows?|show|delete|create|select a|new|file|text|of)\b", re.I)
    allowed = re.compile(r"SQLite|LiteBench|SELECT|CREATE|DROP|INSERT|^ON DELETE|^delete$|^TEXT$|^text(, zorunlu)?$|HAVING|WHERE|The sözcüğü|\"The\"")
    READ = """() => { const out = [], skip = '.grid td, .grid th, pre, textarea, code, .plain-table td, .item .name, svg, option[value=books], select#browseTable, select#browseTable option, #fileName, dialog datalist';
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) { const n = w.currentNode.parentElement; if (!n.closest(skip) && !n.closest('script, style')) out.push(w.currentNode.textContent.trim()); }
      for (const n of document.querySelectorAll('[title],[placeholder],[aria-label]')) if (!n.closest('.grid td, .item')) out.push(n.title, n.placeholder, n.getAttribute('aria-label'));
      return [...new Set(out.filter(Boolean))]; }"""
    found = {}
    def read(where):
        for t in page.evaluate(READ):
            if english.search(t) and not allowed.search(t): found.setdefault(t, where)
    for i in range(6): page.keyboard.press(f"Alt+{i + 1}"); page.wait_for_timeout(120); read(f"tab {i + 1}")
    page.evaluate("for (const [id] of Tools.LIST) Tools.open(id)")
    for id in page.evaluate("Tools.LIST.map(l => l[0])"): page.evaluate(f"Tools.open('{id}')"); page.wait_for_timeout(80); read("tool " + id)
    page.evaluate("App.openTable('books')")
    for id in ("cell", "plot", "log", "schema", "history", "summary"): page.evaluate(f"Dock.show('{id}')"); page.wait_for_timeout(80); read("panel " + id)
    def shows(name, code):
        page.evaluate(f"void ({code})"); page.wait_for_timeout(200); read(name); shot("tr-" + name)
        for _ in range(3):
            if page.locator("dialog").count(): page.keyboard.press("Escape"); page.wait_for_timeout(80)
    page.evaluate("Browse.grid.select(0, 1)")
    for name, code in {"preferences": "Prefs.dialog()", "keys": "App.help()", "encryption": "App.encryptionDialog()", "table": "Structure.tableDialog('loans')", "index": "Structure.indexDialog()", "rules": "Browse.rulesDialog('title')", "format": "Browse.formatDialog('title')",
      "encoding": "Browse.encodingDialog()", "form": "RecordForm.edit()", "new": "RecordForm.create()", "csv": "Files.exportTables('csv')", "sql": "Files.exportSql()", "templates": "Templates.dialog()", "welcome": "Welcome.dialog()", "project": "Files.saveProject()", "palette": "Palette.open()", "tour": "Welcome.tour()",
      "import": "Files.importFile({ name: 'x.csv', bytes: new TextEncoder().encode('a,b\\n1,2') })"}.items(): shows(name, code)
    assert not found, "\n".join(f"{w}: {t}" for t, w in found.items()); step("no English is left on the tabs, tools, panels and dialogs")
    page.keyboard.press("Control+k"); page.keyboard.type("tablo olustur"); page.wait_for_timeout(200); shot("tr-search"); page.keyboard.press("Enter"); page.wait_for_selector("#tableName"); page.fill("#tableName", "deneme"); page.locator("dialog").get_by_role("button", name="Oluştur", exact=True).click(); page.wait_for_timeout(200)
    assert page.evaluate("App.db.pending") and "Bekleyen değişiklik (1)" in page.locator("#status").inner_text(); step("a command is found by its Turkish name")
    item("Veritabanı", "Tercihler"); page.select_option("#pref-language", "en"); ok("Kaydet"); ok("Yeniden başlat"); page.wait_for_function("document.documentElement.lang === 'en' && document.querySelectorAll('#tabs button').length === 6"); page.wait_for_timeout(300)
    assert page.evaluate("App.db.pending") and page.evaluate("App.db.tableNames().includes('deneme')"); step("back to English, and the pending change is still there")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
