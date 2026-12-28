"""The switches in the header: light or dark, side panel. Run with:  python tests/browser_look.py"""
import pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
steps = 0
def step(name): global steps; steps += 1; print("  ok   ", name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1360, "height": 820}, color_scheme="light"); page.set_default_timeout(8000)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto((root / "index.html").as_uri()); page.wait_for_selector("#tabs button")
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    panel = lambda: page.evaluate("getComputedStyle(document.querySelector('#view')).backgroundColor")
    light = panel(); btn("Dark mode").click(); page.wait_for_timeout(200); assert panel() != light and btn("Light mode").count() == 1; step("one click turns the screen dark, and the button changes its name")
    page.reload(); page.wait_for_selector("#tabs button"); assert panel() != light and btn("Light mode").count() == 1; step("the choice survives a reload")
    btn("Light mode").click(); page.wait_for_timeout(200); assert panel() == light; step("and back to light")
    btn("Database").click(); page.get_by_role("menuitem", name="Preferences", exact=True).click(); page.select_option("#pref-theme", ""); page.locator("dialog").get_by_role("button", name="Save", exact=True).click()
    page.emulate_media(color_scheme="dark"); page.wait_for_timeout(200); assert panel() != light and btn("Light mode").count() == 1; step("Same as system follows the system, the button too"); page.emulate_media(color_scheme="light")
    width = lambda: page.locator("#view").bounding_box()["width"]
    before = width(); btn("Side panel").click(); assert not page.locator("#dock").is_visible() and width() > before + 300; page.reload(); page.wait_for_selector("#tabs button"); assert not page.locator("#dock").is_visible(); step("the side panel can be hidden, also after a reload")
    page.get_by_role("tab", name="Browse Data").click(); page.get_by_role("button", name="Summary of id").click(); assert page.locator("#dock").is_visible(); step("a function that needs the panel brings it back")
    assert page.locator(".browse .tools").bounding_box()["height"] < 60; step("the toolbar of Browse Data fits in one line at 1360 px")
    for width_ in (1360, 1000, 390):
        page.set_viewport_size({"width": width_, "height": 820})
        for name in ("Database", "Import", "Export"):
            btn(name).click(); box = page.locator("#toolbar .menu-list:not([hidden])").bounding_box(); assert box["x"] >= 0 and box["x"] + box["width"] <= width_ + 1, (width_, name, box); page.keyboard.press("Escape")
        assert page.evaluate("document.documentElement.scrollWidth") <= width_, width_
    step("menus stay inside the window at 1360, 1000 and 390 px")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
