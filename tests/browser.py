"""Drives the real page, opened from disk as a user would.
   Needs: pip install playwright openpyxl sqlcipher3-binary  and  playwright install chromium
   Run with:  python tests/browser.py [folder for screenshots]"""
import io, json, pathlib, sqlite3, sys, tempfile, zipfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
tmp = pathlib.Path(tempfile.mkdtemp())
steps = 0

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1360, "height": 820})
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto((root / "index.html").as_uri())
    # Chrome's own file dialogs cannot be driven, so use the ordinary file input and downloads.
    page.evaluate("window.showOpenFilePicker = window.showSaveFilePicker = undefined")
    shot = lambda n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda name, **k: page.get_by_role("button", name=name, exact=True, **k)
    box = lambda: page.locator("dialog")
    text = lambda sel: page.locator(sel).inner_text()
    def tab(name): page.get_by_role("tab", name=name, exact=True).click(); page.wait_for_timeout(60)
    def item(menu, name): btn(menu).click(); page.get_by_role("menuitem", name=name, exact=True).click(); page.wait_for_timeout(120)
    cell = lambda r, c: page.locator("#view .grid tbody tr").nth(r).locator("td").nth(c)
    def ok(name): box().get_by_role("button", name=name, exact=True).click(); page.wait_for_timeout(200)
    def step(name): global steps; steps += 1; print("  ok   ", name)
    def upload(action, *files):
        with page.expect_file_chooser() as c: action()
        c.value.set_files([str(tmp / f) for f in files]); page.wait_for_timeout(300)
    def download(action):
        with page.expect_download() as d: action()
        return pathlib.Path(d.value.path()).read_bytes(), d.value.suggested_filename
    def sql(q): page.fill("#sql", q); page.keyboard.press("Control+Enter"); page.wait_for_function("!Execute.running"); page.wait_for_timeout(60); return text(".message")
    value = lambda q: page.evaluate("q => String(App.db.value(q))", q)
    def undo_all(): page.evaluate("App.db.revert(); App.changed(true)")

    # ------------------------------------------------ Database Structure
    btn("loans").click(); btn("Columns of loans").click(); shot("structure"); step("structure tree")
    btn("Create Table").click(); page.fill("#tableName", "reviews")
    btn("Add column").click(); page.get_by_label("Column name").nth(1).fill("book_id"); page.get_by_label("Type", exact=True).nth(1).fill("INTEGER")
    page.get_by_label("Foreign key").nth(1).select_option(label="books.id"); page.get_by_label("On delete, on update").nth(1).fill("ON DELETE CASCADE")
    btn("Add column").click(); page.get_by_label("Column name").nth(2).fill("note"); page.get_by_label("Default").nth(2).fill("çok iyi")
    shot("create-table"); ok("Create"); assert "ON DELETE CASCADE" in text(".detail"); step("create table with a foreign key")
    btn("Modify").click(); page.get_by_label("Type", exact=True).nth(2).fill("VARCHAR(80)"); box().get_by_label("Move up").nth(2).click(); page.get_by_label("Not null").nth(2).check(); page.get_by_label("Column name").nth(1).fill("remark"); ok("Apply")
    d = text(".detail"); assert "VARCHAR(80)" in d and d.index("remark") < d.index("book_id") and "çok iyi" in d; step("modify table: type, order, name, rule")
    btn("Create Index").click(); page.fill("#indexName", "reviews_by_book"); box().get_by_label("book_id", exact=True).check(); ok("Create")
    assert btn("Browse Table").is_disabled(); btn("Modify").click(); box().get_by_label("Unique", exact=True).check(); ok("Apply"); assert "UNIQUE" in text(".detail"); step("create and modify an index")
    item("Create Other", "View"); page.fill("#definition", "CREATE VIEW old_books AS SELECT * FROM books WHERE year < 1900"); ok("Create")
    btn("old_books").click(); btn("Modify").click(); page.fill("#definition", "CREATE VIEW old_books AS SELECT title, year FROM books WHERE year < 1850"); ok("Apply"); assert "2 columns" in text(".detail"); step("create and modify a view")
    page.fill("#treeSearch", "phone"); page.wait_for_timeout(100); assert page.locator(".tree .name").all_inner_texts() == ["members"]; page.fill("#treeSearch", ""); item("View", "Show row counts"); assert "420 rows" in text(".tree"); step("find a column, row counts")

    # ------------------------------------------------ undo, redo, history
    n = page.evaluate("App.db.steps.length"); btn("Undo").click(); btn("Undo").click(); assert "old_books" not in text(".tree"); btn("Redo").click(); btn("Redo").click(); assert "old_books" in text(".tree") and page.evaluate("App.db.steps.length") == n
    tab("History"); page.locator(".steps li button").nth(n - 1).click(); page.wait_for_timeout(100); assert page.evaluate("App.db.steps.length") == 1 and page.locator(".steps .undone").count() == n - 1
    page.locator(".steps li button").first.click(); page.wait_for_timeout(100); assert page.evaluate("App.db.steps.length") == n; step("undo, redo and the history panel"); tab("Edit Cell")

    # ------------------------------------------------ Browse Data
    tab("Browse Data"); page.select_option("#browseTable", "members")
    cell(0, 1).dblclick(); page.keyboard.type("Yeni Üye"); page.keyboard.press("Enter"); assert cell(0, 1).inner_text() == "Yeni Üye"
    cell(0, 5).click(); page.wait_for_function("document.querySelector('#dock img')?.naturalWidth === 48"); shot("browse"); step("edit cell, blob picture")
    page.get_by_label("Filter department").fill("History"); page.wait_for_timeout(500)
    assert all(t == "History" for t in page.locator(".grid tbody tr td:nth-child(4)").all_inner_texts()) and page.evaluate("document.activeElement.ariaLabel") == "Filter department"
    page.get_by_label("Filter department").fill("/^(Hist|Bio)/"); page.wait_for_timeout(500); assert set(page.locator(".grid tbody tr td:nth-child(4)").all_inner_texts()) == {"History", "Biology"}
    btn("Clear Filters").click(); page.fill("#anywhere", "0555 000 0007"); page.wait_for_timeout(500); assert "1–1 of 1" in text(".pager"); btn("Clear Filters").click(); step("filters: text, regex, any column")
    btn("department").click(); btn("name").click(modifiers=["Control"]); assert btn("name ▲2").count() == 1; item("View", "Clear sorting"); step("sort by two columns")
    cell(0, 0).click(); cell(3, 0).click(modifiers=["Shift"]); assert "sum 10" in text("#view .range"); assert page.evaluate("Browse.grid.selectionText('insert')").count("INSERT INTO") == 4; step("select a block, sums, copy as INSERT")
    cell(0, 3).click(); page.evaluate("""() => { const d = new DataTransfer(); d.setData('text/plain', 'A\\t2020-01-01\\nB\\t2020-01-02'); Browse.grid.table.dispatchEvent(new ClipboardEvent('paste', {clipboardData: d, bubbles: true, cancelable: true})); }"""); page.wait_for_timeout(100)
    assert cell(1, 3).inner_text() == "B" and cell(1, 4).inner_text() == "2020-01-02"; page.keyboard.press("Control+z"); page.wait_for_timeout(100); assert cell(1, 3).inner_text() != "B"; step("paste a block, one undo")
    cell(0, 3).click(); page.keyboard.press("Delete"); assert cell(0, 3).inner_text() == "NULL"; step("Delete key sets NULL")
    cell(0, 4).click(); item("Column", "Display format"); page.select_option("#formatList", label="Date as dd/mm/yyyy"); ok("OK"); assert cell(0, 4).inner_text().count("/") == 2
    cell(0, 2).click(); item("Column", "Conditional formats"); box().get_by_label("Condition", exact=True).fill("=History"); ok("OK"); assert "255, 224, 138" in cell(0, 2).evaluate("e => e.style.backgroundColor"); step("display format, conditional format")
    cell(0, 3).click(); item("Column", "Hide"); assert "phone" not in text(".grid thead"); cell(0, 1).click(); item("Column", "Freeze up to here"); assert page.locator(".grid .frozen").count() > 10; item("View", "Show all columns"); item("View", "Show rowid"); assert "rowid" in text(".grid thead"); item("View", "Hide rowid"); step("hide, freeze, rowid")
    btn("Find").click(); page.get_by_label("Find", exact=True).last.fill("kaya"); page.keyboard.press("Enter"); assert "Kaya" in page.locator(".grid .active").inner_text()
    page.get_by_label("Replace with").last.fill("KAYA"); btn("Replace all").click(); assert value("SELECT count(*) FROM members WHERE name LIKE '%KAYA' AND name NOT GLOB '*KAYA'") == "0"; btn("Undo").click(); page.locator(".find-bar").get_by_role("button", name="Close").click(); step("find and replace in cells")
    btn("New Record").click(); box().get_by_label("department").fill("x"); ok("Insert"); assert "needs a value" in text("dialog"); box().locator("input").nth(1).fill("Şş Son"); ok("Insert"); assert cell(60, 1).inner_text() == "Şş Son"
    cell(60, 1).click(); item("Record", "Duplicate row"); assert cell(61, 1).inner_text() == "Şş Son"; page.locator(".grid tbody th.num").nth(60).click(); page.locator(".grid tbody th.num").nth(61).click(modifiers=["Shift"]); btn("Delete Record").click(); assert "60 of 60" in text(".pager"); step("new, duplicate and delete records, explained error")
    page.select_option("#browseTable", "loans"); btn("Next page").click(); assert "201" in text(".pager"); page.get_by_label("Go to row").fill("7"); page.keyboard.press("Enter"); assert cell(6, 0).inner_text() == "7"
    book = cell(6, 1).inner_text(); cell(6, 1).click(modifiers=["Control"]); page.wait_for_timeout(100); assert page.locator("#browseTable").input_value() == "books" and cell(0, 0).inner_text() == book
    cell(0, 0).click(); item("Record", "Show rows that refer to this"); box().locator(".choices button").first.click(); page.wait_for_timeout(100); assert page.locator("#browseTable").input_value() == "loans"; step("go to row, follow foreign keys both ways")
    btn("Clear Filters").click(); page.select_option("#browseTable", "books"); btn("Clear Filters").click(); page.get_by_label("Filter year").fill("<1900"); page.wait_for_timeout(400); item("Save", "Filter as view"); page.fill("#viewName", "classics"); ok("Save"); assert value("SELECT count(*) FROM classics") == "12"; btn("Clear Filters").click(); step("save filter as view")

    # ------------------------------------------------ cell editor
    page.select_option("#browseTable", "authors"); cell(0, 2).click(); page.fill("#cellText", '{"b":[1,2],"a":"x"}'); btn("Apply").click(); page.wait_for_timeout(100)
    assert '\n  "b"' in page.input_value("#cellText") and value("SELECT country FROM authors WHERE id = 1") == '{"b":[1,2],"a":"x"}'
    page.select_option("#cellMode", "sql"); page.fill("#cellText", "upper('tr') || (6 * 7)"); btn("Apply").click(); assert value("SELECT country FROM authors WHERE id = 1") == "TR42"; page.select_option("#cellMode", "auto"); step("cell editor: JSON, SQL expression")

    # ------------------------------------------------ review, write, pragmas
    tab("Tools"); assert "Yeni Üye" in text(".tool") and "added" in text(".tool"); shot("review"); patch, _ = download(lambda: btn("Save as SQL script").click()); assert b"UPDATE" in patch; step("review changes")
    tab("Edit Pragmas"); assert page.locator("#p-user_version").is_disabled()
    data, name = download(lambda: btn("Write Changes").click()); (tmp / "out.db").write_bytes(data); con = sqlite3.connect(tmp / "out.db")
    assert con.execute("PRAGMA integrity_check").fetchone() == ("ok",) and con.execute("SELECT name FROM members WHERE id=1").fetchone() == ("Yeni Üye",) and con.execute("SELECT count(*) FROM loans").fetchone() == (420,); step("saved file opens in Python's sqlite3")
    page.fill("#p-user_version", "42"); page.keyboard.press("Tab"); page.select_option("#p-page_size", "8192"); assert "of 8192 bytes" in text(".pragmas"); btn("Integrity Check").click(); assert "ok" in text(".check-result"); page.select_option("#p-page_size", "4096"); shot("pragmas"); step("pragmas")

    # ------------------------------------------------ Execute SQL
    tab("Execute SQL"); assert "5 rows" in sql(page.input_value("#sql")); tab("Plot"); page.select_option("#plotX", "title"); assert page.locator("rect.bar").count() == 5; shot("execute")
    svg, _ = download(lambda: btn("Save as SVG").click()); png, _ = download(lambda: btn("Save as PNG").click()); assert b"<svg" in svg and png[:4] == b"\x89PNG"; step("query, plot, save picture"); tab("Edit Cell")
    m = sql("INSERT INTO authors(name) VALUES ('a;b');\nSELECT titel FROM books;"); assert "Line 2" in m and "Did you mean title?" in m; undo_all(); step("error names the line and the likely name")
    page.fill("#sql", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*) FROM n"); btn("Execute All").click(); btn("Stop").click(timeout=5000); page.wait_for_timeout(200); assert "stopped" in text(".message") and "31" in value("SELECT count(*) FROM books"); step("an endless query can be stopped")
    assert "50,000 rows" in sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT i FROM n")
    page.fill("#sql", ""); page.locator("#sql").press_sequentially("SELECT b.ti"); page.keyboard.press("Tab"); page.locator("#sql").press_sequentially(" FROM books b"); page.keyboard.press("Escape"); page.evaluate("Execute.input.setSelectionRange(11, 11)"); 
    page.fill("#sql", "SELECT b. FROM books b"); page.evaluate("Execute.input.setSelectionRange(9, 9)"); page.keyboard.press("Control+Space"); assert "copies" in text(".words"); shot("complete"); page.locator(".words").get_by_text("title").click(); assert page.input_value("#sql") == "SELECT b.title FROM books b"; step("suggestions know the alias")
    page.keyboard.press("Control+a"); page.keyboard.press("Control+/"); assert page.input_value("#sql").startswith("-- "); page.keyboard.press("Control+/"); assert page.input_value("#sql").startswith("SELECT")
    page.fill("#sql", "select title,year from books where year<1900 and copies>1 order by year"); btn("Format", ).click(); assert "\nWHERE year<1900\n  AND" in page.input_value("#sql"); step("comment and format")
    page.keyboard.press("Control+f"); page.get_by_label("Find", exact=True).last.fill("year"); page.get_by_label("Replace with").last.fill("born"); btn("Replace all").click(); assert page.input_value("#sql").count("born") == 3; page.locator(".find-bar").get_by_role("button", name="Close").click(); step("find and replace in SQL")
    page.fill("#sql", "SELECT * FROM members WHERE phone = '0555 000 0009'"); btn("Suggest Indexes").click(); assert "members (phone)" in text("dialog"); shot("advice"); ok("Create"); btn("Explain Plan").click(); assert "SEARCH" in cell(0, 0).inner_text(); step("suggest indexes")
    xlsx, _ = (sql("SELECT id, title, 1.5 AS r, NULL AS n FROM books"), None); xlsx, _ = download(lambda: item("Results", "Export as Excel"))
    import openpyxl
    ws = openpyxl.load_workbook(io.BytesIO(xlsx)).active; assert [c.value for c in ws[1]] == ["id", "title", "r", "n"] and ws["A2"].value == 1 and ws["B2"].value == "İnce Memed" and ws["C2"].value == 1.5 and ws.max_row == 32; step("Excel export opens in openpyxl")
    btn("Revert Changes").click(); ok("Revert")

    # ------------------------------------------------ Diagram
    tab("Diagram"); assert page.locator(".er-table").count() == 6; shot("diagram")
    head = page.locator('.er-table[data-table="reviews"] .er-head').bounding_box(); before = head["x"]; page.mouse.move(head["x"] + 30, head["y"] + 10); page.mouse.down(); page.mouse.move(head["x"] + 130, head["y"] + 90, steps=4); page.mouse.up(); assert page.locator('.er-table[data-table="reviews"] .er-head').bounding_box()["x"] > before + 80
    a = page.locator('.er-table[data-table="reviews"] [data-column="id"]').bounding_box(); z = page.locator('.er-table[data-table="authors"] [data-column="id"]').bounding_box()
    page.mouse.move(a["x"] + 60, a["y"] + 10); page.mouse.down(); page.mouse.move(z["x"] + 60, z["y"] + 10, steps=5); page.mouse.up(); ok("Create"); assert value("""SELECT count(*) FROM pragma_foreign_key_list('reviews')""") == "2"; undo_all(); step("diagram: move a table, draw a foreign key")

    # ------------------------------------------------ Tools
    tab("Tools"); tab("Data quality"); page.select_option("#qualityTable", "members"); assert "phone" in text(".profile"); shot("quality"); step("data quality")
    tab("Search everywhere"); page.fill("#searchText", "yasar kemal"); page.keyboard.press("Enter"); assert "authors" in text(".tool"); btn("Show rows").first.click(); page.wait_for_timeout(100); step("search everywhere")
    tab("Tools"); tab("Query builder"); page.select_option("#builderBase", "loans"); btn("Add books").click(); page.locator("fieldset", has_text="books").get_by_label("title", exact=True).check(); page.locator("fieldset", has_text="loans").first.get_by_label("id", exact=True).check(); page.get_by_label("Show id as").select_option("count"); page.select_option("#builderSort", "count_id"); page.get_by_label("Highest first").check(); shot("builder")
    btn("Run in Execute SQL").click(); page.wait_for_function("!Execute.running"); page.wait_for_timeout(200); assert "Kuyucaklı Yusuf" in cell(0, 0).inner_text() + cell(0, 1).inner_text(), text(".message"); step("query builder")
    tab("Tools"); tab("Sample rows"); page.select_option("#sampleTable", "loans"); page.fill("#sampleCount", "25"); btn("Add rows").click(); page.wait_for_timeout(200); assert value("SELECT count(*) FROM loans") == "445"; undo_all(); step("sample rows")
    tab("Tools"); tab("Documentation"); md, _ = download(lambda: btn("Save as Markdown").click()); assert "| author_id | INTEGER |" in md.decode(); step("documentation")
    tab("SQL functions"); btn("Example: initials").click(); btn("Save function").click(); tab("Execute SQL"); sql("SELECT initials('Ada Lovelace')"); assert cell(0, 0).inner_text() == "AL"; step("own SQL function, also in the second thread")
    (tmp / "other.db").write_bytes(data); con = sqlite3.connect(tmp / "other.db"); con.execute("UPDATE books SET copies = 99 WHERE id = 5"); con.execute("CREATE TABLE only_there(x)"); con.commit(); con.close()
    page.evaluate("App.db.commit(); App.db.unsaved = false; App.status()"); tab("Tools"); tab("Compare databases"); upload(lambda: btn("Choose the other file").click(), "other.db"); assert "only_there" in text(".tool") and "99" in text(".tool"); shot("compare"); btn("Apply here").click(); ok("Apply"); assert value("SELECT copies FROM books WHERE id = 5") == "99"; undo_all(); step("compare two databases and apply")

    # ------------------------------------------------ files
    item("Database", "Attach database") if False else upload(lambda: item("Database", "Attach database"), "other.db"); page.fill("#schemaName", "b"); ok("Attach"); tab("Execute SQL"); sql("SELECT count(*) FROM main.books JOIN b.books o USING (id) WHERE o.copies = 99"); assert cell(0, 0).inner_text() == "1"
    tab("Browse Data"); page.select_option("#browseTable", label="b.books"); assert page.locator("#view .grid tbody tr").count() == 31; item("Database", "Detach database"); ok("Detach"); step("attach, join, browse, detach")
    (tmp / "bad.db").write_text("hello " * 500); upload(lambda: btn("Open").click(), "bad.db"); assert "not an SQLite database" in text("#toasts"); upload(lambda: btn("Open").click(), "out.db"); assert text("#fileName") == "out.db"; step("open file, refuse a wrong one")
    upload(lambda: item("Database", "Open read-only"), "out.db"); assert "read-only" in text("#fileName") and btn("New Record").is_disabled(); step("read-only"); upload(lambda: btn("Open").click(), "out.db")
    item("Database", "Encryption"); page.fill("#newPassword", "gizli"); page.fill("#repeatPassword", "gizli"); ok("Set"); enc, _ = download(lambda: btn("Write Changes").click()); assert enc[:6] != b"SQLite"; (tmp / "enc.db").write_bytes(enc)
    try:
        import sqlcipher3
        c = sqlcipher3.connect(str(tmp / "enc.db")); c.execute("PRAGMA key='gizli'"); assert c.execute("SELECT count(*) FROM loans").fetchone() == (420,)
    except ImportError: print("         (SQLCipher itself not checked: pip install sqlcipher3-binary)")
    upload(lambda: btn("Open").click(), "enc.db"); page.fill("#password", "yanlış"); box().get_by_role("button", name="Open", exact=True).click(); page.wait_for_function("document.querySelector('.dialog-error').textContent.includes('Wrong password')", timeout=30000)
    page.fill("#password", "gizli"); box().get_by_role("button", name="Open", exact=True).click(); page.wait_for_function("document.querySelector('#fileName').textContent === 'enc.db'", timeout=30000); assert "Encrypted" in text("footer"); step("encryption, checked with SQLCipher itself")
    upload(lambda: btn("Open").click(), "out.db")

    (tmp / "cities.csv").write_text("plaka;şehir;nüfus\n06;Ankara;5803482\n34;İstanbul;15655924\n35;\"İzmir; Ege\";\n", encoding="utf-8")
    upload(lambda: item("Import", "CSV, Excel or JSON file"), "cities.csv"); shot("import"); ok("Import"); tab("Browse Data"); page.select_option("#browseTable", "cities"); assert cell(0, 0).inner_text() == "06" and cell(2, 1).inner_text() == "İzmir; Ege" and cell(2, 2).inner_text() == "NULL"
    csv, _ = download(lambda: item("Save", "Rows as CSV")); assert "İstanbul" in csv.decode("utf-8-sig"); step("CSV import and export")
    import datetime
    wb = openpyxl.Workbook(); wb.active.title = "Kitaplar"; wb.active.append(["ad", "tarih", "fiyat"]); wb.active.append(["Şu", datetime.date(2026, 5, 4), 12.5]); wb.create_sheet("Boş 2").append(["z"]); wb.save(tmp / "k.xlsx")
    upload(lambda: item("Import", "CSV, Excel or JSON file"), "k.xlsx"); ok("Import"); assert value("SELECT ad || tarih || fiyat FROM Kitaplar") == "Şu2026-05-0412.5"; step("Excel import with dates")
    (tmp / "j.json").write_text(json.dumps([{"a": 1, "b": {"c": 2}}, {"a": 2, "d": "x"}])); upload(lambda: item("Import", "CSV, Excel or JSON file"), "j.json"); ok("Import"); assert value("SELECT sum(a) || max(d) || max(b) FROM j") == '3x{"c":2}'; step("JSON import")
    item("Export", "Tables as CSV"); btn("Select all").click(); z, name = download(lambda: ok("Export")); assert name.endswith(".zip") and "cities.csv" in zipfile.ZipFile(io.BytesIO(z)).namelist() and zipfile.ZipFile(io.BytesIO(z)).testzip() is None; step("export all tables as a zip of CSV files")
    item("Export", "Database as SQL"); box().get_by_label("Several rows per INSERT").check(); s, _ = download(lambda: ok("Export")); con = sqlite3.connect(":memory:"); con.executescript(s.decode()); assert con.execute("SELECT count(*) FROM loans").fetchone() == (420,); step("SQL export runs in Python's sqlite3")
    page.evaluate("App.db.commit(); App.changed(true)"); item("Database", "Save project"); proj, _ = download(lambda: ok("Save")); (tmp / "x.lbproj").write_bytes(proj); page.evaluate("App.db.unsaved = false"); item("Database", "New database"); ok("Create"); assert value("SELECT count(*) FROM sqlite_master") == "0"
    upload(lambda: item("Database", "Open project"), "x.lbproj"); assert value("SELECT count(*) FROM cities") == "3"; step("save and open a project")
    item("Database", "Preferences"); page.fill("#pref-nullText", "∅"); page.select_option("#pref-theme", "dark"); ok("Save"); tab("Browse Data"); page.select_option("#browseTable", "cities"); assert cell(2, 2).inner_text() == "∅"; shot("dark"); page.reload(); page.wait_for_function("window.App ?? true"); page.wait_for_timeout(800); assert page.evaluate("document.documentElement.dataset.theme") == "dark"; step("preferences are remembered")
    tab("Execute SQL"); btn("New editor").click(); page.fill("#sql", "SELECT 'şimdi yazıldı'"); page.reload(); page.wait_for_timeout(800); tab("Execute SQL")
    assert page.input_value("#sql") == "SELECT 'şimdi yazıldı'" and page.locator(".editor-tab").count() > 1; step("SQL text survives a reload")
    tab("Browse Data"); page.select_option("#browseTable", "members"); page.get_by_label("Filter any column").fill("ÖZTÜRK"); page.wait_for_timeout(500); small = page.locator("#view .grid tbody tr").count(); page.get_by_label("Filter any column").fill("öztürk"); page.wait_for_timeout(500); assert small == page.locator("#view .grid tbody tr").count() > 1; step("filter ignores Turkish capitals")
    tab("Tools"); page.locator("#tool-practice").click(); msg = lambda: page.locator(".answer-message").inner_text()
    def answer(q): page.fill("#answer", q); btn("Check answer").click(); page.wait_for_function("!Tools.checking"); return msg()
    assert "columns are in another order" in answer("SELECT year, title FROM books"); assert "Did you mean" in answer("SELECT titel, year FROM books"); assert answer("SELECT title, year FROM books") == "Right!" and "1 of 20" in text(".tool") and page.locator("#answer").bounding_box()["height"] > 100; shot("practice")
    btn("Next").click(); page.fill("#answer", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*), 1 FROM n"); btn("Check answer").click(); btn("Stop").click(); page.wait_for_function("!Tools.checking"); assert "stopped" in msg()
    page.reload(); page.wait_for_timeout(800); tab("Tools"); page.locator("#tool-practice").click(); assert "1 of 20" in text(".tool") and "RECURSIVE" in page.input_value("#answer"); step("SQL practice: check, explain, stop, remember")
    page.get_by_role("button", name="Exercise 19").click(); assert answer("UPDATE books SET copies = copies + 1 WHERE genre = 'Satire'") == "Right!" and page.evaluate("App.db.steps.length") == 0 and not page.evaluate("App.dirty"); step("SQL practice leaves the open database alone")
    page.evaluate("localStorage.clear()"); page.set_viewport_size({"width": 390, "height": 844})
    for t in ["Database Structure", "Browse Data", "Edit Pragmas", "Execute SQL", "Diagram", "Tools"]: tab(t); assert page.evaluate("document.documentElement.scrollWidth") <= 390, t
    shot("phone"); step("fits a phone")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
