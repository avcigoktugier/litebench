"""The language of the program. Every text that people read is written in English in the code and passes through T:

    T('Open')               looks the text up in data/tr.json, or gives back the English text
    T('{0} rows', n)        the dictionary has '{0} rows', and the values are put in afterwards

Names and values from a database never pass through T, so data is never translated.
"""
import json
import re
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / 'data'
LANGUAGES = [('en', 'English'), ('tr', 'Türkçe')]
current = 'en'
_words = {}


def use(language):
    """Chooses the language. The texts of windows that already exist do not change."""
    global current, _words
    current = language if language in dict(LANGUAGES) else 'en'
    path = DATA / f'{current}.json'
    _words = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}


def T(text, *values):
    found = _words.get(text, text)
    return re.sub(r'\{(\d+)\}', lambda m: str(values[int(m[1])]), found) if values else found
