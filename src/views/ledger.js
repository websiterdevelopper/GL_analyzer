// ledger.js — workbook import, pre-analysis data validation, data cleaning and analysis launch.
import { REQUIRED_COLUMNS } from '../detection.js';
import { state, loadWorkbook, runAnalysis, resetWorkbook } from '../session.js';
import { go } from '../nav.js';
import { $, esc, icon, int, fileSize, plural, toast } from '../ui.js';
import { cleaningCard, bindCleaning } from './cleaning.js';

export function mount(el) {
  const { phase, validation: v, ctx } = state;
  const stepCls = (n) => {
    const cur = { empty: 1, reading: 1, invalid: 2, validated: 4, analysing: 4, analysed: 5 }[phase];
    if (phase === 'invalid' && n === 2) return 'error';
    return n < cur ? 'done' : n === cur ? 'current' : '';
  };
  const stepTxt = {
    1: state.file ? esc(state.file.name) : 'Excel workbook (.xlsx)',
    2: phase === 'invalid' ? 'Problem found' : v ? (v.warnings.length ? plural(v.warnings.length, 'warning') : 'No structural issue') : 'Columns, dates, amounts',
    3: state.clean ? (state.clean.changes.length ? `${plural(state.clean.changes.length, 'change')}${state.clean.check.identical ? '' : ' · coincidences'}` : 'No change needed') : 'Format standardisation',
    4: phase === 'analysed' ? `${state.res.controls.length} controls run` : phase === 'analysing' ? 'Running…' : 'Standard controls',
  };

  el.innerHTML = `
  <div class="page-head">
    <div><h2>Ledger analysis</h2><p>Import the accounting workbook, review the data validation and the data cleaning, then run the standard controls on every cleaned entry. The file is read in this browser and is never uploaded.</p></div>
  </div>
  <div class="steps" aria-label="Progress">
    ${[[1, 'Import workbook'], [2, 'Validate data'], [3, 'Clean data'], [4, 'Run analysis']].map(([n, t]) => `
      <div class="step ${stepCls(n)}" ${stepCls(n) === 'current' ? 'aria-current="step"' : ''}><span class="n">${stepCls(n) === 'done' ? icon('check', 12, 3) : stepCls(n) === 'error' ? '!' : n}</span><div style="min-width:0"><b>${t}</b><span>${stepTxt[n]}</span></div></div>`).join('')}
  </div>

  <div class="stack">
    ${importCard()}
    ${phase === 'invalid' ? `<div class="callout err" role="alert">${icon('xCircle', 16)}<div class="grow"><b>The workbook cannot be analysed.</b><br>${esc(state.error)}</div></div>` : ''}
    ${v ? runCard() : ''}
    ${v ? validationCard(v, ctx) : ''}
    ${phase !== 'invalid' ? cleaningCard() : ''}
  </div>`;
  bindCleaning(el);

  // ---------------------------------------------------------------- events
  const input = $('#fileInput', el);
  const drop = $('#drop', el);
  input?.addEventListener('change', () => {
    const f = input.files[0];
    input.value = ''; // allow re-selecting the same file
    if (f && confirmReplace()) loadWorkbook(f);
  });
  if (drop) {
    drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (ev) => {
      ev.preventDefault(); drop.classList.remove('over');
      const f = ev.dataTransfer.files[0];
      if (f && confirmReplace()) loadWorkbook(f);
    });
    drop.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); } });
  }
  el.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-act]')?.dataset.act;
    if (a === 'browse') input.click();
    if (a === 'remove' && confirmReplace()) resetWorkbook();
    if (a === 'run') {
      await runAnalysis();
      if (state.phase === 'analysed') toast(`Analysis complete: ${int(state.res.register.length)} of ${int(state.res.entries.length)} entries require attention.`);
      else if (state.error) toast(state.error, 'err');
    }
    if (a === 'overview') go('overview');
    if (a === 'anomalies') go('anomalies');
  });
}

const confirmReplace = () => state.phase !== 'analysed' || confirm('Loading another workbook replaces the current analysis and its custom criteria. Continue?');

