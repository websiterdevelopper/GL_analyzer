// =============================================================================
// detection.js — deterministic General Ledger anomaly detection engine.
//
// Pure functions only (no DOM, no network): the same file runs in the browser
// and in Node (see scripts/run-analysis.mjs). Nothing here depends on specific
// Entry_ID values: every rule is driven by the data, the reference tables and
// the policy extracted from the workbook (see excel.js > extractContext).
// =============================================================================

export const REQUIRED_COLUMNS = [
  'Entry_ID', 'Posting_Date', 'Document_Date', 'Account', 'Account_Name',
  'Cost_Centre', 'Product_ID', 'Supplier', 'Invoice_No', 'Description',
  'Amount', 'Posted_By', 'Approved_By',
];

export const PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const PRIO_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const CONF_RANK = { High: 3, Medium: 2, Low: 1 };

export const CATEGORY = {
  DUP: 'Duplicate entries',
  APPROVAL: 'Approval & authorisation',
  CLASS: 'Classification & cost centre',
  AMOUNT: 'Amount anomaly',
  TIME: 'Temporal anomaly',
  DATA: 'Missing / inconsistent data',
};

export const STATEMENT = {
  POTENTIAL: 'Potential anomaly — further investigation required.',
  UNUSUAL: 'Unusual transaction pattern — no accounting error established.',
};

const DAY = 86400000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ----------------------------------------------------------------------------- helpers

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** Excel serial number, Date, ISO string or dd/mm/yyyy -> UTC midnight Date (or null). */
export function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
  if (typeof v === 'number') return new Date((Math.floor(v) - 25569) * DAY);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return null;
}

export function parseAmount(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = str(v).replace(/[\s  ]|MAD/gi, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  const n = Number(s);
  return isFinite(n) ? n : null;
}

export const isoDate = (d) => (d ? d.toISOString().slice(0, 10) : '');
const monthKey = (d) => (d ? d.toISOString().slice(0, 7) : '');
const daysBetween = (a, b) => Math.round((a - b) / DAY);

export const fmtMAD = (n) =>
  n === null || n === undefined ? '' : new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n) + ' MAD';
export const fmtDate = (d) => (d ? `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}` : '');

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function robustStats(values) {
  const s = [...values].sort((a, b) => a - b);
  const med = quantile(s, 0.5), q1 = quantile(s, 0.25), q3 = quantile(s, 0.75);
  const mad = quantile(s.map((v) => Math.abs(v - med)).sort((a, b) => a - b), 0.5) * 1.4826;
  return { n: s.length, med, q1, q3, iqr: q3 - q1, mad, min: s[0], max: s[s.length - 1] };
}

/** Supplier name key used to spot spelling variants of the same vendor. */
function supplierKey(name) {
  return str(name).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(sa|sarl|sas|ltd|llc|inc|co)\b/g, '').replace(/[^a-z0-9]/g, '').replace(/s$/, '');
}

