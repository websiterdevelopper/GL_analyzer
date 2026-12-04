// =============================================================================
// controls.js — user-defined criteria.
//  A. Natural language -> Gemini translates -> the user REVIEWS / EDITS -> applies.
//  B. Manual rule builder (no AI).
// In both cases the criterion is validated by rules.validateCriterion and executed
// locally by rules.applyCriterion on every entry. Gemini never sees ledger rows.
// =============================================================================
import { fmtDate } from '../detection.js';
import { FIELDS, OPERATORS, describeCriterion } from '../rules.js';
import { state, addCriterion, removeCriterion, checkDraft, fieldType, catalogue, extraColumns, interpret } from '../session.js';
import { refresh } from '../nav.js';
import { $, esc, icon, int, amt, badge, plural, toast } from '../ui.js';
import { openEntry } from './drawer.js';

const OPS_BY_TYPE = {
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'not_in', 'is_empty', 'is_not_empty'],
  boolean: ['eq', 'neq'],
};
const NO_VALUE = ['is_empty', 'is_not_empty'];
const EXAMPLES = [
  'Flag all transactions above 30,000 MAD posted during the last three days of the month.',
  'Entries above 40,000 MAD posted in December 2025 without approver, priority high',
  'Écritures du centre CC80 passées un samedi ou un dimanche',
  'Manual entries posted more than 5 days after the document date',
];

// view-local UI state (kept while navigating; reset when a new analysis is run)
const ui = { res: null, mode: 'ai', prompt: '', busy: false, note: null, manual: null, open: new Set(), cat: null };
const newManual = () => ({ label: '', priority: 'MEDIUM', logic: 'AND', conditions: [{ field: 'Amount', operator: 'gt', value: '', value2: '' }] });

export function mount(el) {
  if (!state.res) {
    el.innerHTML = `<div class="page-head"><div><h2>Custom controls</h2><p>Add your own detection criteria on top of the standard controls.</p></div></div>
      <section class="card"><div class="empty"><div class="ic">${icon('sliders', 20)}</div><h3>No analysis yet</h3>
      <p>Custom criteria are applied to the analysed ledger. Import the workbook and run the analysis first.</p><a class="btn primary" href="#/ledger">${icon('upload', 15)}Go to Ledger Analysis</a></div></section>`;
    return;
  }
  if (ui.res !== state.res) Object.assign(ui, { res: state.res, note: null, manual: newManual(), open: new Set(), cat: catalogue() });

  el.innerHTML = `
  <div class="page-head">
    <div><h2>Custom controls</h2><p>Flag additional entries with your own conditions. Criteria are executed by the application on all ${int(state.res.entries.length)} entries; they complement the standard controls and never change them.</p></div>
  </div>
  <div class="split">
    <section class="card">
      <div class="card-h">
        <div class="seg-ctl" role="tablist" aria-label="Creation mode">
          <button role="tab" data-mode="ai" aria-pressed="${ui.mode === 'ai'}" aria-selected="${ui.mode === 'ai'}">${icon('sparkles', 14)}Natural language</button>
          <button role="tab" data-mode="manual" aria-pressed="${ui.mode === 'manual'}" aria-selected="${ui.mode === 'manual'}">${icon('sliders', 14)}Manual builder</button>
        </div>
        <span class="sub">${ui.mode === 'ai' ? 'Gemini translates; you review; the app applies' : 'No AI involved'}</span>
      </div>
      <div class="card-b" role="tabpanel">${ui.mode === 'ai' ? aiPanel() : `<div class="stack">
        <p class="muted" style="font-size:13px">Choose a field, an operator and a value. Add as many conditions as needed and choose whether all or any of them must be true.</p>
        ${editor(ui.manual, 'manual')}</div>`}</div>
    </section>
    <aside class="card">
      <div class="card-h"><h3>${icon('shield', 15)} Data sent to Gemini</h3></div>
      <div class="card-b privacy-box">
        <div class="row yes">${icon('send', 15)}<div><b>Sent:</b> the text you type, the field names, the lists of codes and names (accounts, cost centres, products, suppliers, users, months), the Amount range, the approval threshold and the automated-user prefix.</div></div>
        <div class="row no">${icon('lock', 15)}<div><b>Never sent:</b> ledger rows, individual amounts, descriptions, invoice numbers or Entry_IDs. Matching is performed in this browser.</div></div>
        <div class="row no">${icon('checkCircle', 15)}<div><b>Under your control:</b> Gemini's interpretation is shown as editable conditions and is applied only when you validate it.</div></div>
      </div>
      <div class="card-f">The manual builder works without any network call.</div>
    </aside>
  </div>
  ${ui.mode === 'ai' && state.drafts.length ? reviewPanel() : ''}
  <section class="card" style="margin-top:16px">
    <div class="card-h"><h3>Applied criteria <span class="sub">· ${plural(state.criteria.length, 'criterion', 'criteria')} · included in the Excel and Word reports</span></h3></div>
    ${state.criteria.length ? `<div class="card-b">${state.criteria.map(critCard).join('')}</div>`
      : `<div class="empty" style="padding:32px"><div class="ic">${icon('list', 20)}</div><h3>No custom criterion yet</h3><p>Criteria you apply appear here with their matching entries.${state.ctx.adminRules.length ? '' : ' A <code>Control_Rules</code> sheet in the workbook is also loaded here automatically.'}</p></div>`}
  </section>`;

  bind(el);
}

