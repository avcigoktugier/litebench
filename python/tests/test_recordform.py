"""The record form without a screen. Ported from tests/form.test.js."""
import time
from datetime import datetime

import pytest
from conftest import SAMPLE

from litebench.core import recordform as form
from litebench.core.database import Column, Database
from litebench.core.recordform import Link


def make(sql):
    db = Database()
    db.import_sql(sql)
    db.commit()
    return db


def cols(*texts):
    return [Column(*(t + ' ').split(' ')[:2], False, None, 0, False) for t in texts]


def by_name(db, table):
    return {c.name: c for c in form.columns(db, db.describe(table))}


def row(db, table, where='1'):
    return db.query(f'SELECT * FROM {table} WHERE {where}').rows[0]


@pytest.mark.parametrize('columns, key, links, want', [
    (('id INTEGER', 'email TEXT', 'name TEXT'), 'id', (), ['name']),
    (('id INTEGER', 'first_name TEXT', 'last_name TEXT'), 'id', (), ['first_name', 'last_name']),
    (('id INTEGER', 'Adı TEXT', 'Soyadı TEXT'), 'id', (), ['Adı', 'Soyadı']),
    (('id INTEGER', 'n INTEGER', 'city TEXT', 'note TEXT'), 'id', (), ['city']),
    (('code TEXT', 'country TEXT', 'city TEXT'), 'code', ['country'], ['city']),
    (('code TEXT', 'n INTEGER'), 'code', (), []), (('id INTEGER', 'free'), 'id', (), ['free'])])
def test_label_column(columns, key, links, want):
    assert form.label_columns(cols(*columns), key, links) == want


def test_foreign_keys_labels_and_search_in_the_sample(library):
    db, links = library, form.links(library, 'loans')
    assert links['book_id'] == Link('books', 'id', ['title']) and links['member_id'].labels == ['name']
    assert form.label(db, links['book_id'], 5) == 'Kar' and form.label(db, links['book_id'], 999) is None
    assert form.search(db, links['book_id'], 'kar')[:2] == [(5, 'Kar'), (3, 'Kara Kitap')]              # exact, then beginnings
    assert form.search(db, links['book_id'], 'kurk mantolu') == [(6, 'Kürk Mantolu Madonna')]           # accents ignored
    assert form.search(db, links['book_id'], '7')[0][0] == 7
    assert form.search(db, links['book_id'], '%') == []
    assert len(form.search(db, links['member_id'])) == 50


def test_other_foreign_keys():
    db = make("""CREATE TABLE city (code TEXT PRIMARY KEY, title TEXT) WITHOUT ROWID; INSERT INTO city VALUES ('06','Ankara'),('34','İstanbul'),('99',NULL);
        CREATE TABLE pair (a, b, PRIMARY KEY (a, b));
        CREATE TABLE x (id INTEGER PRIMARY KEY, c TEXT REFERENCES CITY, d REFERENCES city(CODE), a, b, gone REFERENCES nowhere(id), up INTEGER REFERENCES x, FOREIGN KEY (a, b) REFERENCES pair)""")
    links = form.links(db, 'x')
    assert links['c'] == Link('city', 'code', ['title']) and links['d'].column == 'code' and links['up'].table == 'x'
    assert links['a'].text == links['b'].text == 'with a and b, refers to pair' and not links['a'].table
    assert 'nowhere' in links['gone'].text and not links['gone'].table
    assert form.search(db, links['c'], 'ist') == [('34', 'İstanbul')]
    assert [form.label(db, links['c'], k) for k in ('06', '99', '00')] == ['Ankara', '', None]
    assert 'refers to city' in form.hint(by_name(db, 'x')['c'], False)


def test_foreign_keys_in_an_attached_database_stay_there():
    db, b = make('CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT)'), 'b' + Database.SEP
    db.attach('b', 'b.db', make(SAMPLE).to_bytes())
    link = form.links(db, b + 'loans')['book_id']
    assert link.table == b + 'books' and form.label(db, link, 5) == 'Kar'
    assert 'copies >= 0' in by_name(db, b + 'books')['copies'].rules[0]


