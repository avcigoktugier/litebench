"""Drives the real page, opened from disk as a user would.  Needs: pip install playwright
   Run with:  python tests/browser.py [folder for screenshots]"""
import pathlib, sqlite3, sys, tempfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
tmp = pathlib.Path(tempfile.mkdtemp())

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1280, "height": 800})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto((root / "index.html").as_uri())
    # Chrome's own save dialog cannot be driven, so use the ordinary file input.
    page.evaluate("window.showOpenFilePicker = undefined")
    shot = lambda n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda name, **k: page.get_by_role("button", name=name, exact=True, **k)
    tab = lambda name: page.get_by_role("tab", name=name, exact=True).click()
    item = lambda name: page.get_by_role("menuitem", name=name, exact=True).click()
    cell = lambda r, c: page.locator(".grid tbody tr").nth(r).locator("td").nth(c)
    def ok(name):
        page.locator("dialog").get_by_role("button", name=name, exact=True).click()
        page.wait_for_timeout(150)          # the page reacts after the dialog has closed
    def step(name): print("  ok   ", name)

    page.get_by_role("button", name="loans", exact=True).click()
    btn("Columns of loans").click()
    shot("structure"); step("structure tree")

    # create a table with a foreign key, then an index
    btn("Create Table").click()
    page.fill("#tableName", "reviews")
    btn("Add column").click(); page.get_by_label("Column name").nth(1).fill("book_id")
    page.get_by_label("Type", exact=True).nth(1).select_option("INTEGER")
    page.get_by_label("Foreign key").nth(1).select_option(label="books.id")
    btn("Add column").click(); page.get_by_label("Column name").nth(2).fill("note"); page.get_by_label("Default").nth(2).fill("çok iyi")
    shot("create-table"); ok("Create")
    assert "REFERENCES" in page.locator(".detail").inner_text(); step("create table")
    btn("Create Index").click(); page.fill("#indexName", "reviews_by_book"); page.locator("dialog").get_by_label("book_id", exact=True).check(); ok("Create")
    assert btn("Browse Table").is_disabled(); step("create index")

    # modify it: rename one column, remove one, add one
    page.get_by_role("button", name="activity", exact=True).click(); btn("Modify Table").click()
    page.get_by_label("Column name").nth(1).fill("text"); btn("Add column").click(); page.get_by_label("Column name").nth(2).fill("level"); ok("Apply")
    assert "level" in page.locator(".detail").inner_text(); step("modify table")

    # browse: edit, filter, sort, new record, delete, blob
    tab("Browse Data"); page.select_option("#browseTable", "members")
    cell(0, 1).dblclick(); page.keyboard.type("Yeni Üye"); page.keyboard.press("Enter")
    assert cell(0, 1).inner_text() == "Yeni Üye"
    cell(0, 5).click(); page.wait_for_function("document.querySelector('#dock img')?.naturalWidth === 48"); shot("browse"); step("edit cell, blob picture")
    page.get_by_label("Filter department").fill("History"); page.wait_for_timeout(500)
    assert all(t == "History" for t in page.locator(".grid tbody tr td:nth-child(4)").all_inner_texts())
    assert page.evaluate("document.activeElement.ariaLabel") == "Filter department"; step("filter keeps focus")
    btn("Clear Filters").click(); btn("name").click(); btn("name ▲").click(); step("sort")
    btn("New Record").click(); page.locator("dialog").get_by_label("department").fill("x"); ok("Insert")
    assert "NOT NULL" in page.locator("dialog").inner_text()
    page.locator("dialog input").nth(1).fill("Şş Son Üye"); ok("Insert")
    assert cell(0, 1).inner_text() == "Şş Son Üye"; step("new record, error shown in dialog")
    cell(0, 1).click(); btn("Delete Record").click(); assert cell(0, 1).inner_text() != "Şş Son Üye"; step("delete record")
    page.select_option("#browseTable", "loans"); btn("Next page").click()
    assert "201" in page.locator(".pager").inner_text(); step("paging")

    # pragmas are locked while changes are pending
    tab("Edit Pragmas"); assert page.locator("#p-user_version").is_disabled()

    # write: the downloaded file must be a sound database for another SQLite program
    with page.expect_download() as d: btn("Write Changes").click()
    d.value.save_as(tmp / "out.db")
    con = sqlite3.connect(tmp / "out.db")
    assert con.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert con.execute("SELECT name FROM members WHERE id=1").fetchone() == ("Yeni Üye",)
    assert con.execute("SELECT count(*) FROM loans").fetchone() == (420,)
    assert con.execute("SELECT name FROM sqlite_master WHERE name='reviews_by_book'").fetchone(); step("saved file opens in Python's sqlite3")
    page.fill("#p-user_version", "42"); page.keyboard.press("Tab")
    btn("Integrity Check").click(); assert "ok" in page.locator(".check-result").inner_text(); shot("pragmas"); step("pragmas")

    # execute SQL
    tab("Execute SQL"); btn("Execute All").click(); assert page.locator(".grid tbody tr").count() == 5
    tab("Plot"); page.select_option("#plotX", "title"); page.select_option("#plotY", "loans"); assert page.locator("rect.bar").count() == 5; shot("execute"); step("query and plot")
    btn("New editor").click(); page.fill("#sql", "INSERT INTO activity(text) VALUES ('a;b');\nSELECT nope FROM books;"); page.keyboard.press("Control+Enter")
    assert "Line 2: no such column: nope" in page.locator(".message").inner_text(); step("error names the line")
    page.fill("#sql", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT i FROM n"); btn("Execute All").click()
    assert "50,000 rows" in page.locator(".message").inner_text(); step("endless query is stopped")
    btn("Explain Plan").click(); btn("Revert Changes").click(); ok("Revert")
    assert "Not saved" in page.locator("footer").inner_text(); step("revert")

    # open the saved file again, and refuse a file that is no database
    btn("Write Changes").click(); page.wait_for_timeout(300)
    (tmp / "bad.db").write_text("hello " * 500)
    for f in ("bad.db", "out.db"):
        with page.expect_file_chooser() as c: btn("Open").click()
        c.value.set_files(tmp / f); page.wait_for_timeout(300)
        assert page.locator("#fileName").inner_text() == ("library.db" if f == "bad.db" else "out.db")
    step("open file")

    # CSV import, then export of the same rows
    (tmp / "cities.csv").write_text("plaka;şehir;nüfus\n06;Ankara;5803482\n34;İstanbul;15655924\n35;\"İzmir; Ege\";\n", encoding="utf-8")
    btn("Import").click()
    with page.expect_file_chooser() as c: item("CSV file")
    c.value.set_files(tmp / "cities.csv"); page.locator("dialog .grid").wait_for(); shot("import"); ok("Import")
    tab("Browse Data"); page.select_option("#browseTable", "cities")
    assert cell(0, 0).inner_text() == "06" and cell(2, 1).inner_text() == "İzmir; Ege" and cell(2, 2).inner_text() == "NULL"
    with page.expect_download() as d: btn("Export CSV").click()
    assert "İstanbul" in pathlib.Path(d.value.path()).read_text("utf-8-sig"); step("CSV import and export")

    # SQL export must run in another SQLite program too
    btn("Export").click()
    with page.expect_download() as d: item("Database as SQL")
    con = sqlite3.connect(":memory:"); con.executescript(pathlib.Path(d.value.path()).read_text("utf-8"))
    assert con.execute("SELECT count(*) FROM cities").fetchone() == (3,); step("SQL export runs in Python's sqlite3")

    page.set_viewport_size({"width": 390, "height": 844}); shot("phone")
    assert page.evaluate("document.documentElement.scrollWidth") <= 390; step("fits a phone")
    page.set_viewport_size({"width": 1280, "height": 800}); page.emulate_media(color_scheme="dark"); tab("Execute SQL"); shot("dark")
    assert not errors, errors
    b.close()
print("\nAll browser tests passed")
