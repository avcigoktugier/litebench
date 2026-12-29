"""What "New database" offers besides an empty file: well-designed schemas to start from.

To add a template, add one entry to data/templates.json. The dialog and tests/test_templates.py pick it up by themselves.
file: name of the new database. about: one sentence for the list. shows: what a student can learn from it.
schema: tables, indexes, views, triggers. rows: invented examples, at least one row for every table.
Rules: every foreign key says what ON DELETE does and has an index that starts with its column.
Dates are text like 2026-03-31. Money is a whole number of cents, because REAL cannot hold 0.10 exactly.
No AUTOINCREMENT: it adds a table of SQLite's own, and is only needed when the id of a deleted row must never come back.
"""
import json
from dataclasses import dataclass, field
from functools import cache

from .database import Database
from .i18n import DATA, T


@dataclass(frozen=True)
class Template:
    id: str
    file: str
    schema: str = field(repr=False)
    rows: str = field(repr=False)
    english: tuple                  # name, about, shows. Translated when they are read: the language is chosen after the import

    @property
    def name(self):
        return T(self.english[0])

    @property
    def about(self):
        return T(self.english[1])

    @property
    def shows(self):
        return T(self.english[2])


@dataclass(frozen=True)
class Link:
    table: str
    column: str
    to: str
    on_delete: str


@dataclass(frozen=True)
class Outline:
    tables: tuple
    links: tuple


LIST = [Template(t['id'], t['file'], t['schema'], t['rows'], (t['name'], t['about'], t['shows']))
        for t in json.loads((DATA / 'templates.json').read_text(encoding='utf-8'))]


def make(template, rows=True):
    """A new database made from a template. Nothing in it is the user's work yet, so it does not count as unsaved."""
    db = Database(name=template.file)
    try:
        db.import_sql(template.schema + ('\n' + template.rows if rows else ''))
    except Exception:
        db.close()
        raise
    db.commit()
    db.unsaved = False
    db.log.clear()
    return db


@cache
def outline(template):
    """Tables and foreign keys, read from the schema itself, so that the dialog never says something else than the database."""
    db = make(template, rows=False)
    try:
        made = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid", log=False).rows
        tables = [name for name, in made if not name.startswith('sqlite_')]
        # SQLite numbers the foreign keys of a table from the last one to the first
        links = [Link(t, column, to, on_delete) for t in tables
                 for column, to, _, _, on_delete, _, _ in sorted(db.foreign_keys(t), key=lambda k: (-k[5], k[6]))]
        return Outline(tuple(tables), tuple(links))
    finally:
        db.close()


def rule(link):
    """What a foreign key does when the row it points to is deleted, in words."""
    texts = {'CASCADE': T('deleted together with the row in {0}', link.to), 'SET NULL': T('left empty when the row in {0} is deleted', link.to),
             'RESTRICT': T('a row in {0} cannot be deleted while it is used', link.to)}
    return texts.get(link.on_delete, '')
