// =============================================================================
// excel.js — read the workbook and extract everything the engine needs:
//   * the General_Ledger rows and columns,
//   * the reference tables (Cost_Centres, Products),
//   * the company policy / conditions written in README and Data_Dictionary,
//   * an optional "Control_Rules" sheet with administration-defined criteria.
// =============================================================================
import * as XLSX from 'xlsx';
import { REQUIRED_COLUMNS } from './detection.js';

export const DEFAULT_THRESHOLD = 50000; // from the agent instructions (section 2)

const sheetRows = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: null, raw: true });
const sheetText = (wb, name) =>
  XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: false })
    .map((r) => r.filter((c) => c !== null).join(' | ')).join('\n');
const findSheet = (wb, ...names) =>
  wb.SheetNames.find((s) => names.some((n) => s.toLowerCase().replace(/[\s_-]/g, '') === n.toLowerCase().replace(/[\s_-]/g, '')));

/** Parse an ArrayBuffer/Uint8Array into the analysis context. */
export function readWorkbook(data) {
  const wb = XLSX.read(data, { type: 'array' });
  const checks = [];      // shown to the user as the "workbook check" list
  const limitations = []; // carried into the report

  // ---- General Ledger sheet (by name, else the first sheet holding Entry_ID + Amount)
  let glName = findSheet(wb, 'General_Ledger', 'GeneralLedger', 'GL', 'Grand_Livre');
  if (!glName) glName = wb.SheetNames.find((s) => {
    const h = XLSX.utils.sheet_to_json(wb.Sheets[s], { header: 1 })[0] || [];
    return h.includes('Entry_ID') && h.includes('Amount');
  });
  if (!glName) throw new Error('No General_Ledger sheet found (expected a sheet named "General_Ledger" or containing Entry_ID and Amount columns).');
  const rows = sheetRows(wb, glName);
  const columns = (XLSX.utils.sheet_to_json(wb.Sheets[glName], { header: 1 })[0] || []).map(String);
  const missingCols = REQUIRED_COLUMNS.filter((c) => !columns.includes(c));
  checks.push({ ok: true, label: `General ledger sheet "${glName}"`, detail: `${rows.length} entries, ${columns.length} columns` });
  checks.push({ ok: !missingCols.length, label: 'Required columns', detail: missingCols.length ? `Missing: ${missingCols.join(', ')}` : `All ${REQUIRED_COLUMNS.length} present` });

  // ---- README & Data_Dictionary: read the conditions
  const readmeName = findSheet(wb, 'README', 'ReadMe', 'Lisez_moi');
  const ddName = findSheet(wb, 'Data_Dictionary', 'DataDictionary', 'Dictionnaire');
  checks.push({ ok: !!readmeName, label: 'README sheet', detail: readmeName ? 'Read' : 'Not found' });
  checks.push({ ok: !!ddName, label: 'Data_Dictionary sheet', detail: ddName ? 'Read' : 'Not found' });
  const dd = ddName ? sheetRows(wb, ddName) : [];
  const ddText = (sheet, col) => {
    const r = dd.find((x) => String(x.Sheet || '').toLowerCase().includes('ledger') && x.Column === col)
      || dd.find((x) => x.Column === col);
    return r ? String(r.Meaning || Object.values(r).slice(-1)[0] || '') : '';
  };
  const allText = [readmeName && sheetText(wb, readmeName), ddName && sheetText(wb, ddName)].filter(Boolean).join('\n');

  // Approval threshold: "... 50,000 MAD or more" / "greater than or equal to 50 000 MAD" / "≥ 50000"
  let threshold = DEFAULT_THRESHOLD, thresholdSource;
  const approvalText = ddText('General_Ledger', 'Approved_By');
  const rx = /(\d{1,3}(?:[ ,. ]\d{3})+|\d{4,})\s*(?:MAD|DH|dirhams?)?\s*(?:or more|and above|ou plus|et plus)|(?:≥|>=|greater than or equal to|at least|au moins)\s*(\d{1,3}(?:[ ,. ]\d{3})+|\d{4,})/i;
  const src = [approvalText, ...allText.split('\n').filter((l) => /approv/i.test(l))].find((t) => rx.test(t));
  if (src) {
    const m = src.match(rx);
    threshold = Number((m[1] || m[2]).replace(/[ ,. ]/g, ''));
    thresholdSource = `Company policy read from the workbook: "${src.trim()}".`;
    checks.push({ ok: true, label: 'Approval policy detected', detail: `Threshold ${threshold.toLocaleString('fr-FR')} MAD — "${src.trim()}"` });
  } else {
    thresholdSource = `Company policy (agent instructions): any invoice ≥ ${DEFAULT_THRESHOLD.toLocaleString('fr-FR')} MAD requires approval.`;
    checks.push({ ok: false, label: 'Approval policy detected', detail: `Not found in workbook — using the instructions' rule (${DEFAULT_THRESHOLD.toLocaleString('fr-FR')} MAD)` });
    limitations.push('Approval threshold not stated in the workbook; the 50,000 MAD rule from the agent instructions was applied.');
  }

  // Automated users: "auto.* = automatic run"
  const postedText = ddText('General_Ledger', 'Posted_By');
  const am = postedText.match(/([A-Za-z0-9_]+)\.\*\s*=\s*auto/i);
  const autoPrefix = am ? am[1] + '.' : 'auto.';
  const autoUserRegex = new RegExp('^' + autoPrefix.replace('.', '\\.'), 'i');
  checks.push({ ok: !!am, label: 'Automated-run users', detail: am ? `"${autoPrefix}*" = automatic run (Data_Dictionary)` : 'Not stated — assuming "auto.*"' });

  // DIRECT cost-centre code and Product_ID rule
  const ccText = ddText('General_Ledger', 'Cost_Centre');
  const dm = ccText.match(/\b([A-Z_]{3,})\s*=\s*product/);
  const directCode = dm ? dm[1] : 'DIRECT';
  const prodText = ddText('General_Ledger', 'Product_ID');
  const productRuleSource = /direct/i.test(prodText)
    ? `Data_Dictionary: Product_ID is "${prodText}".`
    : 'Product_ID is expected on direct costs only (instructions, section 3C).';
  if (prodText) checks.push({ ok: true, label: 'Product_ID rule', detail: prodText });

  // ---- Reference tables
  const ccName = findSheet(wb, 'Cost_Centres', 'CostCentres', 'Centres_de_couts');
  let costCentres = null, costCentreTable = [];
  if (ccName) {
    costCentreTable = sheetRows(wb, ccName);
    costCentres = new Set(costCentreTable.map((r) => String(r.Cost_Centre ?? Object.values(r)[0]).trim()).filter(Boolean));
    checks.push({ ok: true, label: 'Cost_Centres reference', detail: `${costCentres.size} codes: ${[...costCentres].join(', ')}` });
  } else {
    checks.push({ ok: false, label: 'Cost_Centres reference', detail: 'Not found — cost centre validity cannot be checked' });
    limitations.push('Cost_Centres sheet missing: cost centre existence control not performed.');
  }
  const prName = findSheet(wb, 'Products', 'Produits');
  let products = null;
  if (prName) {
    products = new Set(sheetRows(wb, prName).map((r) => String(r.Product_ID ?? Object.values(r)[0]).trim()).filter(Boolean));
    checks.push({ ok: true, label: 'Products reference', detail: `${products.size} products: ${[...products].join(', ')}` });
  } else {
    checks.push({ ok: false, label: 'Products reference', detail: 'Not found — Product_ID validity cannot be checked' });
    limitations.push('Products sheet missing: Product_ID existence control not performed.');
  }

  // ---- Optional administration rules sheet
  const rulesName = findSheet(wb, 'Control_Rules', 'Rules', 'Conditions', 'Regles');
  const adminRules = rulesName ? parseRulesSheet(sheetRows(wb, rulesName)) : [];
  checks.push({
    ok: true, info: !rulesName, label: 'Control_Rules sheet (optional)',
    detail: rulesName ? `${adminRules.length} administration criteria loaded` : 'None — only standard controls + user criteria will be applied',
  });

  return {
    sheetNames: wb.SheetNames, glSheet: glName, rows, columns, checks, limitations, adminRules,
    refs: { costCentres, products, costCentreTable },
    policy: { threshold, thresholdSource, autoUserRegex, autoPrefix, directCode, productRuleSource },
  };
}

/**
 * Control_Rules sheet format (one condition per row; rows sharing a Rule_Name are ANDed):
 *   Rule_Name | Field | Operator | Value | Value2 | Priority
 */
function parseRulesSheet(rows) {
  const byName = new Map();
  for (const r of rows) {
    const name = String(r.Rule_Name ?? r.Rule ?? r.Name ?? '').trim();
    const field = String(r.Field ?? r.Column ?? '').trim();
    const operator = String(r.Operator ?? '').trim();
    if (!name || !field || !operator) continue;
    if (!byName.has(name)) byName.set(name, { label: name, logic: 'AND', priority: String(r.Priority || 'MEDIUM').toUpperCase(), conditions: [], source: 'Control_Rules sheet' });
    byName.get(name).conditions.push({ field, operator, value: r.Value ?? null, value2: r.Value2 ?? null });
  }
  return [...byName.values()];
}