function levenshteinRatio(a, b) {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

// ----------------------------------------------------------------------------- normalisation

/** Classify the accounting nature of an entry (drives which controls apply). */
function classify(e, policy) {
  if (e.amount !== null && e.amount < 0) return 'credit_note';
  if (/credit\s*note|\bavoir\b/i.test(e.desc)) return 'credit_note';
  // CGNC: 619x = dotations d'exploitation (depreciation/provisions), 617x = charges de personnel.
  if (e.account.startsWith('619') || /depreciation|amortissement/i.test(e.desc)) return 'depreciation';
  if (e.account.startsWith('617') || /payroll|\bpaie\b/i.test(e.supplier)) return 'payroll';
  if (/provision|accrual|adjustment|r[ée]gularisation/i.test(e.desc) && !e.supplier) return 'provision_adjustment';
  if (e.supplier && e.invoice) return 'supplier_invoice';
  return 'other';
}

export const TYPE_LABEL = {
  supplier_invoice: 'Supplier invoice',
  payroll: 'Payroll',
  depreciation: 'Depreciation',
  credit_note: 'Credit note / negative',
  provision_adjustment: 'Provision / adjustment',
  other: 'Other (nature to confirm)',
};

export function normaliseEntries(rows, policy) {
  return rows.map((r, idx) => {
    const e = {
      idx,
      id: str(r.Entry_ID),
      post: toDate(r.Posting_Date),
      doc: toDate(r.Document_Date),
      account: str(r.Account),
      accountName: str(r.Account_Name),
      cc: str(r.Cost_Centre),
      product: str(r.Product_ID),
      supplier: str(r.Supplier),
      invoice: str(r.Invoice_No),
      desc: str(r.Description),
      amount: parseAmount(r.Amount),
      postedBy: str(r.Posted_By),
      approvedBy: str(r.Approved_By),
      raw: r,
    };
    e.isAuto = policy.autoUserRegex.test(e.postedBy);
    e.type = classify(e, policy);
    e.lag = e.post && e.doc ? daysBetween(e.post, e.doc) : null;
    return e;
  });
}

// ----------------------------------------------------------------------------- main entry point

/**
 * Run every control on every entry.
 * @param {object[]} rows   raw General_Ledger rows (objects keyed by column name)
 * @param {object}   ctx    { columns, refs:{costCentres,products}, policy:{threshold,autoUserRegex,directCode,...} }
 */
export function analyse(rows, ctx) {
  const policy = ctx.policy;
  const T = policy.threshold;
  const entries = normaliseEntries(rows, policy);
  const findings = [];
  const controls = [];
  const limitations = [...(ctx.limitations || [])];
  const observations = [];

  const add = (e, f) => findings.push({ entryId: e.id, idx: e.idx, ...f });
  const control = (name, category, tested, before, notes = '', performed = true) => {
    const ex = findings.slice(before);
    ex.forEach((f) => { f.controlIndex = controls.length; }); // traceability: finding -> control definition (UI only)
    controls.push({
      name, category, performed, tested,
      exceptions: new Set(ex.map((f) => f.idx)).size,
      requiringInvestigation: new Set(ex.filter((f) => PRIO_RANK[f.priority] >= 2).map((f) => f.idx)).size,
      notes,
    });
  };
  const manual = entries.filter((e) => !e.isAuto);
  const valid = entries.filter((e) => e.amount !== null);

  // ===================================================================== STEP 1 — data validation
  let b = findings.length;
  const missingCols = REQUIRED_COLUMNS.filter((c) => !ctx.columns.includes(c));
  if (missingCols.length) limitations.push(`Missing required column(s): ${missingCols.join(', ')}. Controls depending on them are reported as not performed.`);
  const extraCols = ctx.columns.filter((c) => !REQUIRED_COLUMNS.includes(c));
  if (extraCols.length) limitations.push(`Additional column(s) found and not used by the standard controls: ${extraCols.join(', ')}. They can be used in user-defined criteria.`);

  const idCount = {};
  entries.forEach((e) => { idCount[e.id] = (idCount[e.id] || 0) + 1; });
  for (const e of entries) {
    const problems = [];
    if (!e.id) problems.push('Entry_ID is empty');
    else if (idCount[e.id] > 1) problems.push(`Entry_ID ${e.id} appears ${idCount[e.id]} times`);
    if (!e.post) problems.push(`Posting_Date missing or unreadable ("${str(e.raw.Posting_Date)}")`);
    if (!e.doc) problems.push(`Document_Date missing or unreadable ("${str(e.raw.Document_Date)}")`);
    if (e.amount === null) problems.push(`Amount missing or not numeric ("${str(e.raw.Amount)}")`);
    if (!e.account) problems.push('Account missing');
    if (!e.cc) problems.push('Cost_Centre missing');
    if (problems.length) add(e, {
      control: 'Data structure & identifier validity', category: CATEGORY.DATA, priority: 'HIGH', confidence: 'High',
      evidence: problems.join('; ') + '.',
      explanation: 'Mandatory accounting fields are missing, duplicated or unreadable; the entry cannot be fully controlled.',
      action: 'Correct the record in the accounting system and confirm the original posting data.',
      docs: ['Accounting system audit trail for this entry'], legit: ['Export or data-entry error'],
    });
  }
  control('Data structure & identifier validity (Entry_ID uniqueness, mandatory fields, date and amount formats)', CATEGORY.DATA, entries.length, b,
    `${Object.values(idCount).filter((c) => c > 1).length} duplicated Entry_ID value(s).`);

  // Reference integrity — cost centres
  b = findings.length;
  if (ctx.refs.costCentres) {
    for (const e of entries) if (e.cc && !ctx.refs.costCentres.has(e.cc)) add(e, {
      control: 'Cost centre exists in Cost_Centres', category: CATEGORY.CLASS, priority: 'HIGH', confidence: 'High',
      evidence: `Cost_Centre "${e.cc}" is not listed in the Cost_Centres reference sheet (${[...ctx.refs.costCentres].join(', ')}).`,
      explanation: 'The cost is charged to a cost centre that does not officially exist, so it escapes responsibility reporting.',
      action: 'Identify the intended cost centre with the poster and reclassify.',
      docs: ['Cost centre master data', 'Supplier invoice'], legit: ['New cost centre not yet added to the reference table'],
    });
    control('Cost centre exists in official Cost_Centres table', CATEGORY.CLASS, entries.length, b);
  } else control('Cost centre exists in official Cost_Centres table', CATEGORY.CLASS, 0, b, 'Cost_Centres sheet not found — control NOT performed.', false);

  // Reference integrity — products + Product_ID consistency with DIRECT
  b = findings.length;
  const D = policy.directCode;
  for (const e of entries) {
    if (e.product && ctx.refs.products && !ctx.refs.products.has(e.product)) add(e, {
      control: 'Product_ID exists in Products', category: CATEGORY.CLASS, priority: 'HIGH', confidence: 'High',
      evidence: `Product_ID "${e.product}" is not in the Products reference sheet.`,
      explanation: 'Direct cost charged to an unknown product; product costing would be misstated.',
      action: 'Confirm the product reference and reclassify.', docs: ['Production order / bill of materials', 'Supplier invoice'],
      legit: ['New product not yet added to the reference table'],
    });
    if (e.cc === D && !e.product) add(e, {
      control: 'Product_ID consistency with DIRECT', category: CATEGORY.CLASS, priority: 'MEDIUM', confidence: 'High',
      evidence: `Cost_Centre = ${D} but Product_ID is empty.`,
      explanation: `${policy.productRuleSource} Without a product, this direct cost cannot be assigned to product cost.`,
      action: 'Obtain the product reference from production and complete the allocation.', docs: ['Production order / bill of materials'],
      legit: ['Direct cost shared by several products (allocation key to confirm)'],
    });
    if (e.cc && e.cc !== D && e.product) add(e, {
      control: 'Product_ID consistency with DIRECT', category: CATEGORY.CLASS, priority: 'MEDIUM', confidence: 'High',
      evidence: `Product_ID "${e.product}" filled on indirect cost centre ${e.cc}.`,
      explanation: `${policy.productRuleSource} A product code on an indirect cost centre suggests a direct cost booked as overhead (or vice-versa).`,
      action: 'Confirm whether this is a direct product cost and reclassify to DIRECT if so.', docs: ['Supplier invoice', 'Production order'],
      legit: ['Product-specific indirect cost tracked for information'],
    });
  }
  control('Product_ID valid and consistent with DIRECT cost centre', CATEGORY.CLASS, entries.length, b,
    ctx.refs.products ? '' : 'Products sheet not found — product existence check NOT performed (consistency check still applied).');

  // Account ↔ Account_Name consistency
  b = findings.length;
  const namesByAcc = {}, accByName = {};
  entries.forEach((e) => {
    (namesByAcc[e.account] ||= {})[e.accountName] = (namesByAcc[e.account][e.accountName] || 0) + 1;
    (accByName[e.accountName] ||= {})[e.account] = (accByName[e.accountName][e.account] || 0) + 1;
  });
  for (const e of entries) {
    const names = namesByAcc[e.account], accs = accByName[e.accountName];
    const nameMinor = Object.keys(names).length > 1 && names[e.accountName] < Math.max(...Object.values(names));
    const accMinor = Object.keys(accs).length > 1 && accs[e.account] < Math.max(...Object.values(accs));
    if (nameMinor || accMinor) add(e, {
      control: 'Account / Account_Name consistency', category: CATEGORY.CLASS, priority: 'MEDIUM', confidence: 'High',
      evidence: nameMinor
        ? `Account ${e.account} is labelled "${e.accountName}" here but usually "${Object.entries(names).sort((a, b) => b[1] - a[1])[0][0]}".`
        : `Label "${e.accountName}" is usually used with account ${Object.entries(accs).sort((a, b) => b[1] - a[1])[0][0]}, not ${e.account}.`,
      explanation: 'The account number and its label disagree: either the account or the label is wrong.',
      action: 'Check the chart of accounts and correct the account or label.', docs: ['Chart of accounts (CGNC)', 'Supplier invoice'],
      legit: ['Chart of accounts label changed during the period'],
    });
  }
  control('Account / Account_Name consistency', CATEGORY.CLASS, entries.length, b);

  // ===================================================================== A — duplicates
  // A1. Same Invoice_No used more than once
  b = findings.length;
  const byInvoice = {};
  entries.filter((e) => e.invoice).forEach((e) => (byInvoice[e.invoice] ||= []).push(e));
  let repeatedRefs = 0, legitRepeats = 0;
  for (const [inv, group] of Object.entries(byInvoice)) {
    if (group.length < 2) continue;
    repeatedRefs++;
    // the "original" is the earliest posting; tie -> automated entry; tie -> first in file
    const sorted = [...group].sort((x, y) => (x.post - y.post) || (y.isAuto - x.isAuto) || (x.idx - y.idx));
    const orig = sorted[0];
    for (const e of sorted.slice(1)) {
      const sameAmt = e.amount !== null && orig.amount !== null && Math.abs(e.amount - orig.amount) < 0.005;
      const reversal = e.amount !== null && orig.amount !== null && Math.abs(e.amount + orig.amount) < 0.005;
      const sameSup = supplierKey(e.supplier) === supplierKey(orig.supplier);
      const exactSup = e.supplier === orig.supplier;
      if (reversal) { legitRepeats++; continue; }
      const evidence = `Invoice_No ${inv} already recorded in ${orig.id} (posted ${fmtDate(orig.post)} by ${orig.postedBy}, ${fmtMAD(orig.amount)}, supplier "${orig.supplier}"). `
        + `This entry: posted ${fmtDate(e.post)} by ${e.postedBy}, ${fmtMAD(e.amount)}, supplier "${e.supplier}", document date ${fmtDate(e.doc)}`
        + (orig.doc && e.doc && isoDate(orig.doc) === isoDate(e.doc) ? ' (same document date)' : '') + '.';
      if (sameAmt && sameSup) {
        const extra = [];
        if (!exactSup) extra.push(`supplier name spelled differently ("${e.supplier}" vs "${orig.supplier}")`);
        if (orig.isAuto !== e.isAuto) extra.push(`one entry is automated (${orig.isAuto ? orig.postedBy : e.postedBy}) and the other manual (${orig.isAuto ? e.postedBy : orig.postedBy})`);
        if (orig.postedBy !== e.postedBy) extra.push('posted by a different user');
        add(e, {
          control: 'Duplicate invoice number', category: CATEGORY.DUP,
          priority: Math.abs(e.amount) >= T || orig.isAuto !== e.isAuto ? 'CRITICAL' : 'HIGH', confidence: 'High',
          evidence: evidence + (extra.length ? ' Additional indicators: ' + extra.join('; ') + '.' : ''),
          explanation: 'Same invoice reference, same supplier and same amount recorded twice under different Entry_IDs: the expense (and possibly the payment) may be duplicated.',
          action: `Compare both postings with the original invoice; if only one invoice exists, reverse ${e.id} and check that it was not paid twice.`,
          docs: e.type === 'payroll' ? ['Payroll register for the month', 'Payroll journal / payslip summary', 'Bank payment file'] : ['Original supplier invoice', 'Purchase order', 'Goods receipt note', 'Supplier statement', 'Payment run report'],
          legit: ['None evident: legitimate instalments or allocations would normally show different amounts, cost centres or descriptions'],
          related: [orig.id],
        });
      } else {
        add(e, {
          control: 'Duplicate invoice number', category: CATEGORY.DUP, priority: 'MEDIUM', confidence: 'Medium',
          evidence,
          explanation: sameSup ? 'Same invoice reference reused for the same supplier with a different amount.' : 'Same invoice reference used by different suppliers.',
          action: 'Check whether this is a split invoice, an instalment or a different document sharing the same reference.',
          docs: ['Both supplier invoices', 'Purchase order'], legit: ['Invoice split across allocations or instalments', 'Different suppliers using similar numbering'],
          related: [orig.id],
        });
      }
    }
  }
  control('Duplicate invoice numbers (same Invoice_No on several entries)', CATEGORY.DUP, entries.filter((e) => e.invoice).length, b,
    `${repeatedRefs} invoice reference(s) used more than once; ${legitRepeats} explained by an exact reversal.`);

  // A2. Same supplier + amount + document date under a different invoice number
  b = findings.length;
  const seenKey = {};
  for (const e of [...valid].sort((x, y) => (x.post - y.post) || (x.idx - y.idx))) {
    if (!e.supplier || e.isAuto || !e.doc) continue;
    const k = `${supplierKey(e.supplier)}|${e.amount.toFixed(2)}|${isoDate(e.doc)}`;
    const orig = seenKey[k];
    if (orig && orig.invoice !== e.invoice) add(e, {
      control: 'Same supplier, amount and document date', category: CATEGORY.DUP, priority: 'HIGH', confidence: 'Medium',
      evidence: `Same supplier ("${e.supplier}"), amount (${fmtMAD(e.amount)}) and document date (${fmtDate(e.doc)}) as ${orig.id}, but invoice ${e.invoice || '(none)'} vs ${orig.invoice || '(none)'}.`,
      explanation: 'Identical economic content under two references is a classic duplicate-posting pattern.',
      action: 'Obtain both invoices and confirm they relate to different deliveries.', docs: ['Both supplier invoices', 'Goods receipt notes', 'Supplier statement'],
      legit: ['Two genuine identical deliveries invoiced the same day'], related: [orig.id],
    });
    else if (!orig) seenKey[k] = e;
  }
  control('Potential duplicates without same invoice number (supplier + amount + document date)', CATEGORY.DUP, manual.filter((e) => e.supplier).length, b);

  // A3. Supplier name variants (vendor master data)
  b = findings.length;
  const supCount = {};
  entries.filter((e) => e.supplier).forEach((e) => { supCount[e.supplier] = (supCount[e.supplier] || 0) + 1; });
  const supNames = Object.keys(supCount);
  const variantOf = {};
  for (let i = 0; i < supNames.length; i++) for (let j = i + 1; j < supNames.length; j++) {
    const a = supNames[i], c = supNames[j], ka = supplierKey(a), kc = supplierKey(c);
    if (ka === kc || (Math.min(ka.length, kc.length) >= 8 && levenshteinRatio(ka, kc) >= 0.88)) {
      const [minor, major] = supCount[a] <= supCount[c] ? [a, c] : [c, a];
      variantOf[minor] = major;
    }
  }
  for (const e of entries) if (variantOf[e.supplier]) add(e, {
    control: 'Supplier name variants', category: CATEGORY.DATA, priority: 'MEDIUM', confidence: 'Medium',
    evidence: `Supplier "${e.supplier}" (${supCount[e.supplier]} entr${supCount[e.supplier] > 1 ? 'ies' : 'y'}) is a near-identical spelling of "${variantOf[e.supplier]}" (${supCount[variantOf[e.supplier]]} entries).`,
    explanation: 'Two vendor names for what appears to be the same supplier weaken duplicate-invoice checks and may indicate a fictitious or duplicated vendor record.',
    action: 'Check the vendor master file (tax ID, bank details) and merge or block the duplicate vendor.', docs: ['Vendor master record (ICE / IF / RIB)', 'Supplier invoice'],
    legit: ['Typing variation of the same supplier name'], related: [],
  });
  control('Supplier name variants (vendor master data)', CATEGORY.DATA, supNames.length, b, `${supNames.length} distinct supplier names checked pairwise.`);

  // ===================================================================== B — approval & authorisation
  b = findings.length;
  const overT = valid.filter((e) => e.amount >= T);
  let exemptAuto = 0;
  for (const e of overT) {
    if (e.approvedBy) continue;
    if (e.isAuto && (e.type === 'payroll' || e.type === 'depreciation')) { exemptAuto++; continue; }
    if (e.type === 'supplier_invoice') add(e, {
      control: `Approval of invoices ≥ ${fmtMAD(T)}`, category: CATEGORY.APPROVAL, priority: 'CRITICAL', confidence: 'High',
      evidence: `Supplier invoice ${e.invoice} from "${e.supplier}" for ${fmtMAD(e.amount)} (≥ ${fmtMAD(T)}) with Approved_By empty; posted by ${e.postedBy}.`,
      explanation: `${policy.thresholdSource} This transaction is demonstrably a supplier invoice and therefore subject to the policy.`,
      action: 'Block payment until a documented approval is obtained; obtain retrospective approval or reverse.', docs: ['Supplier invoice', 'Purchase order', 'Approval record / workflow log', 'Goods receipt note'],
      legit: ['Approval obtained outside the system but not recorded (unknown until verified)'],
    });
    else if (e.type === 'payroll') add(e, {
      control: `Approval of invoices ≥ ${fmtMAD(T)}`, category: CATEGORY.APPROVAL, priority: 'MEDIUM', confidence: 'Medium',
      evidence: `Payroll entry of ${fmtMAD(e.amount)} posted manually by ${e.postedBy} (not by the automated payroll run) with no approver.`,
      explanation: 'The invoice-approval policy does not demonstrably apply to payroll, but payroll is normally booked by the automated run; a manual payroll posting of this size without approval requires confirmation.',
      action: 'Confirm with payroll who requested this manual entry and obtain its approval.', docs: ['Payroll register for the month', 'Manual journal request / approval'],
      legit: ['Manual payroll correction'],
    });
    else add(e, {
      control: `Approval of invoices ≥ ${fmtMAD(T)}`, category: CATEGORY.APPROVAL, priority: 'HIGH', confidence: 'Medium',
      evidence: `${TYPE_LABEL[e.type]} of ${fmtMAD(e.amount)} (≥ ${fmtMAD(T)}) posted manually by ${e.postedBy}; Approved_By empty; Supplier "${e.supplier || '—'}", Invoice_No "${e.invoice || '—'}".`,
      explanation: 'Material manual entry without any approval. Whether it is an "invoice" under the policy cannot be established from the data — its nature requires confirmation.',
      action: 'Obtain the supporting calculation/document and a documented approval before closing; reverse if unsupported.', docs: ['Supporting schedule / calculation', 'Manual journal approval', 'Underlying contract or invoice'],
      legit: ['Legitimate closing adjustment with approval held outside the system (unknown until verified)'],
    });
  }
  control(`Approval of invoices ≥ ${fmtMAD(T)} (Approved_By filled)`, CATEGORY.APPROVAL, overT.length, b,
    `${overT.length} entries ≥ threshold; ${overT.filter((e) => e.approvedBy).length} approved; ${exemptAuto} automated payroll/depreciation entries treated as outside the invoice-approval policy.`);

  // B2. Threshold splitting (several invoices just below the threshold, same supplier, close dates)
  b = findings.length;
  // Each invoice within 15% below the threshold, document dates ≤ 2 days apart, distinct invoice numbers
  // (calibrated so that ordinary purchasing rhythms — several 30-45k invoices a week — are not flagged).
  const cands = manual.filter((e) => e.type === 'supplier_invoice' && !e.approvedBy && e.amount >= 0.85 * T && e.amount < T && e.doc);
  const bySup = {};
  cands.forEach((e) => (bySup[supplierKey(e.supplier) + '|' + e.account + '|' + e.cc] ||= []).push(e));
  const splitDone = new Set();
  for (const grp of Object.values(bySup)) {
    grp.sort((x, y) => x.doc - y.doc);
    for (let i = 0; i < grp.length; i++) {
      const cluster = grp.filter((o) => Math.abs(daysBetween(o.doc, grp[i].doc)) <= 2)
        .filter((o, k, arr) => arr.findIndex((x) => x.invoice === o.invoice) === k); // same invoice twice = duplicate, handled in A1
      const total = cluster.reduce((s, o) => s + o.amount, 0);
      if (cluster.length < 2 || total < T) continue;
      for (const e of cluster) {
        if (splitDone.has(e.idx)) continue;
        splitDone.add(e.idx);
        const others = cluster.filter((o) => o !== e);
        add(e, {
          control: 'Threshold splitting', category: CATEGORY.APPROVAL, priority: 'HIGH', confidence: 'Medium',
          evidence: `${cluster.length} unapproved invoices from "${e.supplier}" on ${e.account}/${e.cc} within 2 days, each below ${fmtMAD(T)} but totalling ${fmtMAD(total)}: ${cluster.map((o) => `${o.id} (${o.invoice}, ${fmtMAD(o.amount)}, ${fmtDate(o.doc)})`).join('; ')}.`,
          explanation: 'Invoices individually just under the approval threshold but together above it is a typical pattern for circumventing the approval policy.',
          action: 'Obtain the purchase order(s); if the purchases form one order, treat them as one invoice and obtain approval.',
          docs: ['Supplier invoices', 'Purchase order(s)', 'Goods receipt notes', 'Supplier quotation'],
          legit: ['Separate genuine orders placed close together'], related: others.map((o) => o.id),
        });
      }
    }
  }
  control('Threshold splitting (same supplier, ≥2 unapproved invoices each 85–100% of threshold, ≤ 2 days apart, total ≥ threshold)', CATEGORY.APPROVAL, cands.length, b);

  // B3. Unusual / potentially unauthorised users
  b = findings.length;
  const userCount = {};
  entries.forEach((e) => { userCount[e.postedBy] = (userCount[e.postedBy] || 0) + 1; });
  const rareLimit = Math.max(3, Math.ceil(entries.length * 0.005));
  for (const e of entries) {
    if (e.isAuto) continue;
    const generic = /(^|[._-])(temp|tmp|test|guest|admin|interim|stagiaire|intern|default|user\d*)([._-]|\d|$)/i.test(e.postedBy);
    const rare = userCount[e.postedBy] <= rareLimit;
    if (!e.postedBy) add(e, {
      control: 'Unusual posting users', category: CATEGORY.APPROVAL, priority: 'HIGH', confidence: 'High',
      evidence: 'Posted_By is empty.', explanation: 'The author of the entry cannot be identified.',
      action: 'Identify the author from the system audit log.', docs: ['System audit log'], legit: ['Export defect'],
    });
    else if (generic || rare) add(e, {
      control: 'Unusual posting users', category: CATEGORY.APPROVAL, priority: generic ? 'HIGH' : 'MEDIUM', confidence: generic ? 'High' : 'Medium',
      evidence: `Posted by "${e.postedBy}"${generic ? ' (generic/temporary account name)' : ''}, who posted only ${userCount[e.postedBy]} of ${entries.length} entries (regular users: ${Object.entries(userCount).filter(([u, c]) => c > rareLimit && !policy.autoUserRegex.test(u)).map(([u]) => u).join(', ')}).`,
      explanation: generic ? 'Generic or temporary accounts are not personally accountable and should not post accounting entries.' : 'Entry booked by a user who rarely posts in the general ledger.',
      action: 'Confirm the identity behind the user account, its access rights and who authorised the entry; review all entries by this user.',
      docs: ['User access list / IT access rights', 'System audit log', 'Supporting document of the entry'],
      legit: ['Temporary staff or new employee with authorised access (unknown until verified)'],
    });
  }
  control('Unusual posting users (generic/temporary accounts, rare posters)', CATEGORY.APPROVAL, manual.length, b,
    `Users: ${Object.entries(userCount).map(([u, c]) => `${u} (${c})`).join(', ')}.`);

  // B4. Segregation of duties & approval patterns
  b = findings.length;
  const approverCount = {};
  entries.filter((e) => e.approvedBy).forEach((e) => { approverCount[e.approvedBy] = (approverCount[e.approvedBy] || 0) + 1; });
  const userKey = (s) => str(s).toLowerCase().replace(/\s*\(.*\)\s*/g, '').trim();
  for (const e of entries) {
    if (e.approvedBy && userKey(e.approvedBy) === userKey(e.postedBy)) add(e, {
      control: 'Segregation of duties (poster ≠ approver)', category: CATEGORY.APPROVAL, priority: 'HIGH', confidence: 'High',
      evidence: `Posted_By "${e.postedBy}" and Approved_By "${e.approvedBy}" are the same person.`,
      explanation: 'Self-approval defeats the purpose of the approval control.', action: 'Obtain independent approval.',
      docs: ['Approval record / workflow log'], legit: ['None for a self-approved entry'],
    });
  }
  const approvedBelow = entries.filter((e) => e.approvedBy && e.amount !== null && e.amount < T).length;
  control('Segregation of duties and approval patterns', CATEGORY.APPROVAL, entries.filter((e) => e.approvedBy).length, b,
    `Approvers: ${Object.entries(approverCount).map(([u, c]) => `${u} (${c})`).join(', ') || 'none'}. ${approvedBelow} approved entries below threshold.`
    + (Object.keys(approverCount).length === 1 ? ' A single approver approves all entries (no back-up / concentration of authority).' : ''));

  // ===================================================================== C — classification & cost centre
  // C1. Rare account × cost centre and supplier × cost centre combinations
  b = findings.length;
  const accCC = {}, accN = {}, supCC = {}, supN = {};
  entries.forEach((e) => {
    accN[e.account] = (accN[e.account] || 0) + 1; accCC[e.account + '|' + e.cc] = (accCC[e.account + '|' + e.cc] || 0) + 1;
    if (e.supplier) { supN[e.supplier] = (supN[e.supplier] || 0) + 1; supCC[e.supplier + '|' + e.cc] = (supCC[e.supplier + '|' + e.cc] || 0) + 1; }
  });
  const usualCC = (prefix, map) => Object.entries(map).filter(([k]) => k.startsWith(prefix + '|')).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, c]) => `${k.split('|')[1]} (${c})`).join(', ');
  for (const e of entries) {
    const reasons = [];
    const ac = accCC[e.account + '|' + e.cc];
    if (accN[e.account] >= 20 && ac <= 2 && ac / accN[e.account] < 0.02) reasons.push(`account ${e.account} (${e.accountName}) is charged to ${e.cc} in only ${ac} of ${accN[e.account]} entries (usual: ${usualCC(e.account, accCC)})`);
    if (e.supplier && supN[e.supplier] >= 10) {
      const sc = supCC[e.supplier + '|' + e.cc];
      if (sc <= 2 && sc / supN[e.supplier] < 0.1) reasons.push(`supplier "${e.supplier}" is charged to ${e.cc} in only ${sc} of ${supN[e.supplier]} entries (usual: ${usualCC(e.supplier, supCC)})`);
    }
    if (reasons.length) add(e, {
      control: 'Unusual account / supplier × cost centre allocation', category: CATEGORY.CLASS, priority: 'MEDIUM', confidence: reasons.length > 1 ? 'High' : 'Medium',
      evidence: reasons.map((r) => r[0].toUpperCase() + r.slice(1)).join('. ') + `. Description: "${e.desc}".`,
      explanation: 'The cost is charged to a cost centre that is almost never used for this type of expense; the allocation may be wrong (cost centre reporting and ABC cost drivers would be distorted). ' + STATEMENT.UNUSUAL,
      action: 'Ask the cost centre manager to confirm the allocation; reclassify if wrong.', docs: ['Supplier invoice', 'Purchase order (requesting department)'],
      legit: ['One-off service genuinely consumed by this cost centre'],
    });
  }
  control('Unusual account × cost centre and supplier × cost centre combinations', CATEGORY.CLASS, entries.length, b,
    'Rarity-based (no explicit mapping exists in the dataset): combinations seen ≤ 2 times and < 2% (account) / < 10% (supplier) of usage.');

  // C2. Non-business / personal expense wording
  b = findings.length;
  const personalRx = /\b(family|famille|personal|private|priv[ée]|weekend|week-end|vacation|vacances|holiday|gift|cadeau|wedding|mariage|birthday|anniversaire)\b/i;
  for (const e of entries) if (personalRx.test(e.desc)) add(e, {
    control: 'Non-business expense wording', category: CATEGORY.CLASS, priority: 'HIGH', confidence: 'Medium',
    evidence: `Description "${e.desc}" contains personal/non-business wording ("${e.desc.match(personalRx)[0]}"); supplier "${e.supplier}", ${fmtMAD(e.amount)}, account ${e.account} ${e.accountName}, posted by ${e.postedBy}, no approver.`,
    explanation: 'The description suggests a private expense charged to the company. The amount may be small, but it signals an expense-control weakness.',
    action: 'Obtain the receipt and the business justification (attendees, purpose); recover the amount from the employee if private.',
    docs: ['Receipt / supplier invoice', 'Expense claim with business purpose and attendees', 'Expense approval'],
    legit: ['Business event described ambiguously (unknown until verified)'],
  });
  control('Non-business / personal expense wording in descriptions', CATEGORY.CLASS, entries.length, b);

  // ===================================================================== D — amounts
  // D1. Statistical outliers vs peer group (account × cost centre × product) and supplier
  b = findings.length;
  const peer = {}, supPeer = {};
  valid.filter((e) => e.amount > 0).forEach((e) => {
    (peer[`${e.account}|${e.cc}|${e.product}`] ||= []).push(e.amount);
    if (e.supplier) (supPeer[supplierKey(e.supplier)] ||= []).push(e.amount);
  });
  const peerStats = {}, supStats = {};
  Object.entries(peer).forEach(([k, v]) => { if (v.length >= 8) peerStats[k] = robustStats(v); });
  Object.entries(supPeer).forEach(([k, v]) => { if (v.length >= 8) supStats[k] = robustStats(v); });
  let testedOut = 0;
  for (const e of valid) {
    if (e.amount <= 0) continue;
    const s = peerStats[`${e.account}|${e.cc}|${e.product}`];
    if (!s) continue;
    testedOut++;
    const z = s.mad > 0 ? (e.amount - s.med) / s.mad : 0;
    const high = e.amount > s.q3 + 3 * s.iqr && z > 5;
    const low = e.amount < s.q1 - 3 * s.iqr && z < -5;
    if (!high && !low) continue;
    const ss = e.supplier ? supStats[supplierKey(e.supplier)] : null;
    const supTxt = ss ? ` Same supplier: median ${fmtMAD(ss.med)} (n=${ss.n}).` : '';
    add(e, {
      control: 'Amount outlier vs peer group', category: CATEGORY.AMOUNT, confidence: 'Low',
      // automated runs (payroll, depreciation) follow volumes/headcount: only extreme deviations become alerts
      priority: e.isAuto ? (Math.abs(z) > 10 ? 'MEDIUM' : 'LOW') : (Math.abs(z) > 10 ? 'HIGH' : 'MEDIUM'),
      evidence: `${fmtMAD(e.amount)} vs peer group ${e.account}/${e.cc}${e.product ? '/' + e.product : ''} (n=${s.n}): median ${fmtMAD(s.med)}, IQR ${fmtMAD(s.q1)}–${fmtMAD(s.q3)}, robust z = ${z.toFixed(1)}.${supTxt}`,
      explanation: `The amount is ${high ? 'far above' : 'far below'} comparable transactions (beyond 3×IQR and |robust z| > 5). ${STATEMENT.UNUSUAL}`,
      action: 'Agree the amount to the source document and obtain an explanation for the deviation.',
      docs: e.type === 'payroll' ? ['Payroll register for the month', 'Headcount / overtime report'] : e.type === 'depreciation' ? ['Fixed asset register / depreciation schedule'] : ['Supplier invoice', 'Purchase order', 'Goods receipt note'],
      legit: ['Volume, price or activity change in the period (unknown until verified)'],
    });
  }
  control('Amount outliers vs peer group (median / IQR / robust z-score)', CATEGORY.AMOUNT, testedOut, b,
    'Peer group = same account × cost centre × product with ≥ 8 entries; flagged if beyond Q1−3×IQR / Q3+3×IQR and |robust z| > 5. Automated-run entries are indicators only unless |z| > 10.');

  // D2. Negative amounts / credit notes
  b = findings.length;
  const negatives = valid.filter((e) => e.amount < 0);
  for (const e of negatives) {
    const match = valid.find((o) => o !== e && supplierKey(o.supplier) === supplierKey(e.supplier) && Math.abs(o.amount + e.amount) < 0.005);
    if (match) continue;
    add(e, {
      control: 'Negative amounts / credit notes', category: CATEGORY.AMOUNT, priority: 'MEDIUM', confidence: 'Medium',
      evidence: `Negative amount ${fmtMAD(e.amount)} ("${e.desc}") from "${e.supplier || '—'}", reference ${e.invoice || '—'}; no original entry of the same supplier with the opposite amount; ${negatives.length} negative entr${negatives.length > 1 ? 'ies' : 'y'} in ${entries.length}.`,
      explanation: `Credit notes are rare in this ledger and this one cannot be matched to an original invoice. ${STATEMENT.UNUSUAL}`,
      action: 'Obtain the supplier credit note and identify the invoice it relates to.', docs: ['Supplier credit note', 'Original supplier invoice', 'Supplier statement'],
      legit: ['Commercial rebate or return credited by the supplier'],
    });
  }
  control('Negative amounts / credit notes without matching original', CATEGORY.AMOUNT, valid.length, b, `${negatives.length} negative amount(s).`);

  // D3. Round amounts and amounts just below threshold (indicators only)
  b = findings.length;
  for (const e of manual) {
    if (e.amount === null) continue;
    if (Math.abs(e.amount) >= 10000 && Math.abs(e.amount) % 1000 === 0) add(e, {
      control: 'Round-number amounts', category: CATEGORY.AMOUNT, priority: 'LOW', confidence: 'Low',
      evidence: `Round amount ${fmtMAD(e.amount)} on a manual entry.`, explanation: 'Round amounts are more frequent in estimates and fabricated entries than in genuine invoices.',
      action: 'Check the supporting document.', docs: ['Supporting document'], legit: ['Contractual flat fee'],
    });
    if (e.amount >= 0.95 * T && e.amount < T && !e.approvedBy && (e.amount % 50 === 0)) add(e, {
      control: 'Amount just below approval threshold', category: CATEGORY.AMOUNT, priority: 'LOW', confidence: 'Low',
      evidence: `${fmtMAD(e.amount)} is within 5% below the ${fmtMAD(T)} approval threshold and is a rounded amount.`,
      explanation: 'Rounded amounts just under the approval threshold may indicate threshold avoidance.',
      action: 'Check the purchase order and quotation.', docs: ['Purchase order', 'Supplier quotation'], legit: ['Genuine price'],
    });
  }
  control('Round-number and just-below-threshold amounts (indicators)', CATEGORY.AMOUNT, manual.length, b, 'Indicators only: on their own they do not create an alert.');

  // ===================================================================== E — temporal
  b = findings.length;
  const lags = entries.filter((e) => e.lag !== null).map((e) => e.lag);
  const lagStats = lags.length ? robustStats(lags) : null;
  for (const e of entries) {
    if (e.lag === null) continue;
    if (e.lag < 0) add(e, {
      control: 'Posting date before document date', category: CATEGORY.TIME, priority: e.lag < -7 ? 'HIGH' : 'MEDIUM', confidence: 'High',
      evidence: `Posted ${fmtDate(e.post)} but document dated ${fmtDate(e.doc)} — ${-e.lag} day(s) before the document existed. Description: "${e.desc}".`,
      explanation: 'An expense cannot normally be booked before the supporting document is issued: either the document date is wrong or the expense was recorded in advance (cut-off risk).',
      action: 'Check the document date on the original invoice and confirm in which period the expense belongs.', docs: ['Supplier invoice (original date)', 'Delivery / service completion evidence'],
      legit: ['Date typing error in Document_Date', 'Pro-forma invoice later replaced'],
    });
    else if (lagStats && e.lag > Math.max(30, lagStats.q3 + 3 * lagStats.iqr)) add(e, {
      control: 'Unusual posting delay', category: CATEGORY.TIME, priority: 'MEDIUM', confidence: 'Medium',
      evidence: `Posted ${e.lag} days after the document date (median delay ${lagStats.med} days).`,
      explanation: 'Late posting may mean the expense belongs to an earlier period (cut-off) or was held outside the approval flow.',
      action: 'Confirm why the document was booked late and whether the prior period needed an accrual.', docs: ['Supplier invoice', 'Mail receipt stamp'],
      legit: ['Invoice received late from the supplier'],
    });
  }
  control('Posting vs document date (negative or excessive delay)', CATEGORY.TIME, lags.length, b,
    lagStats ? `Delay (days): median ${lagStats.med}, max ${lagStats.max}, min ${lagStats.min}.` : 'Dates unavailable.');

  // E2. Description period vs document/posting period
  b = findings.length;
  let testedPeriod = 0;
  for (const e of entries) {
    const m = e.desc.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(20\d\d)\b/i);
    if (!m || !e.post) continue;
    testedPeriod++;
    const descMonth = `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`;
    if (descMonth !== monthKey(e.post) && descMonth !== monthKey(e.doc)) add(e, {
      control: 'Description period vs posting period', category: CATEGORY.TIME, priority: 'MEDIUM', confidence: 'Medium',
      evidence: `Description refers to ${m[1]} ${m[2]} but the entry is posted in ${monthKey(e.post)} with document date ${isoDate(e.doc)}.`,
      explanation: 'The expense may be recorded in the wrong accounting period.', action: 'Confirm the service period and accrue/defer if needed.',
      docs: ['Supplier invoice (service period)'], legit: ['Late invoice for a prior period'],
    });
  }
  control('Description period vs posting/document period', CATEGORY.TIME, testedPeriod, b);

  // E3. Year-end manual entries without supporting references + weekend postings (indicator)
  b = findings.length;
  for (const e of manual) {
    if (!e.post) continue;
    const yearEnd = e.post.getUTCMonth() === 11 && e.post.getUTCDate() >= 28;
    if (yearEnd && (!e.supplier || !e.invoice)) add(e, {
      control: 'Year-end manual entries', category: CATEGORY.TIME, priority: 'MEDIUM', confidence: 'Medium',
      evidence: `Manual entry posted ${fmtDate(e.post)} (year-end closing) by ${e.postedBy}, ${fmtMAD(e.amount)}, "${e.desc}", without ${!e.supplier ? 'supplier' : ''}${!e.supplier && !e.invoice ? ' and ' : ''}${!e.invoice ? 'document reference' : ''}.`,
      explanation: 'Manual year-end entries without external evidence are a key risk area for earnings management. Closing entries are not suspicious in themselves; the lack of support is.',
      action: 'Obtain the supporting calculation and approval for this closing entry.', docs: ['Supporting schedule for provisions/accruals', 'Closing journal approval'],
      legit: ['Normal year-end accrual or provision with a supporting schedule'],
    });
    const wd = e.post.getUTCDay();
    if (wd === 0 || wd === 6) add(e, {
      control: 'Weekend postings', category: CATEGORY.TIME, priority: 'LOW', confidence: 'Low',
      evidence: `Manual entry posted on a ${WEEKDAYS[wd]} (${fmtDate(e.post)}).`, explanation: 'Postings outside business days are rare in this ledger.',
      action: 'Check the system log for the posting session.', docs: ['System audit log'], legit: ['Closing-period overtime'],
    });
  }
  control('Year-end manual entries and weekend postings', CATEGORY.TIME, manual.length, b);

  // E4. Posting concentration by date (observation only)
  const perDay = {};
  entries.filter((e) => e.post).forEach((e) => { perDay[isoDate(e.post)] = (perDay[isoDate(e.post)] || 0) + 1; });
  const dayStats = robustStats(Object.values(perDay));
  const peaks = Object.entries(perDay).filter(([, c]) => c > dayStats.q3 + 3 * dayStats.iqr);
  const isMonthEnd = (iso) => { const d = new Date(iso); const n = new Date(d.getTime() + DAY); return n.getUTCMonth() !== d.getUTCMonth() || entries.some((e) => e.isAuto && isoDate(e.post) === iso); };
  const unusualPeaks = peaks.filter(([d]) => !isMonthEnd(d));
  observations.push(`Posting concentration: ${peaks.length} day(s) with an unusually high number of postings; ${peaks.length - unusualPeaks.length} of them are month-end closing days with automated payroll/depreciation runs (normal closing pattern)`
    + (unusualPeaks.length ? `; non-closing peak days: ${unusualPeaks.map(([d, c]) => `${d} (${c})`).join(', ')}.` : '.'));

  // ===================================================================== F — missing information
  b = findings.length;
  for (const e of manual) {
    const missing = [];
    if (!e.invoice) missing.push('Invoice_No');
    if (!e.supplier && e.type !== 'payroll') missing.push('Supplier');
    if (missing.length) add(e, {
      control: 'Missing supplier / document reference', category: CATEGORY.DATA, priority: 'MEDIUM', confidence: 'High',
      evidence: `Manual entry (${fmtMAD(e.amount)}, "${e.desc}", posted by ${e.postedBy}) with empty ${missing.join(' and ')}.`,
      explanation: 'A manual entry without supplier or document reference cannot be traced to external evidence.',
      action: 'Obtain the supporting document and complete the missing fields.', docs: ['Supporting document', 'Manual journal approval'],
      legit: ['Internal adjustment documented outside the ledger'],
    });
    if (e.desc.replace(/[^a-z]/gi, '').length < 10 || !/\s/.test(e.desc)) add(e, {
      control: 'Vague description', category: CATEGORY.DATA, priority: 'LOW', confidence: 'Low',
      evidence: `Description "${e.desc}" is too generic to identify what was purchased.`, explanation: 'Generic descriptions hinder review.',
      action: 'Ask the poster for a precise description.', docs: ['Supplier invoice'], legit: ['Short description convention'],
    });
  }
  const autoMissing = entries.filter((e) => e.isAuto && (!e.supplier || !e.invoice)).length;
  control('Missing supplier / invoice / vague description on manual entries', CATEGORY.DATA, manual.length, b,
    `${autoMissing} automated entries with missing supplier/invoice not treated as exceptions (normal for automated runs).`);

  // F2. Single-use suppliers (indicator)
  b = findings.length;
  for (const e of manual) if (e.supplier && supCount[e.supplier] === 1 && !variantOf[e.supplier]) add(e, {
    control: 'Single-use supplier', category: CATEGORY.DATA, priority: 'LOW', confidence: 'Low',
    evidence: `"${e.supplier}" appears only once in the ledger.`, explanation: 'One-off suppliers are not covered by usual purchasing relationships.',
    action: 'Check the vendor record was created through the normal procedure.', docs: ['Vendor master record'], legit: ['Occasional supplier'],
  });
  control('Single-use suppliers (indicator)', CATEGORY.DATA, supNames.length, b);

  // ===================================================================== assemble register
  const register = buildRegister(findings, entries);
  const dates = entries.filter((e) => e.post).map((e) => e.post);
  const period = dates.length ? { from: new Date(Math.min(...dates)), to: new Date(Math.max(...dates)) } : null;
  const typeCounts = {};
  entries.forEach((e) => { typeCounts[e.type] = (typeCounts[e.type] || 0) + 1; });

  return { entries, findings, register, controls, limitations, observations, period, typeCounts, policy, refs: ctx.refs };
}

