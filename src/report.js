// =============================================================================
// report.js — builds the 5 required report sections (instructions § 5) once,
// then renders them to Excel (.xlsx via SheetJS) or Word (.doc = HTML that Word opens).
// =============================================================================
import * as XLSX from 'xlsx';
import { PRIORITIES, fmtMAD, fmtDate, isoDate, toDate } from './detection.js';
import { describeCriterion } from './rules.js';

const RECOMMENDATIONS = [
  { match: /Duplicate invoice|Same supplier, amount/, text: 'Activate a blocking duplicate-invoice check in the accounting system (same supplier tax ID + invoice number, and same supplier + amount + document date) before posting and before each payment run.' },
  { match: /Supplier name variants|Single-use supplier/, text: 'Clean the vendor master file: merge spelling variants, make the supplier tax ID (ICE) mandatory and unique, and restrict vendor creation to one authorised person with a second-person validation.' },
  { match: /Approval of invoices/, text: 'Enforce the ≥ threshold approval as a system workflow (no posting/payment of an invoice ≥ threshold without Approved_By) and require approval for any material manual journal entry, including provisions and payroll corrections.' },
  { match: /Threshold splitting|just below approval/, text: 'Monitor cumulative invoices per supplier over short periods (e.g. 7 days) against the approval threshold, and link every invoice to a purchase order so that split orders are visible.' },
  { match: /Unusual posting users|Segregation/, text: 'Review ledger access rights: disable generic/temporary accounts (e.g. temp.*), require named users, and review monthly the list of users who posted entries.' },
  { match: /cost centre allocation|Cost centre exists|Product_ID/, text: 'Introduce automated validation of account × cost centre combinations (allowed-combination table maintained by management control), with a warning on combinations never used before.' },
  { match: /Non-business expense/, text: 'Require an expense claim with business purpose and attendees for restaurant/travel costs, approved by the line manager, and perform a monthly review of travel & entertainment entries.' },
  { match: /Amount outlier/, text: 'Add a monthly analytical review of each account × cost centre against its median: deviations beyond the agreed tolerance must be explained by the cost centre manager before closing.' },
  { match: /Posting date before|posting delay|Description period/, text: 'Block postings whose posting date precedes the document date and review late invoices at each closing for cut-off (accruals).' },
  { match: /Year-end manual|Weekend/, text: 'Require a supporting schedule and controller approval for every manual closing entry (provisions, accruals) and review all manual entries posted in the last days of the financial year.' },
  { match: /Missing supplier|Vague description|Data structure/, text: 'Make Supplier, Invoice_No and a meaningful description mandatory for manual entries (system-enforced mandatory fields).' },
  { match: /Negative amounts/, text: 'Require every credit note to reference the original invoice number so that it can be matched automatically.' },
];

/** Build the report model shared by the UI and the exports. */
export function buildReport(res, userResults = []) {
  const reg = res.register;
  const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, reg.filter((r) => r.priority === p).length]));
  const byCategory = {};
  reg.forEach((r) => r.categories.forEach((c) => { byCategory[c] = (byCategory[c] || 0) + 1; }));
  const flaggedAmount = reg.reduce((s, r) => s + Math.abs(r.entry.amount || 0), 0);

  // Recommendations, ordered by the most severe alert they address
  const rank = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
  const recs = RECOMMENDATIONS.map((rec) => {
    const hits = reg.filter((r) => r.controls.some((c) => rec.match.test(c)));
    return { ...rec, count: hits.length, top: Math.max(0, ...hits.map((r) => rank[r.priority])), ids: hits.slice(0, 6).map((r) => r.entry.id) };
  }).filter((r) => r.count).sort((a, b) => b.top - a.top || b.count - a.count);
  const singleApprover = res.controls.find((c) => /single approver/.test(c.notes));
  if (singleApprover) recs.push({ text: 'All approvals are given by a single person: formalise a delegation of authority with a back-up approver, and have that approver\'s own entries reviewed by the CFO.', count: 0, top: 1, ids: [] });

  return {
    generatedAt: new Date(),
    summary: {
      entries: res.entries.length,
      period: res.period ? `${fmtDate(res.period.from)} – ${fmtDate(res.period.to)}` : 'unknown',
      flagged: reg.length,
      byPriority,
      byCategory,
      flaggedAmount,
      threshold: res.policy.threshold,
      thresholdSource: res.policy.thresholdSource,
      limitations: [
        ...res.limitations,
        'Statistical and rarity tests compare entries with this file only; a pattern that is constant across the whole file cannot be detected as unusual.',
        'No source documents (invoices, purchase orders, approvals outside the system) were available: every alert requires verification and is not, by itself, evidence of error or fraud.',
        'The flagged amount is the gross amount of flagged entries, not an estimate of financial exposure.',
      ],
      observations: res.observations,
    },
    register: reg,
    detailed: reg.filter((r) => r.priority === 'CRITICAL' || r.priority === 'HIGH'),
    controls: res.controls,
    recommendations: recs,
    userResults,
  };
}

