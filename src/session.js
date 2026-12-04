// =============================================================================
// session.js — application state and actions (no DOM).
//
// Orchestrates the existing engine modules without changing them:
//   excel.readWorkbook -> validateLedger (pre-analysis data checks)
//   cleaning.cleanLedger -> format standardisation + coincidence check (raw vs cleaned)
//   detection.analyse  -> standard controls, anomaly register
//   rules.*            -> user-defined criteria (Control_Rules sheet, Gemini, manual)
//   report.buildReport -> report model shared by the Reports page and the exports
// Ledger data stays in this browser tab; only interpret() talks to Gemini, and
// it sends the user's text plus the field catalogue (names, codes, Amount range).
// =============================================================================
import { readWorkbook } from './excel.js';
import { analyse, REQUIRED_COLUMNS, toDate, parseAmount } from './detection.js';
import { FIELDS, validateCriterion, applyCriterion, fieldCatalogue } from './rules.js';
import { buildReport } from './report.js';
import { cleanLedger } from './cleaning.js';

export const DEFAULT_FILTERS = () => ({ q: '', priority: 'ALL', category: '', month: '', cc: '' });

export const state = {
  phase: 'empty',      // empty | reading | invalid | validated | analysing | analysed
  file: null,          // { name, size }
  fileName: '',        // base name used for the exported reports
  error: '',
  ctx: null,           // readWorkbook() result
  validation: null,    // validateLedger() result
  clean: null,         // cleanLedger() result — the analysis runs on clean.rows
  res: null,           // analyse() result
  analysedAt: null,
  durationMs: 0,
  criteria: [],        // applied user criteria (with .matches)
  drafts: [],          // Gemini interpretations awaiting the user's validation
  filters: DEFAULT_FILTERS(),
  sort: { key: 'default', dir: 'desc' },
  page: 1,
  pageSize: 25,
};

let notify = () => {};
export const onChange = (fn) => { notify = fn; };
const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
let seq = 0;

// ----------------------------------------------------------------------------- import + validation
const ACCEPTED = /\.(xlsx|xlsm|xls)$/i;

export async function loadWorkbook(file) {
  Object.assign(state, {
    phase: 'reading', file: { name: file.name, size: file.size }, fileName: file.name.replace(/\.[^.]+$/, ''), error: '',
    ctx: null, validation: null, clean: null, res: null, analysedAt: null, criteria: [], drafts: [], filters: DEFAULT_FILTERS(), page: 1,
    sort: { key: 'default', dir: 'desc' },
  });
  if (!ACCEPTED.test(file.name)) {
    state.phase = 'invalid';
    state.error = `"${file.name}" is not an Excel workbook. Choose an .xlsx, .xlsm or .xls file.`;
    return notify();
  }
  notify();
  await paint();
  try {
    state.ctx = readWorkbook(new Uint8Array(await file.arrayBuffer()));
    state.validation = validateLedger(state.ctx);
    state.phase = state.validation.blocking.length ? 'invalid' : 'validated';
    if (state.validation.blocking.length) state.error = state.validation.blocking.join(' ');
    else state.clean = cleanLedger(state.ctx); // preliminary step, before any anomaly analysis
  } catch (err) {
    console.error(err);
    state.phase = 'invalid';
    state.error = err.message || String(err);
  }
  notify();
}

export function resetWorkbook() {
  Object.assign(state, { phase: 'empty', file: null, fileName: '', error: '', ctx: null, validation: null, clean: null, res: null, analysedAt: null, criteria: [], drafts: [], filters: DEFAULT_FILTERS(), page: 1 });
  notify();
}

const blank = (v) => v === null || v === undefined || String(v).trim() === '';

