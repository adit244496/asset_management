"""Search matches WHOLE WORDS, capitals ignored -- the same rule as every
search box in the app (frontend/src/lib/textSearch.js):

* "ravi" finds "Ravi Kumar", not "Ravindra"; "lap" does not find "LAPTOP"
  or "LAP_00001".
* An ID, serial or email address is one word (LAP_00001, ravi.kumar@x.com):
  . _ - / @ # stay inside a word; spaces and , ; : ( ) [ ] { } " ' ! ? < > |
  separate words.
* Several words must appear side by side, in that order, in one field.
"""
from __future__ import annotations

import re
from typing import Any

from sqlalchemy import func, literal, or_

SPLIT_CHARS = " \t\n\r,;:()[]{}\"'!?<>|→…"
_SPLIT_RE = re.compile("[" + re.escape(SPLIT_CHARS) + "]+")
_EDGE_RE = re.compile(r"^[.\-/_@#]+|[.\-/_@#]+$")
_HAS_TEXT = re.compile(r"[^\W_]", re.UNICODE)


def words(value: Any) -> list[str]:
    out = []
    for w in _SPLIT_RE.split(str(value or "").lower()):
        w = _EDGE_RE.sub("", w)
        if w and _HAS_TEXT.search(w):
            out.append(w)
    return out


def phrase_in(value: Any, query: Any) -> bool:
    """Python check: are the query's words, whole and side by side, in value?"""
    terms = words(query)
    if not terms:
        return True
    tokens = words(value)
    n = len(terms)
    return any(tokens[i:i + n] == terms for i in range(len(tokens) - n + 1))


def _normalised(column):
    """The column, lower case, with every word separator turned into a space
    and padded with spaces -- so ' word ' can be looked for in it."""
    expr = func.lower(func.coalesce(column, ""))
    for ch in SPLIT_CHARS:
        if ch != " ":
            expr = func.replace(expr, ch, " ")
    expr = literal(" ").concat(expr).concat(literal(" "))
    # A word's trailing full stop or hyphen is not part of it ("Ltd." -> "ltd").
    for edge in (". ", "- ", " -", "/ ", " /"):
        expr = func.replace(expr, edge, " ")
    for _ in range(2):  # runs of spaces -> one
        expr = func.replace(expr, "  ", " ")
    return expr


def _like_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def sql_match(column, query: Any):
    """SQL condition: the query's words, whole and side by side, in column."""
    terms = words(query)
    if not terms:
        return literal(True)
    pattern = "% " + _like_escape(" ".join(terms)) + " %"
    return _normalised(column).like(pattern, escape="\\")


def sql_match_any(columns, query: Any):
    return or_(*(sql_match(col, query) for col in columns))
