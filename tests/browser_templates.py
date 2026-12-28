"""Drives the New database dialog in the real page.
   Run with:  python tests/browser_templates.py [folder for screenshots]"""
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
    box = lambda: page.locator("dialog")
    text = lambda sel: page.locator(sel).inner_text()
    radio = lambda name: page.get_by_role("radio", name=name, exact=True)
    def tab(name): page.get_by_role("tab", name=name, exact=True).click(); page.wait_for_timeout(60)
    def item(menu, name): btn(menu).click(); page.get_by_role("menuitem", name=name, exact=True).click(); page.wait_for_timeout(120)
    def ok(name): box().get_by_role("button", name=name, exact=True).click(); page.wait_for_timeout(200)
    def step(name): global steps; steps += 1; print("  ok   ", name)
    value = lambda q: page.evaluate("q => String(App.db.value(q))", q)
    selected = lambda: page.get_by_role("tab", selected=True).first.inner_text()

    # ------------------------------------------------ a template with rows, by mouse
    item("Database", "New database"); assert radio("Empty database").is_checked() and page.locator("#exampleRows").count() == 0
    n = page.evaluate("Templates.LIST.length"); assert page.locator("dialog input[type=radio]").count() == n + 1
    for i in range(n):
        name = page.evaluate("i => Templates.LIST[i].name", i); radio(name).check(); d = text(".template-detail"); assert "Tables: " in d and " → " in d, name
    radio("Shop").check(); d = text(".template-detail"); assert "customers, products, orders, order_lines, price_changes" in d and "orders → customers" in d and page.locator("#exampleRows").is_checked(); shot("templates"); step("every template shows its tables and relations")
    ok("Create"); assert text("#fileName") == "shop.db" and selected() == "Diagram" and page.locator(".er-table").count() == 5 and page.locator("path.relation").count() == 4; assert "5 tables" in text("#status") and btn("Write Changes").is_disabled(); shot("templates-shop"); step("create the shop, see its diagram")
    tab("Database Structure"); btn("orders").click(); assert "8 rows, 4 columns" in text(".detail"); btn("order_totals").click(); assert "8 rows, 5 columns" in text(".detail")
    tab("Browse Data"); page.select_option("#browseTable", "customers"); page.wait_for_timeout(150); assert page.locator("#view .grid tbody tr").count() == 5 and "Gökçe Şimşek" in text("#view .grid"); step("the example rows are on the screen")

    # ------------------------------------------------ a template without rows, by keyboard
    btn("Database").focus(); page.keyboard.press("Enter"); page.keyboard.press("Enter"); page.wait_for_timeout(120); assert page.evaluate("document.activeElement.id") == "template-empty"
    for _ in range(3): page.keyboard.press("ArrowDown")
    assert radio("Blog").is_checked(); page.keyboard.press("Tab"); assert page.evaluate("document.activeElement.id") == "exampleRows"; page.keyboard.press("Space"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
    assert box().count() == 0 and text("#fileName") == "blog.db"; tab("Database Structure")
    for t in ["authors", "posts", "comments", "tags", "post_tags"]: btn(t).click(); assert text(".detail").split("\n")[0] == t and "0 rows" in text(".detail"), t
    step("create an empty blog with the keyboard")

    # ------------------------------------------------ unsaved work, the empty choice
    page.evaluate("App.db.runSchema('CREATE TABLE mine (a)'); App.changed(true)")
    item("Database", "New database"); page.keyboard.press("Escape"); page.wait_for_timeout(100); assert box().count() == 0 and text("#fileName") == "blog.db"; step("cancel changes nothing")
    item("Database", "New database"); radio("Club").check(); ok("Create"); assert "Discard changes?" in text("dialog"); ok("Cancel"); assert text("#fileName") == "blog.db" and value("SELECT count(*) FROM mine") == "0"
    item("Database", "New database"); radio("Club").check(); ok("Create"); ok("Discard"); assert text("#fileName") == "club.db" and value("SELECT count(*) FROM members") == "6"; step("unsaved work is asked about")
    item("Database", "New database"); ok("Create"); assert text("#fileName") == "untitled.db" and value("SELECT count(*) FROM sqlite_master") == "0" and selected() == "Database Structure" and "This database is empty" in text(".detail"); step("the empty database is one click away")

    # ------------------------------------------------ a phone, dark
    page.set_viewport_size({"width": 390, "height": 844}); page.evaluate("document.documentElement.dataset.theme = 'dark'")
    item("Database", "New database"); radio("Inventory").check()
    assert page.evaluate("document.documentElement.scrollWidth <= 390 && [...document.querySelectorAll('dialog, dialog *')].every(n => n.scrollWidth <= n.clientWidth + 1 || !n.clientWidth)")
    page.wait_for_timeout(100); c = box().get_by_role("button", name="Create", exact=True).bounding_box(); assert c["y"] + c["height"] <= 844; shot("templates-phone-dark"); radio("Club").check(); page.wait_for_timeout(100); shot("templates-phone-last"); ok("Create"); assert page.evaluate("document.documentElement.scrollWidth") <= 390; step("fits a phone")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
