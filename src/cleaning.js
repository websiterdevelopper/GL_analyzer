// =============================================================================
// cleaning.js — preliminary data cleaning of the General_Ledger rows.
//
// Pure functions (no DOM, no network): used by the website and by
// scripts/run-analysis.mjs, so both analyse exactly the same cleaned data.
//
// Principle: cleaning only STANDARDISES THE FORMAT of values (spaces, invisible
// characters, numbers/dates stored as text, letter case of codes, empty rows).
// It never fills, merges, removes or corrects anything that is itself an anomaly
// criterion (missing values, duplicates, supplier variants, negative amounts,
// unreadable values...): those are listed in `kept` and left to the controls.
//
// Coincidence check: the standard controls are run on the raw rows AND on the
// cleaned rows; every finding that appears or disappears is reported and linked
// to the cleaning change that caused it. Nothing is hidden from the user.
// =============================================================================
import { analyse, toDate, parseAmount, isoDate } from './detection.js';

export const CLEANING_RULES = {
  spaces: {
    name: 'Spaces and invisible characters',
    description: 'Leading/trailing spaces removed, repeated spaces collapsed, non-breaking spaces, tabs, line breaks and zero-width characters replaced; cells containing only spaces treated as empty.',
  },
  amountText: {
    name: 'Amount stored as text',
    description: 'Amounts typed as text (e.g. "12 345,50 MAD") converted to numbers. Text that cannot be read as a number is NOT guessed.',
  },
  amountRound: {
    name: 'Amount rounded to the cent',
    description: 'Floating-point artefacts beyond two decimals (e.g. 49 800,0000001) rounded to the cent (MAD has two decimals).',
  },
  date: {
    name: 'Date standardised',
    description: 'Dates typed as text (dd/mm/yyyy, yyyy-mm-dd) or carrying a time of day converted to a calendar date (YYYY-MM-DD). Text that cannot be read as a date is NOT guessed.',
  },
  codeCase: {
    name: 'Code letter case',
    description: 'Entry_ID, Cost_Centre and Product_ID written in capitals (e.g. "cc30" → "CC30"); codes stored as numbers (Account) stored as text.',
  },
  userCase: {
    name: 'User ID letter case',
    description: 'Login part of Posted_By / Approved_By written in lower case (e.g. "H.Tazi" → "h.tazi"); the role in brackets is kept.',
  },
  emptyRow: {
    name: 'Empty row removed',
    description: 'Rows in which every cell is empty (Excel formatting residue) are not accounting entries and are removed.',
  },
};

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;
const ODD_SPACES = /[\u00A0\u2007\u202F\t\r\n\v\f]/g;
const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const cleanText = (s) => s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/ {2,}/g, ' ').trim();
const DATE_COLS = ['Posting_Date', 'Document_Date'];
const UPPER_COLS = ['Entry_ID', 'Cost_Centre', 'Product_ID'];
const USER_COLS = ['Posted_By', 'Approved_By'];

