import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from litebench.core.database import Database  # noqa: E402
from litebench.core.i18n import DATA  # noqa: E402
from litebench.core.sqltext import split_statements  # noqa: E402

SAMPLE = (DATA / 'sample.sql').read_text(encoding='utf-8')


def script(db, sql):
    return [db.execute(s) for s in split_statements(sql)]


@pytest.fixture
def empty():
    return Database()


@pytest.fixture
def people():
    db = Database()
    script(db, """CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT NOT NULL, zip TEXT, score REAL);
        INSERT INTO p VALUES (1,'Ada','007',1.5),(2,'Ece','034',2),(3,'100%','340',NULL)""")
    db.commit()
    db.unsaved = False
    return db


@pytest.fixture
def library():
    db = Database(name='library.db')
    db.import_sql(SAMPLE)
    db.commit()
    db.unsaved = False
    return db
