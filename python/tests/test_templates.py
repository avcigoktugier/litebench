"""Builds every template and checks its design. Ported from tests/templates.test.js."""
import json
import re
import sqlite3
import subprocess
from pathlib import Path

import pytest

from litebench.core import ddl, i18n, templates
from litebench.core.database import Database
from litebench.core.sqltext import ident

ROOT = Path(__file__).resolve().parent.parent.parent
BY_ID = {t.id: t for t in templates.LIST}


def make(id):
    return templates.make(BY_ID[id])


def names(db, kind):
    return [o.name for o in db.objects() if o.type == kind]


def count(db, table):
    return db.value(f'SELECT count(*) FROM {ident(table)}')


def test_ids_and_file_names_are_unique_and_every_text_is_there():
    for key in ('id', 'name', 'file'):
        assert len({getattr(t, key) for t in templates.LIST}) == len(templates.LIST) == 6
    for t in templates.LIST:
        assert re.fullmatch(r'[a-z_]+\.db', t.file) and t.about and t.shows and t.schema and t.rows


@pytest.mark.parametrize('rows', [True, False])
@pytest.mark.parametrize('t', templates.LIST, ids=lambda t: t.id)
def test_design(t, rows):
    db = templates.make(t, rows)
    assert db.name == t.file and not db.pending and not db.unsaved and not db.log
    assert db.query('PRAGMA foreign_key_check').rows == [] and db.query('PRAGMA integrity_check').rows == [('ok',)]
    tables, views = names(db, 'table'), names(db, 'view')
    assert len(tables) >= 3 and views
    for n in tables:
        assert re.fullmatch('[a-z]+(_[a-z]+)*', n)
        assert (count(db, n) > 0) == rows, n
        info = db.describe(n)
        assert any(c.pk for c in info.columns), n
        sql = next(o.sql for o in db.objects() if o.type == 'table' and o.name == n)
        assert [f.name for f in ddl.parse(sql).fields] == [c.name for c in info.columns]        # the Modify Table dialog can open it
        leading = [r[0] for r in db.query('SELECT (SELECT name FROM pragma_index_info(l.name) WHERE seqno = 0) FROM pragma_index_list(?) l', [n]).rows]
        for column, _, _, _, on_delete, _, _ in db.foreign_keys(n):
            assert column in leading and on_delete != 'NO ACTION', f'{n}.{column}'
    for v in views:
        assert bool(db.query(f'SELECT * FROM {ident(v)}').rows) == rows, v
    copy = Database()
    copy.import_sql(db.dump())
    copy.commit()
    assert copy.dump() == db.dump()


def test_the_outline_shows_the_tables_and_relations_of_the_schema():
    o = templates.outline(BY_ID['shop'])
    assert o.tables == ('customers', 'products', 'orders', 'order_lines', 'price_changes')
    assert [f'{k.table}.{k.column} {k.to} {k.on_delete}' for k in o.links] == [
        'orders.customer_id customers RESTRICT', 'order_lines.order_id orders CASCADE', 'order_lines.product_id products RESTRICT', 'price_changes.product_id products CASCADE']
    assert templates.rule(o.links[1]) == 'deleted together with the row in orders'
    assert all(templates.rule(k) for t in templates.LIST for k in templates.outline(t).links)
    assert templates.rule(templates.Link('a', 'b', 'c', 'NO ACTION')) == ''


def test_texts_follow_the_language():
    try:
        i18n.use('tr')
        assert BY_ID['shop'].name != 'Shop' and 'orders' in templates.rule(templates.outline(BY_ID['shop']).links[1])
    finally:
        i18n.use('en')
    assert BY_ID['shop'].name == 'Shop'


