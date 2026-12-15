// Every search box in the app matches WHOLE WORDS, capitals ignored:
// "ravi" finds "Ravi Kumar" but not "Ravindra"; "lap" does not find
// "LAPTOP" or "LAP_00001". An ID, serial or email address is one word
// (LAP_00001, 5CG1234ABC, ravi.kumar@x.com), so typing it in full finds it.
// Several words must appear side by side, in that order, in the same field:
// "ravi kumar" finds "Ravi Kumar", not Ravi in one field and Kumar in another.
// (The server's searches follow the same rule: app/search.py.)
// Exceptions that match from the START of a value instead: the Report page
// and Master Data, Users included (applyFieldFilter with { prefix: true },
// lib/fieldFilter).

// Between the fields of a haystack, so a phrase never spans two fields.
const FIELD_SEP = '\u0001';
// What separates words. . _ - / @ # stay inside a word (IDs, emails, 15.6").
const WORD_SPLIT = /[\s,;:()[\]{}"'!?<>|→…]+/;
const EDGE_PUNCT = /^[.\-/_@#]+|[.\-/_@#]+$/g;
const HAS_TEXT = /[\p{L}\p{N}]/u;

export function words(value) {
  return (value ?? '').toString().toLowerCase().split(WORD_SPLIT)
    .map((w) => w.replace(EDGE_PUNCT, ''))
    .filter((w) => w && HAS_TEXT.test(w));
}

// One field's text, ready to be searched (kept for callers that search a
// single field).
export function fold(value) {
  return (value ?? '').toString();
}

export function haystackOf(...values) {
  return values.map(fold).filter((v) => v.trim()).join(FIELD_SEP);
}

export function searchTerms(query) {
  return words(query);
}

function hasPhrase(tokens, terms) {
  for (let i = 0; i + terms.length <= tokens.length; i += 1) {
    if (terms.every((term, j) => tokens[i + j] === term)) return true;
  }
  return false;
}

// Does the haystack (one field, or several from haystackOf) hold these words,
// whole and side by side, in one of its fields? (The Report's search bar
// matches from the start of each field instead -- pages/ReportPage.jsx.)
export function matchesAll(haystack, terms) {
  if (!terms.length) return true;
  return (haystack ?? '').toString().split(FIELD_SEP).some((field) => hasPhrase(words(field), terms));
}

// The same test for one value and what was typed.
export function wordMatch(value, query) {
  return matchesAll(fold(value), searchTerms(query));
}

export function filterBy(rows, query, toHaystack) {
  const terms = searchTerms(query);
  if (!terms.length) return rows || [];
  return (rows || []).filter((row) => matchesAll(toHaystack(row), terms));
}
