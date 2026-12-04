// reports.js — report preview (same model as the exports: report.buildReport) and Excel / Word downloads.
import { PRIORITIES, fmtDate } from '../detection.js';
import { describeCriterion } from '../rules.js';
import { exportExcel, exportWord, cleaningVerdict } from '../report.js';
import { state, report } from '../session.js';
import { showInRegister } from '../nav.js';
import { esc, icon, int, amt, pct, badge, plural, toast } from '../ui.js';
import { prioritySplit } from '../charts.js';
import { openEntry } from './drawer.js';

export function mount(el) {
  if (!state.res) {
    el.innerHTML = `<div class="page-head"><div><h2>Reports</h2><p>Excel and Word reports of the analysis.</p></div></div>
      <section class="card"><div class="empty"><div class="ic">${icon('report', 20)}</div><h3>No analysis to report</h3>
      <p>Reports are generated from an analysed ledger. Import the workbook and run the analysis first.</p><a class="btn primary" href="#/ledger">${icon('upload', 15)}Go to Ledger Analysis</a></div></section>`;
    return;
  }
  const rep = report();
  const s = rep.summary;
  const cats = Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]);
  const notPerformed = rep.controls.filter((c) => !c.performed);
  const uc = rep.userResults;

  el.innerHTML = `
  <div class="page-head">
    <div><h2>Reports</h2><p>Preview of the anomaly report for <b>${esc(state.file.name)}</b>. The downloads contain exactly these sections, generated from the current analysis${uc.length ? ` and ${plural(uc.length, 'custom criterion', 'custom criteria')}` : ''}.</p></div>
  </div>

  <div class="grid-2" style="margin-bottom:16px">
    <section class="card export-card">
      <span class="fi x">${icon('sheet', 20)}</span>
      <div><h3>Excel workbook</h3><p>Filterable register and working papers for the controller.</p>
        <ul>${['1_Executive_Summary', '2_Anomaly_Register', '3_Detailed_Investigation', '4_Control_Summary', '5_Recommendations', ...(uc.length ? ['6_User_Criteria'] : []), '7_Data_Cleaning'].map((x) => `<li>${icon('dot', 12)}${x}</li>`).join('')}</ul>
        <button class="btn primary" data-export="xlsx">${icon('download', 15)}Download Excel report</button></div>
    </section>
    <section class="card export-card">
      <span class="fi w">${icon('report', 20)}</span>
      <div><h3>Word document</h3><p>Narrative report for management and audit committee (landscape, opens in Microsoft Word).</p>
        <ul>${['Preliminary step — data cleaning', 'Executive summary', 'Anomaly register', 'Detailed investigation (Critical and High)', 'Control and data quality summary', 'Recommendations', ...(uc.length ? ['Appendix — user-defined criteria'] : [])].map((x) => `<li>${icon('dot', 12)}${x}</li>`).join('')}</ul>
        <button class="btn" data-export="doc">${icon('download', 15)}Download Word report</button></div>
    </section>
  </div>

  <div class="split" style="margin-bottom:16px">
    <section class="card">
      <div class="card-h"><h3>Analysis summary</h3><span class="sub">Generated ${esc(rep.generatedAt.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}</span></div>
      <div class="card-b">
        <dl class="summary-list">
          <dt>Total entries analysed</dt><dd>${int(s.entries)}</dd>
          <dt>Period covered (posting dates)</dt><dd>${esc(s.period)}</dd>
          <dt>Unique suspicious entries</dt><dd>${int(s.flagged)} <span class="muted" style="font-weight:400">(${pct(s.flagged, s.entries)})</span></dd>
          <dt>Gross amount of flagged entries <span class="faint">— not an exposure estimate</span></dt><dd>${esc(amt(s.flaggedAmount))} MAD</dd>
          <dt>Controls performed</dt><dd>${rep.controls.length - notPerformed.length} / ${rep.controls.length}</dd>
          <dt>Approval policy applied</dt><dd style="font-weight:500;max-width:420px;text-align:right">${esc(s.thresholdSource)}</dd>
        </dl>
      </div>
    </section>
    <section class="card">
      <div class="card-h"><h3>Findings by priority</h3></div>
      <div class="card-b">${prioritySplit(s.byPriority, PRIORITIES)}</div>
    </section>
  </div>

  ${rep.cleaning ? `<section class="card" style="margin-bottom:16px">
    <div class="card-h"><h3>Preliminary step · Data cleaning</h3><a class="btn sm ghost" href="#/ledger">Cleaning log ${icon('arrowRight', 14)}</a></div>
    <div class="card-b"><div class="callout ${rep.cleaning.check.identical ? 'ok' : 'warn'}">${icon(rep.cleaning.check.identical ? 'checkCircle' : 'alert', 16)}<div class="grow">
      <b>${int(rep.cleaning.cellsChanged)} cell(s) cleaned in ${plural(rep.cleaning.entriesChanged, 'entry', 'entries')}, ${plural(rep.cleaning.rowsRemoved, 'empty row')} removed.</b><br>${esc(cleaningVerdict(rep.cleaning))}</div></div></div>
  </section>` : ''}

  <section class="card" style="margin-bottom:16px">
    <div class="card-h"><h3>Findings by category</h3><span class="sub">An entry can fall into several categories</span></div>
    <div class="table-wrap"><table class="t compact">
      <thead><tr><th>Category</th><th class="r">Entries</th><th class="r">Share of flagged</th></tr></thead>
      <tbody>${cats.length ? cats.map(([c, n]) => `<tr class="click" tabindex="0" data-filter="category" data-value="${esc(c)}"><td>${esc(c)}</td><td class="r tnum">${int(n)}</td><td class="r tnum">${pct(n, s.flagged)}</td></tr>`).join('')
        : '<tr class="empty-row"><td colspan="3">No flagged entries.</td></tr>'}</tbody></table></div>
  </section>

  <section class="card" style="margin-bottom:16px">
    <div class="card-h"><h3>Detailed anomaly register <span class="sub">· ${plural(rep.register.length, 'entry', 'entries')}</span></h3><a class="btn sm ghost" href="#/anomalies">Open the register ${icon('arrowRight', 14)}</a></div>
    <div class="table-wrap" style="max-height:440px;overflow:auto"><table class="t compact dense">
      <thead><tr><th>Priority</th><th>Entry_ID</th><th>Posting date</th><th>Account</th><th>Cost centre</th><th>Supplier</th><th>Invoice_No</th><th class="r">Amount (MAD)</th><th>Anomaly category</th><th>Confidence</th></tr></thead>
      <tbody>${rep.register.map((r, i) => `<tr class="click" tabindex="0" data-reg="${i}">
        <td>${badge(r.priority)}</td><td class="id">${esc(r.entry.id)}</td><td class="nowrap tnum">${fmtDate(r.entry.post)}</td><td>${esc(r.entry.account)}</td><td>${esc(r.entry.cc)}</td>
        <td class="clip">${esc(r.entry.supplier) || '<span class="faint">—</span>'}</td><td class="nowrap">${esc(r.entry.invoice) || '<span class="faint">—</span>'}</td>
        <td class="amt ${r.entry.amount < 0 ? 'neg' : ''}">${esc(amt(r.entry.amount))}</td><td>${esc(r.categories.join(', '))}</td><td>${esc(r.confidence)}</td></tr>`).join('')
        || '<tr class="empty-row"><td colspan="10">No flagged entries.</td></tr>'}</tbody></table></div>
    <div class="card-f">The reports' detailed investigation section covers the ${plural(rep.detailed.length, 'Critical and High entry', 'Critical and High entries')}: evidence, explanations, documents to request and action before closing.</div>
  </section>

  <section class="card" style="margin-bottom:16px">
    <div class="card-h"><h3>Control execution summary</h3><span class="sub">${rep.controls.length - notPerformed.length} performed${notPerformed.length ? ` · ${notPerformed.length} not performed (data unavailable)` : ''}</span></div>
    <div class="table-wrap"><table class="t compact dense">
      <thead><tr><th>Control</th><th>Category</th><th>Status</th><th class="r">Tested</th><th class="r">Exceptions</th><th class="r">To investigate</th><th>Observations</th></tr></thead>
      <tbody>${rep.controls.map((c) => `<tr>
        <td class="wrap" style="min-width:260px;color:var(--ink)">${esc(c.name)}</td><td class="nowrap">${esc(c.category)}</td>
        <td>${c.performed ? `<span class="tag ok">${icon('check', 11, 3)}Performed</span>` : `<span class="tag err">${icon('x', 11, 3)}Not performed</span>`}</td>
        <td class="r tnum">${int(c.tested)}</td><td class="r tnum">${int(c.exceptions)}</td><td class="r tnum" style="${c.requiringInvestigation ? 'font-weight:600;color:var(--ink)' : ''}">${int(c.requiringInvestigation)}</td>
        <td class="wrap muted" style="min-width:240px">${esc(c.notes)}</td></tr>`).join('')}</tbody></table></div>
    <div class="card-f">An entry triggering several controls is counted once in the summary (${int(s.flagged)} unique entries). “Exceptions” include weak indicators (round amounts, weekend postings, single-use suppliers) that do not by themselves create an alert.</div>
  </section>

  <div class="grid-2" style="margin-bottom:16px">
    <section class="card">
      <div class="card-h"><h3>Data quality observations</h3></div>
      <div class="card-b">${s.observations.length ? `<ul class="notes-list">${s.observations.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : '<p class="muted">No observation.</p>'}</div>
    </section>
    <section class="card">
      <div class="card-h"><h3>Limitations</h3></div>
      <div class="card-b"><ul class="notes-list">${s.limitations.map((o) => `<li>${esc(o)}</li>`).join('')}</ul></div>
    </section>
  </div>

  <section class="card" style="margin-bottom:16px">
    <div class="card-h"><h3>Recommendations</h3><span class="sub">Ordered by the most severe alert they address</span></div>
    <div class="card-b">${rep.recommendations.length ? `<ol class="recs">${rep.recommendations.map((r) => `<li>${esc(r.text)}${r.count ? `<span class="ex">${plural(r.count, 'alert')} · e.g. ${esc(r.ids.join(', '))}</span>` : ''}</li>`).join('')}</ol>` : '<p class="muted">No recommendation — no control raised an alert.</p>'}</div>
  </section>

  ${uc.length ? `<section class="card">
    <div class="card-h"><h3>Appendix · User-defined criteria</h3><a class="btn sm ghost" href="#/controls">Manage ${icon('arrowRight', 14)}</a></div>
    <div class="table-wrap"><table class="t compact dense">
      <thead><tr><th>Criterion</th><th>Priority</th><th>Condition</th><th>Source</th><th class="r">Matches</th></tr></thead>
      <tbody>${uc.map((u) => `<tr><td style="color:var(--ink);font-weight:500">${esc(u.criterion.label)}</td><td>${badge(u.criterion.priority)}</td>
        <td class="wrap"><span class="readable" style="display:inline-block">${esc(describeCriterion(u.criterion))}</span></td><td class="wrap muted">${esc(u.criterion.source)}</td><td class="r tnum">${int(u.matches.length)}</td></tr>`).join('')}</tbody></table></div>
  </section>` : ''}
  <footer class="foot">${icon('info', 13)}Investigation-support document: alerts are not conclusions of error or fraud.</footer>`;

  el.addEventListener('click', (ev) => {
    const ex = ev.target.closest('[data-export]');
    if (ex) return doExport(ex);
    const f = ev.target.closest('[data-filter]');
    if (f) return showInRegister(f.dataset.filter, f.dataset.value);
    const tr = ev.target.closest('tr[data-reg]');
    if (tr) openEntry(Number(tr.dataset.reg));
  });
  el.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const tr = ev.target.closest('tr[data-reg], tr[data-filter]');
    if (tr) { ev.preventDefault(); tr.click(); }
  });
}

function doExport(btn) {
  const kind = btn.dataset.export;
  const name = `${state.fileName}_anomaly_report.${kind}`;
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Generating…';
  setTimeout(() => {
    try {
      const rep = report();
      if (kind === 'xlsx') exportExcel(rep, name); else exportWord(rep, name);
      toast(`${kind === 'xlsx' ? 'Excel' : 'Word'} report downloaded: ${name}`);
    } catch (err) {
      console.error(err);
      toast(`Export failed: ${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.innerHTML = html;
    }
  }, 30);
}
