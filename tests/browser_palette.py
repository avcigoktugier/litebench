"""Drives the command palette in the real page, opened from disk.
   Run with:  python tests/browser_palette.py [folder for screenshots]"""
import pathlib, sys
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
steps = 0

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1360, "height": 820})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto((root / "index.html").as_uri())
    page.evaluate("window.showOpenFilePicker = window.showSaveFilePicker = undefined")
    page.wait_for_function("App.tab")
    shot = lambda n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda name, **k: page.get_by_role("button", name=name, exact=True, **k)
    key = lambda k: page.keyboard.press(k)
    is_open = lambda: page.locator("dialog.palette").count() == 1
    options = lambda: page.locator("#paletteList [role=option] .what").all_inner_texts()
    focus = lambda: page.evaluate("document.activeElement.id || document.activeElement.textContent")
    current = lambda: page.evaluate("App.tab.title")
    toast = lambda: page.locator("#toasts").inner_text()
    def step(name): global steps; steps += 1; print("  ok   ", name)
    def ask(q): key("Control+k"); page.fill("#paletteInput", q); return options()
    def run(q, first=None):
        found = ask(q); assert found and (first is None or found[0] == first), found[:5]
        key("Enter"); page.wait_for_timeout(80); assert not is_open()

    # ------------------------------------------------ opening, keyboard, focus
    btn("books").focus(); key("Control+k"); assert is_open() and focus() == "paletteInput" and "Tab › Browse Data" in options() and "csv exp" in page.locator("#paletteHint").inner_text()
    key("Escape"); page.wait_for_timeout(400); assert not is_open() and focus() == "books"; key("Control+k"); key("Control+k"); assert not is_open() and focus() == "books"; step("Ctrl+K opens and closes, the focus returns")
    assert "Export › Tables as CSV" in ask("csv exp")[:2]; shot("palette-search")
    active = lambda: page.evaluate("(() => { const i = $('#paletteInput'), o = document.getElementById(i.getAttribute('aria-activedescendant')); return [i.getAttribute('aria-expanded'), o.getAttribute('aria-selected'), o.id, $('#paletteList').querySelectorAll('[aria-selected=true]').length]; })()")
    page.fill("#paletteInput", "table"); n = len(options()); assert n > 5 and active() == ["true", "true", "palette-0", 1]; key("ArrowDown"); assert active()[2] == "palette-1"; key("ArrowUp"); key("ArrowUp"); assert active()[2] == f"palette-{n - 1}"; key("ArrowDown"); assert active()[2] == "palette-0"
    page.fill("#paletteInput", "zzzz"); assert options() == [] and page.get_attribute("#paletteInput", "aria-expanded") == "false" and "Nothing found" in page.locator("#paletteHint").inner_text(); key("Enter"); key("ArrowDown"); assert is_open(); key("Escape"); page.wait_for_timeout(80); step("arrows, ARIA, nothing found")

    # ------------------------------------------------ every command that the program shows can be found
    seen = set(page.evaluate("Palette.collect().map(i => i.key)"))
    assert len(seen) == page.evaluate("Palette.collect().length")
    for title in page.evaluate("App.views.filter(v => v !== Tools).map(v => v.title)"):
        page.evaluate("t => App.show(App.views.find(v => v.title === t))", title)
        real = page.evaluate("[...document.querySelectorAll('#toolbar [role=menuitem], #view .tools [role=menuitem], #view .tools > button')].filter(b => !b.hidden).map(b => b.textContent)")
        assert all(any(s.endswith(r) for s in seen) for r in real), title
    page.evaluate("$('#toolbar .menu-list').append(button('Brand new entry', () => toast('It ran.')))"); run("brand new", "Database › Brand new entry"); assert "It ran." in toast(); step("commands are read from the real buttons, new ones too")

    # ------------------------------------------------ running things
    page.evaluate("App.show(Structure)"); run("show rowid", "Browse Data › View › Show rowid"); assert current() == "Browse Data" and "rowid" in page.locator(".grid thead").inner_text()
    run("integrity"); assert "Integrity check: ok." in page.locator(".check-result").inner_text(); run("tools query b", "Tools › Query builder"); assert page.locator(".tool h2").inner_text() == "Query builder"
    run("plot", "Side panel › Plot"); assert page.locator("#dock").is_visible() and focus() == "dock-plot"; run("format", "Execute SQL › Format"); assert current() == "Execute SQL"; step("commands of other tabs, tools, side panel")
    run("five oldest"); assert focus() == "answer" and "The five oldest" in page.locator(".tool").inner_text(); step("SQL exercise")
    page.evaluate("App.db.importSql('CREATE TABLE \"Yaşar\" (id INTEGER PRIMARY KEY, ad TEXT); CREATE VIEW \"IŞIK\" AS SELECT 1 AS a'); App.changed(true)")
    run("yasar", "Table › Browse Yaşar"); assert current() == "Browse Data" and page.input_value("#browseTable") == "Yaşar"
    run("isik", "View › Browse IŞIK"); assert page.input_value("#browseTable") == "IŞIK"; run("structure yasar", "Table › Structure of Yaşar"); assert page.locator(".detail h2").first.inner_text() == "Yaşar" and focus() == "Yaşar"; step("tables by names typed without accents")
    page.evaluate("""() => { const o = new Database(App.SQL); o.importSql('CREATE TABLE cities (n)'); o.commit(); App.db.commit(); const bytes = o.toBytes(); o.close(); App.db.attach('other', 'other.db', bytes); App.db.attached.at(-1).saved = bytes; App.changed(true); }""")
    run("other cities", "Table › Browse other.cities"); assert "cities" in page.locator("#browseTable option:checked").inner_text(); step("tables of an attached database")
    run("keyboard short", "Database › Keyboard shortcuts"); assert "Ctrl+K" in page.locator("dialog").inner_text(); key("Control+k"); assert page.locator("dialog").count() == 1 and not is_open(); key("Escape"); page.wait_for_timeout(80); step("opens dialogs, stays closed over them")
    with page.expect_file_chooser(): ask("import csv"); key("Enter")
    step("a file picker is allowed")

    # ------------------------------------------------ not possible now
    page.evaluate("App.show(Structure)"); found = ask("redo"); assert found[0] == "Redo"; row = page.locator("#paletteList li").first; assert row.get_attribute("aria-disabled") == "true" and "Nothing to redo" in row.inner_text(); key("Enter"); assert is_open(); key("Escape"); page.wait_for_timeout(80)
    page.evaluate("App.openTable('IŞIK'); App.show(Tools)"); run("new record"); assert "New Record: not possible" in toast(); step("unavailable commands say why")

    # ------------------------------------------------ typing places
    page.evaluate("App.show(Execute)"); page.fill("#sql", "SELECT 12345"); page.evaluate("$('#sql').setSelectionRange(7, 9)"); key("Control+k"); assert is_open(); key("Escape"); page.wait_for_timeout(80); page.keyboard.type("k"); assert page.input_value("#sql") == "SELECT k345"
    btn("New editor").click(); page.evaluate("Execute.editor.name = 'Raporlar'; Execute.open(Execute.active); Execute.open(0); App.show(Structure)"); run("rapor", "SQL editor › Raporlar"); assert current() == "Execute SQL" and page.evaluate("Execute.editor.name") == "Raporlar"
    page.evaluate("App.openTable('members')"); page.get_by_label("Filter name").focus(); key("Control+k"); key("Escape"); page.wait_for_timeout(80); assert page.evaluate("document.activeElement.ariaLabel") == "Filter name"
    page.locator("#view .grid tbody tr").first.locator("td").nth(2).dblclick(); page.keyboard.type("Ali K"); key("Control+k"); assert is_open(); key("Escape"); page.wait_for_timeout(80); assert page.evaluate("document.activeElement === Browse.grid.table") and page.evaluate("document.querySelectorAll('.editing').length") == 0 and "Ali K" in page.locator("#view .grid tbody tr").first.inner_text()
    btn("Export").click(); key("Control+k"); key("Escape"); page.wait_for_timeout(80); assert focus() == "Export" and page.locator(".menu-list:visible").count() == 0; step("SQL editor, filter box, cell being edited, open menu")

    # ------------------------------------------------ mouse, recently used, reload
    btn("Search commands").click(); page.fill("#paletteInput", "diagram"); page.locator("#paletteList li").first.click(); assert current() == "Diagram"
    btn("Search commands").click(); page.mouse.click(5, 400); assert not is_open() and focus() == "openPalette"
    page.reload(); page.wait_for_function("App.tab"); key("Control+k"); assert options()[0] == "Tab › Diagram" and "Recently used" in page.locator("#paletteHint").inner_text() and len(options()) == len(set(options())); shot("palette-recent"); key("Escape"); page.wait_for_timeout(80)
    page.evaluate("localStorage.setItem('litebench-commands', '{\"a\":1}')"); key("Control+k"); assert options(); key("Escape"); page.wait_for_timeout(80); step("mouse, recently used commands survive a reload")

    # ------------------------------------------------ looking does not change anything
    page.evaluate("App.openTable('books'); Dock.show('plot')"); state = "JSON.stringify([App.db.steps.length, App.dirty, Dock.data, Browse.table, App.db.log.length], (k, v) => typeof v === 'bigint' ? String(v) : v)"; old = page.evaluate(state)
    page.evaluate("App.show(Structure)"); old = page.evaluate(state); key("Control+k"); key("Escape"); page.wait_for_timeout(80); assert page.evaluate(state) == old and current() == "Database Structure"; step("opening it leaves the other tabs alone")

    page.set_viewport_size({"width": 390, "height": 844}); page.evaluate("App.db.importSql('CREATE TABLE \"' + 'long_name_'.repeat(12) + '\" (a)'); App.changed(true)")
    for q in ["", "long name", "undo", "sql"]:
        ask(q); r = page.locator("dialog.palette").bounding_box(); assert page.evaluate("document.documentElement.scrollWidth") <= 390 and r["x"] >= 0 and r["x"] + r["width"] <= 390 and page.evaluate("$('.palette').scrollWidth <= $('.palette').clientWidth && $('#paletteList').scrollWidth <= $('#paletteList').clientWidth"), q
        if q == "sql": shot("palette-phone")
        page.get_by_role("dialog", name="Search commands").get_by_role("button", name="Close").click(); assert not is_open()
    step("fits a phone")
    page.set_viewport_size({"width": 1360, "height": 820}); page.evaluate("Prefs.theme = 'dark'; Prefs.apply()"); ask("un"); shot("palette-dark"); key("Escape")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
