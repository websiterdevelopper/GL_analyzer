// =============================================================================
// main.js — page logic: import → standard controls → custom conditions → export.
// =============================================================================
import './style.css';
import { readWorkbook } from './excel.js';
import { analyse, PRIORITIES, REQUIRED_COLUMNS, fmtMAD, fmtDate } from './detection.js';
import { FIELDS, OPERATORS, validateCriterion, applyCriterion, describeCriterion, fieldCatalogue } from './rules.js';
import { buildReport, exportExcel, exportWord } from './report.js';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = { ctx: null, res: null, criteria: [], filter: 'ALL', query: '', fileName: '', draft: [] };

// ----------------------------------------------------------------------------- step 1: import
const drop = $('drop');
$('excelFile').addEventListener('change', (ev) => ev.target.files[0] && load(ev.target.files[0]));
drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (ev) => { ev.preventDefault(); drop.classList.remove('over'); ev.dataTransfer.files[0] && load(ev.dataTransfer.files[0]); });

async function load(file) {
  setStatus($('status'), `Reading ${file.name}…`);
  $('results').hidden = $('custom').hidden = true;
  try {
    const ctx = readWorkbook(new Uint8Array(await file.arrayBuffer()));
    $('checks').innerHTML = ctx.checks.map((c) => `<li class="${c.ok ? '' : c.info ? 'info' : 'ko'}"><b>${esc(c.label)}</b> — <span>${esc(c.detail)}</span></li>`).join('');
    if (!ctx.rows.length) throw new Error('The General_Ledger sheet is empty.');
    setStatus($('status'), `Running ${file.name} through the controls…`);
    await new Promise((r) => setTimeout(r, 20)); // let the browser paint the status
    const res = analyse(ctx.rows, ctx);
    const flaggedIdx = new Set(res.register.map((r) => r.entry.idx));
    res.entries.forEach((e) => { e.flagged = flaggedIdx.has(e.idx); });
    Object.assign(state, { ctx, res, fileName: file.name.replace(/\.[^.]+$/, ''), filter: 'ALL', query: '', criteria: [] });
    // criteria from the workbook's Control_Rules sheet (administration rules)
    for (const c of ctx.adminRules) {
      try { addCriterion(validateCriterion(c, extraColumns()), false); }
      catch (err) { res.limitations.push(`Control_Rules "${c.label}" ignored: ${err.message}`); }
    }
    setStatus($('status'), `${res.entries.length.toLocaleString('fr-FR')} entries analysed — ${res.register.length} entries require attention.`, 'ok');
    renderResults();
    setupBuilder();
    renderCriteria();
    $('results').hidden = $('custom').hidden = false;
  } catch (err) {
    console.error(err);
    setStatus($('status'), 'Error: ' + err.message, 'error');
  }
}

const extraColumns = () => state.ctx.columns.filter((c) => !REQUIRED_COLUMNS.includes(c));
function setStatus(el, text, kind = '') { el.textContent = text; el.className = 'status ' + kind; }

