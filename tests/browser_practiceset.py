"""Drives the exercise sets for teachers through the real page, opened from disk: write a set, solve it as a student, read the results.
   Run with:  python tests/browser_practiceset.py [folder for screenshots]"""
import csv, io, json, pathlib, sqlite3, sys, tempfile
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent.parent
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
tmp = pathlib.Path(tempfile.mkdtemp())
steps = 0
def step(name): global steps; steps += 1; print("  ok   ", name)

con = sqlite3.connect(tmp / "school.db")
con.executescript("CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT NOT NULL); CREATE TABLE pupil (id INTEGER PRIMARY KEY, name TEXT NOT NULL, points INTEGER CHECK (points BETWEEN 0 AND 100), class_id INTEGER NOT NULL REFERENCES class (id));")
con.executemany("INSERT INTO class VALUES (?, ?)", [(i, f"Room {i}") for i in range(1, 5)])
con.executemany("INSERT INTO pupil VALUES (?, ?, ?, ?)", [(i, f"<b>Pupil {i}</b>" if i == 1 else f"Pupil {i}", i * 37 % 101, 1 + i * 3 % 4) for i in range(1, 25)])
con.commit(); con.close()

with sync_playwright() as p:
    b = p.chromium.launch()
    errors = []
    def fresh(**k):
        """A new visitor: nothing is remembered."""
        page = b.new_context(viewport={"width": 1360, "height": 900}, **k).new_page(); page.set_default_timeout(8000)
        page.on("pageerror", lambda e: errors.append(str(e))); page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.goto((root / "index.html").as_uri()); page.evaluate("window.showOpenFilePicker = window.showSaveFilePicker = undefined"); page.wait_for_function("App.db && Tools.panel")
        return page
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    text = lambda sel=".tool": page.locator(sel).inner_text()
    def shot(n): shots and page.screenshot(path=str(shots / f"{n}.png"))
    def practice(): page.get_by_role("tab", name="Tools", exact=True).click(); page.locator("#tool-practice").click()
    def upload(action, *files):
        with page.expect_file_chooser() as c: action()
        c.value.set_files([str(tmp / f) for f in files]); page.wait_for_timeout(300)
    def download(action, name):
        with page.expect_download() as d: action()
        d.value.save_as(tmp / name); return d.value.suggested_filename
    def exercise(title, task, solution, **k):
        btn("Add exercise").click(); page.fill("#exTitle", title); page.fill("#exLevel", k.get("level", "Pupils")); page.fill("#exTask", task); page.fill("#exSolution", solution); page.wait_for_selector("dialog h3")
        for i, c in enumerate(k.get("columns", [])): page.fill(f"#exColumn{i}", c)
    def save(): btn("Save exercise").click(); page.wait_for_selector("dialog", state="detached"); page.wait_for_function("PracticeDesk.checks")
    def answer(q): page.fill("#answer", q); btn("Check answer").click(); page.wait_for_function("!Tools.checking"); return text(".answer-message")
    fits = lambda: page.evaluate("document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.tool, dialog')].every(n => n.scrollWidth <= n.clientWidth + 1)")
    state = lambda: page.evaluate("[App.db.name, App.dirty, App.db.steps.length, String(App.db.value('SELECT count(*) || total(length(name)) FROM ' + (App.db.name === 'school.db' ? 'pupil' : 'members')))]")

    # ------------------------------------------------ the teacher
    page = fresh(); upload(lambda: btn("Open").click(), "school.db"); before = state(); assert before[0] == "school.db"
    practice(); btn("Make a set").click(); page.fill("#setTitle", "School exercises")
    exercise("Many points", "Who has more than 60 points?", "SELECT name, points FROM pupil WHERE points > 60", columns=["name of the pupil"]); assert "Expected result" in text("dialog") and "<b>Pupil 1</b>" not in page.locator("dialog b").all_inner_texts(); shot("ps-exercise"); save()
    btn("Add exercise").click(); page.fill("#exTitle", "x"); page.fill("#exTask", "x"); page.fill("#exSolution", "SELECT nme FROM pupil"); page.wait_for_selector("dialog .stack .dialog-error"); assert "Did you mean name?" in text("dialog"); btn("Save exercise").click(); page.wait_for_function("document.querySelector('dialog [role=alert]').textContent"); btn("Cancel").click()
    exercise("Move to class 4", "All pupils of class 1 move to class 4.", "UPDATE pupil SET class_id = 4 WHERE class_id = 1", level="Changes"); assert "What the solution changes" in text("dialog"); save()
    assert "catches typed-in answers in 2 of 2" in text() and text().count("typed-in answers fail") == 2, text(); assert state() == before; shot("ps-make"); step("a teacher writes two exercises, each solution is run and checked on two databases")
    btn("Move Move to class 4 up").click(); assert text(".set-list li:first-child").startswith("1. Move"); btn("Move Move to class 4 down").click()
    btn("Try as a student").click(); assert "0 of 2" in text() and answer("SELECT name, points FROM pupil WHERE points > 60") == "Right!"; btn("Back to editing").click(); step("reorder, try as a student")
    page.reload(); page.wait_for_timeout(800); page.evaluate("window.showOpenFilePicker = window.showSaveFilePicker = undefined"); practice(); btn("Make a set").click(); page.wait_for_function("PracticeDesk.checks"); assert page.input_value("#setTitle") == "School exercises" and page.locator(".set-list li").count() == 2; step("the draft survives a reload")
    assert download(lambda: btn("Save set file").click(), "school.lbset") == "School-exercises.lbset"; raw = (tmp / "school.lbset").read_text(encoding="utf-8"); assert "SELECT" not in raw and len(json.loads(raw)["databases"]) == 2; step("the set is saved as one file")
    c = sqlite3.connect(tmp / "other.db"); c.execute("CREATE TABLE class (id INTEGER PRIMARY KEY, room TEXT)"); c.commit(); c.close()
    c = sqlite3.connect(tmp / "school.db"); o = sqlite3.connect(tmp / "mine.db"); c.backup(o); o.execute("DELETE FROM pupil WHERE id % 3 = 0"); o.execute("UPDATE pupil SET points = 61, class_id = 1 WHERE id = 1"); o.commit(); o.close(); c.close()
    upload(lambda: page.select_option("#secondMode", "file"), "other.db"); assert "second database has no table pupil" in text("#toasts") and page.input_value("#secondMode") == "auto"
    upload(lambda: page.select_option("#secondMode", "file"), "mine.db"); page.wait_for_function("PracticeDesk.checks"); assert "My own file: mine.db" in page.locator("#secondMode option:checked").inner_text() and "in 2 of 2" in text()
    with page.expect_file_chooser() as fc: btn("Edit a set file").click()
    fc.value.set_files(str(tmp / "school.lbset")); page.wait_for_selector("dialog"); btn("Replace").click()
    page.wait_for_function("document.querySelector('#secondMode').value === 'auto' && PracticeDesk.checks"); assert page.locator(".set-list li").count() == 2; step("own second database, and a set file can be edited again")
    btn("Add exercise").click(); page.fill("#exSolution", "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n"); page.wait_for_selector("dialog .stack .dialog-error"); assert "takes too long" in text("dialog"); btn("Cancel").click(); step("an endless solution is stopped")

    # ------------------------------------------------ a student, in another browser
    page = fresh(); before = state(); practice(); assert "of 20 exercises" in text(); (tmp / "bad.lbset").write_text('{"litebenchSet": 1}')
    upload(lambda: btn("Load a set file").click(), "bad.lbset"); assert "bad.lbset: The id of the set is not valid" in text("#toasts") and "of 20 exercises" in text()
    page.get_by_role("tab", name="Browse Data", exact=True).click(); data = page.evaluate_handle("([name, text]) => { const d = new DataTransfer(); d.items.add(new File([text], name)); return d; }", ["school.lbset", raw]); page.dispatch_event("body", "drop", {"dataTransfer": data}); page.wait_for_selector("#practiceSet")
    assert "0 of 2" in text() and page.locator("#practiceSet option:checked").inner_text() == "School exercises" and "name of the pupil, points" in text() and btn("Solution").count() == 0 and btn("Hint").count() == 0 and state() == before; step("a dropped set file starts the set and leaves the open database alone")
    page.get_by_text("Tables and rows").click(); page.locator(".set-data summary").nth(1).click(); page.wait_for_selector(".set-data td"); assert "<b>Pupil 1</b>" in text(".set-data"); shot("ps-student"); step("the student sees the rows, text is never read as HTML")
    typed = ", ".join(f"('{n}', {q})" for n, q in sqlite3.connect(tmp / "school.db").execute("SELECT name, points FROM pupil WHERE points > 60"))
    assert "other rows" in answer("VALUES " + typed) and "no such column" in answer("SELECT nam FROM pupil") and "Right!" == answer("SELECT p.name, p.points FROM pupil p WHERE 60 < p.points ORDER BY 1") and "1 of 2" in text()
    btn("Next").click(); assert "table pupil" in answer("UPDATE pupil SET class_id = 4") and state() == before; step("typed-in values are refused, a right query is accepted, a wrong change is explained")
    btn("Save result file").click(); assert "Enter your name first" in text("#toasts"); page.fill("#studentName", "Ada Öz"); assert download(lambda: btn("Save result file").click(), "ada.lbresult") == "School-exercises-Ada-Öz.lbresult"
    page.select_option("#practiceSet", ""); assert "0 of 20 exercises solved" in text(); assert answer("SELECT title, year FROM books") == "Right!" and "1 of 20" in text()
    page.reload(); page.wait_for_timeout(800); practice(); assert "1 of 20" in text(); page.select_option("#practiceSet", label="School exercises"); assert "1 of 2" in text() and page.input_value("#studentName") == "Ada Öz"; step("progress is separate for each set and survives a reload")
    page.reload(); page.wait_for_timeout(800); practice(); assert "1 of 2 ex" in text(); page.set_viewport_size({"width": 390, "height": 844}); page.emulate_media(color_scheme="dark"); assert fits(); shot("ps-phone-student")
    btn("Make a set").click(); exercise("x", "x", "SELECT * FROM members"); assert fits(); shot("ps-phone-exercise"); save(); assert fits(); page.locator(".tool").evaluate("n => n.scrollIntoView()"); shot("ps-phone-make"); btn("Back to the exercises").click(); step("fits a phone, dark")
    page.set_viewport_size({"width": 1360, "height": 900}); btn("Remove this set").click(); btn("Remove").click(); page.wait_for_selector("dialog", state="detached"); assert "1 of 20" in text() and page.locator("#practiceSet option").count() == 1; step("a set can be removed")

    # ------------------------------------------------ the teacher again
    page = fresh(); before = state(); practice(); btn("Class results").click(); r = json.loads((tmp / "ada.lbresult").read_text(encoding="utf-8")); r["student"] = {"id": "p-2", "name": "Bo"}; r["exercises"][1]["solved"] = True; (tmp / "bo.lbresult").write_text(json.dumps(r), encoding="utf-8")
    upload(lambda: btn("Load result files").click(), "ada.lbresult", "bo.lbresult"); rows = [t.split("\t") for t in text(".results tbody").splitlines()]; assert [[c.strip() for c in q] for q in rows] == [["Ada Öz", "1 of 2", "✓ 3", "✗ 1"], ["Bo", "2 of 2", "✓ 3", "✓ 1"]], rows
    shot("ps-results"); btn("Ada Öz, Many points: solved, 3 attempts").click(); assert "60 < p.points" in text("dialog"); btn("Done").click(); assert "not as proof" in text()
    download(lambda: btn("Export as CSV").click(), "r.csv"); table = list(csv.reader(io.StringIO((tmp / "r.csv").read_text(encoding="utf-8-sig"), newline=""))); assert table[1][0] == "Ada Öz" and table[1][3:5] == ["yes", "3"] and table[1][8:10] == ["no", "1"]; step("the results of a class in one table and as CSV")
    page.set_viewport_size({"width": 390, "height": 844}); assert fits(); btn("Back to the exercises").click(); assert "0 of 20 exercises" in text() and page.locator(".exercises button").count() == 20 and state() == before; step("the built-in set still has its 20 exercises")
    assert not errors, errors
    b.close()
print(f"\nAll {steps} browser steps passed")
