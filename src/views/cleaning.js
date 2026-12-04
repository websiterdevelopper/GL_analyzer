// views/cleaning.js — "Data cleaning" section of the Ledger Analysis page:
// rules applied, items deliberately not cleaned, coincidence check with the
// anomaly criteria, change log, and the cleaned ledger itself.
import { state } from '../session.js';
import { exportCleanedLedger } from '../report.js';
import { $, esc, icon, int, plural, toast } from '../ui.js';

const ui = { clean: null, log: 'all', showLedger: false, onlyChanged: false, page: 1, logLimit: 200 };
const PAGE = 50;

/** Make spaces and invisible characters visible in an "original value". */
const WS = Object.fromEntries([[0x20, '·'], [0xA0, '⍽'], [0x2007, '⍽'], [0x202F, '⍽'], [0x200B, '¤'], [0x200C, '¤'], [0x200D, '¤'], [0x2060, '¤'], [0xFEFF, '¤'], [9, '⇥'], [10, '↵'], [13, '']].map(([c, v]) => [String.fromCharCode(c), v]));
const visible = (s) => [...String(s)].map((ch) => (ch in WS ? `<b class="ws">${WS[ch]}</b>` : esc(ch))).join('');
const effectTxt = (d) => `${d.effect === 'removed' ? 'alert removed' : 'alert added'}: ${d.control}`;

export function cleaningCard() {
  const c = state.clean;
  if (!c) return '';
  if (ui.clean !== c) Object.assign(ui, { clean: c, log: 'all', showLedger: false, onlyChanged: false, page: 1, logLimit: 200 });
  const ch = c.check;
  const coincide = c.changes.filter((x) => x.coincides?.length);
  const stat = (label, value, sub, cls = '') => `<div class="vstat"><div class="l">${label}</div><div class="v ${cls}">${cls ? icon(cls === 'ok' ? 'checkCircle' : 'alertCircle') : ''}${value}</div><div class="s">${sub}</div></div>`;

  const verdict = ch.identical
    ? `<div class="callout ok">${icon('checkCircle', 16)}<div class="grow"><b>No cleaning change coincides with an anomaly criterion.</b><br>Verified by running all the controls on the raw data and on the cleaned data: identical findings (${int(ch.rawFlagged)} flagged entries in both).</div></div>`
    : `<div class="callout warn">${icon('alert', 16)}<div class="grow"><b>Cleaning coincides with anomaly criteria for ${plural(ch.entriesCoinciding, 'entry', 'entries')}${ch.indirect.length ? ` (plus ${plural(ch.indirect.length, 'indirect effect')})` : ''}.</b>
        On the raw data the controls flag <b>${int(ch.rawFlagged)}</b> entries; on the cleaned data <b>${int(ch.cleanFlagged)}</b>.
        ${ch.alertsRemoved.length ? `<br>No longer flagged after cleaning: <b>${esc(ch.alertsRemoved.map((x) => String(x).trim() || 'empty row').join(', '))}</b> — the format problem itself (e.g. a lower-case code, a stray space) is what the raw-data control detected.` : ''}
        ${ch.alertsAdded.length ? `<br>Flagged only after cleaning: <b>${esc(ch.alertsAdded.join(', '))}</b>.` : ''}
        <br>Each case is marked <span class="tag warn" style="height:18px">coincides</span> in the log below and is reported in the Excel and Word reports.</div></div>`;

  const rules = `<table class="t compact dense"><thead><tr><th>Cleaning rule</th><th>What is done</th><th class="r">Changes</th></tr></thead><tbody>
    ${c.rules.map((r) => `<tr><td class="nowrap" style="color:var(--ink);font-weight:500">${esc(r.name)}</td><td class="wrap muted">${esc(r.description)}</td>
      <td class="r tnum">${r.count ? `<b style="color:var(--ink)">${int(r.count)}</b>` : '<span class="faint">0</span>'}</td></tr>`).join('')}</tbody></table>`;

  const kept = `<table class="t compact dense"><thead><tr><th>Not cleaned on purpose</th><th class="r">Found</th><th>Left to the control</th></tr></thead><tbody>
    ${c.kept.map((k) => `<tr><td class="wrap"><span style="color:var(--ink);font-weight:500">${esc(k.name)}</span><span class="sub">${esc(k.detail)}</span></td>
      <td class="r tnum nowrap">${k.count === null ? '<span class="faint">—</span>' : int(k.count)}</td><td class="wrap muted" style="min-width:180px">${esc(k.control)}</td></tr>`).join('')}</tbody></table>`;

  return `<section class="card" id="cleaning">
    <div class="card-h"><h3>${icon('refresh', 15)} Data cleaning <span class="sub">· preliminary step — the analysis runs on the cleaned data</span></h3>
      <button class="btn sm" data-clean="download">${icon('download', 13)}Download cleaned ledger</button></div>
    <div class="card-b stack">
      <div class="vstats">
        ${stat('Cells cleaned', int(c.cellsChanged), c.cellsChanged ? `in ${plural(c.entriesChanged, 'entry', 'entries')}` : 'No value needed cleaning', c.cellsChanged ? '' : 'ok')}
        ${stat('Empty rows removed', int(c.rowsRemoved), c.rowsRemoved ? 'Rows with only blank cells' : 'None found')}
        ${stat('Entries after cleaning', int(c.rows.length), `${int(state.ctx.rows.length)} rows imported`)}
        ${stat('Coincides with anomaly criteria', int(ch.entriesCoinciding + ch.indirect.length), ch.identical ? 'Raw and cleaned findings identical' : `${plural(ch.diffs.length, 'finding')} differ`, ch.identical ? 'ok' : 'warn')}
      </div>
      ${verdict}
      <div class="grid-2" style="align-items:start">
        <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--r)">${rules}</div>
        <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--r)">${kept}</div>
      </div>
      ${changeLog(c, coincide)}
      ${ledgerViewer(c)}
    </div>
  </section>`;
}