def test_searching_100000_rows_gives_one_page_quickly():
    db = make("""CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE c (p INTEGER REFERENCES p);
        INSERT INTO p SELECT value, 'Person ' || value FROM (WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 100000) SELECT value FROM n)""")
    p, t = form.links(db, 'c')['p'], time.perf_counter()
    assert len(form.search(db, p)) == 50 and form.search(db, p, '777')[0][0] == 777
    assert time.perf_counter() - t < 2


def test_date_formats():
    for text, want in {'2026-12-27': 'YYYY-MM-DD', '2026-12-27 10:05': 'YYYY-MM-DD HH:MM', '2026-12-27T10:05:09.120': 'YYYY-MM-DDTHH:MM:SS.SSS', '23:59': 'HH:MM'}.items():
        assert form.date_format(text) == want and form.write_date(want, form.parse_date(text)) == text
    for bad in ('', '2026-02-30', '2026-13-01', '2026-12-27 ', '2026-12-27\n', '2026-12-2710:05', '27.12.2026', '2026-12-27 24:00', '0000-01-01', 5, None):
        assert form.date_format(bad) is None, bad
    when = datetime(2026, 12, 27, 10, 0, 1, 500000)
    assert [form.write_date(p, when) for p in ('YYYY-MM-DDTHH:MM', 'YYYY-MM-DD HH:MM:SS.SSS', 'HH:MM:SS')] == ['2026-12-27T10:00', '2026-12-27 10:00:01.500', '10:00:01']
    assert form.write_date('YYYY-MM-DD', datetime(987, 1, 2)) == '0987-01-02'


@pytest.mark.parametrize('type, samples, dflt, want', [
    ('TEXT', ['2026-12-27', '2020-01-01'], None, 'YYYY-MM-DD'), ('TEXT', ['2026-12-27', 'soon'], None, None), ('DATE', ['27.12.2026'], None, None),
    ('DATE', [1700000000], None, None), ('DATE', [], None, 'YYYY-MM-DD'), ('DATETIME', [], None, 'YYYY-MM-DD HH:MM:SS'), ('TEXT', [], 'CURRENT_DATE', 'YYYY-MM-DD'),
    ('TEXT', [], None, None), ('TEXT', ['12:30'], None, None), ('TIME', ['12:30'], None, 'HH:MM')])
def test_the_values_of_a_column_decide_about_dates(type, samples, dflt, want):
    assert form.date_column(Column('c', type, False, dflt, 0, False), samples) == want


def test_controls_fit_the_columns():
    db = make("""CREATE TABLE t (id INTEGER PRIMARY KEY, ok BOOLEAN, flag INT CHECK (flag IN (0, 1)), is_open INT, copies INT, price DECIMAL(9,2), note TEXT, pic BLOB, free,
        twice AS (copies * 2), mail TEXT UNIQUE, a INT, b INT, UNIQUE (a, b), CHECK (a <= b));
        INSERT INTO t (ok, flag, is_open, copies, price, note, free) VALUES (1, 0, 1, 1, 2.5, 'one' || char(10) || 'two', 7), (NULL, 1, 0, 0, 3, NULL, 8)""")
    c = by_name(db, 't')
    kinds = [form.kind(c[n]) for n in ('ok', 'flag', 'is_open', 'copies', 'price', 'note', 'pic', 'free', 'mail')]
    assert kinds == ['bool', 'bool', 'bool', 'number', 'number', 'long', 'blob', 'number', 'text']
    assert [form.kind(c['ok'], 5), form.kind(c['copies'], 'many'), form.kind(c['note'], b'ab')] == ['number', 'text', 'blob']
    assert c['id'].auto and c['twice'].generated and c['mail'].unique == 'unique' and c['a'].unique == 'unique together with b' and c['b'].rules == ['a <= b']
    assert 'rule: flag IN (0, 1)' in form.hint(c['flag'], True) and 'given automatically' in form.hint(c['id'], True)