// ----------------------------------------------------------------------------- step 2: results
function renderResults() {
  const { res } = state;
  const rep = buildReport(res);
  const s = rep.summary;
  $('kpis').innerHTML = [
    ['', s.entries.toLocaleString('fr-FR'), 'entries analysed'],
    ['', s.period, 'period (posting dates)'],
    ['', s.flagged, 'entries flagged'],
    ...PRIORITIES.map((p) => [p, s.byPriority[p], p.toLowerCase()]),
  ].map(([cls, v, l]) => `<div class="kpi ${cls}"><div class="v" ${String(v).length > 12 ? 'style="font-size:15px;padding-top:6px"' : ''}>${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('');

  $('prioFilter').innerHTML = ['ALL', ...PRIORITIES].map((p) =>
    `<button class="chip ${state.filter === p ? 'on' : ''}" data-p="${p}">${p === 'ALL' ? 'All' : p[0] + p.slice(1).toLowerCase()} (${p === 'ALL' ? s.flagged : s.byPriority[p]})</button>`).join('');
  renderRegister();

  $('controlsTable').innerHTML = `<tr><th>Control</th><th>Category</th><th>Tested</th><th>Exceptions</th><th>To investigate</th><th>Observations</th></tr>`
    + res.controls.map((c) => `<tr><td>${esc(c.name)}${c.performed ? '' : ' <b style="color:var(--crit)">(not performed)</b>'}</td><td class="cat">${esc(c.category)}</td><td class="num">${c.tested}</td><td class="num">${c.exceptions}</td><td class="num">${c.requiringInvestigation}</td><td class="cat">${esc(c.notes)}</td></tr>`).join('');
  $('notes').innerHTML = `<p><b>Observations.</b> ${s.observations.map(esc).join(' ')}</p><p><b>Limitations.</b></p><ul>${s.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
}

$('prioFilter').addEventListener('click', (ev) => {
  const p = ev.target.closest('[data-p]')?.dataset.p;
  if (!p) return;
  state.filter = p;
  [...$('prioFilter').children].forEach((b) => b.classList.toggle('on', b.dataset.p === p));
  renderRegister();
});
$('search').addEventListener('input', (ev) => { state.query = ev.target.value.toLowerCase(); renderRegister(); });

function renderRegister() {
  const rows = state.res.register.filter((r) => (state.filter === 'ALL' || r.priority === state.filter)
    && (!state.query || [r.entry.id, r.entry.supplier, r.entry.invoice, r.entry.desc, r.entry.postedBy, r.evidence, r.categories.join(' ')].join(' ').toLowerCase().includes(state.query)));
  $('register').innerHTML = `<tr><th>Priority</th><th>Entry_ID</th><th>Posting date</th><th>Account</th><th>Cost centre</th><th>Supplier</th><th>Invoice</th><th style="text-align:right">Amount (MAD)</th><th>Why it was flagged</th><th>Confidence</th></tr>`
    + (rows.length ? rows.map((r) => {
      const e = r.entry;
      return `<tr class="row" data-i="${state.res.register.indexOf(r)}">
        <td><span class="badge ${r.priority}">${r.priority}</span></td><td><b>${esc(e.id)}</b></td><td>${fmtDate(e.post)}</td>
        <td>${esc(e.account)}</td><td>${esc(e.cc)}</td><td>${esc(e.supplier || '—')}</td><td>${esc(e.invoice || '—')}</td>
        <td class="num">${esc(fmtMAD(e.amount).replace(' MAD', ''))}</td>
        <td>${esc(r.findings.filter((f) => f.priority !== 'LOW' || r.findings.every((x) => x.priority === 'LOW')).map((f) => f.control).filter((v, k, a) => a.indexOf(v) === k).join(' · '))}<div class="cat">${esc(r.categories.join(', '))}</div></td>
        <td>${r.confidence}</td></tr>`;
    }).join('') : `<tr><td colspan="10" class="hint">No entry matches this filter.</td></tr>`);
}

$('register').addEventListener('click', (ev) => {
  const tr = ev.target.closest('tr.row');
  if (!tr) return;
  const next = tr.nextElementSibling;
  if (next?.classList.contains('detail')) { next.remove(); tr.classList.remove('open'); return; }
  const r = state.res.register[+tr.dataset.i];
  const e = r.entry;
  tr.classList.add('open');
  tr.insertAdjacentHTML('afterend', `<tr class="detail"><td colspan="10"><div class="detail">
    <h4>Evidence</h4><ul>${r.findings.map((f) => `<li><span class="badge ${f.priority}">${f.priority}</span> <b>${esc(f.control)}</b> — ${esc(f.evidence)}<br><span class="cat">${esc(f.explanation)}</span></li>`).join('')}</ul>
    <div class="grid">
      <div><h4>Full entry</h4><p>${esc(e.desc)}<br>${esc(e.account)} ${esc(e.accountName)} · ${esc(e.cc)}${e.product ? ' / ' + esc(e.product) : ''}<br>
        Document ${fmtDate(e.doc)} · posted ${fmtDate(e.post)} by <b>${esc(e.postedBy)}</b> · approved by <b>${esc(e.approvedBy || '—')}</b><br>Amount ${esc(fmtMAD(e.amount))}${r.related.length ? `<br>Related entries: <b>${esc(r.related.join(', '))}</b>` : ''}</p></div>
      <div><h4>Action before closing</h4><p>${esc(r.action)}</p></div>
      <div><h4>Documents to request</h4><ul>${r.docs.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>
      <div><h4>Possible legitimate explanations</h4><ul>${r.legit.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>
    </div>
    <p class="stmt">${esc(r.statement)}${r.escalated ? ' Priority raised because several independent anomaly categories concern the same entry.' : ''}</p>
  </div></td></tr>`);
});

$('dlExcel').addEventListener('click', () => exportExcel(buildReport(state.res, userResults()), `${state.fileName}_anomaly_report.xlsx`));
$('dlWord').addEventListener('click', () => exportWord(buildReport(state.res, userResults()), `${state.fileName}_anomaly_report.doc`));

// ----------------------------------------------------------------------------- step 3: custom conditions
const userResults = () => state.criteria.map((c) => ({ criterion: c, matches: c.matches }));

function addCriterion(c, render = true) {
  c.source ||= 'Manual rule builder';
  c.matches = applyCriterion(c, state.res.entries);
  state.criteria.push(c);
  if (render) renderCriteria();
}

function renderCriteria() {
  $('criteria').innerHTML = state.criteria.map((c, i) => {
    const already = c.matches.filter((e) => e.flagged).length;
    return `<div class="criterion">
      <div class="head"><div><span class="badge ${c.priority}">${c.priority}</span> <b>${esc(c.label)}</b> — ${c.matches.length} matching entr${c.matches.length === 1 ? 'y' : 'ies'}${c.matches.length ? ` (${already} already in the standard register)` : ''}</div>
      <div><button class="link" data-toggle="${i}">${c.matches.length ? 'show / hide' : ''}</button><button class="link" data-del="${i}">remove</button></div></div>
      <div class="cond">${esc(describeCriterion(c))}</div><div class="src">Source: ${esc(c.source)}${c.message ? ' — ' + esc(c.message) : ''}</div>
      <div class="table-wrap" id="crit${i}" hidden>${c.matches.length ? `<table><tr><th>Entry_ID</th><th>Posting date</th><th>Account</th><th>CC</th><th>Supplier</th><th>Invoice</th><th style="text-align:right">Amount</th><th>Description</th><th>Posted by</th><th>Approved by</th></tr>${c.matches.slice(0, 500).map((e) => `<tr><td>${e.flagged ? '⚑ ' : ''}${esc(e.id)}</td><td>${fmtDate(e.post)}</td><td>${esc(e.account)}</td><td>${esc(e.cc)}</td><td>${esc(e.supplier)}</td><td>${esc(e.invoice)}</td><td class="num">${esc(fmtMAD(e.amount).replace(' MAD', ''))}</td><td>${esc(e.desc)}</td><td>${esc(e.postedBy)}</td><td>${esc(e.approvedBy)}</td></tr>`).join('')}</table>${c.matches.length > 500 ? `<p class="hint">First 500 shown — all ${c.matches.length} are in the Excel report.</p>` : ''}` : ''}</div>
    </div>`;
  }).join('');
}

$('criteria').addEventListener('click', (ev) => {
  const t = ev.target.dataset;
  if (t.del !== undefined) { state.criteria.splice(+t.del, 1); renderCriteria(); }
  if (t.toggle !== undefined) { const el = $('crit' + t.toggle); el.hidden = !el.hidden; }
});

$('runGemini').addEventListener('click', async () => {
  const text = $('prompt').value.trim();
  if (!text) return setStatus($('geminiStatus'), 'Type your conditions first.', 'error');
  $('runGemini').disabled = true;
  setStatus($('geminiStatus'), 'Gemini is translating your conditions…');
  try {
    const { interpretCriteria } = await import('./firebase.js'); // loaded only when needed
    const { criteria, message } = await interpretCriteria(text, fieldCatalogue(state.res.entries, extraColumns()), state.ctx.policy, extraColumns());
    criteria.forEach((c) => addCriterion({ ...c, message, request: text }, false));
    renderCriteria();
    setStatus($('geminiStatus'), `${criteria.length} criterion(s) created — check the conditions below.`, 'ok');
  } catch (err) {
    if (err.clarification) {
      setStatus($('geminiStatus'), 'Gemini asks: ' + err.message + ' — please complete your request.', 'question');
    } else {
      console.error(err);
      setStatus($('geminiStatus'), err.message, 'error');
      $('manual').open = true;
    }
  } finally {
    $('runGemini').disabled = false;
  }
});

// manual builder (fallback without AI)
function setupBuilder() {
  const fields = [...Object.keys(FIELDS), ...extraColumns()];
  $('mField').innerHTML = fields.map((f) => `<option>${esc(f)}</option>`).join('');
  $('mOp').innerHTML = Object.entries(OPERATORS).map(([k, o]) => `<option value="${k}">${esc(o.label)}</option>`).join('');
  state.draft = [];
  $('mDraft').textContent = '';
}
$('mOp').addEventListener('change', () => {
  const op = $('mOp').value;
  $('mVal2').hidden = op !== 'between';
  $('mVal').hidden = ['is_empty', 'is_not_empty'].includes(op);
});
const readCond = () => ({ field: $('mField').value, operator: $('mOp').value, value: $('mVal').value.trim(), value2: $('mVal2').value.trim() });
$('mAddCond').addEventListener('click', () => {
  state.draft.push(readCond());
  $('mVal').value = $('mVal2').value = '';
  $('mDraft').textContent = 'Conditions so far (AND): ' + describeCriterion({ conditions: state.draft, logic: 'AND' });
});
$('mApply').addEventListener('click', () => {
  const cur = readCond();
  const conditions = [...state.draft];
  if (cur.value || ['is_empty', 'is_not_empty'].includes(cur.operator)) conditions.push(cur);
  try {
    addCriterion(validateCriterion({ conditions, logic: 'AND', priority: $('mPrio').value }, extraColumns()));
    state.draft = [];
    $('mVal').value = $('mVal2').value = '';
    $('mDraft').textContent = '';
  } catch (err) {
    $('mDraft').textContent = err.message;
  }
});
