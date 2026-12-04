// overview.js — dashboard. Every figure is computed from the current analysis (state.res).
import { PRIORITIES, isoDate, fmtDate, CATEGORY } from '../detection.js';
import { state, report, ccName } from '../session.js';
import { showInRegister } from '../nav.js';
import { esc, icon, int, amt, pct, badge, plural } from '../ui.js';
import { hbars, prioritySplit, monthColumns, monthRange, PRIORITY_MARK } from '../charts.js';
import { openEntry } from './drawer.js';

export function mount(el) {
  if (!state.res) { el.innerHTML = welcome(); return; }
  const { res } = state;
  const rep = report();
  const s = rep.summary;
  const reg = res.register;
  const performed = res.controls.filter((c) => c.performed).length;
  const notPerformed = res.controls.length - performed;

  const byCat = Object.values(CATEGORY).map((c) => ({ key: c, label: c, value: s.byCategory[c] || 0 })).filter((i) => i.value)
    .concat(Object.entries(s.byCategory).filter(([c]) => !Object.values(CATEGORY).includes(c)).map(([c, v]) => ({ key: c, label: c, value: v })))
    .sort((a, b) => b.value - a.value);
  const ccCount = {};
  reg.forEach((r) => { const k = r.entry.cc || '(empty)'; ccCount[k] = (ccCount[k] || 0) + 1; });
  const byCC = Object.entries(ccCount).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => ({ key: k === '(empty)' ? '' : k, label: k, sub: ccName(k), value: v }));
  const monthCount = {};
  reg.forEach((r) => { const m = isoDate(r.entry.post).slice(0, 7); if (m) monthCount[m] = (monthCount[m] || 0) + 1; });
  const months = monthRange(res.period?.from, res.period?.to).map((ym) => ({ ym, value: monthCount[ym] || 0 }));
  const top = reg.slice(0, 8);

  const kpi = (label, value, sub, { mark, filter, small } = {}) => `
    <${filter ? 'button' : 'div'} class="kpi" ${filter ? `data-filter="${filter[0]}" data-value="${filter[1]}"` : ''}>
      <div class="l">${mark ? `<i style="background:${mark}"></i>` : ''}${esc(label)}</div>
      <div class="v ${small ? 'sm' : ''}">${value}</div><div class="s">${sub}</div>
    </${filter ? 'button' : 'div'}>`;

  el.innerHTML = `
  <div class="page-head">
    <div><h2>Ledger anomaly overview</h2><p>Results of the standard controls on the imported General Ledger. Alerts identify entries to investigate; they are not conclusions of error or fraud.</p></div>
    <div class="actions">
      <a class="btn" href="#/reports">${icon('download', 15)}Export report</a>
      <a class="btn primary" href="#/anomalies">${icon('alert', 15)}Review anomalies</a>
    </div>
  </div>
  <div class="context-strip">
    <span>${icon('sheet', 14)}<b>${esc(state.file.name)}</b></span>
    <span>${icon('calendar', 14)}Analysed ${esc(state.analysedAt.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
    <span>${icon('shield', 14)}${performed} controls performed${notPerformed ? ` · <b style="color:var(--crit)">${notPerformed} not performed</b>` : ''}</span>
    <span>${icon('info', 14)}Approval threshold ${esc(int(s.threshold))} MAD</span>
    ${state.criteria.length ? `<span>${icon('sliders', 14)}${plural(state.criteria.length, 'custom criterion', 'custom criteria')}</span>` : ''}
  </div>

  <div class="kpis">
    ${kpi('Entries analysed', int(s.entries), `${int(res.entries.filter((e) => !e.isAuto).length)} manual · ${int(res.entries.filter((e) => e.isAuto).length)} automated`)}
    ${kpi('Flagged entries', int(s.flagged), `${pct(s.flagged, s.entries)} of entries · ${esc(amt(s.flaggedAmount))} MAD gross`, { filter: ['priority', 'ALL'] })}
    ${kpi('Critical', int(s.byPriority.CRITICAL), 'Investigate before closing', { mark: PRIORITY_MARK.CRITICAL, filter: ['priority', 'CRITICAL'] })}
    ${kpi('High', int(s.byPriority.HIGH), 'Investigate this period', { mark: PRIORITY_MARK.HIGH, filter: ['priority', 'HIGH'] })}
    ${kpi('Medium & low', int(s.byPriority.MEDIUM + s.byPriority.LOW), `${int(s.byPriority.MEDIUM)} medium · ${int(s.byPriority.LOW)} low`, { mark: PRIORITY_MARK.MEDIUM, filter: ['priority', s.byPriority.MEDIUM ? 'MEDIUM' : 'LOW'] })}
    ${kpi('Period analysed', esc(s.period), `<span class="tag ok" style="height:18px">${icon('check', 11, 3)}Analysis complete</span>`, { small: true })}
  </div>

  <div class="grid-2" style="margin-bottom:16px">
    <section class="card"><div class="card-h"><h3>Findings by priority <span class="sub">· ${int(s.flagged)} unique entries</span></h3></div>
      <div class="card-b">${prioritySplit(s.byPriority, PRIORITIES)}</div></section>
    <section class="card"><div class="card-h"><h3>Anomalies by category <span class="sub">· an entry can fall into several</span></h3></div>
      <div class="card-b">${hbars(byCat, { filter: 'category' })}</div></section>
    <section class="card"><div class="card-h"><h3>Flagged entries by posting month</h3><span class="sub">${esc(s.period)}</span></div>
      <div class="card-b">${monthColumns(months)}</div></section>
    <section class="card"><div class="card-h"><h3>Flagged entries by cost centre</h3></div>
      <div class="card-b">${hbars(byCC, { filter: 'cc' })}</div></section>
  </div>

  <section class="card">
    <div class="card-h"><h3>Priority findings <span class="sub">· highest priority first, then by amount</span></h3>
      <a class="btn sm ghost" href="#/anomalies">View all ${int(reg.length)} ${icon('arrowRight', 14)}</a></div>
    ${top.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>Priority</th><th>Entry_ID</th><th>Posting date</th><th>Supplier</th><th class="r">Amount (MAD)</th><th>Anomaly category</th><th>Confidence</th><th aria-label="Open"></th></tr></thead>
      <tbody>${top.map((r, i) => `<tr class="click" tabindex="0" data-reg="${i}" aria-label="Investigate ${esc(r.entry.id)}">
        <td>${badge(r.priority)}</td><td class="id">${esc(r.entry.id)}</td><td class="nowrap">${fmtDate(r.entry.post)}</td>
        <td class="clip" title="${esc(r.entry.supplier)}">${esc(r.entry.supplier) || '<span class="faint">—</span>'}</td>
        <td class="amt ${r.entry.amount < 0 ? 'neg' : ''}">${esc(amt(r.entry.amount))}</td>
        <td class="clip" title="${esc(r.categories.join(', '))}">${esc(r.categories[0])}${r.categories.length > 1 ? ` <span class="faint">+${r.categories.length - 1}</span>` : ''}</td>
        <td>${esc(r.confidence)}</td><td class="chev">${icon('right', 16)}</td></tr>`).join('')}</tbody></table></div>`
    : `<div class="empty"><div class="ic">${icon('checkCircle', 20)}</div><h3>No entry requires attention</h3><p>The standard controls did not flag any entry in this ledger.</p></div>`}
  </section>
  <footer class="foot">${icon('info', 13)}Investigation-support tool — an alert is not a conclusion of error or fraud.</footer>`;

  el.addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-filter]');
    if (f) return showInRegister(f.dataset.filter, f.dataset.value);
    const tr = ev.target.closest('tr[data-reg]');
    if (tr) openEntry(Number(tr.dataset.reg));
  });
  el.addEventListener('keydown', (ev) => {
    const tr = ev.target.closest('tr[data-reg]');
    if (tr && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); openEntry(Number(tr.dataset.reg)); }
  });
}

function welcome() {
  const ready = state.phase === 'validated';
  return `
  <section class="card welcome">
    <div class="l">
      <span class="tag brand">${icon('building', 13)}Atlasia Home Appliances SA</span>
      <h2 style="margin-top:14px">Detect general ledger anomalies before closing</h2>
      <p>Import the accounting workbook, check its structure, and run the standard controls on every entry: duplicates, approvals, classification, amounts, timing and data quality. Each alert comes with its evidence, possible legitimate explanations and the documents to request.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${ready ? `<a class="btn primary lg" href="#/ledger">${icon('play', 15)}Run the analysis</a>` : `<a class="btn primary lg" href="#/ledger">${icon('upload', 15)}Import a workbook</a>`}
      </div>
      <div class="callout brand" style="margin-top:24px">${icon('shield', 16)}<div class="grow"><b>Ledger data stays on this computer.</b> The workbook is read and analysed in the browser. Gemini is only used to translate custom conditions you type; it never receives ledger rows.</div></div>
    </div>
    <div class="r">
      <p class="nav-label" style="padding:0 0 14px">How it works</p>
      <ol class="howto">
        <li><div><b>Import the workbook</b><span>Excel file with a General_Ledger sheet; README, Data_Dictionary, Cost_Centres, Products and an optional Control_Rules sheet are read when present.</span></div></li>
        <li><div><b>Review the data validation</b><span>Columns, dates, amounts, duplicates and reference tables are checked before anything runs.</span></div></li>
        <li><div><b>Run the analysis</b><span>Deterministic controls run on 100 % of the entries; results are prioritised Critical → Low.</span></div></li>
        <li><div><b>Investigate and report</b><span>Open each alert, add your own conditions, and export the Excel or Word report.</span></div></li>
      </ol>
    </div>
  </section>`;
}

