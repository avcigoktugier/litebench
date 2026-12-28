# LiteBench

A clone of **DB Browser for SQLite**, with a set of tools that the original does not have. It is a Windows program,
and the same code also opens in a browser. There is no server and no account, and a database never leaves the computer.
The interface is in English and Turkish.

**Course:** ____  **Team:** ____, ____, ____, ____, ____

![Diagram](docs/diagram.png)

The same program also exists **in Python**, with Qt instead of a web page and without any JavaScript: see [python/README.md](python/README.md).

## Start

For the Windows program see [Desktop program](#desktop-program). To try it without installing anything,
open `LiteBench.html` in a current browser (tested in Chrome). It is one file that contains everything.
It starts with a sample database, a small university library. Its members and loans are invented.

To work on the source code, open `index.html`. After a change, `python tools/bundle.py`
builds `LiteBench.html` again.

A step-by-step user guide with screenshots is in [docs/LiteBench-kullanim-kilavuzu.pdf](docs/LiteBench-kullanim-kilavuzu.pdf) (Turkish).

## Desktop program

The same program also runs as a Windows desktop application, built with Electron. It shows the page above in its own window and adds
what a browser cannot do:

- A double-click on a `.db`, `.sqlite` or `.sqlite3` file opens it (after installing with the setup file).
- *Write Changes* writes back to the file it came from, whichever way it was opened. The file is written next to the old one and then renamed, so a crash cannot leave half a database.
- *Open in another program* under Edit Cell opens a text, picture or PDF in the program that Windows uses for it, and takes over what was changed there. Kinds of files that could run as a program are refused.
- No frame around it: the black bar of the program is the title bar, it moves the window and holds the window buttons. Ctrl+O, Ctrl+Shift+S, zoom keys and F11 work. Closing the window asks first when changes are not saved.

```
cd desktop
npm install          once; downloads Electron
npm start            runs the program from the sources
npm test             18 steps through the real program
npm run dist         makes the setup file and a portable .zip in desktop/dist
```

The portable version is a .zip: extract it once and start `LiteBench.exe` in the folder. A single portable .exe would unpack itself
again at every start, which took 10 seconds instead of 2.

The page has no access to the computer. It can read and write only files that the user chose in a dialog or opened by double-click
(`desktop/main.js` keeps the list, `desktop/preload.js` is the whole interface between the two).

## What DB Browser for SQLite cannot do

| Tool | What it is for |
|---|---|
| **Review changes** | Before writing, shows every added, changed and removed row, old value next to new. Saves them as an SQL script |
| **Diagram** | Draws tables and foreign keys. Dragging from column to column creates a foreign key. Saves as SVG or PNG |
| **Suggest indexes** | Tries indexes for a query, keeps the ones SQLite would really use, and measures the time with and without |
| **Data quality** | Per column: empty values, distinct values, distribution. Warns about mixed types, stray spaces, near-duplicates, missing indexes |
| **Compare databases** | Finds all differences between two files and writes the SQL that turns one into the other |
| **Search everywhere** | Finds a text in every column of every table. `yasar` finds `Yaşar` |
| **Query builder** | Builds a SELECT with joins, totals and conditions by clicking |
| **Excel and JSON import, Excel export** | Reads and writes `.xlsx` directly, dates included |
| **Sample rows** | Fills a table with believable rows that respect its foreign keys and rules |
| **Documentation** | Describes the whole schema as Markdown |
| **History** | Lists every action since the last write. A click goes back or forward to that point |
| **Explained errors** | `no such column: titel. Did you mean title?` |
| **Own SQL functions** | Written in JavaScript, usable in every query |
| **SQL practice** | 20 exercises from the first SELECT to window functions, checked automatically, with hints and saved progress |
| **Exercise sets for teachers** | A teacher writes exercises on an own database, students load one file, and the results come back as a table |
| **Session recovery** | After a reload, a closed tab or a crash the work is back, pending changes included |
| **Command palette** | Ctrl+K finds every command, table and exercise. Capitals and accents in names do not matter |
| **Record form** | Edits one row as a form: foreign keys are chosen by name, dates with a calendar. F4 in Browse Data |
| **Column summary** | One click on a column shows its values, range and distribution. A click on a value filters the table |
| **Templates** | *New database* offers six designed schemas (school, shop, blog, budget, inventory, club) with example rows |
| **Welcome and tour** | The first visit explains what this is and shows the screen in six steps |
| **Rows that refer to this** | From a row to all rows in other tables that point to it |

## What it shares with the original

The list was made from the menus and dialogs in the source code of DB Browser for SQLite.

| Area | In LiteBench |
|---|---|
| Files | New, open, open read-only, recent files, save as, attach and detach, projects, drag and drop |
| Changes | Write, revert, undo (and redo) |
| Encryption | SQLCipher 4, 3 and 2, or own settings: page size, KDF iterations, HMAC and KDF algorithm, plaintext header. Read and write, checked against SQLCipher itself |
| Structure | Create, modify and delete tables, indexes, views and triggers. *Modify table* changes order, types, names and all constraints. Row counts, copy CREATE, print |
| Browse Data | One to four windows side by side or one above the other, each with its own table and filters. Filters per column and over all columns, sorting by several columns, find and replace, display formats, conditional formats, hide and freeze columns, rowid, go to row, copy and paste blocks, duplicate, save filter as view, view editing, text encodings |
| Edit Cell | Text, JSON, XML, binary, picture and SQL expression; formatting, load, save, print |
| Execute SQL | Editors in tabs, suggestions, text kept after a reload, find and replace, comment, stop, query plan, save as view, export and print results |
| Pragmas | All 19 settings, integrity, quick and foreign-key check, analyze, optimize, compact |
| Import, export | CSV with separator, quote, encoding, conflict and empty-value options; clipboard; SQL and CSV and JSON export with options |
| Side panel | Edit Cell, Plot with several series, SQL Log, Schema to click or drag into the editor |
| Languages | English and Turkish, chosen in the welcome dialog or in *Preferences* |
| Preferences | Theme, fonts, colors of values and SQL, text for BLOB, type of new columns, wrapped lines, result beside the SQL, NULL text, page size, suggestions, SQL on opening, import and export of settings |

Filters: `text` contains (capitals do not matter, `ö` finds `Ö`), `=x`, `<>x`, `>5`, `<=5`, `10~20` range, `=NULL`, `<>NULL`, `/regular expression/`.
All keys are listed under *Database, Keyboard shortcuts*.

### Not included, and why

- **Loading extensions (.dll, .so):** a browser cannot run them. Own SQL functions take their place.
- **Update check and proxy settings:** the program does not connect to the internet.
- **Opening a cell in another program** works in the desktop program only; a browser cannot start programs.
- **FTS5 and R-Tree tables:** the SQLite build in use does not contain these two modules. FTS3 and FTS4 work.
- **The other 20 or so languages** of the original.
- **Very large files:** the whole database is held in memory.
- A SELECT can be stopped while nothing is pending. With pending changes it runs in the page itself and cannot be interrupted.
- Chrome and Edge can write back to a file opened with *Open*. Other browsers save a download instead. The desktop program always writes back.

## How it is built

Plain HTML, CSS and JavaScript, without a framework. The SQLite engine is the real one, compiled to WebAssembly by the sql.js project.

```
 index.html                    page frame, loads the scripts in order
 js/app.js                     start, toolbar, tabs, opening and saving
 js/structure.js  browse.js  pragmas.js  execute.js  diagram.js  tools.js      one file per tab
 js/dock.js                    side panel
 js/grid.js  ui.js  files.js  prefs.js        data table, dialogs, import and export, settings
 js/session.js  palette.js  form.js  summary.js  templates.js  welcome.js  practiceset.js      one file per feature above
 js/i18n.js  tr.js             the language: T('Open') looks a text up in the Turkish dictionary
 js/look.js                    light or dark, side panel on or off
 js/runner.js                  runs a SELECT in a second thread, so that it can be stopped
 ------------------------------------------------ nothing below uses the screen
 js/database.js                the model: every operation on a database
 js/analysis.js                compare, data quality, search, index advice, sample rows, documentation
 js/practice.js                the SQL exercises and how answers are checked
 js/ddl.js                     reads and writes CREATE TABLE
 js/cipher.js                  the SQLCipher file format
 js/xlsx.js  csv.js  sqltext.js    Excel, CSV, SQL as text

 LiteBench.html                everything above in one file, made by tools/bundle.py
 js/desktop.js                 file access by path, used only inside the desktop program
 desktop/main.js  preload.js   the desktop program: window, menu, dialogs, reading and writing files
```

Decisions worth knowing:

1. **Pending changes are savepoints.** The first edit runs `SAVEPOINT pending_changes`, and every action adds its own savepoint
   inside. Undo rolls back to the last one, Revert to the first, Write releases them all. SQLite can undo `CREATE` and `DROP`, so this covers the schema too.
2. **Modify table builds the table again.** ALTER TABLE cannot change a type or a constraint. Dropping the old table would delete the
   rows that refer to it (`ON DELETE CASCADE`), so it is first renamed inside `sqlite_master`, where nothing refers to it any more.
3. **Index advice is an experiment, not a guess.** Candidate indexes are created in a savepoint, SQLite's own planner chooses, and everything is rolled back.
4. **Encryption is written with WebCrypto.** Each page gets its own IV and signature. WebCrypto insists on padding that SQLCipher does not have; `decryptBlocks` shows the way around it.
5. **Rows are addressed by rowid**, or by the primary key in `WITHOUT ROWID` tables, so the right one of two identical rows is updated.
6. **Values are bound as parameters** and names are always quoted. Text from a database is never inserted as HTML.
7. **Integers are read as BigInt.** A JavaScript number loses digits above 2^53, SQLite has 64 bits.

8. **Practice answers are tried on two databases.** The result of an answer is compared with the result of a right one, not with its text,
   so every correct query counts. The second database has other rows, which catches answers with values copied from the screen.

9. **Session recovery records actions, not bytes.** SQLite cannot copy a database while a transaction is open, and pending changes are one.
   So the copy in the browser is the last written file plus every pending action, which run again after a reload. An action that cannot be
   repeated exactly, for example one that uses random(), is stored as its result instead. Encrypted databases are never stored.

## Tests

```
node tests/run.js            50 tests of the model
python tests/browser.py      55 steps through the real page
node tests/NAME.test.js      and     python tests/browser_NAME.py       for each of: session, palette, form, summary, templates, welcome, practiceset
python tests/browser_look.py    8 steps: theme, side panel, menus
python tests/browser_extras.py  17 steps: data windows, encryption settings, colors, Turkish
                             82 more tests of the model and 104 more steps
pip install playwright openpyxl sqlcipher3-binary     and     playwright install chromium
```

Results are checked with other programs, not only with LiteBench: databases and SQL exports with Python's `sqlite3`,
Excel files with `openpyxl`, encrypted files with SQLCipher.

## Five-minute demo

1. *Diagram*: show the links, then drag `activity.message` or another column to see how a foreign key is made (and refused when it makes no sense).
2. *Database Structure*: choose `members`, *Modify*, move a column up and change a type.
3. *Browse Data*: edit a name, Ctrl+click a `book_id` in `loans` to jump to the book.
4. *Tools, Review changes*: everything done so far, old and new. Then *History* and one click back.
5. *Execute SQL*: `SELECT * FROM members WHERE phone = '0555 000 0009'`, then *Suggest Indexes*.
6. *Tools, Search everywhere*: `yasar`. Then import `samples/cities.csv`: the plate code `06` keeps its zero.

## Third-party parts

- [sql.js](https://github.com/sql-js/sql.js) 1.17.0, MIT license, in `vendor/`. It contains SQLite, which is in the public domain.
- Schibsted Grotesk typeface, SIL Open Font License, in `fonts/`.

LiteBench is a student project and is not affiliated with DB Browser for SQLite. It contains none of its code or artwork.
