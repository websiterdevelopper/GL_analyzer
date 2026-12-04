// =============================================================================
// drawer.js — anomaly investigation panel. Everything shown comes from the
// register entry produced by detection.js (findings, evidence, documents,
// explanations, action) and from the original ledger row.
// =============================================================================
import { fmtDate, STATEMENT, TYPE_LABEL } from '../detection.js';
import { state, ccName, cleaningFor } from '../session.js';
import { $, esc, icon, amt, badge, confidence, int, plural } from '../ui.js';

const drawer = $('#drawer');
const scrim = $('#drawerScrim');
let list = [];
let pos = 0;
let returnFocus = null;

/** Open register entry `regIndex`; `order` = register indices for previous/next navigation. */
export function openEntry(regIndex, order) {
  list = order?.length ? order : state.res.register.map((_, i) => i);
  pos = Math.max(0, list.indexOf(regIndex));
  if (list[pos] !== regIndex) { list = [regIndex, ...list]; pos = 0; }
  if (drawer.hidden) returnFocus = document.activeElement;
  draw();
  drawer.hidden = scrim.hidden = false;
  document.body.style.overflow = 'hidden';
  $('[data-close]', drawer).focus();
}

export function closeDrawer(restore = true) {
  if (drawer.hidden) return;
  drawer.hidden = scrim.hidden = true;
  document.body.style.overflow = '';
  document.querySelectorAll('tr.active').forEach((tr) => tr.classList.remove('active'));
  if (restore && returnFocus?.isConnected) returnFocus.focus();
}

scrim.addEventListener('click', () => closeDrawer());
drawer.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-close]')) return closeDrawer();
  const nav = ev.target.closest('[data-step]');
  if (nav) { pos = Math.min(list.length - 1, Math.max(0, pos + Number(nav.dataset.step))); draw(); return; }
  const rel = ev.target.closest('[data-reg]');
  if (rel) { const i = Number(rel.dataset.reg); if (!list.includes(i)) list.push(i); pos = list.indexOf(i); draw(); }
});
document.addEventListener('keydown', (ev) => {
  if (drawer.hidden) return;
  if (ev.key === 'Escape') { ev.preventDefault(); closeDrawer(); }
  if (ev.key === 'Tab') { // keep focus inside the dialog
    const f = [...drawer.querySelectorAll('button:not([disabled]), [href], summary, [tabindex]:not([tabindex="-1"])')];
    if (!f.length) return;
    if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
    else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
  }
});

const kv = (label, value, cls = '') => `<div class="${cls.includes('full') ? 'full' : ''}"><dt>${esc(label)}</dt><dd class="${cls.replace('full', '')}">${value || '<span class="faint">—</span>'}</dd></div>`;
const sec = (n, title, body) => `<section class="drawer-sec"><h4><span class="n">${n}</span>${esc(title)}</h4>${body}</section>`;
const bl = (items, ic) => items.length ? `<ul class="blist">${items.map((t) => `<li>${icon(ic, 14)}<span>${esc(t)}</span></li>`).join('')}</ul>` : '<p class="muted">None recorded.</p>';

