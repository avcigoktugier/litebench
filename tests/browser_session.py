"""Session recovery in the real page, opened from disk as a user would.
   Run with:  python tests/browser_session.py [folder for screenshots]"""
import pathlib, sqlite3, sys, tempfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
tmp = pathlib.Path(tempfile.mkdtemp())
steps = 0

with sync_playwright() as p:
    b = p.chromium.launch()
    context = b.new_context(viewport={"width": 1360, "height": 820})
    errors = []
    def new_page():
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") else None)
        page.on("dialog", lambda d: d.accept())                 # "leave site?"
        page.add_init_script("window.showOpenFilePicker = window.showSaveFilePicker = undefined")
        page.goto((root / "index.html").as_uri())
        ready(page)
        return page
    def ready(page): page.wait_for_function("typeof App !== 'undefined' && App.tab && document.querySelector('#status').children.length > 0")
    page = new_page()
    shot = lambda n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    text = lambda sel: page.locator(sel).inner_text()
    value = lambda q: page.evaluate("q => String(App.db.value(q))", q)
    notice = lambda: page.locator(".session-notice")
    def tab(name): page.get_by_role("tab", name=name, exact=True).click(); page.wait_for_timeout(60)
    def item(menu, name): btn(menu).click(); page.get_by_role("menuitem", name=name, exact=True).click(); page.wait_for_timeout(120)
    cell = lambda r, c: page.locator("#view .grid tbody tr").nth(r).locator("td").nth(c)
    def ok(name): page.locator("dialog").get_by_role("button", name=name, exact=True).click(); page.wait_for_timeout(200)
    def step(name): global steps; steps += 1; print("  ok   ", name)
    def reload(): page.reload(); ready(page)
    def upload(action, file):
        with page.expect_file_chooser() as c: action()
        c.value.set_files(str(tmp / file)); page.wait_for_timeout(300)
    copies = lambda: page.evaluate("Session.read('meta', s => s.count())")
    def everything():
        return page.evaluate("""async () => { const parts = await Session.read('parts', s => s.getAll());
          return parts.map(x => x instanceof Uint8Array ? new TextDecoder('latin1').decode(x) : JSON.stringify(x, (k, v) => typeof v === 'bigint' ? String(v) : v)).join(''); }""")

    reload(); page.wait_for_timeout(900)
    assert notice().count() == 0 and copies() == 0 and text("#fileName") == "library.db"; step("an untouched sample is not kept")

    # ------------------------------------------------ pending changes survive
    btn("Create Table").click(); page.fill("#tableName", "reviews"); page.get_by_label("Column name").first.fill("id"); ok("Create")
    tab("Browse Data"); page.select_option("#browseTable", "members"); cell(0, 1).dblclick(); page.keyboard.type("Yeni Üye"); page.keyboard.press("Enter")
    page.get_by_label("Filter department").fill("a"); page.wait_for_timeout(1000)
    assert copies() == 1; rows = page.locator("#view .grid tbody tr").count(); reload()
    assert "2 pending changes are back" in notice().inner_text() and "library.db" in notice().inner_text()
    assert value("SELECT name FROM members WHERE id = 1") == "Yeni Üye" and value("SELECT count(*) FROM sqlite_master WHERE name = 'reviews'") == "1"
    assert "Changes pending (2)" in text("footer") and page.locator("#browseTable").input_value() == "members" and page.locator("#view .grid tbody tr").count() == rows; shot("session-light"); step("edit and new table are back, still pending, same table and filter")
    btn("Undo").click(); assert value("SELECT name FROM members WHERE id = 1") != "Yeni Üye"; btn("Redo").click(); assert value("SELECT name FROM members WHERE id = 1") == "Yeni Üye"
    tab("Tools"); assert "Yeni Üye" in text(".tool") and "added" in text(".tool"); step("undo, redo and Review Changes work after the reload")

    tab("Browse Data"); btn("Clear Filters").click(); cell(1, 1).dblclick(); page.keyboard.type("Son An"); page.keyboard.press("Enter"); reload()       # no time for the delayed copy
    assert value("SELECT name FROM members WHERE id = 2") == "Son An" and "3 pending" in notice().inner_text(); step("a change made just before the reload is not lost")
    page.set_viewport_size({"width": 390, "height": 844}); assert page.evaluate("document.documentElement.scrollWidth") <= 390; page.evaluate("document.documentElement.dataset.theme = 'dark'"); shot("session-dark-phone")
    page.evaluate("delete document.documentElement.dataset.theme"); page.set_viewport_size({"width": 1360, "height": 820}); step("the notice fits a phone")
    btn("Revert Changes").click(); ok("Revert"); assert value("SELECT name FROM members WHERE id = 1") != "Yeni Üye" and value("SELECT count(*) FROM sqlite_master WHERE name = 'reviews'") == "0"; step("revert works after the reload")

    # ------------------------------------------------ written changes, a closed tab, two tabs
    page.evaluate("App.db.execute(SqlText.splitStatements(\"UPDATE books SET copies = 88 WHERE id = 1\")[0]); App.changed(true)")
    with page.expect_download(): btn("Write Changes").click()
    page.wait_for_timeout(900); reload(); assert value("SELECT copies FROM books WHERE id = 1") == "88" and "pending" not in notice().inner_text() and "No pending changes" in text("footer"); step("written changes are back")
    second = new_page(); assert second.locator(".session-notice").count() == 0; second.close(); step("a second tab does not take the copy of the first")
    page.close(run_before_unload=False); page = new_page(); assert notice().count() == 1 and value("SELECT copies FROM books WHERE id = 1") == "88"; step("the work is back after the tab was closed")

    page.evaluate("App.db.execute(SqlText.splitStatements('DELETE FROM loans WHERE id < 11')[0]); App.changed(true)"); page.wait_for_timeout(1000)
    with page.expect_event("crash", timeout=20000):               # the old process may need seconds to die, and holds its lock until then
        try: page.goto("chrome://crash", timeout=3000)
        except Exception: pass
    page = new_page(); assert value("SELECT count(*) FROM loans") == "410" and "1 pending change is back" in notice().inner_text(); btn("Revert Changes").click(); ok("Revert"); assert value("SELECT count(*) FROM loans") == "420"; step("the work is back after the page crashed")

    # ------------------------------------------------ the sample instead, forget
    page.evaluate("App.db.execute(SqlText.splitStatements('DELETE FROM loans')[0]); App.changed(true)"); btn("Open the sample instead").click(); ok("Discard"); page.wait_for_timeout(900)
    assert notice().count() == 0 and value("SELECT copies FROM books WHERE id = 1") != "88" and copies() == 0; reload(); assert notice().count() == 0 and value("SELECT count(*) FROM loans") == "420"; step("open the sample instead")
    page.evaluate("App.db.execute(SqlText.splitStatements('DELETE FROM loans')[0]); App.changed(true)"); page.wait_for_timeout(900); assert copies() == 1
    item("Database", "Forget saved session"); page.wait_for_timeout(200); assert copies() == 0; page.evaluate("App.changed(true)"); page.wait_for_timeout(900); assert copies() == 0; reload(); assert notice().count() == 0; step("forget the saved session")

    # ------------------------------------------------ what is not kept
    con = sqlite3.connect(tmp / "secret.db"); con.execute("CREATE TABLE s(x)"); con.execute("INSERT INTO s VALUES ('cok gizli metin')"); con.commit(); con.close()
    upload(lambda: btn("Open").click(), "secret.db"); page.wait_for_timeout(900); assert copies() == 1 and "cok gizli metin" in everything()
    item("Database", "Encryption"); page.fill("#newPassword", "gizli"); page.fill("#repeatPassword", "gizli"); ok("Set"); page.wait_for_timeout(200)
    assert copies() == 0 and everything() == "" and "encrypted" in text("#toasts"); page.wait_for_timeout(900)
    page.evaluate("App.db.execute(SqlText.splitStatements(\"INSERT INTO s VALUES ('daha gizli')\")[0]); App.changed(true)"); page.wait_for_timeout(900); assert copies() == 0
    reload(); assert notice().count() == 0 and text("#fileName") == "library.db" and copies() == 0; step("an encrypted database is not kept, and its earlier copy is deleted")
    upload(lambda: item("Database", "Open read-only"), "secret.db"); page.wait_for_timeout(900); assert copies() == 0; step("a read-only database is not kept")
    page.evaluate("Session.SIZE_LIMIT = 1000"); upload(lambda: btn("Open").click(), "secret.db"); page.wait_for_timeout(900); assert copies() == 0 and "larger than" in text("#toasts"); page.evaluate("Session.SIZE_LIMIT = 5e7"); step("a very large database is not kept")

    # ------------------------------------------------ damage and missing storage
    page.evaluate("App.db.execute(SqlText.splitStatements(\"INSERT INTO s VALUES ('neu')\")[0]); App.changed(true)"); page.wait_for_timeout(900); assert copies() == 1 and not errors, errors
    page.evaluate("""async () => { const [id, name] = (await Session.read('parts', s => s.getAllKeys())).find(k => k[1] !== 'base'); await Session.write((m, p) => p.delete([id, name])); Session.store.close(); Session.store = null; }""")
    reload(); assert "1 change that was not written could not be brought back" in notice().inner_text() and value("SELECT count(*) FROM s") == "1" and "No pending" in text("footer"); shot("session-lost"); errors.clear(); step("a damaged copy shows the written state and says what is lost")
    bare = context.new_page(); bare.on("pageerror", lambda e: errors.append(str(e)))
    bare.add_init_script("Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('blocked', 'SecurityError'); } })")
    bare.goto((root / "index.html").as_uri()); ready(bare); bare.evaluate("App.db.execute(SqlText.splitStatements('DELETE FROM loans')[0]); App.changed(true)"); bare.wait_for_timeout(900)
    assert bare.evaluate("App.db.steps.length") == 1; bare.close(); step("works without storage")
    page.evaluate("""() => { IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; App.db.execute(SqlText.splitStatements('DELETE FROM s')[0]); App.changed(true); }"""); page.wait_for_timeout(900)
    assert "could not keep a copy" in text("#toasts") and page.evaluate("App.db.pending"); step("a full storage is reported and breaks nothing")
    assert not [e for e in errors if "Session recovery" not in e], errors
    b.close()
print(f"\nAll {steps} browser steps passed")
