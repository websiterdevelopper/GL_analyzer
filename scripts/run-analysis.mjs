// Command-line run of the same detection engine used by the website.
// Usage:  node scripts/run-analysis.mjs [path/to/workbook.xlsx]
// Prints the workbook check, the control summary and the anomaly register.
import { readFileSync } from 'node:fs';
import { readWorkbook } from '../src/excel.js';
import { analyse, fmtMAD, fmtDate } from '../src/detection.js';
import { cleanLedger } from '../src/cleaning.js';

const file = process.argv[2] || 'Data/Atlasia_Dataset.xlsx';
const ctx = readWorkbook(new Uint8Array(readFileSync(file)));
console.log(`\n=== Workbook check: ${file}`);
ctx.checks.forEach((c) => console.log(`${c.ok ? '✓' : c.info ? '·' : '✗'} ${c.label}: ${c.detail}`));

const clean = cleanLedger(ctx); // preliminary step, identical to the website
console.log(`
=== Data cleaning: ${clean.cellsChanged} cell(s) in ${clean.entriesChanged} entries, ${clean.rowsRemoved} empty row(s) removed; ${clean.check.identical ? 'no coincidence with anomaly criteria (raw and cleaned findings identical)' : `COINCIDES with anomaly criteria: raw ${clean.check.rawFlagged} flagged vs cleaned ${clean.check.cleanFlagged}`}`);
clean.changes.forEach((c) => console.log(`  line ${c.line} ${c.entryId} ${c.column}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}${c.coincides ? '  [coincides: ' + c.coincides.map((d) => d.effect + ' ' + d.control).join('; ') + ']' : ''}`));

const res = analyse(clean.rows, ctx);
console.log(`\n=== Period ${fmtDate(res.period?.from)} – ${fmtDate(res.period?.to)} | ${res.entries.length} entries | ${res.register.length} flagged entries`);
const byP = {};
res.register.forEach((r) => { byP[r.priority] = (byP[r.priority] || 0) + 1; });
console.log('By priority:', byP);

console.log('\n=== Controls');
res.controls.forEach((c) => console.log(`${c.performed ? '' : '[NOT PERFORMED] '}${c.name} | tested ${c.tested} | exceptions ${c.exceptions} | to investigate ${c.requiringInvestigation} | ${c.notes}`));
console.log('\n=== Observations'); res.observations.forEach((o) => console.log('-', o));
console.log('\n=== Limitations'); res.limitations.forEach((o) => console.log('-', o));

console.log('\n=== Register');
for (const r of res.register) {
  const e = r.entry;
  console.log(`\n${r.priority.padEnd(8)} ${e.id} ${fmtDate(e.post)} ${e.account} ${e.cc} ${e.supplier || '—'} ${e.invoice || '—'} ${fmtMAD(e.amount)} [conf ${r.confidence}${r.escalated ? ', escalated' : ''}]`);
  r.findings.forEach((f) => console.log(`   - (${f.priority}) ${f.control}: ${f.evidence}`));
}
