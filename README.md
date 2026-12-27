# LiteBench

A working clone of **DB Browser for SQLite**, built as a web application.
It creates, opens, designs and edits SQLite database files. Everything runs in the browser: there is no
server, no installation and no account, and a database never leaves the computer.

**Course:** ____  **Team:** ____, ____, ____, ____, ____

![Browse Data](docs/browse.png)

## Start

Open `LiteBench.html` in a current browser (tested in Chrome). It is one file that contains everything.

To work on the source code, extract the whole zip and open `index.html`. After a change, `python tools/bundle.py`
builds `LiteBench.html` again.

The program starts with a sample
database, a small university library, so that every screen has something to show. Its members and loans are invented.

A step-by-step user guide with screenshots is in [docs/LiteBench-kullanim-kilavuzu.pdf](docs/LiteBench-kullanim-kilavuzu.pdf) (Turkish).

## What it does

| DB Browser for SQLite | In LiteBench |
|---|---|
| New / Open Database | Yes, also by dropping a file on the window |
| Write Changes / Revert Changes | Yes. Every edit stays pending until it is written |
| Database Structure | Tables, indices, views and triggers with columns and definitions |
| Create, modify and delete tables | Constraints, defaults, CHECK, foreign keys, live SQL preview. Modify: rename, add and remove columns |
| Create and delete indexes | Multi-column, unique, descending, partial |
| Browse Data | Paging, sorting, a filter per column, inline editing, new and deleted records |
| Edit Cell | Text and binary, picture preview, load from and save to a file, set NULL |
| Edit Pragmas | Seven settings, file facts, integrity and foreign-key checks, compacting |
| Execute SQL | Several editors, syntax colors, run all, selection or current statement, query plan, save as view |
| Import / Export | CSV and SQL in both directions, JSON out |
| Plot | Bars, line or points from the visible rows |
| SQL Log | Statements typed by the user and sent by the program |

Filters: `text` contains, `=x`, `<>x`, `>5`, `<=5`, `10~20` range, `=NULL`, `<>NULL`.
Keys: `Ctrl+Enter` or `F5` execute, `Shift+F5` execute current statement, `Ctrl+S` write changes,
arrows and `Enter` move and edit in the grid. On a Mac, use `Cmd` in place of `Ctrl`.

### Not included

- SQLCipher encryption, DBHub.io, extensions, project files and printing.
- Changing the type or constraints of an existing column. SQLite's ALTER TABLE cannot do it.
- Stopping a query that is running. Results stop at 50,000 rows, but a very slow query blocks the page.
- Very large files: the whole database is held in memory.
- Chrome and Edge can write back to a file opened with *Open*. Other browsers save a download instead.

## How it is built

Plain HTML, CSS and JavaScript, without a framework. The source runs as it is; the one-file version is only the same files put together. The SQLite engine is the real one,
compiled to WebAssembly by the sql.js project.

```
 index.html                    page frame, loads the scripts in order
 js/app.js                     start, toolbar, tabs, status line
 js/structure.js  browse.js    one file per tab
    pragmas.js    execute.js
 js/dock.js                    side panel: Edit Cell, Plot, SQL Log
 js/grid.js  ui.js  files.js   data table, dialogs, opening and saving
 ------------------------------------------------ nothing below uses the screen
 js/database.js                the model: every operation on a database
 js/sqltext.js  csv.js         tokenizer, statement splitter, CSV reader and writer
 js/sample.js                  the sample database as SQL

 LiteBench.html                everything above in one file, made by tools/bundle.py
```

Decisions worth knowing:

1. **Pending changes are a savepoint.** The first edit runs `SAVEPOINT pending_changes`. Write Changes
   releases it, Revert Changes rolls back to it. This covers schema changes as well, because SQLite can
   undo `CREATE` and `DROP`. Each action has a second, inner savepoint, so a CSV import that fails on row
   900 leaves no rows behind.
2. **Rows are addressed by rowid**, or by the primary key in `WITHOUT ROWID` tables. If a column happens
   to be called `rowid`, another alias is used. The right row is updated even when two rows are identical.
3. **Values are always bound as parameters** and names are always quoted, so input cannot change a statement.
   Text from a database is never inserted as HTML.
4. **Integers are read as BigInt.** A normal JavaScript number loses digits above 2^53, SQLite has 64 bits.
5. **CSV columns such as `06` stay text**, because as numbers they would lose the leading zero.

## Tests

```
node tests/run.js            24 tests of the model
python tests/browser.py      20 steps through the real page (pip install playwright, playwright install chromium)
```

The browser test also opens the saved file, and runs the SQL export, with Python's own `sqlite3` module.
That shows that the files are valid for other programs, not only for LiteBench.

## Five-minute demo

1. *Database Structure*: open `loans`, show its foreign keys. Create a table `reviews` that refers to `books.id`.
2. *Browse Data*: choose `members`, edit a name, filter by department, click an avatar to see the picture.
3. *Execute SQL*: run the prepared query, open *Plot*, and set X to `title`.
4. *Revert Changes*: the edit and the new table are gone.
5. *Import* `samples/cities.csv`: the plate code `06` keeps its zero. Then *Write Changes* and open the file in DB Browser for SQLite.

## Third-party parts

- [sql.js](https://github.com/sql-js/sql.js) 1.17.0, MIT license, in `vendor/`. It contains SQLite, which is in the public domain.
- Schibsted Grotesk typeface, SIL Open Font License, in `fonts/`.

LiteBench is a student project and is not affiliated with DB Browser for SQLite. It contains none of its code or artwork.