function importCard() {
  const { phase, file } = state;
  const zone = `
    <div class="dropzone" id="drop" role="button" tabindex="0" aria-label="Import an Excel workbook: drop a file here or press Enter to browse" data-act="browse">
      <div class="ic">${icon('upload', 20)}</div>
      <h3>Drop the Excel workbook here</h3>
      <p>.xlsx, .xlsm or .xls · read locally, never uploaded</p>
      <span class="btn sm" style="pointer-events:none">${icon('file', 14)}Browse files</span>
    </div>`;
  const fileRow = file ? `
    <div class="file-row">
      <span class="fi">${icon('sheet', 18)}</span>
      <div class="meta"><b>${esc(file.name)}</b><span>${fileSize(file.size)}${state.ctx ? ` · ${plural(state.ctx.sheetNames.length, 'worksheet')}` : ''}</span></div>
      ${phase === 'reading' ? `<span class="tag"><span class="spinner" style="width:11px;height:11px"></span>Reading…</span>`
        : phase === 'invalid' ? `<span class="tag err">${icon('xCircle', 12)}Rejected</span>`
        : phase === 'analysed' ? `<span class="tag ok">${icon('check', 12, 3)}Analysed</span>`
        : `<span class="tag brand">${icon('check', 12, 3)}Validated</span>`}
      <button class="btn sm" data-act="browse" ${phase === 'reading' || phase === 'analysing' ? 'disabled' : ''}>${icon('refresh', 13)}Replace</button>
      <button class="icon-btn" data-act="remove" aria-label="Remove workbook" ${phase === 'reading' || phase === 'analysing' ? 'disabled' : ''}>${icon('x', 15)}</button>
    </div>` : '';
  return `<section class="card">
    <div class="card-h"><h3>Workbook</h3><span class="sub">Expected: <code>General_Ledger</code> · optional <code>README</code> <code>Data_Dictionary</code> <code>Cost_Centres</code> <code>Products</code> <code>Control_Rules</code></span></div>
    <div class="card-b">${file && phase !== 'invalid' ? fileRow : `${fileRow}${file ? '<div style="height:12px"></div>' : ''}${zone}`}
      <input type="file" id="fileInput" accept=".xlsx,.xlsm,.xls" hidden />
    </div>
  </section>`;
}

