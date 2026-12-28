"""The welcome dialog and the guided tour, on the real page opened from disk.
   LiteBench does not show the welcome dialog to a browser that is driven by a program (navigator.webdriver).
   This test hides that flag, so that it sees what a visitor sees.
   Run with:  python tests/browser_welcome.py [folder for screenshots]"""
import pathlib, sqlite3, sys, tempfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
tmp = pathlib.Path(tempfile.mkdtemp())
own = sqlite3.connect(tmp / "own.db"); own.execute("CREATE TABLE mine (a)"); own.commit(); own.close()
url = (root / "index.html").as_uri()
VISITOR = "Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }); window.showOpenFilePicker = window.showSaveFilePicker = undefined;"
TITLES = ["Files and changes", "The tabs", "The work area", "The side panel", "The status line", "Tools and help"]
TABS = ["", "", "Browse Data", "Browse Data", "Browse Data", "Tools"]
steps = 0

with sync_playwright() as p:
    b = p.chromium.launch()
    errors = []
    def visit(visitor=True, width=1360, height=820, **options):
        """A new profile: nothing is remembered yet."""
        page = b.new_context(viewport={"width": width, "height": height}, **options).new_page()
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        if visitor: page.add_init_script(VISITOR)
        page.goto(url); page.wait_for_selector("#tabs button")
        return page
    def step(name): global steps; steps += 1; print("  ok   ", name)
    shot = lambda page, n: shots and page.screenshot(path=str(shots / f"{n}.png"))
    btn = lambda page, name: page.get_by_role("button", name=name, exact=True)
    welcome = lambda page: page.locator("dialog.welcome")
    choice = lambda page, name: welcome(page).get_by_role("button", name=name).click()
    focus = lambda page: page.evaluate("document.activeElement.textContent")
    tab = lambda page: page.locator("#tabs [aria-selected=true]").inner_text()
    def item(page, name): btn(page, "Database").click(); page.get_by_role("menuitem", name=name, exact=True).click()

    def check(page, n, start="Database Structure"):
        """Step n: the right words, and a highlight that is on the screen, on the real element, and not under the card."""
        page.wait_for_function("t => document.querySelector('#tourTitle')?.textContent === t", arg=TITLES[n]); page.wait_for_timeout(260)
        assert page.locator(".tour-card small").inner_text() == f"Step {n + 1} of 6" and tab(page) == (TABS[n] or start), (n, tab(page))
        r = page.evaluate("""n => {
          const box = e => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
          const target = Welcome.STEPS[n].target.map(s => document.querySelector(s)).find(Boolean);
          return { hole: box(document.querySelector('.tour-hole')), card: box(document.querySelector('.tour-card')), target: box(target), w: innerWidth, h: innerHeight, wide: document.documentElement.scrollWidth, cardScrolls: document.querySelector('.tour-card').scrollHeight > document.querySelector('.tour-card').clientHeight + 1 };
        }""", n)
        h, c, t = r["hole"], r["card"], r["target"]
        for x in (h, c): assert x["l"] >= -.5 and x["t"] >= -.5 and x["r"] <= r["w"] + .5 and x["b"] <= r["h"] + .5, (n, r)
        assert h["r"] <= c["l"] or c["r"] <= h["l"] or h["b"] <= c["t"] or c["b"] <= h["t"], (n, "covered", r)
        seen = max(0, min(h["r"], t["r"]) - max(h["l"], t["l"])) * max(0, min(h["b"], t["b"]) - max(h["t"], t["t"]))
        assert seen >= .6 * (t["r"] - t["l"]) * (t["b"] - t["t"]), (n, "too little of the area is shown", r)
        assert r["wide"] <= r["w"] and not r["cardScrolls"], (n, r)

    # ------------------------------------------------ welcome dialog
    page = visit(); welcome(page).wait_for(); assert "never leaves this computer" in welcome(page).inner_text() and welcome(page).get_by_role("button").count() == 6; shot(page, "welcome"); step("first visit: welcome dialog")
    page.keyboard.press("Escape"); assert page.locator("dialog[open]").count() == 0
    page.reload(); page.wait_for_selector("#tabs button"); page.wait_for_timeout(200); assert page.locator("dialog[open]").count() == 0; step("second visit: no dialog")
    item(page, "Welcome"); assert welcome(page).is_visible(); btn(page, "Close").click(); step("again from the Database menu")
    page.evaluate("localStorage.clear(); Welcome.maybeShow(true)"); assert page.locator("dialog[open]").count() == 0
    page.evaluate("Welcome.maybeShow()"); assert page.locator("dialog[open]").count() == 0; step("quiet after a restored session")
    page.context.close()
    page = visit(visitor=False); page.wait_for_timeout(200); assert page.locator("dialog[open]").count() == 0; step("quiet for other browser tests"); page.context.close()

    page = visit()
    with page.expect_file_chooser() as c: choice(page, "Open my own database")
    c.value.set_files(str(tmp / "own.db")); page.wait_for_function("App.db.name === 'own.db'"); assert page.locator("dialog[open]").count() == 0; step("choice: open my own database")
    page.evaluate("App.db.execute(SqlText.splitStatements('CREATE TABLE extra (b)')[0]); App.changed(true)")
    item(page, "Welcome"); choice(page, "Explore the sample library"); page.locator("dialog").get_by_role("button", name="Cancel").click(); page.wait_for_timeout(100)
    assert page.evaluate("App.db.name") == "own.db" and page.locator(".tour-offer").count() == 0
    item(page, "Welcome"); choice(page, "Explore the sample library"); page.locator("dialog").get_by_role("button", name="Discard").click(); page.locator(".tour-offer").wait_for()
    assert page.evaluate("App.db.name") == "library.db"; step("the sample replaces an open file only after a question")
    item(page, "Welcome")
    page.evaluate("""() => { const d = new DataTransfer(); d.items.add(new File(['x,y\\n1,2'], 'rows.csv')); document.querySelector('.welcome').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }""")
    page.wait_for_function("document.querySelector('dialog') && !document.querySelector('.welcome')"); assert "rows.csv" in page.locator("dialog").inner_text(); step("a file dropped on the dialog"); page.context.close()

    page = visit(); choice(page, "Practise SQL"); assert tab(page) == "Tools" and "exercises solved" in page.locator(".tool").inner_text(); step("choice: practise SQL"); page.context.close()
    page = visit(); choice(page, "Explore the sample library"); page.locator(".tour-offer").wait_for(); assert focus(page) == "Take the tour" and page.locator("dialog[open]").count() == 0; shot(page, "offer")
    btn(page, "No thanks").click(); assert page.locator(".tour-offer").count() == 0; step("choice: explore the sample, the tour can be declined")
    item(page, "Welcome"); choice(page, "Explore the sample library"); page.keyboard.press("Enter"); check(page, 0); assert page.locator(".tour-offer").count() == 0; step("the offer starts the tour")

    # ------------------------------------------------ tour with the keyboard
    assert focus(page) == "Next" and page.locator(".tour").get_attribute("aria-labelledby") == "tourTitle" and page.locator(".tour-text").get_attribute("aria-live") == "polite" and btn(page, "Back").is_disabled()
    for n in range(6):
        check(page, n); shot(page, f"tour-{n + 1}")
        if n < 5: page.keyboard.press("ArrowRight" if n % 2 else "Enter")
    assert focus(page) == "Done" and not btn(page, "Skip tour").is_visible()
    for n in range(4, -1, -1): page.keyboard.press("ArrowLeft"); check(page, n)
    assert focus(page) == "Next"; step("all six steps, forwards and backwards")
    page.keyboard.press("Shift+Tab"); assert focus(page) == "Skip tour"
    page.keyboard.press("ArrowRight"); check(page, 1); page.keyboard.press("Alt+4"); check(page, 1); step("focus stays in the card, other keys do nothing")
    page.keyboard.press("Enter"); page.wait_for_selector(".tour", state="detached"); assert tab(page) == "Database Structure" and focus(page) == "Database"; step("skip")
    page.evaluate("App.show(Execute)"); item(page, "Take the tour"); check(page, 0, "Execute SQL")
    for n in range(1, 6): page.keyboard.press("Enter"); check(page, n, "Execute SQL")
    page.keyboard.press("Enter"); page.wait_for_selector(".tour", state="detached"); assert tab(page) == "Execute SQL" and not page.evaluate("document.documentElement.classList.contains('touring')"); step("the end returns to the tab it started from")
    page.evaluate("App.show(Structure)"); item(page, "Take the tour"); page.keyboard.press("Enter"); page.keyboard.press("Enter"); check(page, 2)
    for size in [(1024, 640), (870, 700), (700, 900), (390, 844), (1360, 820)]: page.set_viewport_size({"width": size[0], "height": size[1]}); page.wait_for_timeout(60); check(page, 2)
    page.keyboard.press("Escape"); page.wait_for_selector(".tour", state="detached"); assert tab(page) == "Database Structure"; step("follows the window, Escape leaves")
    page.evaluate("App.replace(() => new Database(App.SQL))"); page.wait_for_function("App.db.name !== 'library.db'"); item(page, "Take the tour"); page.keyboard.press("Enter"); page.keyboard.press("Enter"); page.wait_for_timeout(300); shot(page, "tour-empty"); check(page, 2); step("an empty database"); page.context.close()

    # ------------------------------------------------ phone, dark, reduced motion
    for width, height in [(390, 844), (390, 667)]:
        page = visit(width=width, height=height, color_scheme="dark", reduced_motion="reduce"); assert page.evaluate("document.documentElement.scrollWidth") <= width; shot(page, f"phone-{height}-welcome")
        r = welcome(page).bounding_box(); assert r["x"] >= 0 and r["x"] + r["width"] <= width and r["y"] + r["height"] <= height
        btn(page, "Take the tour").click(); assert page.evaluate("getComputedStyle(document.querySelector('.tour-hole')).transitionProperty") == "none"
        for n in range(6): check(page, n); shot(page, f"phone-{height}-tour-{n + 1}"); page.keyboard.press("Enter")
        page.wait_for_selector(".tour", state="detached"); assert tab(page) == "Database Structure" and page.evaluate("scrollY") == 0; step(f"the whole tour at {width} x {height}, dark, without motion"); page.context.close()
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