/** Clean one cell; returns { value, rules[] }. */
function cleanCell(col, v) {
  const rules = [];
  let x = v;
  if (typeof x === 'string') {
    const t = cleanText(x);
    if (t !== x) { rules.push('spaces'); x = t; }
    if (x === '') return { value: null, rules };
  }
  if (x === null || x === undefined) return { value: x ?? null, rules };

  if (col === 'Amount') {
    if (typeof x === 'string') {
      const n = parseAmount(x);
      if (n !== null) { x = n; rules.push('amountText'); }
    }
    if (typeof x === 'number' && Math.abs(x * 100 - Math.round(x * 100)) > 1e-6) {
      x = Math.round(x * 100) / 100; rules.push('amountRound');
    }
  } else if (DATE_COLS.includes(col)) {
    if (typeof x === 'number' && x !== Math.floor(x)) { x = Math.floor(x); rules.push('date'); }
    else if (typeof x === 'string' || x instanceof Date) {
      const d = toDate(x);
      if (d) { const iso = isoDate(d); if (iso !== x) { x = iso; rules.push('date'); } }
    }
  } else if (UPPER_COLS.includes(col) || col === 'Account') {
    if (typeof x === 'number') { x = String(x); rules.push('codeCase'); }
    if (UPPER_COLS.includes(col) && x !== x.toUpperCase()) { x = x.toUpperCase(); if (!rules.includes('codeCase')) rules.push('codeCase'); }
  } else if (USER_COLS.includes(col) && typeof x === 'string') {
    const y = x.replace(/^([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+)/, (m) => m.toLowerCase());
    if (y !== x) { x = y; rules.push('userCase'); }
  }
  return { value: x, rules };
}

const show = (v) => (v === null || v === undefined ? '' : v instanceof Date ? isoDate(v) : String(v));

/**
 * Clean the General_Ledger rows of a readWorkbook() context.
 * @returns {{ rows, rawIndex, changes, rules, kept, check, cellsChanged, entriesChanged, rowsRemoved }}
 */
export function cleanLedger(ctx) {
  const rows = [];
  const rawIndex = [];   // cleaned row position -> raw row position
  const changes = [];    // one per changed cell (or removed row)
  ctx.rows.forEach((raw, i) => {
    const out = {};
    const rowChanges = [];
    for (const col of Object.keys(raw)) {
      const { value, rules } = cleanCell(col, raw[col]);
      out[col] = value;
      if (rules.length) rowChanges.push({ line: i + 1, rawIdx: i, column: col, before: show(raw[col]), after: show(value), rules });
    }
    rowChanges.forEach((c) => { c.entryId = show(out.Entry_ID ?? raw.Entry_ID); });
    if (Object.values(out).every(blank)) {
      changes.push({ line: i + 1, rawIdx: i, entryId: '', column: '(whole row)', before: 'empty row', after: 'removed', rules: ['emptyRow'] });
      return;
    }
    changes.push(...rowChanges);
    rows.push(out);
    rawIndex.push(i);
  });

  const rules = Object.entries(CLEANING_RULES).map(([key, r]) => ({ key, ...r, count: changes.filter((c) => c.rules.includes(key)).length }));
  const result = {
    rows, rawIndex, changes, rules,
    cellsChanged: changes.filter((c) => c.column !== '(whole row)').length,
    entriesChanged: new Set(changes.filter((c) => c.column !== '(whole row)').map((c) => c.rawIdx)).size,
    rowsRemoved: changes.filter((c) => c.rules.includes('emptyRow')).length,
    kept: keptIssues(rows, ctx),
  };
  result.check = coincidenceCheck(result, ctx);
  return result;
}

/** What is deliberately NOT cleaned because it is an anomaly criterion (counted on the cleaned rows). */
function keptIssues(rows, ctx) {
  const has = (c) => ctx.columns.includes(c);
  const count = (fn) => rows.filter(fn).length;
  const sig = {};
  rows.forEach((r) => { const k = JSON.stringify(r); sig[k] = (sig[k] || 0) + 1; });
  const ids = {};
  rows.forEach((r) => { if (!blank(r.Entry_ID)) ids[r.Entry_ID] = (ids[r.Entry_ID] || 0) + 1; });
  const supKey = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const supGroups = {};
  rows.forEach((r) => { if (!blank(r.Supplier)) (supGroups[supKey(r.Supplier)] ||= new Set()).add(r.Supplier); });
  return [
    { name: 'Missing values are not filled in', detail: 'Empty Supplier, Invoice_No, Approved_By or Product_ID cells are left empty.', count: ['Supplier', 'Invoice_No', 'Approved_By', 'Product_ID'].filter(has).reduce((s, c) => s + count((r) => blank(r[c])), 0), unit: 'empty cell', control: 'Missing supplier / document reference · Approval of invoices ≥ threshold · Product_ID valid' },
    { name: 'Duplicate rows and duplicate Entry_IDs are kept', detail: 'No row is deleted as a duplicate, even when every cell is identical.', count: Object.values(sig).filter((n) => n > 1).reduce((s, n) => s + n - 1, 0) + Object.values(ids).filter((n) => n > 1).length, unit: 'duplicate', control: 'Duplicate invoice numbers · Potential duplicates · Data structure & identifier validity' },
    { name: 'Supplier spelling variants are not merged', detail: 'Supplier names are not re-cased, re-spelt or merged; only spaces are normalised.', count: Object.values(supGroups).filter((s) => s.size > 1).length, unit: 'variant group', control: 'Supplier name variants (vendor master data)' },
    { name: 'Negative amounts are kept', detail: 'Credit notes and reversals keep their sign.', count: count((r) => typeof r.Amount === 'number' && r.Amount < 0), unit: 'negative amount', control: 'Negative amounts / credit notes without matching original' },
    { name: 'Unreadable dates and amounts are not guessed', detail: 'Values that cannot be read unambiguously stay as imported.', count: count((r) => DATE_COLS.some((c) => has(c) && !blank(r[c]) && !toDate(r[c])) || (has('Amount') && !blank(r.Amount) && parseAmount(r.Amount) === null)), unit: 'entry', control: 'Data structure & identifier validity' },
    { name: 'Account names, amounts and dates are not corrected', detail: 'Inconsistent Account_Name, outlying amounts and unusual dates are left for the controls.', count: null, control: 'Account / Account_Name consistency · Amount outliers · Posting vs document date' },
  ];
}

/** Run the standard controls on raw and cleaned rows; report every finding that differs. */
function coincidenceCheck(clean, ctx) {
  const raw = analyse(ctx.rows, ctx);
  const cl = analyse(clean.rows, ctx);
  const key = (f, rawIdx) => `${rawIdx}|${f.control}`;
  const rawSet = new Map(raw.findings.map((f) => [key(f, f.idx), f]));
  const clSet = new Map(cl.findings.map((f) => [key(f, clean.rawIndex[f.idx]), f]));
  const diffs = [];
  for (const [k, f] of rawSet) if (!clSet.has(k)) diffs.push({ rawIdx: f.idx, entryId: f.entryId, control: f.control, priority: f.priority, effect: 'removed' });
  for (const [k, f] of clSet) if (!rawSet.has(k)) diffs.push({ rawIdx: clean.rawIndex[f.idx], entryId: f.entryId, control: f.control, priority: f.priority, effect: 'added' });

  const changedRows = new Set(clean.changes.map((c) => c.rawIdx));
  diffs.forEach((d) => {
    d.direct = changedRows.has(d.rawIdx);
    if (d.direct) clean.changes.filter((c) => c.rawIdx === d.rawIdx).forEach((c) => (c.coincides ||= []).push(d));
  });
  const rawFlagged = new Set(raw.register.map((r) => r.entry.idx));
  const clFlagged = new Set(cl.register.map((r) => clean.rawIndex[r.entry.idx]));
  const alertsRemoved = [...rawFlagged].filter((i) => !clFlagged.has(i)).map((i) => ctx.rows[i].Entry_ID ?? `line ${i + 1}`);
  const alertsAdded = [...clFlagged].filter((i) => !rawFlagged.has(i)).map((i) => clean.rows[clean.rawIndex.indexOf(i)].Entry_ID ?? `line ${i + 1}`);
  const byRow = {};
  diffs.filter((d) => d.direct).forEach((d) => (byRow[d.rawIdx] ||= []).push(d));
  return {
    identical: !diffs.length,
    diffs,
    byRow,                       // raw row -> findings changed by cleaning that row
    entriesCoinciding: Object.keys(byRow).length,
    indirect: diffs.filter((d) => !d.direct),
    rawFlagged: rawFlagged.size,
    cleanFlagged: clFlagged.size,
    alertsRemoved, alertsAdded,
  };
}