// ----------------------------------------------------------------------------- A. natural language
function aiPanel() {
  const n = ui.note;
  return `
    <label class="field"><span>Describe the entries to flag</span>
      <textarea class="textarea" id="prompt" rows="4" placeholder="e.g. Flag all transactions above 30,000 MAD posted during the last three days of the month.">${esc(ui.prompt)}</textarea></label>
    <div class="examples" aria-label="Examples">${EXAMPLES.map((x) => `<button class="example" data-example="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    <div style="display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap">
      <button class="btn primary" id="runGemini" ${ui.busy ? 'disabled aria-busy="true"' : ''}>${ui.busy ? '<span class="spinner"></span>Interpreting…' : `${icon('sparkles', 15)}Interpret with Gemini`}</button>
      <span class="muted" style="font-size:12.5px">English or French · <kbd>Ctrl</kbd> + <kbd>Enter</kbd></span>
    </div>
    ${n ? `<div class="callout ${n.kind}" style="margin-top:14px" role="${n.kind === 'err' ? 'alert' : 'status'}">${icon(n.kind === 'err' ? 'xCircle' : n.kind === 'warn' ? 'info' : 'checkCircle', 16)}
      <div class="grow">${n.title ? `<b>${esc(n.title)}</b><br>` : ''}${esc(n.text)}
      ${n.kind === 'err' ? `<div style="margin-top:8px"><button class="btn sm" data-mode="manual">${icon('sliders', 13)}Use the manual builder</button></div>` : ''}</div></div>` : ''}`;
}

function reviewPanel() {
  const d0 = state.drafts[0];
  return `<section class="card" style="margin-top:16px" id="review">
    <div class="card-h"><h3>${icon('sparkles', 15)} Review Gemini's interpretation <span class="sub">· nothing is applied until you validate</span></h3>
      <div style="display:flex;gap:8px">${state.drafts.length > 1 ? `<button class="btn sm primary" data-act="applyAll">${icon('check', 13, 3)}Apply all ${state.drafts.length}</button>` : ''}
      <button class="btn sm ghost" data-act="discardAll">Discard</button></div></div>
    <div class="card-b">
      <div class="ai-msg">${icon('sparkles', 15)}<div><b style="color:var(--ink)">Your request:</b> “${esc(d0.request)}”${d0.message ? `<br><span class="muted">Gemini: ${esc(d0.message)}</span>` : ''}</div></div>
      ${state.drafts.map((d, i) => editor(d, `draft:${i}`)).join('')}
    </div></section>`;
}

// ----------------------------------------------------------------------------- shared criterion editor
function editor(d, key) {
  const isDraft = key.startsWith('draft');
  const chk = checkDraft(d);
  return `<div class="editor" data-ed="${key}">
    <div class="editor-h">
      <label class="field"><span>Criterion name</span><input class="input" data-k="label" value="${esc(d.label)}" placeholder="Optional — generated from the conditions" maxlength="120" /></label>
      <label class="field"><span>Priority</span><select class="select" data-k="priority">${['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((p) => `<option value="${p}" ${d.priority === p ? 'selected' : ''}>${p[0] + p.slice(1).toLowerCase()}</option>`).join('')}</select></label>
      <label class="field"><span>Combine conditions</span><select class="select" data-k="logic"><option value="AND" ${d.logic === 'AND' ? 'selected' : ''}>All must be true (AND)</option><option value="OR" ${d.logic === 'OR' ? 'selected' : ''}>Any can be true (OR)</option></select></label>
    </div>
    <div class="cond-rows">${d.conditions.map((c, i) => condRow(c, i, d)).join('')}
      <div><button class="btn sm ghost" data-act="addCond">${icon('plus', 13)}Add condition</button></div>
    </div>
    <div class="editor-f">
      <div class="preview" data-preview>${preview(chk)}</div>
      ${isDraft ? `<button class="btn sm ghost" data-act="discard">Discard</button>` : `<button class="btn sm ghost" data-act="resetManual">Reset</button>`}
      <button class="btn primary" data-act="${isDraft ? 'applyDraft' : 'applyManual'}">${icon('check', 14, 3)}${isDraft ? 'Validate & apply' : 'Apply criteria'}</button>
    </div>
  </div>`;
}

function preview(chk) {
  if (chk.error) return `<span class="err">${icon('alertCircle', 13)} ${esc(chk.error)}</span>`;
  return `Reads as <span class="readable" style="display:inline;padding:1px 6px">${esc(describeCriterion(chk.criterion))}</span> · <b>${plural(chk.count, 'entry', 'entries')}</b> currently match`;
}

function condRow(c, i, d) {
  const type = fieldType(c.field);
  const ops = [...(OPS_BY_TYPE[type] || Object.keys(OPERATORS))];
  if (!ops.includes(c.operator)) ops.push(c.operator);
  const extra = extraColumns();
  const og = (label, names) => names.length ? `<optgroup label="${label}">${names.map((f) => `<option ${f === c.field ? 'selected' : ''}>${esc(f)}</option>`).join('')}</optgroup>` : '';
  const known = [...Object.keys(FIELDS), ...extra];
  const fieldOpts = og('Ledger columns', Object.keys(FIELDS).filter((f) => !FIELDS[f].derived)) + og('Derived fields', Object.keys(FIELDS).filter((f) => FIELDS[f].derived))
    + og('Additional columns', extra) + (known.includes(c.field) ? '' : `<option selected>${esc(c.field)}</option>`);
  const cat = ui.cat[c.field] || {};
  const listId = cat.values ? `dl-${c.field}` : '';
  const ph = c.operator === 'in' || c.operator === 'not_in' ? 'comma-separated values' : type === 'date' ? 'YYYY-MM-DD or YYYY-MM' : type === 'number' ? (c.field === 'Amount' ? 'e.g. 30000' : 'number') : 'value';
  const valInput = (k, v) => type === 'boolean'
    ? `<select class="select" data-k="${k}" data-i="${i}"><option value="true" ${String(v) === 'true' ? 'selected' : ''}>true</option><option value="false" ${String(v) === 'false' ? 'selected' : ''}>false</option></select>`
    : `<input class="input" data-k="${k}" data-i="${i}" value="${esc(v ?? '')}" placeholder="${ph}" ${listId ? `list="${listId}"` : ''} ${type === 'number' && !['in', 'not_in'].includes(c.operator) ? 'inputmode="decimal"' : ''} aria-label="Value" />`;
  const hint = FIELDS[c.field]?.derived ? `Derived: ${FIELDS[c.field].derived}` : cat.min !== undefined ? `Range in this ledger: ${amt(cat.min)} to ${amt(cat.max)}` : cat.values ? `${cat.values.length} known values — start typing for suggestions` : '';
  return `<div class="cond">
    <span class="join">${i === 0 ? 'Where' : d.logic === 'OR' ? 'or' : 'and'}</span>
    <select class="select" data-k="field" data-i="${i}" aria-label="Field">${fieldOpts}</select>
    <select class="select" data-k="operator" data-i="${i}" aria-label="Operator">${ops.map((o) => `<option value="${o}" ${o === c.operator ? 'selected' : ''}>${esc(OPERATORS[o]?.label || o)}</option>`).join('')}</select>
    <div class="vals">${NO_VALUE.includes(c.operator) ? '<span class="muted" style="font-size:12.5px">no value needed</span>'
      : valInput('value', c.value) + (c.operator === 'between' ? `<span class="and">and</span>${valInput('value2', c.value2)}` : '')}</div>
    <button class="icon-btn" data-act="delCond" data-i="${i}" aria-label="Remove condition" ${d.conditions.length === 1 ? 'disabled' : ''}>${icon('trash', 15)}</button>
    ${hint ? `<div class="cond-hint">${esc(hint)}</div>` : ''}
    ${listId ? `<datalist id="${listId}">${cat.values.map((v) => `<option value="${esc(v)}"></option>`).join('')}</datalist>` : ''}
  </div>`;
}

const model = (key) => (key === 'manual' ? ui.manual : state.drafts[Number(key.split(':')[1])]);

// ----------------------------------------------------------------------------- applied criteria
function critCard(c) {
  const already = c.matches.filter((e) => e.flagged).length;
  const open = ui.open.has(c.id);
  const regByIdx = new Map(state.res.register.map((r, i) => [r.entry.idx, i]));
  return `<div class="crit-card">
    <div class="crit-h">
      <div class="t1"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${badge(c.priority)}<b>${esc(c.label)}</b></div>
        <div class="readable" style="margin-top:8px">${esc(describeCriterion(c))}</div>
        <div class="src">Source: ${esc(c.source)}${c.request ? ` · request “${esc(c.request)}”` : ''}</div></div>
      <div class="cnt"><b>${int(c.matches.length)}</b><span>matching entr${c.matches.length === 1 ? 'y' : 'ies'}${c.matches.length ? `<br>${int(already)} already in the register` : ''}</span></div>
    </div>
    <div class="crit-body" style="display:flex;gap:8px">
      ${c.matches.length ? `<button class="btn sm" data-act="toggle" data-id="${c.id}" aria-expanded="${open}">${icon(open ? 'up' : 'down', 13)}${open ? 'Hide' : 'Show'} matches</button>` : ''}
      <button class="btn sm danger-ghost" data-act="remove" data-id="${c.id}">${icon('trash', 13)}Remove</button>
    </div>
    ${open && c.matches.length ? `<div class="crit-matches table-wrap"><table class="t compact dense">
      <thead><tr><th>Entry_ID</th><th>Posting date</th><th>Account</th><th>Cost centre</th><th>Supplier</th><th>Invoice_No</th><th class="r">Amount (MAD)</th><th>Description</th><th>Posted by</th><th>Approved by</th></tr></thead>
      <tbody>${c.matches.slice(0, 500).map((e) => `<tr>
        <td class="id">${regByIdx.has(e.idx) ? `<button class="link-btn" data-open="${regByIdx.get(e.idx)}" title="Also flagged by the standard controls — open the investigation">${icon('flag', 12)} ${esc(e.id)}</button>` : esc(e.id)}</td>
        <td class="nowrap tnum">${fmtDate(e.post)}</td><td>${esc(e.account)}</td><td>${esc(e.cc)}</td><td class="clip">${esc(e.supplier)}</td><td class="nowrap">${esc(e.invoice)}</td>
        <td class="amt ${e.amount < 0 ? 'neg' : ''}">${esc(amt(e.amount))}</td><td class="clip">${esc(e.desc)}</td><td>${esc(e.postedBy)}</td><td>${esc(e.approvedBy)}</td></tr>`).join('')}</tbody></table>
      ${c.matches.length > 500 ? `<p class="muted" style="padding:8px 12px;font-size:12px">First 500 shown — all ${int(c.matches.length)} are in the Excel report.</p>` : ''}</div>` : ''}
  </div>`;
}

// ----------------------------------------------------------------------------- events
function bind(el) {
  const rerenderEditor = (edEl) => {
    const key = edEl.dataset.ed;
    const tmp = document.createElement('div');
    tmp.innerHTML = editor(model(key), key);
    edEl.replaceWith(tmp.firstElementChild);
  };

  el.addEventListener('input', (ev) => {
    if (ev.target.id === 'prompt') { ui.prompt = ev.target.value; return; }
    const edEl = ev.target.closest('[data-ed]');
    const k = ev.target.dataset.k;
    if (!edEl || !k || ev.target.tagName === 'SELECT') return;
    const d = model(edEl.dataset.ed);
    if (ev.target.dataset.i !== undefined) d.conditions[Number(ev.target.dataset.i)][k] = ev.target.value; else d[k] = ev.target.value;
    d.edited = true;
    $('[data-preview]', edEl).innerHTML = preview(checkDraft(d));
  });

  el.addEventListener('change', (ev) => {
    const edEl = ev.target.closest('[data-ed]');
    const k = ev.target.dataset.k;
    if (!edEl || !k || ev.target.tagName !== 'SELECT') return;
    const d = model(edEl.dataset.ed);
    d.edited = true;
    if (ev.target.dataset.i === undefined) { d[k] = ev.target.value; rerenderEditor(edEl); return; }
    const c = d.conditions[Number(ev.target.dataset.i)];
    c[k] = ev.target.value;
    if (k === 'field') {
      const type = fieldType(c.field);
      const ops = OPS_BY_TYPE[type] || Object.keys(OPERATORS);
      if (!ops.includes(c.operator)) c.operator = 'eq';
      if (type === 'boolean') c.value = 'true';
      else if (/^(true|false)$/.test(c.value)) c.value = '';
    }
    rerenderEditor(edEl);
    $(`[data-ed="${edEl.dataset.ed}"] [data-k="${k}"][data-i="${ev.target.dataset.i}"]`, el)?.focus();
  });

  el.addEventListener('keydown', (ev) => {
    if (ev.target.id === 'prompt' && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); $('#runGemini', el)?.click(); }
  });

  el.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.mode) { ui.mode = t.dataset.mode; return refresh(); }
    if (t.dataset.example) { ui.prompt = t.dataset.example; const p = $('#prompt', el); p.value = ui.prompt; p.focus(); return; }
    if (t.dataset.open) return openEntry(Number(t.dataset.open));
    if (t.id === 'runGemini') return runGemini(el);
    const act = t.dataset.act;
    const edEl = t.closest('[data-ed]');
    const key = edEl?.dataset.ed;
    if (act === 'addCond') {
      const d = model(key);
      const last = d.conditions[d.conditions.length - 1];
      d.conditions.push({ field: last?.field || 'Amount', operator: last?.operator || 'eq', value: '', value2: '' });
      d.edited = true;
      rerenderEditor(edEl);
      [...el.querySelectorAll(`[data-ed="${key}"] .cond`)].pop()?.querySelector('[data-k="value"]')?.focus();
    }
    if (act === 'delCond') { const d = model(key); d.conditions.splice(Number(t.dataset.i), 1); d.edited = true; rerenderEditor(edEl); }
    if (act === 'resetManual') { ui.manual = newManual(); refresh(); }
    if (act === 'applyManual') {
      const chk = checkDraft(ui.manual);
      if (chk.error) { $('[data-preview]', edEl).innerHTML = preview(chk); toast(chk.error, 'err'); return; }
      const c = addCriterion({ ...chk.criterion, source: 'Manual rule builder' });
      ui.manual = newManual();
      ui.open.add(c.id);
      toast(`Criterion applied: ${c.matches.length} matching entr${c.matches.length === 1 ? 'y' : 'ies'}.`);
      refresh();
    }
    if (act === 'applyDraft') applyDrafts([Number(key.split(':')[1])]);
    if (act === 'applyAll') applyDrafts(state.drafts.map((_, i) => i));
    if (act === 'discard') { state.drafts.splice(Number(key.split(':')[1]), 1); refresh(); }
    if (act === 'discardAll') { state.drafts = []; ui.note = null; refresh(); }
    if (act === 'toggle') { const id = Number(t.dataset.id); ui.open.has(id) ? ui.open.delete(id) : ui.open.add(id); refresh(); }
    if (act === 'remove') { removeCriterion(Number(t.dataset.id)); toast('Criterion removed.'); refresh(); }
  });
}

function applyDrafts(indices) {
  const applied = [];
  for (const i of indices) {
    const d = state.drafts[i];
    const chk = checkDraft(d);
    if (chk.error) { toast(`"${d.label || 'Criterion'}" not applied: ${chk.error}`, 'err'); continue; }
    applied.push(i);
    const c = addCriterion({ ...chk.criterion, source: `${d.source} — ${d.edited ? 'edited and validated' : 'validated'} by the user`, message: d.message, request: d.request });
    ui.open.add(c.id);
  }
  state.drafts = state.drafts.filter((_, i) => !applied.includes(i));
  if (applied.length) {
    ui.note = state.drafts.length ? ui.note : null;
    toast(`${plural(applied.length, 'criterion', 'criteria')} applied to the ledger.`);
  }
  refresh();
}

async function runGemini(el) {
  const text = ($('#prompt', el)?.value || '').trim();
  ui.prompt = text;
  if (!text) { ui.note = { kind: 'warn', text: 'Type the conditions you want to apply first.' }; return refresh(); }
  ui.busy = true; ui.note = null; state.drafts = [];
  refresh();
  try {
    const drafts = await interpret(text);
    ui.note = { kind: 'ok', text: `${plural(drafts.length, 'criterion', 'criteria')} interpreted. Review the conditions below, adjust them if needed, then validate.` };
  } catch (err) {
    if (err.clarification) ui.note = { kind: 'warn', title: 'Gemini needs more detail', text: `${err.message} — please complete your request.` };
    else { console.error(err); ui.note = { kind: 'err', title: 'Gemini could not interpret the request', text: err.message }; }
  } finally {
    ui.busy = false;
    refresh();
    if (state.drafts.length) document.getElementById('review')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