// ----------------------------------------------------------------------------- register rows
export function registerRow(r) {
  const e = r.entry;
  return {
    Entry_ID: e.id,
    Posting_Date: isoDate(e.post),
    Account: e.account,
    Cost_Centre: e.cc,
    Supplier: e.supplier,
    Invoice_No: e.invoice,
    Amount: e.amount,
    Anomaly_Category: r.categories.join('; '),
    Priority: r.priority,
    Evidence: r.evidence,
    Explanation: `${r.explanation} ${r.statement}`,
    Confidence: r.confidence,
    Recommended_Action: r.action,
    Related_Entries: r.related.join(', '),
  };
}

// ----------------------------------------------------------------------------- Excel
export function exportExcel(rep, fileName = 'GL_anomaly_report.xlsx') {
  const wb = XLSX.utils.book_new();
  const s = rep.summary;
  const summaryRows = [
    ['GENERAL LEDGER ANOMALY REPORT — Atlasia Home Appliances SA'],
    ['Generated', rep.generatedAt.toLocaleString('fr-FR')],
    [],
    ['Total entries analysed', s.entries],
    ['Period covered (posting dates)', s.period],
    ['Unique suspicious entries (alerts)', s.flagged],
    ...PRIORITIES.map((p) => [`  ${p}`, s.byPriority[p]]),
    ['Gross amount of flagged entries (MAD) — not an exposure estimate', s.flaggedAmount],
    ['Approval policy applied', s.thresholdSource],
    [],
    ['Main anomaly categories', 'Entries'],
    ...Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]),
    [],
    ['Observations'], ...s.observations.map((o) => [o]),
    [],
    ['Limitations'], ...s.limitations.map((l) => [l]),
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(summaryRows);
  ws1['!cols'] = [{ wch: 60 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, ws1, '1_Executive_Summary');

  const ws2 = XLSX.utils.json_to_sheet(rep.register.map(registerRow));
  ws2['!cols'] = [10, 12, 8, 9, 26, 16, 14, 30, 10, 90, 70, 10, 70, 18].map((w) => ({ wch: w }));
  ws2['!autofilter'] = { ref: ws2['!ref'] };
  XLSX.utils.book_append_sheet(wb, ws2, '2_Anomaly_Register');

  const ws3 = XLSX.utils.json_to_sheet(rep.detailed.map((r) => ({
    Entry_ID: r.entry.id,
    Priority: r.priority,
    Transaction: txSummary(r.entry),
    Controls_Applied: r.controls.join('; '),
    Why_Suspicious: r.findings.map((f) => `${f.evidence} ${f.explanation}`).join(' | '),
    Possible_Legitimate_Explanations: r.legit.join('; '),
    Documents_To_Request: r.docs.join('; '),
    Action_Before_Closing: r.action,
  })));
  ws3['!cols'] = [10, 10, 70, 40, 100, 50, 50, 70].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws3, '3_Detailed_Investigation');

  const ws4 = XLSX.utils.json_to_sheet(rep.controls.map((c) => ({
    Control: c.name, Category: c.category, Performed: c.performed ? 'Yes' : 'NO — data unavailable',
    Entries_Tested: c.tested, Exceptions: c.exceptions, Requiring_Investigation: c.requiringInvestigation, Observations: c.notes,
  })));
  ws4['!cols'] = [70, 28, 12, 14, 12, 22, 90].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws4, '4_Control_Summary');

  const ws5 = XLSX.utils.aoa_to_sheet([['#', 'Recommendation', 'Alerts addressed', 'Example entries'],
    ...rep.recommendations.map((r, i) => [i + 1, r.text, r.count, r.ids.join(', ')])]);
  ws5['!cols'] = [{ wch: 4 }, { wch: 120 }, { wch: 16 }, { wch: 50 }];
  XLSX.utils.book_append_sheet(wb, ws5, '5_Recommendations');

  if (rep.userResults.length) {
    const rows = [];
    rep.userResults.forEach((u) => u.matches.forEach((e) => rows.push({
      Criterion: u.criterion.label, Source: u.criterion.source, Condition: describeCriterion(u.criterion), Priority: u.criterion.priority,
      Entry_ID: e.id, Posting_Date: isoDate(e.post), Account: e.account, Cost_Centre: e.cc, Supplier: e.supplier, Invoice_No: e.invoice,
      Amount: e.amount, Description: e.desc, Posted_By: e.postedBy, Approved_By: e.approvedBy, Also_In_Standard_Register: e.flagged ? 'Yes' : 'No',
    })));
    const ws6 = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([['No entry matched the user-defined criteria.']]);
    XLSX.utils.book_append_sheet(wb, ws6, '6_User_Criteria');
  }
  if (rep.cleaning) {
    const ws7 = XLSX.utils.aoa_to_sheet(cleaningAoa(rep.cleaning));
    ws7['!cols'] = [8, 14, 18, 40, 40, 34, 90].map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws7, '7_Data_Cleaning');
  }
  XLSX.writeFile(wb, fileName);
}