// ----------------------------------------------------------------------------- per-entry aggregation

function buildRegister(findings, entries) {
  const byEntry = new Map();
  findings.forEach((f) => { if (!byEntry.has(f.idx)) byEntry.set(f.idx, []); byEntry.get(f.idx).push(f); });
  const out = [];
  for (const [idx, fs] of byEntry) {
    const e = entries[idx];
    const strong = fs.filter((f) => PRIO_RANK[f.priority] >= 2);
    const indicators = fs.filter((f) => f.priority === 'LOW');
    // An isolated weak indicator is an observation, not an alert.
    if (!strong.length && indicators.length < 2) continue;
    let rank = Math.max(...fs.map((f) => PRIO_RANK[f.priority]));
    const strongCats = new Set(strong.map((f) => f.category)).size;
    const escalated = rank < 4 && (strongCats >= 3 || (strongCats >= 2 && indicators.length >= 2));
    if (escalated) rank++;
    const priority = Object.keys(PRIO_RANK).find((k) => PRIO_RANK[k] === rank);
    const main = [...fs].sort((a, c) => PRIO_RANK[c.priority] - PRIO_RANK[a.priority] || CONF_RANK[c.confidence] - CONF_RANK[a.confidence]);
    const confidence = main[0].confidence;
    out.push({
      entry: e,
      priority,
      confidence,
      escalated,
      categories: [...new Set(main.map((f) => f.category))],
      controls: [...new Set(main.map((f) => f.control))],
      findings: main,
      evidence: main.map((f) => `[${f.control}] ${f.evidence}`).join(' | '),
      explanation: main[0].explanation + (escalated ? ` Priority raised one level: ${strongCats} independent anomaly categories${indicators.length ? ` and ${indicators.length} additional indicator(s)` : ''} on the same entry.` : ''),
      statement: CONF_RANK[confidence] >= 2 ? STATEMENT.POTENTIAL : STATEMENT.UNUSUAL,
      action: [...new Set(main.filter((f) => PRIO_RANK[f.priority] >= 2 || !strong.length).map((f) => f.action))].join(' '),
      docs: [...new Set(main.flatMap((f) => f.docs || []))],
      legit: [...new Set(main.flatMap((f) => f.legit || []))],
      related: [...new Set(main.flatMap((f) => f.related || []))],
    });
  }
  out.sort((a, c) => PRIO_RANK[c.priority] - PRIO_RANK[a.priority] || Math.abs(c.entry.amount || 0) - Math.abs(a.entry.amount || 0));
  return out;
}