def test_shop_writes_down_a_new_price_and_keeps_customers_with_orders():
    db = make('shop')
    before = count(db, 'price_changes')
    db.query('UPDATE products SET price_cents = price_cents WHERE id = 2')
    assert count(db, 'price_changes') == before
    db.query('UPDATE products SET price_cents = 70000 WHERE id = 2')
    assert count(db, 'price_changes') == before + 1
    with pytest.raises(sqlite3.Error, match='FOREIGN KEY'):
        db.query('DELETE FROM customers WHERE id = 1')
    assert db.value('SELECT total FROM order_totals WHERE order_id = 1') == 970
    # the newest price in the log is the price of the product, and orders use the price of their day
    assert db.value('''SELECT count(*) FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
        WHERE p.id <> 2 AND l.unit_price_cents <> coalesce((SELECT old_price_cents FROM price_changes c WHERE c.product_id = p.id AND c.changed_at > o.ordered_on ORDER BY changed_at LIMIT 1), p.price_cents)''') == 0


def test_blog_sets_updated_at_and_deletes_comments_with_their_post():
    db = make('blog')
    db.query("UPDATE posts SET body = 'new' WHERE id = 1")
    assert db.value('SELECT updated_at FROM posts WHERE id = 1') != '2026-02-06 09:00:00'
    db.query('DELETE FROM posts WHERE id = 1')
    assert db.value('SELECT count(*) FROM comments WHERE post_id = 1') == 0
    assert db.value('SELECT count(*) FROM comments c JOIN comments a ON a.id = c.answers_id WHERE a.post_id <> c.post_id') == 0


def test_inventory_and_club_refuse_what_does_not_fit():
    db = make('inventory')
    take = "INSERT INTO movements (item_id, location_id, quantity, reason) VALUES (4, 3, ?, 'use')"
    with pytest.raises(sqlite3.Error, match='not enough'):
        db.query(take, [-2])
    db.query(take, [-1])
    assert db.query('SELECT code FROM items_to_order').rows == [('BUL-E27',), ('CLN-GLS',)]
    db, join = make('club'), 'INSERT INTO registrations (event_id, member_id) VALUES (?, 5)'
    with pytest.raises(sqlite3.Error, match='full'):
        db.query(join, [2])
    db.query(join, [3])


def test_school_and_budget_rules_and_sums():
    s = make('school')
    for sql, error in [("INSERT INTO grades (enrolment_id, exam, points) VALUES (13, 'final', 101)", 'CHECK'), ('INSERT INTO enrolments (student_id, course_id) VALUES (1, 1)', 'UNIQUE'),
                       ("UPDATE students SET born_on = '12.04.2007' WHERE id = 1", 'CHECK')]:
        with pytest.raises(sqlite3.Error, match=error):
            s.query(sql)
    s.query('DELETE FROM teachers WHERE id = 1')
    assert s.value('SELECT count(*) FROM courses WHERE teacher_id IS NULL') == 3
    b = make('budget')
    assert b.query("SELECT category FROM monthly_spending WHERE month = '2026-03' AND over_limit").rows == [('Eating out',)]
    assert b.value("SELECT balance FROM account_balances WHERE account = 'Wallet'") == 3130


def test_same_as_the_javascript_version():
    code = """const X=require('./js/templates.js');require('./vendor/sql-wasm-inline.js')({useOldExtensionFunctions:false}).then(SQL=>process.stdout.write(JSON.stringify(
      X.LIST.map(t=>[t.id,t.name,t.about,t.shows,X.make(SQL,t).dump(),X.outline(SQL,t).tables,X.outline(SQL,t).links.map(l=>[l.table,l.column,l.to,l.onDelete,X.rule(l)])]))))"""
    js = json.loads(subprocess.run(['node', '-e', code], cwd=ROOT, capture_output=True, check=True).stdout.decode('utf-8'))
    for t, theirs in zip(templates.LIST, js, strict=True):
        o = templates.outline(t)
        assert theirs == [t.id, t.name, t.about, t.shows, templates.make(t).dump(), list(o.tables), [[k.table, k.column, k.to, k.on_delete, templates.rule(k)] for k in o.links]]
