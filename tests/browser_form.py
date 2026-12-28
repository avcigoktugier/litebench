"""The record form of Browse Data, in the real page.
   Run with:  python tests/browser_form.py [folder for screenshots]"""
import pathlib, sys, time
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
    shot = lambda n: shots and page.screenshot(path=str(shots / f"form-{n}.png"))
    btn = lambda name, **k: page.get_by_role("button", name=name, exact=True, **k)
    box = lambda: page.locator("dialog.record-dialog")
    ask = lambda: page.locator("dialog:not(.record-dialog)")
    text = lambda sel: page.locator(sel).inner_text()
    def tab(name): page.get_by_role("tab", name=name, exact=True).click(); page.wait_for_timeout(60)
    def item(menu, name): btn(menu).click(); page.get_by_role("menuitem", name=name, exact=True).click(); page.wait_for_timeout(120)
    cell = lambda r, c: page.locator("#view .grid tbody tr").nth(r).locator("td").nth(c)
    field = lambda name: box().get_by_label(name, exact=True)
    tool = lambda name, label: box().locator(".field", has=page.locator(f".field-head > :first-child:text-is('{name}')")).get_by_role("button", name=label, exact=True)
    def ok(name, where=None): (where or box()).get_by_role("button", name=name, exact=True).click(); page.wait_for_timeout(150)
    def step(name): global steps; steps += 1; print("  ok   ", name)
    value = lambda q: page.evaluate("q => String(App.db.value(q))", q)
    count = lambda: page.evaluate("App.db.steps.length")
    def pick(name, typed, option): field(name).fill(typed); box().get_by_role("option", name=option, exact=True).click()
    def table(name): page.select_option("#browseTable", label=name); page.wait_for_timeout(80)
    def open_form(r, c=0): cell(r, c).click(); page.keyboard.press("F4"); box().wait_for()

    # ------------------------------------------------ edit a loan
    tab("Browse Data"); table("loans"); cell(6, 1).click(); item("Record", "Edit in form"); before = value("SELECT book_id || ',' || member_id || ',' || loaned_on || ',' || ifnull(returned_on, '-') || ',' || fine FROM loans WHERE id = 7")
    title = value("SELECT title FROM books WHERE id = (SELECT book_id FROM loans WHERE id = 7)")
    assert field("book_id").input_value() == title and "Row 7 of 420" in text("dialog") and page.evaluate("document.activeElement.id") == "record-1"; shot("edit"); step("the form shows the title of the book, not its number")
    field("book_id").fill("kar"); page.wait_for_timeout(250); shot("picker"); assert box().get_by_role("option").first.inner_text().split() == ["Kar", "5"]
    page.keyboard.press("Enter"); assert field("book_id").input_value() == "Kar" and text("#record-1-key") == "5"; field("book_id").fill("k"); page.wait_for_timeout(250); page.keyboard.type("ar"); page.keyboard.press("Enter"); assert text("#record-1-key") == "5" and box().count() == 1; step("choose a book by its title, with the keyboard")
    assert field("returned_on").get_attribute("type") == "date"; field("returned_on").fill("2026-12-27"); field("fine").fill("1,5"); ok("Save"); assert "decimals with a point" in text("dialog .dialog-error"); field("fine").fill("1.5")
    box().get_by_text("Show the SQL").click(); assert "UPDATE" in text("dialog .sql"); box().get_by_text("Show the SQL").click(); ok("Save")
    assert box().count() == 0 and value("SELECT book_id || returned_on || fine FROM loans WHERE id = 7") == "52026-12-271.5" and count() == 1 and page.evaluate("document.activeElement.className") == "grid"
    tab("History"); assert page.locator(".steps li").count() == 1 and "Edit record in loans" in text(".steps"); btn("Review Changes").click(); page.wait_for_timeout(200); assert "book_id" in text(".tool"); tab("Browse Data"); step("saved as one step, in History and Review Changes")
    btn("Undo").first.click(); assert count() == 0 and value("SELECT book_id || ',' || member_id || ',' || loaned_on || ',' || ifnull(returned_on, '-') || ',' || fine FROM loans WHERE id = 7") == before; tab("Edit Cell"); step("Undo takes it back")

    # ------------------------------------------------ typing without choosing, NULL
    open_form(0, 1); field("book_id").fill("no such book"); ok("Save"); assert "Choose a row of books" in text("dialog .dialog-error") and count() == 0
    field("book_id").fill("Emma"); page.keyboard.press("Tab"); assert text("#record-1-key") == "13"; field("book_id").fill(""); ok("Save"); assert "needs a value" in text("dialog .dialog-error") and field("book_id").get_attribute("aria-invalid") == "true"; ok("Cancel"); step("half a name is never saved, an empty key is explained")

    # ------------------------------------------------ walk through a filtered, sorted table
    page.get_by_label("Filter returned_on").fill("=NULL"); page.wait_for_timeout(500); page.get_by_role("button", name="loaned_on", exact=True).click(); btn("loaned_on ▲").click(); ids = [cell(r, 0).inner_text() for r in range(4)]
    open_form(0); assert btn("Previous").is_disabled(); ok("Next"); assert field("id").input_value() == ids[1] and page.evaluate("document.activeElement.textContent") == "Next"
    tool("returned_on", "Today").click(); ok("Next"); assert "not saved" in ask().inner_text(); ok("Cancel", ask()); assert field("id").input_value() == ids[1]
    ok("Next"); ok("Save", ask()); assert field("id").input_value() == ids[2] and count() == 1 and value(f"SELECT returned_on IS NULL FROM loans WHERE id = {ids[1]}") == "0"
    field("fine").fill("9"); ok("Previous"); ok("Discard edits", ask()); assert field("id").input_value() == ids[0] and count() == 1; field("fine").fill("9"); page.keyboard.press("Escape"); ok("Discard edits", ask()); assert box().count() == 0
    btn("Undo").first.click(); btn("Clear Filters").click(); item("View", "Clear sorting"); step("previous and next follow filter and sorting, and ask first")
    page.get_by_label("Go to row").fill("200"); page.keyboard.press("Enter"); page.locator("#view .grid").focus(); page.keyboard.press("F4"); ok("Next"); assert field("id").input_value() == "201" and "201–400" in text(".pager"); ok("Cancel"); step("next goes on to the next page")

    # ------------------------------------------------ new records
    btn("New Record").click(); assert field("book_id").input_value() == ""; pick("book_id", "huz", "Huzur 8"); field("loaned_on").fill("2026-12-28"); shot("new"); ok("Insert"); assert "FOREIGN KEY" in text("dialog .dialog-error") or "needs a value" in text("dialog .dialog-error"); assert field("book_id").input_value() == "Huzur" and field("loaned_on").input_value() == "2026-12-28"; shot("error"); step("explained error, nothing typed is lost")
    field("member_id").click(); page.keyboard.press("ArrowDown"); page.keyboard.press("Enter"); ok("Insert"); assert value("SELECT book_id || loaned_on || fine FROM loans WHERE id = 421") == "82026-12-280.0" and count() == 1; step("new record through the form")
    table("books"); btn("New Record").click(); field("title").fill("A"); pick("author_id", "atay", "Oğuz Atay 5"); field("year").fill("9223372036854775807"); ok("Insert and add another"); assert field("title").input_value() == "" and "1 record added" in text("dialog"); field("title").fill("B"); field("author_id").fill("5"); field("copies").fill("-1"); ok("Insert"); assert "breaks this rule" in text("dialog .dialog-error"); field("copies").fill(""); ok("Insert")
    assert value("SELECT year FROM books WHERE title = 'A'") == "9223372036854775807" and value("SELECT copies FROM books WHERE title = 'B' AND author_id = 5") == "1"; step("several new records, 64-bit numbers, defaults")

    # ------------------------------------------------ special tables and values
    page.evaluate("""() => { App.db.importSql(`CREATE TABLE w (code TEXT, part INT, ok BOOLEAN, due DATETIME, note TEXT, big INT, twice AS (part * 2), PRIMARY KEY (code, part)) WITHOUT ROWID;
      INSERT INTO w (code, part, ok, due, note, big) VALUES ('a', 1, 1, '2026-12-27 10:00:00', 'one' || char(13, 10) || 'two', 9223372036854775807), ('b', 2, NULL, NULL, NULL, 5)`); App.changed(true); }""")
    table("w"); open_form(0); assert field("ok").is_checked() and field("due").get_attribute("type") == "datetime-local" and field("big").input_value() == "9223372036854775807" and field("twice").get_attribute("readonly") is not None and field("note").evaluate("e => e.tagName") == "TEXTAREA"; shot("types")
    n = count(); ok("Save"); assert count() == n; open_form(0); field("ok").uncheck(); field("due").fill("2027-01-02T09:30"); field("note").fill("three\nfour"); field("code").fill("z"); ok("Save")
    assert count() == n + 1 and value("SELECT code || ok || due || hex(substr(note, 6, 2)) || big FROM w WHERE part = 1") == "z02027-01-02 09:30:000D0A9223372036854775807" and "active" in cell(1, 0).get_attribute("class"); step("WITHOUT ROWID, yes/no, date with time, line breaks, big numbers")
    open_form(1, 4); tool("note", "NULL").click(); tool("ok", "NULL").click(); ok("Save"); assert value("SELECT note IS NULL AND ok IS NULL FROM w WHERE part = 1") == "1"; open_form(1, 4); tool("note", "Empty text").click(); assert tool("note", "Empty text").get_attribute("aria-pressed") == "true"; ok("Save"); assert value("SELECT note = '' FROM w WHERE part = 1") == "1"; step("NULL and empty text are different")
    table("members"); open_form(0, 5); page.wait_for_function("document.querySelector('.blob-box img')?.naturalWidth === 48"); shot("picture"); assert page.evaluate("document.activeElement.textContent") == "Load file"; ok("Open in Edit Cell"); assert box().count() == 0 and page.evaluate("document.activeElement.id") == "cellText"; step("picture preview, on to the Edit Cell panel")
    table("open_loans"); open_form(0); assert "Views are read-only" in text("dialog") and box().get_by_role("button", name="Save").count() == 0 and field("title").get_attribute("readonly") is not None; ok("Done"); step("a view opens read-only")
    page.evaluate("App.db.readOnly = true; App.changed(true)"); table("loans"); open_form(0); assert "read-only" in text("dialog") and field("book_id").input_value() and box().get_by_role("button", name="Today").count() == 0; ok("Next"); ok("Done"); page.evaluate("App.db.readOnly = false"); step("a read-only database opens the form read-only")
    page.evaluate("App.db.revert(); App.db.attach('b', 'b.db', App.db.toBytes()); App.changed(true)"); table("b.loans"); open_form(0); pick("book_id", "emma", "Emma 13"); ok("Save"); assert value("SELECT book_id FROM b.loans WHERE id = 1") == "13" and value("SELECT book_id FROM main.loans WHERE id = 1") != "13"; step("attached database")
    page.evaluate("""() => { App.db.importSql(`CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE card (id INTEGER PRIMARY KEY, person INTEGER REFERENCES people);
      INSERT INTO people SELECT value, 'Person ' || value FROM (WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 100000) SELECT value FROM n); INSERT INTO card VALUES (1, 77)`); App.changed(true); }""")
    table("card"); t = time.time(); open_form(0, 1); assert field("person").input_value() == "Person 77"; field("person").fill("99999"); box().get_by_role("option", name="Person 99999 99999").wait_for(); assert time.time() - t < 4 and box().get_by_role("option").count() <= 50; tool("person", "NULL").click(); ok("Save"); assert value("SELECT person IS NULL FROM card") == "1"; step("a table of 100000 rows behind the picker, NULL allowed")

    # ------------------------------------------------ phone, dark
    page.evaluate("document.documentElement.dataset.theme = 'dark'"); table("loans"); open_form(0, 1); field("book_id").fill("ka"); page.wait_for_timeout(250); shot("dark"); ok("Cancel")
    page.set_viewport_size({"width": 390, "height": 844}); table("loans"); open_form(0, 1); assert page.evaluate("document.documentElement.scrollWidth") <= 390 and box().evaluate("e => e.scrollWidth <= e.clientWidth"); shot("phone"); field("member_id").click(); page.wait_for_timeout(100); shot("phone-picker"); assert box().evaluate("e => e.scrollWidth <= e.clientWidth"); ok("Cancel"); step("fits a phone")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} form steps passed")
