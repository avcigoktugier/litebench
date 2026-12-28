"""Matching and ranking of the command palette. Ported from tests/palette.test.js."""
import json
import subprocess
import time
from pathlib import Path

import pytest

from litebench.core.palette import Command, search


ROOT = Path(__file__).resolve().parent.parent.parent


def table(name):
    return [Command('Table', f'Browse {name}', name), Command('Table', f'Structure of {name}', name)]


ITEMS = [Command(*c) for c in [('Database', 'Save As'), ('Database', 'Keyboard shortcuts'), ('', 'Write Changes'), ('Import', 'CSV, Excel or JSON file'),
         ('Export', 'Tables as CSV'), ('Export', 'Tables as Excel'), ('Tab', 'Browse Data'), ('Diagram', 'Save as SVG'), ('Browse Data › Save', 'Rows as CSV'),
         ('Tools', 'Query builder'), ('SQL practice › Counting', 'Members per department'), ('SQL practice › Basics', 'Countries')]]
ITEMS += [c for n in ('members', 'Yaşar', 'IŞIK', 'loan_items', 'main2.şehir') for c in table(n)]


def find(text, recent=()):
    return [c.key for c in search(ITEMS, text, recent)]


def test_words_match_in_any_order_in_the_group_or_the_label():
    assert find('csv exp')[0] == find('exp csv')[0] == 'Export › Tables as CSV'
    assert find('Export › Tables as CSV') == ['Export › Tables as CSV']
    assert find('csv diagram') == []


def test_capitals_and_turkish_letters_do_not_matter():
    assert {find(q)[0] for q in ('yasar', 'YAŞAR', 'Yaşar')} == {'Table › Browse Yaşar'}
    assert {find(q)[0] for q in ('isik', 'ışık', 'İŞİK')} == {'Table › Browse IŞIK'}
    assert find('sehir')[0] == 'Table › Browse main2.şehir'


def test_ranking():
    items = [Command('', 'Reexport'), Command('', 'Quick export'), Command('', 'Export all')]
    assert [c.label for c in search(items, 'export')] == ['Export all', 'Quick export', 'Reexport']
    assert find('items')[0] == 'Table › Browse loan_items'
    assert find('members')[:2] == ['Table › Browse members', 'Table › Structure of members']
    assert find('struct memb')[0] == 'Table › Structure of members'
    assert find('save as')[:2] == ['Database › Save As', 'Diagram › Save as SVG']


def test_recently_used_breaks_a_tie_but_does_not_beat_a_better_match():
    a, b, c = Command('', 'Copy red'), Command('', 'Copy tan'), Command('', 'Recopy')
    assert search([a, b, c], 'copy', [c.key, b.key])[0] is b


@pytest.mark.parametrize('text', ['expotr', 'exprt', 'expport', 'ezport'])
def test_one_typing_error_is_forgiven(text):
    assert find(text)[0].startswith('Export')


@pytest.mark.parametrize('text', ['zzzz', 'exq', '', '  , › ', '.*(', '%'])
def test_nothing_found(text):
    assert find(text) == []


def test_4000_tables_are_searched_fast_enough_to_type():
    many = [c for i in range(4000) for c in table(f'table_{i}')]
    search(many, 'warm up')
    t = time.perf_counter()
    assert search(many, 'table_3999')[0].name == 'table_3999'
    assert time.perf_counter() - t < 0.3


def test_same_order_as_the_javascript_version():
    queries = ['csv', 'a', 'save', 'table s', 'browse', 'exprot', 'memb', 'isik', 'data rows', 'tabel', 'kyeboard']
    code = """const P = require('./js/palette.js'), [items, queries] = JSON.parse(require('fs').readFileSync(0, 'utf8'));
        console.log(JSON.stringify(queries.map(q => P.search(items, q, ['Table › Browse IŞIK']).map(i => i.key))))"""
    items = [{'group': c.group, 'label': c.label, 'name': c.name, 'key': c.key} for c in ITEMS]
    js = subprocess.run(['node', '-e', code], cwd=ROOT, input=json.dumps([items, queries]).encode(), capture_output=True, check=True).stdout
    assert json.loads(js) == [find(q, ['Table › Browse IŞIK']) for q in queries]