const txSummary = (e) => `${e.id} | posted ${fmtDate(e.post)} (document ${fmtDate(e.doc)}) | ${e.account} ${e.accountName} | ${e.cc}${e.product ? ' / ' + e.product : ''} | ${e.supplier || 'no supplier'} | ${e.invoice || 'no invoice no.'} | "${e.desc}" | ${fmtMAD(e.amount)} | posted by ${e.postedBy} | approved by ${e.approvedBy || '—'}`;

// ----------------------------------------------------------------------------- data cleaning
const coincideText = (c) => (c.coincides?.length ? 'YES — ' + c.coincides.map((d) => `${d.effect === 'removed' ? 'alert removed' : 'alert added'}: ${d.control}`).join('; ') : 'No');
export function cleaningVerdict(cl) {
  const ch = cl.check;
  return ch.identical
    ? `No cleaning change coincides with an anomaly criterion: the controls give identical findings on raw and cleaned data (${ch.rawFlagged} flagged entries).`
    : `Cleaning coincides with anomaly criteria for ${ch.entriesCoinciding} entr${ch.entriesCoinciding === 1 ? 'y' : 'ies'}${ch.indirect.length ? ` (and ${ch.indirect.length} indirect effect(s) on statistical controls)` : ''}: ${ch.rawFlagged} entries flagged on raw data, ${ch.cleanFlagged} on cleaned data`
      + `${ch.alertsRemoved.length ? `; no longer flagged after cleaning: ${ch.alertsRemoved.map((x) => String(x).trim() || 'empty row').join(', ')}` : ''}${ch.alertsAdded.length ? `; flagged only after cleaning: ${ch.alertsAdded.join(', ')}` : ''}.`;
}
function cleaningAoa(cl) {
  return [
    ['PRELIMINARY STEP — DATA CLEANING (format standardisation before the anomaly analysis)'],
    [`${cl.cellsChanged} cell(s) cleaned in ${cl.entriesChanged} entr${cl.entriesChanged === 1 ? 'y' : 'ies'}; ${cl.rowsRemoved} empty row(s) removed; ${cl.rows.length} entries analysed.`],
    [cleaningVerdict(cl)],
    [],
    ['Rule', 'Changes', 'What is done'],
    ...cl.rules.map((r) => [r.name, r.count, r.description]),
    [],
    ['Not cleaned on purpose (anomaly criteria)', 'Found', 'Detail', 'Left to the control'],
    ...cl.kept.map((k) => [k.name, k.count ?? '', k.detail, k.control]),
    [],
    ['Line', 'Entry_ID', 'Column', 'Original value', 'Cleaned value', 'Rule', 'Coincides with an anomaly criterion'],
    ...cl.changes.map((c) => [c.line, c.entryId, c.column, c.before, c.after, c.rules.map((k) => cl.rules.find((r) => r.key === k).name).join(', '), coincideText(c)]),
    ...(cl.check.indirect.length ? [[], ['Indirect effects (statistical peer groups changed)'], ...cl.check.indirect.map((d) => ['', d.entryId, '', '', '', '', `${d.effect === 'removed' ? 'alert removed' : 'alert added'}: ${d.control}`])] : []),
  ];
}