/** Structural checks on the raw General_Ledger rows, shown before the analysis is launched. */
export function validateLedger(ctx) {
  const { rows, columns } = ctx;
  const has = (c) => columns.includes(c);
  const missingColumns = REQUIRED_COLUMNS.filter((c) => !has(c));
  const emptyByColumn = Object.fromEntries(REQUIRED_COLUMNS.filter(has).map((c) => [c, rows.filter((r) => blank(r[c])).length]));
  const dates = {};
  for (const c of ['Posting_Date', 'Document_Date'].filter(has)) {
    dates[c] = { missing: 0, invalid: 0, examples: [] };
    for (const r of rows) {
      if (blank(r[c])) dates[c].missing++;
      else if (!toDate(r[c])) { dates[c].invalid++; if (dates[c].examples.length < 3) dates[c].examples.push(String(r[c])); }
    }
  }
  const amounts = { missing: 0, invalid: 0, examples: [] };
  if (has('Amount')) for (const r of rows) {
    if (blank(r.Amount)) amounts.missing++;
    else if (parseAmount(r.Amount) === null) { amounts.invalid++; if (amounts.examples.length < 3) amounts.examples.push(String(r.Amount)); }
  }
  const idCount = {};
  if (has('Entry_ID')) rows.forEach((r) => { if (!blank(r.Entry_ID)) { const k = String(r.Entry_ID).trim(); idCount[k] = (idCount[k] || 0) + 1; } });
  const duplicateIds = Object.entries(idCount).filter(([, n]) => n > 1).map(([k]) => k);
  const mandatoryEmpty = ['Entry_ID', 'Account', 'Cost_Centre'].filter(has).reduce((s, c) => s + emptyByColumn[c], 0);
  const invalidDates = Object.values(dates).reduce((s, d) => s + d.invalid, 0);
  const missingDates = Object.values(dates).reduce((s, d) => s + d.missing, 0);

  const blocking = [];
  if (!rows.length) blocking.push(`The "${ctx.glSheet}" sheet contains no accounting entries.`);
  const warnings = [];
  if (missingColumns.length) warnings.push(`Missing required column(s): ${missingColumns.join(', ')}. Controls that depend on them will be reported as not performed.`);
  if (invalidDates || missingDates) warnings.push(`${invalidDates + missingDates} date cell(s) are empty or unreadable; the affected entries will be flagged by the data-structure control.`);
  if (amounts.invalid || amounts.missing) warnings.push(`${amounts.invalid + amounts.missing} amount(s) are empty or not numeric; the affected entries will be flagged by the data-structure control.`);
  if (duplicateIds.length) warnings.push(`${duplicateIds.length} Entry_ID value(s) appear more than once (e.g. ${duplicateIds.slice(0, 3).join(', ')}).`);
  if (mandatoryEmpty) warnings.push(`${mandatoryEmpty} mandatory cell(s) (Entry_ID, Account, Cost_Centre) are empty.`);

  const references = [
    { name: 'General_Ledger', found: ctx.glSheet, role: 'Accounting entries (required)' },
    { name: 'README', found: findSheet(ctx, /^read_?me$|^lisez/i), role: 'Company policy text' },
    { name: 'Data_Dictionary', found: findSheet(ctx, /^data_?dictionary$|^dictionnaire/i), role: 'Approval threshold, automated users, Product_ID rule' },
    { name: 'Cost_Centres', found: ctx.refs.costCentres ? findSheet(ctx, /cost_?centres|centres_de_couts/i) : null, role: 'Cost centre reference' },
    { name: 'Products', found: ctx.refs.products ? findSheet(ctx, /^products$|^produits$/i) : null, role: 'Product reference' },
    { name: 'Control_Rules', found: findSheet(ctx, /^control_?rules$|^rules$|^conditions$|^regles$/i), role: 'Administration criteria (optional)', optional: true },
  ];
  return { entries: rows.length, columns, missingColumns, emptyByColumn, dates, amounts, duplicateIds, mandatoryEmpty, invalidDates, missingDates, blocking, warnings, references };
}
const findSheet = (ctx, rx) => ctx.sheetNames.find((s) => rx.test(s.replace(/[\s-]/g, '_'))) || null;

// ----------------------------------------------------------------------------- analysis
export async function runAnalysis() {
  if (!state.ctx || !state.clean || state.phase === 'analysing') return;
  state.phase = 'analysing';
  state.error = '';
  notify();
  await paint();
  try {
    const t0 = performance.now();
    const res = analyse(state.clean.rows, state.ctx); // analysis on the CLEANED rows
    res.observations.unshift(cleaningObservation(state.clean));
    if (!state.clean.check.identical) res.limitations.unshift(cleaningLimitation(state.clean));
    const flaggedIdx = new Set(res.register.map((r) => r.entry.idx));
    res.entries.forEach((e) => { e.flagged = flaggedIdx.has(e.idx); });
    Object.assign(state, { res, criteria: [], drafts: [], filters: DEFAULT_FILTERS(), page: 1, sort: { key: 'default', dir: 'desc' } });
    // administration criteria from the workbook's Control_Rules sheet
    for (const c of state.ctx.adminRules) {
      const copy = { ...c, conditions: c.conditions.map((k) => ({ ...k })) };
      try { addCriterion(validateCriterion(copy, extraColumns())); }
      catch (err) { res.limitations.push(`Control_Rules "${c.label}" ignored: ${err.message}`); }
    }
    state.durationMs = Math.round(performance.now() - t0);
    state.analysedAt = new Date();
    state.phase = 'analysed';
  } catch (err) {
    console.error(err);
    state.phase = 'validated';
    state.error = `The analysis could not be completed: ${err.message || err}`;
  }
  notify();
}