function changeLog(c, coincide) {
  if (!c.changes.length) return `<div class="callout">${icon('info', 16)}<div class="grow"><b>Cleaning log: no change.</b> Every value was already in a standard format; the controls run on the data exactly as imported.</div></div>`;
  const list = ui.log === 'coincides' ? coincide : c.changes;
  const shown = list.slice(0, ui.logLimit);
  return `<div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <p class="nav-label" style="padding:0">Cleaning log · ${plural(c.changes.length, 'change')}</p>
      <div class="seg-ctl" role="group" aria-label="Log filter" style="margin-left:auto">
        <button data-clean="log-all" aria-pressed="${ui.log === 'all'}">All <span class="c">${c.changes.length}</span></button>
        <button data-clean="log-coincides" aria-pressed="${ui.log === 'coincides'}">Coinciding <span class="c">${coincide.length}</span></button>
      </div>
    </div>
    <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--r);max-height:420px;overflow:auto"><table class="t compact dense">
      <thead><tr><th class="r">Line</th><th>Entry_ID</th><th>Column</th><th>Original value</th><th>Cleaned value</th><th>Rule</th><th>Coincides with an anomaly criterion?</th></tr></thead>
      <tbody>${shown.map((x) => `<tr>
        <td class="r tnum muted">${x.line}</td><td class="id">${esc(x.entryId) || '<span class="faint">—</span>'}</td><td class="nowrap">${esc(x.column)}</td>
        <td><span class="readable" style="display:inline-block;padding:1px 6px">${visible(x.before)}</span></td>
        <td><span class="readable" style="display:inline-block;padding:1px 6px;background:var(--brand-50);border-color:var(--brand-100)">${esc(x.after)}</span></td>
        <td class="nowrap muted">${x.rules.map((k) => esc(c.rules.find((r) => r.key === k).name)).join(', ')}</td>
        <td class="wrap" style="min-width:220px">${x.coincides?.length ? `<span class="tag warn">${icon('alert', 11)}coincides</span><span class="sub">${esc(x.coincides.map(effectTxt).join(' · '))}${x.column !== '(whole row)' ? ' (entry level)' : ''}</span>` : '<span class="tag ok">no</span>'}</td>
      </tr>`).join('') || '<tr class="empty-row"><td colspan="7">No coinciding change.</td></tr>'}</tbody></table></div>
    ${list.length > shown.length ? `<p class="muted" style="font-size:12px;margin-top:6px">${int(shown.length)} of ${int(list.length)} changes shown. <button class="link-btn" data-clean="more">Show all</button> · the full log is in the downloaded file and in the Excel report.</p>` : ''}
    <p class="faint" style="font-size:11.5px;margin-top:6px">In original values: · space, ⍽ non-breaking space, ¤ invisible character, ⇥ tab, ↵ line break. “Entry level”: the findings of the entry differ between raw and cleaned data; all cleaned cells of that entry are marked.</p>
    ${c.check.indirect.length ? `<p class="muted" style="font-size:12.5px;margin-top:8px"><b>Indirect effects</b> (statistical controls whose peer groups changed): ${esc(c.check.indirect.map((d) => `${d.entryId} — ${effectTxt(d)}`).join('; '))}.</p>` : ''}
  </div>`;
}

