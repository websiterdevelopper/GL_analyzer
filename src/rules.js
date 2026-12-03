// =============================================================================
// rules.js — user-defined criteria engine.
//
// A criterion is plain JSON:
//   { label, logic: 'AND'|'OR', priority, conditions: [{ field, operator, value, value2 }] }
// It can come from three sources, all executed by the SAME deterministic code:
//   1. Gemini (natural language -> JSON, see firebase.js),
//   2. the optional "Control_Rules" sheet of the workbook,
//   3. the manual rule builder in the page.
// The LLM never decides what is an anomaly: it only translates the request.
// =============================================================================
import { isoDate, TYPE_LABEL, fmtMAD } from './detection.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Fields available in criteria: GL columns + derived fields. */
export const FIELDS = {
  Entry_ID: { type: 'text', get: (e) => e.id },
  Posting_Date: { type: 'date', get: (e) => isoDate(e.post) },
  Document_Date: { type: 'date', get: (e) => isoDate(e.doc) },
  Account: { type: 'text', get: (e) => e.account },
  Account_Name: { type: 'text', get: (e) => e.accountName },
  Cost_Centre: { type: 'text', get: (e) => e.cc },
  Product_ID: { type: 'text', get: (e) => e.product },
  Supplier: { type: 'text', get: (e) => e.supplier },
  Invoice_No: { type: 'text', get: (e) => e.invoice },
  Description: { type: 'text', get: (e) => e.desc },
  Amount: { type: 'number', get: (e) => e.amount },
  Posted_By: { type: 'text', get: (e) => e.postedBy },
  Approved_By: { type: 'text', get: (e) => e.approvedBy },
  // derived fields
  Posting_Lag_Days: { type: 'number', derived: 'Posting_Date minus Document_Date, in days', get: (e) => e.lag },
  Posting_Month: { type: 'text', derived: 'YYYY-MM of Posting_Date', get: (e) => isoDate(e.post).slice(0, 7) },
  Posting_Weekday: { type: 'text', derived: 'Monday … Sunday', get: (e) => (e.post ? WEEKDAYS[e.post.getUTCDay()] : '') },
  Posting_Day_Of_Month: { type: 'number', derived: '1–31', get: (e) => (e.post ? e.post.getUTCDate() : null) },
  Is_Automated: { type: 'boolean', derived: 'true if Posted_By is an automated run user', get: (e) => e.isAuto },
  Transaction_Type: { type: 'text', derived: Object.values(TYPE_LABEL).join(' | '), get: (e) => TYPE_LABEL[e.type] },
  Flagged_By_Standard_Controls: { type: 'boolean', derived: 'true if the standard controls already flagged the entry', get: (e) => !!e.flagged },
};

export const OPERATORS = {
  eq: { label: '=', test: (a, b, t) => cmp(a, b, t) === 0 },
  neq: { label: '≠', test: (a, b, t) => cmp(a, b, t) !== 0 },
  gt: { label: '>', test: (a, b, t) => cmp(a, b, t) > 0 },
  gte: { label: '≥', test: (a, b, t) => cmp(a, b, t) >= 0 },
  lt: { label: '<', test: (a, b, t) => cmp(a, b, t) < 0 },
  lte: { label: '≤', test: (a, b, t) => cmp(a, b, t) <= 0 },
  between: { label: 'between', test: (a, b, t, c) => cmp(a, b, t) >= 0 && cmp(a, c, t) <= 0 },
  contains: { label: 'contains', test: (a, b) => low(a).includes(low(b)) },
  not_contains: { label: 'does not contain', test: (a, b) => !low(a).includes(low(b)) },
  starts_with: { label: 'starts with', test: (a, b) => low(a).startsWith(low(b)) },
  in: { label: 'is one of', test: (a, b, t) => list(b).some((x) => cmp(a, x, t) === 0) },
  not_in: { label: 'is not one of', test: (a, b, t) => !list(b).some((x) => cmp(a, x, t) === 0) },
  is_empty: { label: 'is empty', test: (a) => a === null || a === undefined || a === '' },
  is_not_empty: { label: 'is not empty', test: (a) => !(a === null || a === undefined || a === '') },
};

