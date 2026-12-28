"""The column summary of Browse Data, in the real page.
   Run with:  python tests/browser_summary.py [folder for screenshots]"""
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
    shot = lambda n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda name, **k: page.get_by_role("button", name=name, exact=True, **k)
    panel = page.locator(".summary")
    text = lambda sel: page.locator(sel).inner_text()
    value = lambda q: page.evaluate("q => String(App.db.value(q))", q)
    def tab(name): page.get_by_role("tab", name=name, exact=True).click(); page.wait_for_timeout(60)
    def step(name): global steps; steps += 1; print("  ok   ", name)
    def total(): page.wait_for_timeout(150); return page.evaluate("Browse.page.total")
    def fact(name): return panel.locator("dt", has_text=name).locator("xpath=following-sibling::dd[1]").inner_text()
    def table(name): page.select_option("#browseTable", name); page.wait_for_timeout(100)

    # ------------------------------------------------ text
    tab("Browse Data"); table("members"); btn("Summary of department").click(); panel.locator(".summary-top").wait_for()
    assert page.input_value("#summaryColumn") == "department" and page.evaluate("document.activeElement.id") == "summaryColumn"
    rows = page.evaluate("App.db.query('SELECT department, count(*) FROM members WHERE department IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10').rows.map(r => [r[0], Number(r[1])])")
    assert [t.split("\n") for t in panel.locator(".summary-top button").all_inner_texts()] == [[v, str(n)] for v, n in rows]
    assert fact("Different values") == value("SELECT count(DISTINCT department) FROM members") and "Of all 60 rows." in panel.inner_text(); shot("text"); step("counts of a text column")
    name, n = rows[0]; first = panel.locator(".summary-top button").first; first.click()
    assert total() == n and set(page.locator("#view .grid tbody td:nth-child(4)").all_inner_texts()) == {name} and page.get_by_label("Filter department").input_value() == "=" + name
    assert first.get_attribute("aria-pressed") == "true" and panel.locator(".summary-top button").count() == len(rows) and page.evaluate("document.activeElement.ariaPressed") == "true"; shot("picked"); step("a click on a value filters the grid, the panel stays")
    panel.locator(".summary-top button").nth(1).click(); assert total() == rows[1][1]; panel.locator(".summary-top button").nth(1).click(); assert total() == 60
    first.click(); assert total() == n; btn("Clear filter").click(); assert total() == 60 and first.get_attribute("aria-pressed") == "false"; step("another value, second click, Clear filter")

    # ------------------------------------------------ the filters of the grid
    page.get_by_label("Filter department").fill("=" + name); page.wait_for_timeout(450); btn("Summary of joined").click(); page.wait_for_timeout(150)
    assert f"Of the {n} filtered rows." in panel.inner_text() and fact("Latest") == value(f"SELECT max(joined) FROM members WHERE department = '{name}'"); shot("dates")
    panel.get_by_label("Whole table").check(); page.wait_for_timeout(100); assert "Of all 60 rows." in panel.inner_text() and fact("Latest") == value("SELECT max(joined) FROM members"); panel.get_by_label("Whole table").uncheck(); step("counts the filtered rows or the whole table")
    btn("Clear Filters").click(); bar = panel.locator(".summary-bars button:not([disabled])").nth(1); label = bar.get_attribute("aria-label"); bar.click()
    assert total() == int(label.split(": ")[1].split()[0]); bar.click(); assert total() == 60; step("a bar of a date column")
    btn("Summary of avatar").click(); page.wait_for_timeout(100); assert "Largest BLOB" in panel.inner_text() and panel.locator(".summary-top").count() == 0
    btn("Summary of phone").click(); page.wait_for_timeout(100); empty = int(value("SELECT count(*) FROM members WHERE phone IS NULL"))
    panel.locator(".summary-count").first.click(); assert total() == empty; btn("Clear filter").click(); assert total() == 60; step("BLOBs, empty values")

    # ------------------------------------------------ numbers
    table("loans"); btn("Summary of member_id").click(); page.wait_for_timeout(150); assert fact("Average") and fact("Maximum") == value("SELECT max(member_id) FROM loans"); shot("numbers")
    bar = panel.locator(".summary-bars button").nth(2); label = bar.get_attribute("aria-label"); low, high = label.split(":")[0].split(" to "); bar.click()
    direct = int(value(f"SELECT count(*) FROM loans WHERE member_id BETWEEN {low} AND {high}")); assert total() == direct == int(label.split(": ")[1].split()[0]) and page.get_by_label("Filter member_id").input_value() == f"{low}~{high}"; shot("range")
    btn("Clear filter").click(); everything = int(value("SELECT count(*) FROM loans")); assert total() == everything; step("range of a number column")
    btn("Summary of fine").click(); page.evaluate("App.db.updateCell(App.db.describe('loans'), [1n], 'fine', 'unknown'); App.changed()"); page.wait_for_timeout(150); assert "Mixed" in panel.inner_text(); shot("mixed"); btn("Undo").click(); page.wait_for_timeout(150); assert "Mixed" not in panel.inner_text(); step("follows pending changes and Undo")

    # ------------------------------------------------ keyboard, sorting, menu
    btn("member_id").click(); page.wait_for_timeout(100); assert btn("member_id ▲").count() == 1 and page.locator("#view .grid tbody td:nth-child(4)").first.inner_text() == "1"
    btn("loaned_on").click(modifiers=["Control"]); assert btn("loaned_on ▲2").count() == 1; step("a click on a column title still sorts")
    btn("Summary of fine").focus(); page.keyboard.press("Enter"); page.wait_for_timeout(100); assert page.input_value("#summaryColumn") == "fine"; page.keyboard.press("Escape")
    assert panel.count() == 0 and page.evaluate("document.activeElement.ariaLabel") == "Summary of fine"
    page.locator("#view .grid tbody td").nth(1).click(); btn("Column").click(); page.get_by_role("menuitem", name="Summary", exact=True).click(); page.wait_for_timeout(100); assert page.input_value("#summaryColumn") == "book_id"; step("keyboard and Column menu")
    table("open_loans"); assert "Press the small chart" in text("#dock"); btn("Summary of member").click(); page.wait_for_timeout(100); panel.locator(".summary-top button").first.click(); assert total() == int(panel.locator(".summary-top b").first.inner_text()); btn("Clear filter").click(); step("a view")

    # ------------------------------------------------ large table: progress and Stop
    page.evaluate("""() => { App.db.db.run("CREATE TABLE big (a TEXT); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 600000) INSERT INTO big SELECT 'value ' || (i * 7919 % 600011) FROM c"); App.changed(true); }""")
    table("big"); btn("Summary of a").click(); btn("Stop").click(); assert "Stopped." in panel.inner_text(); btn("Count again").click(); page.get_by_text("No value occurs twice.").wait_for(); assert "600,000 rows" in panel.inner_text(); step("large table: progress, Stop, count again")

    # ------------------------------------------------ dark theme and phone
    table("members"); btn("Summary of department").click(); page.emulate_media(color_scheme="dark"); page.wait_for_timeout(150); panel.locator(".summary-top button").first.click(); page.wait_for_timeout(150); shot("dark")
    page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(150); shot("phone-dark"); page.emulate_media(color_scheme="light")
    btn("Close").click(); btn("Summary of department").click(); page.wait_for_timeout(150); shot("phone"); box = page.locator("#dock").bounding_box()
    head = btn("Summary of department").bounding_box(); assert 0 <= head["y"] and head["y"] + head["height"] < box["y"]
    assert page.evaluate("document.documentElement.scrollWidth") <= 390 and box["y"] > 300 and box["y"] + box["height"] <= 845
    btn("Clear filter").click(); assert total() == 60; btn("Close").click(); assert panel.count() == 0; step("fits a phone")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