export const report = () => Object.assign(buildReport(state.res, userResults()), { cleaning: state.clean });

/** Cleaning changes and coincidences for one analysed entry (entry.idx is its position in clean.rows). */
export function cleaningFor(entry) {
  const c = state.clean;
  if (!c) return { changes: [], coincides: [] };
  const rawIdx = c.rawIndex[entry.idx];
  return { changes: c.changes.filter((x) => x.rawIdx === rawIdx), coincides: c.check.byRow[rawIdx] || [] };
}

function cleaningObservation(c) {
  if (!c.changes.length) return 'Data cleaning (preliminary step): no value needed cleaning; the controls ran on the data exactly as imported.';
  return `Data cleaning (preliminary step): ${c.cellsChanged} cell(s) standardised in ${c.entriesChanged} entr${c.entriesChanged === 1 ? 'y' : 'ies'}${c.rowsRemoved ? `, ${c.rowsRemoved} empty row(s) removed` : ''}. `
    + (c.check.identical ? 'Running the controls on raw and cleaned data gives identical findings: no cleaning change coincides with an anomaly criterion.'
      : `${c.check.diffs.length} finding(s) differ between raw and cleaned data (see the data cleaning log).`);
}
function cleaningLimitation(c) {
  const ch = c.check;
  return `Data cleaning coincides with anomaly criteria: on the raw data the controls would flag ${ch.rawFlagged} entries, on the cleaned data ${ch.cleanFlagged}`
    + `${ch.alertsRemoved.length ? `; no longer flagged after cleaning: ${ch.alertsRemoved.map((x) => String(x).trim() || 'empty row').join(', ')}` : ''}`
    + `${ch.alertsAdded.length ? `; flagged only after cleaning: ${ch.alertsAdded.join(', ')}` : ''}. The format problems themselves are listed in the data cleaning log.`;
}
export const userResults = () => state.criteria.map((c) => ({ criterion: c, matches: c.matches }));
export const extraColumns = () => (state.ctx ? state.ctx.columns.filter((c) => !REQUIRED_COLUMNS.includes(c)) : []);
export const ccName = (code) => state.ctx?.refs.costCentreTable?.find((r) => String(r.Cost_Centre).trim() === code)?.Cost_Centre_Name || '';

// ----------------------------------------------------------------------------- user criteria
export function addCriterion(c) {
  c.source ||= 'Manual rule builder';
  c.id = ++seq;
  c.matches = applyCriterion(c, state.res.entries);
  state.criteria.push(c);
  return c;
}
export function removeCriterion(id) {
  state.criteria = state.criteria.filter((c) => c.id !== id);
}

/** Validate a draft without mutating it; returns { criterion } or { error }. */
export function checkDraft(draft) {
  const copy = JSON.parse(JSON.stringify({ label: draft.label, logic: draft.logic, priority: draft.priority, conditions: draft.conditions }));
  copy.conditions.forEach((k) => {
    if (['is_empty', 'is_not_empty'].includes(k.operator)) { k.value = null; k.value2 = null; }
    if (k.operator !== 'between') k.value2 = null;
    if (typeof k.value === 'string') k.value = k.value.trim();
    if (typeof k.value2 === 'string') k.value2 = k.value2.trim();
  });
  if (!copy.label?.trim()) delete copy.label;
  try {
    const criterion = validateCriterion(copy, extraColumns());
    return { criterion, count: applyCriterion(criterion, state.res.entries).length };
  } catch (err) {
    return { error: err.message };
  }
}

export const fieldType = (f) => FIELDS[f]?.type || 'text';
export const catalogue = () => fieldCatalogue(state.res.entries, extraColumns());

/** Gemini: translate text into criteria drafts. They are NOT applied until the user validates them. */
export async function interpret(text) {
  const { interpretCriteria } = await import('./firebase.js'); // loaded only when needed
  const { criteria, message } = await interpretCriteria(text, catalogue(), state.ctx.policy, extraColumns());
  state.drafts = criteria.map((c) => ({
    key: ++seq,
    label: c.label, logic: c.logic, priority: c.priority,
    conditions: c.conditions.map((k) => ({ field: k.field, operator: k.operator, value: k.value ?? '', value2: k.value2 ?? '' })),
    source: c.source, message, request: text, edited: false,
  }));
  return state.drafts;
}
