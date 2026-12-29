"""Finds commands, tables, exercises and SQL editors by a few typed letters."""
import re
from dataclasses import dataclass
from functools import cached_property
from typing import Callable, Optional

from .database import fold


@dataclass
class Command:
    group: str                          # group and label are what is shown
    label: str
    name: Optional[str] = None          # the table in "Browse members"
    key: str = ''                       # tells commands apart, and is what "recently used" remembers
    keys: str = ''                      # the keyboard shortcut
    off: str = ''                       # why it cannot be used now
    run: Optional[Callable] = None

    def __post_init__(self):
        self.key = self.key or ' › '.join(filter(None, [self.group, self.label]))

    @cached_property
    def folded(self):                   # kept, because every key press asks again
        return fold(self.label), fold(self.label if self.name is None else self.name), fold(self.group)


def words(text):
    return [w for w in re.split(r'[\s›>,]+', fold(text)) if w]


def _place(text, word):
    """Where a word sits decides its rank: 3 for the start of the text, 2 for the start of a word, 1 for inside, 0 for not found."""
    best, i = 0, text.find(word)
    while i >= 0:
        if i == 0:
            return 3
        if not text[i - 1].isalnum():
            return 2
        best, i = 1, text.find(word, i + 1)
    return best


def _nearly(text, word):
    """True when a word of the text starts like the typed word, apart from one wrong, missing, extra or swapped letter."""
    if len(word) < 4:
        return False
    for t in re.split(r'[\W_]+', text):
        i = 0
        while i < len(word) and i < len(t) and word[i] == t[i]:
            i += 1
        a, b = word[i:], t[i:]
        if i and (b.startswith(a[1:]) or b[1:].startswith((a[1:], a)) or (len(a) > 1 and a[:2] == b[1::-1] and b[2:].startswith(a[2:]))):
            return True
    return False


def _score(command, typed, loose):
    """0 when a word is missing, otherwise higher is better."""
    label, name, group = command.folded
    total = 0
    for w in typed:
        points = (0, 2, 5, 7)[max(_place(label, w), _place(name, w))] or (0, 1, 3, 3)[_place(group, w)]
        if not points and not (loose and _nearly(f'{group} {label}', w)):
            return 0
        total += points or 1
    phrase = ' '.join(typed)
    return total + sum(8 if t == phrase else 3 if t.startswith(phrase) else 0 for t in {label, name})


def search(commands, text, recent=()):
    """The commands that contain every word, in any order, best first. recent: keys of the last used ones, newest first;
    they break a tie. Typing errors are only forgiven when nothing matches exactly."""
    typed = words(text)
    if not typed:
        return []
    age = {key: i for i, key in reversed(list(enumerate(recent)))}
    for loose in (False, True):
        hits = [(s, c) for c in commands if (s := _score(c, typed, loose))]
        if hits:
            break
    hits.sort(key=lambda h: (-h[0], age.get(h[1].key, len(age)), len(h[1].label)))
    return [c for _, c in hits]