function runCard() {
  const { phase, validation: v } = state;
  if (phase === 'analysed') {
    const res = state.res;
    return `<section class="card"><div class="card-b run-panel">
      <span class="fi" style="width:36px;height:36px;border-radius:9px;display:grid;place-items:center;background:var(--ok-bg);color:var(--ok);border:1px solid var(--ok-bd)">${icon('checkCircle', 18)}</span>
      <div class="txt"><b>Analysis complete — ${int(res.register.length)} of ${int(res.entries.length)} entries require attention</b>
        <p>${res.controls.filter((c) => c.performed).length} controls performed in ${int(state.durationMs)} ms · ${esc(state.analysedAt.toLocaleString('fr-FR'))}${state.criteria.length ? ` · ${plural(state.criteria.length, 'Control_Rules criterion', 'Control_Rules criteria')} applied` : ''}</p></div>
      <button class="btn" data-act="run">${icon('refresh', 14)}Re-run</button>
      <button class="btn" data-act="overview">${icon('overview', 14)}Overview</button>
      <button class="btn primary" data-act="anomalies">Review anomalies ${icon('arrowRight', 14)}</button>
    </div></section>`;
  }
  if (phase === 'invalid') return '';
  const busy = phase === 'analysing';
  const warn = v.warnings.length;
  return `<section class="card"><div class="card-b">
    <div class="run-panel">
      <div class="txt"><b>${busy ? 'Running the standard controls…' : warn ? 'Ready to analyse, with warnings' : 'Ready to analyse'}</b>
        <p>${busy ? `Checking ${int(state.clean.rows.length)} cleaned entries: duplicates, approvals, classification, amounts, timing and data quality.`
          : `${int(state.clean.rows.length)} cleaned entries will be tested by the deterministic controls (${state.clean.changes.length ? `${plural(state.clean.changes.length, 'cleaning change')}${state.clean.check.identical ? ', none coinciding with an anomaly criterion' : ` — <b>some coincide with anomaly criteria</b>, see Data cleaning`}` : 'no cleaning change needed'}). ${warn ? 'Review the warnings below: affected entries are flagged, and controls without the required data are reported as not performed.' : 'No structural issue was found.'}`}</p></div>
      <button class="btn primary lg" data-act="run" ${busy ? 'disabled aria-busy="true"' : ''}>${busy ? '<span class="spinner"></span>Analysing…' : `${icon('play', 14)}Run Analysis`}</button>
    </div>
    ${busy ? '<div class="progress" aria-hidden="true"><b></b></div>' : ''}
    ${state.error && phase === 'validated' ? `<div class="callout err" style="margin-top:12px" role="alert">${icon('xCircle', 16)}<div class="grow">${esc(state.error)}</div></div>` : ''}
    ${warn && !busy ? `<div class="callout warn" style="margin-top:14px">${icon('alert', 16)}<div class="grow"><b>${plural(warn, 'data issue')} found</b><ul class="notes-list" style="margin-top:4px">${v.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>` : ''}
  </div></section>`;
}

function validationCard(v, ctx) {
  const st = (ok, warn) => (ok ? 'ok' : warn ? 'warn' : 'err');
  const stat = (label, value, sub, cls) => `<div class="vstat"><div class="l">${label}</div><div class="v ${cls}">${cls ? icon(cls === 'ok' ? 'checkCircle' : cls === 'warn' ? 'alertCircle' : 'xCircle') : ''}${value}</div><div class="s">${sub}</div></div>`;
  const dateTxt = Object.entries(v.dates).map(([c, d]) => `${c}: ${d.invalid} invalid, ${d.missing} empty${d.examples.length ? ` (e.g. "${esc(d.examples[0])}")` : ''}`).join(' · ') || 'No date column';
  const emptyCells = Object.values(v.emptyByColumn).reduce((s, n) => s + n, 0);
  const recognised = new Set(v.references.map((r) => r.found).filter(Boolean));

  return `<section class="card">
    <div class="card-h"><h3>Data validation summary</h3><span class="sub">Sheet <code>${esc(ctx.glSheet)}</code> · ${plural(v.columns.length, 'column')}</span></div>
    <div class="card-b stack">
      <div class="vstats">
        ${stat('Accounting entries', int(v.entries), `${plural(v.columns.length, 'column')} read`, v.entries ? 'ok' : 'err')}
        ${stat('Required columns', `${REQUIRED_COLUMNS.length - v.missingColumns.length}/${REQUIRED_COLUMNS.length}`, v.missingColumns.length ? `Missing: ${esc(v.missingColumns.join(', '))}` : 'All present', st(!v.missingColumns.length, true))}
        ${stat('Invalid dates / amounts', int(v.invalidDates + v.amounts.invalid), `${int(v.missingDates)} empty dates · ${int(v.amounts.missing)} empty amounts`, st(!(v.invalidDates + v.amounts.invalid + v.missingDates + v.amounts.missing), true))}
        ${stat('Duplicate Entry_IDs', int(v.duplicateIds.length), v.duplicateIds.length ? esc(v.duplicateIds.slice(0, 3).join(', ')) : 'Every Entry_ID is unique', st(!v.duplicateIds.length, true))}
      </div>

      <div class="grid-2">
        <div>
          <p class="nav-label" style="padding:4px 0 8px">Reference tables & policy</p>
          <ul class="checklist">${ctx.checks.map((c) => `<li class="${c.ok ? (c.info ? 'info' : 'ok') : 'ko'}">${icon(c.ok ? (c.info ? 'minusCircle' : 'checkCircle') : 'alertCircle')}<b>${esc(c.label)}</b><span>${esc(c.detail)}</span></li>`).join('')}</ul>
        </div>
        <div>
          <p class="nav-label" style="padding:4px 0 8px">Empty cells per required column</p>
          <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--r)"><table class="t compact dense">
            <thead><tr><th>Column</th><th class="r">Empty</th><th>Note</th></tr></thead>
            <tbody>${REQUIRED_COLUMNS.map((c) => {
              const missing = v.missingColumns.includes(c);
              const n = v.emptyByColumn[c] ?? 0;
              const note = missing ? '<span class="tag err">column missing</span>'
                : ['Entry_ID', 'Account', 'Cost_Centre', 'Posting_Date', 'Document_Date', 'Amount'].includes(c) && n ? '<span class="tag warn">mandatory</span>'
                : ['Product_ID', 'Supplier', 'Invoice_No', 'Approved_By'].includes(c) ? '<span class="faint">may be empty by design</span>' : '';
              return `<tr><td>${esc(c)}</td><td class="r tnum">${missing ? '—' : int(n)}</td><td>${note}</td></tr>`;
            }).join('')}</tbody></table></div>
          <p class="muted" style="font-size:12px;margin-top:8px">${esc(dateTxt)}. Empty Supplier / Invoice_No on automated entries and empty Product_ID on indirect costs are expected and are assessed by the controls.</p>
        </div>
      </div>

      <div>
        <p class="nav-label" style="padding:4px 0 8px">Worksheets detected · ${ctx.sheetNames.length}</p>
        <div class="sheet-list">${ctx.sheetNames.map((s) => `<span class="tag ${recognised.has(s) ? 'brand' : ''}">${recognised.has(s) ? icon('check', 11, 3) : ''}${esc(s)}</span>`).join('')}</div>
        <p class="muted" style="font-size:12px;margin-top:8px">Highlighted sheets are used by the analysis; other sheets are not read.</p>
      </div>
    </div>
  </section>`;
}