def test_numbers():
    assert form.number_problem('9223372036854775807') == form.number_problem('-9223372036854775808') == form.number_problem(' -1.5e3 ') == ''
    for text, want in {'9223372036854775808': '64 bits', '9' * 5000: '64 bits', '1,5': 'point', 'abc': 'not a number', '': 'not a number'}.items():
        assert want in form.number_problem(text)
    free, whole = cols('a', 'b INT')
    assert [form.number_value(free, '9007199254740993'), form.number_value(free, '1.5'), form.number_value(whole, ' 12 ')] == [9007199254740993, 1.5, '12']


def test_update_is_one_step_with_every_digit(library):
    db, info, before = library, library.describe('loans'), row(library, 'loans', 'id = 1')
    form.save(db, info, (1,), {'book_id': 5, 'returned_on': '2026-12-27', 'fine': '2.5', 'member_id': '2'})
    assert [s.label for s in db.steps] == ['Edit record in loans']
    now = row(db, 'loans', 'id = 1')
    assert now[:3] + now[4:] == (1, 5, 2, '2026-12-27', 2.5)
    db.undo()
    assert row(db, 'loans', 'id = 1') == before
    form.save(db, info, (1,), {})
    assert not db.steps
    form.save(db, db.describe('books'), (1,), {'year': '9223372036854775807'})
    assert db.value('SELECT year FROM books WHERE id = 1') == 9223372036854775807 and db.steps[0].label == 'Edit year in books'
    with pytest.raises(ValueError, match='no longer exists'):
        form.save(db, info, (99999,), {'fine': '1'})
    form.save(db, db.describe('members'), None, {'name': 'Yeni', 'department': 'X'})
    assert [s.label for s in db.steps] == ['Edit year in books', 'New record in members']


def test_update_with_a_rule_over_two_columns_and_a_changed_key():
    db = make("""CREATE TABLE s (a INT, b INT, CHECK (a <= b)); INSERT INTO s VALUES (1, 2);
        CREATE TABLE w (k TEXT, n INT, v TEXT, PRIMARY KEY (k, n)) WITHOUT ROWID; INSERT INTO w VALUES ('x', 1, 'old')""")
    form.save(db, db.describe('s'), (1,), {'a': '5', 'b': '9'})
    assert row(db, 's') == (5, 9)
    with pytest.raises(Exception, match='CHECK'):
        form.save(db, db.describe('s'), (1,), {'a': '10'})
    info, change = db.describe('w'), {'k': 'y', 'v': 'new'}
    form.save(db, info, ('x', 1), change)
    assert row(db, 'w') == ('y', 1, 'new') and form.key_after(info, ('x', 1), change) == ('y', 1)
    assert form.same_key(('7',), (7,)) and not form.same_key((None,), ('NULL',))
    db.run_schema('CREATE TABLE i (id INTEGER PRIMARY KEY)')
    assert form.key_after(db.describe('i'), (1,), {'id': '8'}) == ('8',)


def test_the_sql_that_is_shown():
    db = make('CREATE TABLE "t""x" (a, b)')
    info = db.describe('t"x')
    assert form.sql(info, (3,), {'a': "it's", 'b': None}) == 'UPDATE "t""x" SET "a" = \'it\'\'s\', "b" = NULL WHERE _rowid_ IS 3'
    assert form.sql(info, None, {}) == 'INSERT INTO "t""x" DEFAULT VALUES'


def test_views_and_tables_without_a_definition():
    db = make(SAMPLE + '; CREATE VIRTUAL TABLE f USING fts4(body)')
    assert len(by_name(db, 'open_loans')) == 4 and 'body' in by_name(db, 'f')
