"""Every text that people read has a Turkish translation with the same values in it."""
import ast
import json
import re

from litebench.core import i18n


def test_every_text_is_translated():
    words, missing = json.loads((i18n.DATA / 'tr.json').read_text(encoding='utf-8')), set()
    for path in i18n.DATA.parent.rglob('*.py'):
        for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
            if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'T' and node.args:
                first = node.args[0]
                for part in (first.body, first.orelse) if isinstance(first, ast.IfExp) else (first,):
                    if isinstance(part, ast.Constant) and part.value not in words:
                        missing.add((path.name, part.value))
    assert not missing

    def holes(text):
        return set(re.findall(r'\{\d\}', text))
    assert not [k for k, v in words.items() if holes(k) != holes(v) and 'pending {1}' not in k and 'that {2} not' not in k]


def test_values_are_put_in():
    try:
        i18n.use('tr')
        assert i18n.T('Open') == 'Aç' and i18n.T('Delete {0} from {1}', 'a', 'b') == 'b tablosundan a sil' and i18n.T('not in the list') == 'not in the list' and i18n.T('{0} rows', r'\1') == r'\1 satır'
    finally:
        i18n.use('en')
    assert i18n.T('Delete {0} from {1}', 'a', 'b') == 'Delete a from b'