/** Download the cleaned General_Ledger (+ cleaning log) as an Excel workbook. */
export function exportCleanedLedger(cl, columns, fileName = 'General_Ledger_cleaned.xlsx') {
  const wb = XLSX.utils.book_new();
  const dateCols = ['Posting_Date', 'Document_Date'];
  const rows = cl.rows.map((r) => Object.fromEntries(columns.map((c) => [c, dateCols.includes(c) && toDate(r[c]) ? isoDate(toDate(r[c])) : r[c]])));
  const ws1 = XLSX.utils.json_to_sheet(rows, { header: columns });
  ws1['!autofilter'] = { ref: ws1['!ref'] };
  XLSX.utils.book_append_sheet(wb, ws1, 'General_Ledger_Cleaned');
  const ws2 = XLSX.utils.aoa_to_sheet(cleaningAoa(cl));
  ws2['!cols'] = [8, 14, 18, 40, 40, 34, 90].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws2, 'Cleaning_Log');
  XLSX.writeFile(wb, fileName);
}

// ----------------------------------------------------------------------------- Word
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function exportWord(rep, fileName = 'GL_anomaly_report.doc') {
  const s = rep.summary;
  const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>GL anomaly report</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>
 @page Section1 { size: 841.9pt 595.3pt; mso-page-orientation: landscape; margin: 1.5cm; } div.Section1 { page: Section1; }
 body { font-family: Calibri, Arial, sans-serif; font-size: 10pt; } h1 { font-size: 18pt; color: #1f3a5f; } h2 { font-size: 14pt; color: #1f3a5f; border-bottom: 1px solid #1f3a5f; margin-top: 18pt; } h3 { font-size: 11pt; margin-bottom: 2pt; }
 table { border-collapse: collapse; width: 100%; margin: 6pt 0; } th, td { border: 1px solid #999; padding: 3pt; vertical-align: top; font-size: 8.5pt; } th { background: #dde4ee; }
 .CRITICAL { color: #b00020; font-weight: bold; } .HIGH { color: #c25e00; font-weight: bold; } p.small { font-size: 8.5pt; color: #444; }
</style></head><body><div class="Section1">
<h1>General Ledger Anomaly Report — Atlasia Home Appliances SA</h1>
<p class="small">Generated ${esc(rep.generatedAt.toLocaleString('fr-FR'))} by GL Anomaly Analyzer (deterministic controls). Investigation-support document: alerts are not conclusions of error or fraud.</p>

${rep.cleaning ? `<h2>Preliminary step — Data cleaning</h2>
<p>Before the analysis, values were standardised in format only (spaces, numbers and dates stored as text, letter case of codes and user IDs, empty rows). Missing values, duplicates, supplier variants, negative amounts and unreadable values were deliberately <b>not</b> cleaned: they are anomaly criteria and are left to the controls.</p>
<p><b>${esc(rep.cleaning.cellsChanged)} cell(s) cleaned in ${esc(rep.cleaning.entriesChanged)} entr${rep.cleaning.entriesChanged === 1 ? 'y' : 'ies'}, ${esc(rep.cleaning.rowsRemoved)} empty row(s) removed.</b> ${esc(cleaningVerdict(rep.cleaning))}</p>
${table(['Rule', 'Changes', 'What is done'], rep.cleaning.rules.map((r) => [r.name, r.count, r.description]))}
${rep.cleaning.changes.length ? table(['Line', 'Entry_ID', 'Column', 'Original value', 'Cleaned value', 'Coincides with an anomaly criterion'], rep.cleaning.changes.slice(0, 200).map((c) => [c.line, c.entryId, c.column, c.before, c.after, coincideText(c)])) : ''}
${rep.cleaning.changes.length > 200 ? `<p class="small">First 200 of ${rep.cleaning.changes.length} changes — see sheet 7_Data_Cleaning of the Excel report.</p>` : ''}` : ''}

<h2>Section 1 — Executive summary</h2>
${table(['Item', 'Value'], [
    ['Total entries analysed', s.entries], ['Period covered (posting dates)', s.period], ['Unique suspicious entries', s.flagged],
    ['Alerts by priority', PRIORITIES.map((p) => `${p}: ${s.byPriority[p]}`).join(' · ')],
    ['Main categories', Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`).join('; ')],
    ['Gross amount of flagged entries', `${fmtMAD(s.flaggedAmount)} — not an estimate of financial exposure`],
    ['Approval policy applied', s.thresholdSource]])}
<h3>Observations</h3><ul>${s.observations.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>
<h3>Limitations</h3><ul>${s.limitations.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>

<h2>Section 2 — Anomaly register</h2>
${table(['Entry_ID', 'Posting_Date', 'Account', 'Cost_Centre', 'Supplier', 'Invoice_No', 'Amount (MAD)', 'Anomaly_Category', 'Priority', 'Evidence', 'Explanation', 'Confidence', 'Recommended_Action'],
    rep.register.map((r) => { const x = registerRow(r); return [x.Entry_ID, fmtDate(r.entry.post), x.Account, x.Cost_Centre, x.Supplier, x.Invoice_No, fmtMAD(x.Amount), x.Anomaly_Category, x.Priority, x.Evidence, x.Explanation, x.Confidence, x.Recommended_Action]; }))
    .replace(/<td>(CRITICAL|HIGH)<\/td>/g, '<td class="$1">$1</td>')}

<h2>Section 3 — Detailed investigation (Critical and High)</h2>
${rep.detailed.map((r) => `<h3><span class="${r.priority}">${r.priority}</span> — ${esc(r.entry.id)} — ${esc(r.categories.join(', '))}</h3>
<p><b>Transaction:</b> ${esc(txSummary(r.entry))}</p>
<p><b>Control / comparison used:</b> ${esc(r.controls.join('; '))}</p>
<p><b>Why it is suspicious:</b></p><ul>${r.findings.map((f) => `<li>${esc(f.evidence)} ${esc(f.explanation)}</li>`).join('')}</ul>
<p><b>Possible legitimate explanations:</b> ${esc(r.legit.join('; '))}</p>
<p><b>Documents to request:</b> ${esc(r.docs.join('; '))}</p>
<p><b>Action required before closing:</b> ${esc(r.action)}</p>
<p class="small">${esc(r.statement)}${r.related.length ? ' Related entries: ' + esc(r.related.join(', ')) : ''}</p>`).join('')}

<h2>Section 4 — Control and data quality summary</h2>
${table(['Control', 'Category', 'Performed', 'Tested', 'Exceptions', 'Requiring investigation', 'Main observations'],
    rep.controls.map((c) => [c.name, c.category, c.performed ? 'Yes' : 'NO — data unavailable', c.tested, c.exceptions, c.requiringInvestigation, c.notes]))}
<p class="small">An entry triggering several controls is counted once in the executive summary (${s.flagged} unique entries). "Exceptions" include weak indicators (round amounts, weekend postings, single-use suppliers) that do not by themselves create an alert.</p>

<h2>Section 5 — Recommendations</h2>
<ol>${rep.recommendations.map((r) => `<li>${esc(r.text)}${r.count ? ` <span class="small">(${r.count} alert(s), e.g. ${esc(r.ids.join(', '))})</span>` : ''}</li>`).join('')}</ol>

${rep.userResults.length ? `<h2>Appendix — User-defined criteria</h2>${rep.userResults.map((u) => `<h3>${esc(u.criterion.label)} — ${u.matches.length} match(es)</h3>
<p class="small">Source: ${esc(u.criterion.source)} · Condition: ${esc(describeCriterion(u.criterion))} · Priority: ${esc(u.criterion.priority)}</p>
${u.matches.length ? table(['Entry_ID', 'Posting_Date', 'Account', 'Cost_Centre', 'Supplier', 'Invoice_No', 'Amount', 'Description', 'Posted_By'],
    u.matches.slice(0, 300).map((e) => [e.id, fmtDate(e.post), e.account, e.cc, e.supplier, e.invoice, fmtMAD(e.amount), e.desc, e.postedBy])) : ''}
${u.matches.length > 300 ? `<p class="small">First 300 of ${u.matches.length} shown — see the Excel report for the full list.</p>` : ''}`).join('')}` : ''}
</div></body></html>`;
  download(new Blob(['﻿', html], { type: 'application/msword' }), fileName);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