function ledgerViewer(c) {
  if (!ui.showLedger) return `<div><button class="btn" data-clean="show">${icon('list', 14)}View the cleaned ledger (${int(c.rows.length)} entries)</button></div>`;
  const cols = state.ctx.columns;
  const changedByRaw = {};
  c.changes.forEach((x) => { (changedByRaw[x.rawIdx] ||= {})[x.column] = x; });
  let idx = c.rows.map((_, i) => i);
  if (ui.onlyChanged) idx = idx.filter((i) => changedByRaw[c.rawIndex[i]]);
  const pages = Math.max(1, Math.ceil(idx.length / PAGE));
  ui.page = Math.min(ui.page, pages);
  const slice = idx.slice((ui.page - 1) * PAGE, ui.page * PAGE);
  return `<div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <p class="nav-label" style="padding:0">Cleaned ledger</p>
      <label style="font-size:12.5px;display:flex;align-items:center;gap:6px;margin-left:auto"><input type="checkbox" data-clean="only" ${ui.onlyChanged ? 'checked' : ''} /> Only cleaned entries</label>
      <button class="btn sm ghost" data-clean="hide">Hide</button>
    </div>
    <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--r);max-height:520px;overflow:auto"><table class="t compact dense">
      <thead><tr><th class="r">Line</th>${cols.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead>
      <tbody>${slice.map((i) => {
        const raw = c.rawIndex[i];
        const chg = changedByRaw[raw] || {};
        return `<tr><td class="r tnum muted">${raw + 1}</td>${cols.map((k) => {
          const v = c.rows[i][k];
          const shown = (k === 'Posting_Date' || k === 'Document_Date') && typeof v === 'number' ? isoFromSerial(v) : v;
          return chg[k] ? `<td class="chg nowrap" title="Original: ${esc(chg[k].before)}">${esc(shown ?? '')}</td>` : `<td class="nowrap ${k === 'Amount' ? 'amt' : ''}">${esc(shown ?? '')}</td>`;
        }).join('')}</tr>`;
      }).join('') || `<tr class="empty-row"><td colspan="${cols.length + 1}">No cleaned entry.</td></tr>`}</tbody></table></div>
    <div class="pager" style="border:0;padding:8px 0 0">
      <span>${idx.length ? `Entries <b>${int((ui.page - 1) * PAGE + 1)}–${int((ui.page - 1) * PAGE + slice.length)}</b> of <b>${int(idx.length)}</b> · highlighted cells were cleaned (hover for the original value)` : ''}</span>
      <div class="ctrls"><button class="icon-btn" data-clean="prev" aria-label="Previous page" ${ui.page <= 1 ? 'disabled' : ''}>${icon('left', 16)}</button>
        <span class="tnum">${ui.page} / ${pages}</span>
        <button class="icon-btn" data-clean="next" aria-label="Next page" ${ui.page >= pages ? 'disabled' : ''}>${icon('right', 16)}</button></div>
    </div>
  </div>`;
}
const isoFromSerial = (n) => new Date((Math.floor(n) - 25569) * 86400000).toISOString().slice(0, 10);

/** Events of the cleaning card (delegated on the page element). */
export function bindCleaning(el) {
  const rerender = () => {
    const card = $('#cleaning', el);
    if (!card) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = cleaningCard();
    card.replaceWith(tmp.firstElementChild);
  };
  el.addEventListener('change', (ev) => {
    if (ev.target.dataset.clean === 'only') { ui.onlyChanged = ev.target.checked; ui.page = 1; rerender(); }
  });
  el.addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-clean]')?.dataset.clean;
    if (!a || a === 'only') return;
    if (a === 'download') {
      const name = `${state.fileName}_cleaned_ledger.xlsx`;
      exportCleanedLedger(state.clean, state.ctx.columns, name);
      toast(`Cleaned ledger downloaded: ${name}`);
      return;
    }
    if (a === 'log-all') ui.log = 'all';
    if (a === 'log-coincides') ui.log = 'coincides';
    if (a === 'more') ui.logLimit = Infinity;
    if (a === 'show') ui.showLedger = true;
    if (a === 'hide') ui.showLedger = false;
    if (a === 'prev') ui.page--;
    if (a === 'next') ui.page++;
    rerender();
  });
}