const low = (v) => String(v ?? '').toLowerCase();
const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,;|]/)).map((x) => String(x).trim()).filter(Boolean);
function coerce(v, type) {
  if (v === null || v === undefined || v === '') return null;
  if (type === 'number') { const n = Number(String(v).replace(/[\s  ]/g, '').replace(',', '.')); return isFinite(n) ? n : NaN; }
  if (type === 'boolean') return v === true || /^(true|yes|oui|1)$/i.test(String(v));
  if (type === 'date') { const m = String(v).match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/); return m ? `${m[1]}-${m[2].padStart(2, '0')}${m[3] ? '-' + m[3].padStart(2, '0') : ''}` : String(v); }
  return String(v).trim();
}
function cmp(a, b, type) {
  if (type === 'number') { const x = coerce(a, 'number'), y = coerce(b, 'number'); if (x === null || y === null || isNaN(x) || isNaN(y)) return NaN; return x - y; }
  if (type === 'boolean') return coerce(a, 'boolean') === coerce(b, 'boolean') ? 0 : 1;
  const x = low(a), y = low(type === 'date' ? coerce(b, 'date') : b);
  if (type === 'date' && y.length === 7) return x.slice(0, 7) < y ? -1 : x.slice(0, 7) > y ? 1 : 0; // month precision
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Throws an Error with a readable message if the criterion is not executable. */
export function validateCriterion(c, extraColumns = []) {
  if (!c || !Array.isArray(c.conditions) || !c.conditions.length) throw new Error('A criterion needs at least one condition.');
  c.logic = String(c.logic || 'AND').toUpperCase() === 'OR' ? 'OR' : 'AND';
  c.priority = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(String(c.priority).toUpperCase()) ? String(c.priority).toUpperCase() : 'MEDIUM';
  c.label = String(c.label || describeCriterion(c)).slice(0, 120);
  for (const k of c.conditions) {
    if (!FIELDS[k.field] && !extraColumns.includes(k.field)) throw new Error(`Unknown field "${k.field}". Allowed: ${[...Object.keys(FIELDS), ...extraColumns].join(', ')}.`);
    if (!OPERATORS[k.operator]) throw new Error(`Unknown operator "${k.operator}". Allowed: ${Object.keys(OPERATORS).join(', ')}.`);
    const type = FIELDS[k.field]?.type || 'text';
    const needsValue = !['is_empty', 'is_not_empty'].includes(k.operator);
    if (needsValue && (k.value === null || k.value === undefined || k.value === '')) throw new Error(`Condition on ${k.field} (${k.operator}) has no value.`);
    if (k.operator === 'between' && (k.value2 === null || k.value2 === undefined || k.value2 === '')) throw new Error(`"between" on ${k.field} needs two values.`);
    if (type === 'number' && needsValue && !['in', 'not_in'].includes(k.operator) && isNaN(coerce(k.value, 'number'))) throw new Error(`${k.field} is numeric but the value "${k.value}" is not a number.`);
    if (['contains', 'not_contains', 'starts_with'].includes(k.operator) && type === 'number') throw new Error(`Operator ${k.operator} cannot be used on numeric field ${k.field}.`);
  }
  return c;
}

export function describeCriterion(c) {
  const fmt = (k) => {
    const op = OPERATORS[k.operator]?.label || k.operator;
    if (['is_empty', 'is_not_empty'].includes(k.operator)) return `${k.field} ${op}`;
    const v = (x) => (FIELDS[k.field]?.type === 'number' && k.field === 'Amount' && !isNaN(Number(x)) ? fmtMAD(Number(x)) : `"${x}"`);
    return k.operator === 'between' ? `${k.field} between ${v(k.value)} and ${v(k.value2)}` : `${k.field} ${op} ${v(k.value)}`;
  };
  return c.conditions.map(fmt).join(` ${c.logic || 'AND'} `);
}

/** Apply one criterion to the normalised entries. Returns the matching entries. */
export function applyCriterion(c, entries) {
  return entries.filter((e) => {
    const tests = c.conditions.map((k) => {
      const f = FIELDS[k.field];
      const type = f?.type || 'text';
      const val = f ? f.get(e) : e.raw[k.field];
      return OPERATORS[k.operator].test(val, k.value, type, k.value2);
    });
    return c.logic === 'OR' ? tests.some(Boolean) : tests.every(Boolean);
  });
}

/** Distinct values of low-cardinality fields — given to Gemini so it maps words to real codes. */
export function fieldCatalogue(entries, extraColumns = []) {
  const distinct = (get, max = 60) => {
    const s = [...new Set(entries.map(get).filter((v) => v !== '' && v !== null && v !== undefined))];
    return s.length <= max ? s.sort() : null;
  };
  const cat = {};
  for (const [name, f] of Object.entries(FIELDS)) {
    cat[name] = { type: f.type, ...(f.derived ? { meaning: f.derived } : {}) };
    if (['Account', 'Account_Name', 'Cost_Centre', 'Product_ID', 'Supplier', 'Posted_By', 'Approved_By', 'Transaction_Type', 'Posting_Month'].includes(name)) {
      const vals = distinct(f.get);
      if (vals) cat[name].values = vals;
    }
    if (f.type === 'number' && !f.derived) {
      const v = entries.map(f.get).filter((x) => typeof x === 'number');
      if (v.length) { cat[name].min = Math.min(...v); cat[name].max = Math.max(...v); }
    }
  }
  extraColumns.forEach((c) => { cat[c] = { type: 'text', meaning: 'additional column found in the file' }; });
  return cat;
}