function draw() {
  const { res, ctx } = state;
  const ri = list[pos];
  const r = res.register[ri];
  const e = r.entry;
  document.querySelectorAll('tr.active').forEach((tr) => tr.classList.remove('active'));
  document.querySelector(`tr[data-reg="${ri}"]`)?.classList.add('active');

  const ccLabel = ccName(e.cc);
  const usedControls = [...new Set(r.findings.map((f) => f.controlIndex).filter((i) => i !== undefined))].map((i) => res.controls[i]);
  const regIndexById = new Map(res.register.map((x, i) => [x.entry.id, i]));
  const related = r.related.map((id) => (regIndexById.has(id)
    ? `<button class="link-btn" data-reg="${regIndexById.get(id)}">${esc(id)}</button>`
    : `<span>${esc(id)}</span>`)).join(', ');
  const potential = r.statement === STATEMENT.POTENTIAL;
  const rawCols = ctx.columns.map((c) => {
    const v = c === 'Posting_Date' ? fmtDate(e.post) || e.raw[c] : c === 'Document_Date' ? fmtDate(e.doc) || e.raw[c] : e.raw[c];
    return `<tr><td class="muted nowrap">${esc(c)}</td><td>${esc(v ?? '')}</td></tr>`;
  }).join('');

  drawer.innerHTML = `
  <div class="drawer-h">
    <div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h2 id="drawerTitle">${esc(e.id)}</h2>${badge(r.priority)}${confidence(r.confidence)}</div>
      <div class="muted" style="font-size:12.5px;margin-top:2px">${esc(r.categories.join(' · '))}</div>
    </div>
    <span class="pos">${pos + 1} of ${list.length}</span>
    <button class="icon-btn" data-step="-1" aria-label="Previous anomaly" ${pos === 0 ? 'disabled' : ''}>${icon('up', 16)}</button>
    <button class="icon-btn" data-step="1" aria-label="Next anomaly" ${pos >= list.length - 1 ? 'disabled' : ''}>${icon('down', 16)}</button>
    <button class="icon-btn" data-close aria-label="Close investigation panel">${icon('x', 16)}</button>
  </div>
  <div class="drawer-b">
    <div class="callout ${potential ? 'warn' : 'info'}">${icon(potential ? 'alertCircle' : 'info', 16)}<div class="grow"><b>Suspicious entry — not a confirmed accounting error or fraud.</b><br>${esc(r.statement)} The controller must verify it against the supporting documents before reaching a conclusion.</div></div>

    ${sec(1, 'Entry identification', `<dl class="kv">
      ${kv('Entry_ID', esc(e.id))}
      ${kv('Transaction type', esc(typeLabel(e)))}
      ${kv('Posting date', esc(fmtDate(e.post)))}
      ${kv('Document date', esc(fmtDate(e.doc)))}
      ${kv('Posting delay', e.lag === null ? '' : `${int(e.lag)} day${Math.abs(e.lag) === 1 ? '' : 's'}${e.lag < 0 ? ' <span class="tag err">before document</span>' : ''}`)}
      ${kv('Posted by', `${esc(e.postedBy)}${e.isAuto ? ' <span class="tag">automated run</span>' : ''}`)}
      ${kv('Approved by', esc(e.approvedBy), 'full')}
    </dl>`)}

    ${sec(2, 'Original accounting information', `<dl class="kv">
      ${kv('Account', `${esc(e.account)} · ${esc(e.accountName)}`, 'full')}
      ${kv('Cost centre', `${esc(e.cc)}${ccLabel ? ` · ${esc(ccLabel)}` : ''}`)}
      ${kv('Product', esc(e.product))}
      ${kv('Supplier', esc(e.supplier))}
      ${kv('Invoice_No', esc(e.invoice))}
      ${kv('Description', esc(e.desc), 'full')}
      ${kv('Amount (MAD)', esc(amt(e.amount)), 'full amt')}
    </dl>
    ${cleanNote(e)}
    <details class="raw" style="margin-top:10px"><summary>All fields after data cleaning (${esc(ctx.glSheet)})</summary>
      <table class="t compact dense"><tbody>${rawCols}</tbody></table></details>`)}

    ${sec(3, 'Why the entry was flagged', `<p style="font-size:13.5px;color:var(--ink-2)">${esc(r.explanation)}</p>`)}

    ${sec(4, `Evidence · ${plural(r.findings.length, 'finding')}`, `<ul class="evidence">${r.findings.map((f) => `<li>
      <div class="eh">${badge(f.priority)}<b>${esc(f.control)}</b><span class="tag">${esc(f.category)}</span></div>
      <p>${esc(f.evidence)}</p><p class="x">${esc(f.explanation)}</p></li>`).join('')}</ul>
      ${r.related.length ? `<p class="muted" style="margin-top:8px;font-size:12.5px">Related entries: ${related}</p>` : ''}`)}

    ${sec(5, 'Control rules applied', usedControls.length ? usedControls.map((c) => `<div class="rule"><b>${esc(c.name)}</b>
      ${esc(c.category)} · ${int(c.tested)} entries tested · ${int(c.exceptions)} exception${c.exceptions === 1 ? '' : 's'}${c.notes ? `<small>${esc(c.notes)}</small>` : ''}</div>`).join('') : bl(r.controls, 'dot'))}

    ${sec(6, 'Possible legitimate explanations', bl(r.legit, 'checkCircle'))}

    ${sec(7, 'Risk priority and confidence', `<div class="risk">${badge(r.priority)}${confidence(r.confidence)}${r.escalated ? '<span class="tag warn">Priority raised one level</span>' : ''}</div>
      <p class="muted" style="font-size:12.5px;margin-top:8px">${r.escalated ? 'Priority raised because several independent anomaly categories concern the same entry. ' : ''}Priority reflects the most severe finding; confidence reflects how directly the data supports it.</p>`)}

    ${sec(8, 'Documents to request', bl(r.docs, 'clipboard'))}

    ${sec(9, 'Recommended investigation action', `<div class="action-box">${esc(r.action)}</div>`)}
  </div>`;
}

const typeLabel = (e) => TYPE_LABEL[e.type] || e.type;

function cleanNote(e) {
  const { changes, coincides } = cleaningFor(e);
  if (!changes.length) return '';
  return `<div class="clean-note"><b>Cleaned before the analysis:</b> ${changes.map((c) => `${esc(c.column)} “${esc(c.before)}” → “${esc(c.after)}”`).join(' · ')}${coincides.length
    ? `<br><b>Coincides with an anomaly criterion:</b> ${esc(coincides.map((d) => `${d.effect === 'removed' ? 'alert removed' : 'alert added'} — ${d.control}`).join('; '))}` : ''}</div>`;
}
