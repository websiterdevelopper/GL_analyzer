// anomalies.js — anomaly register: search, filters, sorting, pagination; opens the investigation drawer.
import { PRIORITIES, CATEGORY, isoDate, fmtDate } from '../detection.js';
import { state, DEFAULT_FILTERS, ccName } from '../session.js';
import { $, $$, esc, icon, int, amt, badge, confidence, cap, monthLabel, plural } from '../ui.js';
import { PRIORITY_MARK } from '../charts.js';
import { openEntry } from './drawer.js';

const PRIO_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
const CONF_RANK = { High: 3, Medium: 2, Low: 1 };
const COLUMNS = [
  ['priority', 'Priority'], ['id', 'Entry_ID'], ['date', 'Posting date'], ['account', 'Account'], ['cc', 'Cost centre'],
  ['supplier', 'Supplier'], ['invoice', 'Invoice_No'], ['amount', 'Amount (MAD)', 'r'], ['category', 'Anomaly category'], ['confidence', 'Confidence'],
];
const SORTERS = {
  priority: (r) => PRIO_RANK[r.priority] * 1e12 + Math.abs(r.entry.amount || 0),
  id: (r) => r.entry.id, date: (r) => isoDate(r.entry.post), account: (r) => r.entry.account, cc: (r) => r.entry.cc,
  supplier: (r) => r.entry.supplier.toLowerCase(), invoice: (r) => r.entry.invoice, amount: (r) => r.entry.amount ?? -Infinity,
  category: (r) => r.categories[0] || '', confidence: (r) => CONF_RANK[r.confidence] || 0,
};

const haystack = new WeakMap();
const text = (r) => {
  if (!haystack.has(r)) {
    const e = r.entry;
    haystack.set(r, [e.id, e.supplier, e.invoice, e.desc, e.postedBy, e.approvedBy, e.account, e.accountName, e.cc, e.product,
      r.evidence, r.categories.join(' '), r.controls.join(' '), e.amount, amt(e.amount)].join(' ').toLowerCase());
  }
  return haystack.get(r);
};

/** Register indices matching the filters; `except` ignores one filter (for facet counts). */
export function filteredIndices(except) {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const out = [];
  state.res.register.forEach((r, i) => {
    if (except !== 'priority' && f.priority !== 'ALL' && r.priority !== f.priority) return;
    if (f.category && !r.categories.includes(f.category)) return;
    if (f.month && isoDate(r.entry.post).slice(0, 7) !== f.month) return;
    if (f.cc && r.entry.cc !== f.cc) return;
    if (q && !q.split(/\s+/).every((w) => text(r).includes(w))) return;
    out.push(i);
  });
  const { key, dir } = state.sort;
  if (key !== 'default' && SORTERS[key]) {
    const reg = state.res.register;
    const g = SORTERS[key];
    out.sort((a, b) => { const x = g(reg[a]), y = g(reg[b]); return (x < y ? -1 : x > y ? 1 : a - b) * (dir === 'asc' ? 1 : -1); });
  }
  return out;
}

export function mount(el) {
  if (!state.res) {
    el.innerHTML = `<div class="page-head"><div><h2>Anomalies</h2><p>The anomaly register lists every entry flagged by the standard controls.</p></div></div>
      <section class="card"><div class="empty"><div class="ic">${icon('alert', 20)}</div><h3>No analysis yet</h3>
      <p>Import the workbook and run the analysis to build the anomaly register.</p><a class="btn primary" href="#/ledger">${icon('upload', 15)}Go to Ledger Analysis</a></div></section>`;
    return;
  }
  const reg = state.res.register;
  const cats = [...Object.values(CATEGORY).filter((c) => reg.some((r) => r.categories.includes(c))),
    ...[...new Set(reg.flatMap((r) => r.categories))].filter((c) => !Object.values(CATEGORY).includes(c))];
  const months = [...new Set(reg.map((r) => isoDate(r.entry.post).slice(0, 7)).filter(Boolean))].sort();
  const ccs = [...new Set(reg.map((r) => r.entry.cc).filter(Boolean))].sort();
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const f = state.filters;

  el.innerHTML = `
  <div class="page-head">
    <div><h2>Anomaly register</h2><p>One row per suspicious entry, ordered by priority then amount. Open an entry to see the evidence, the control applied, possible legitimate explanations and the documents to request.</p></div>
    <div class="actions"><a class="btn" href="#/reports">${icon('download', 15)}Export</a></div>
  </div>
  <section class="card">
    <div class="toolbar" role="search">
      <label class="input-icon">${icon('search', 15)}<span class="sr-only">Search the register</span>
        <input class="input" id="q" type="search" placeholder="Search Entry_ID, supplier, invoice, user, evidence…" value="${esc(f.q)}" autocomplete="off" /></label>
      <div class="seg-ctl" id="prio" role="group" aria-label="Priority"></div>
      <select class="select" id="fCat" aria-label="Category">${opt('', 'All categories', f.category)}${cats.map((c) => opt(c, c, f.category)).join('')}</select>
      <select class="select" id="fMonth" aria-label="Posting period">${opt('', 'All periods', f.month)}${months.map((m) => opt(m, monthLabel(m), f.month)).join('')}</select>
      <select class="select" id="fCC" aria-label="Cost centre">${opt('', 'All cost centres', f.cc)}${ccs.map((c) => opt(c, `${c}${ccName(c) ? ' · ' + ccName(c) : ''}`, f.cc)).join('')}</select>
    </div>
    <div class="active-filters" id="active" hidden></div>
    <div class="table-wrap"><table class="t" id="tbl">
      <thead><tr>${COLUMNS.map(([k, l, c]) => `<th class="${c || ''}" data-col="${k}"><button class="sort" data-sort="${k}">${l}<span class="si"></span></button></th>`).join('')}</tr></thead>
      <tbody id="rows"></tbody></table></div>
    <div class="pager" id="pager"></div>
  </section>`;

  const update = () => renderBody(el);
  let t;
  $('#q', el).addEventListener('input', (ev) => { clearTimeout(t); t = setTimeout(() => { state.filters.q = ev.target.value; state.page = 1; update(); }, 120); });
  $('#fCat', el).addEventListener('change', (ev) => { state.filters.category = ev.target.value; state.page = 1; update(); });
  $('#fMonth', el).addEventListener('change', (ev) => { state.filters.month = ev.target.value; state.page = 1; update(); });
  $('#fCC', el).addEventListener('change', (ev) => { state.filters.cc = ev.target.value; state.page = 1; update(); });
  $('#prio', el).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-p]'); if (!b) return;
    state.filters.priority = b.dataset.p; state.page = 1; update();
  });
  $('#active', el).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-clear]'); if (!b) return;
    const k = b.dataset.clear;
    if (k === 'all') state.filters = DEFAULT_FILTERS(); else state.filters[k] = DEFAULT_FILTERS()[k];
    state.page = 1;
    $('#q', el).value = state.filters.q;
    $('#fCat', el).value = state.filters.category; $('#fMonth', el).value = state.filters.month; $('#fCC', el).value = state.filters.cc;
    update();
  });
  $('#tbl thead', el).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-sort]'); if (!b) return;
    const k = b.dataset.sort;
    const s = state.sort;
    if (s.key !== k) state.sort = { key: k, dir: ['id', 'date', 'account', 'cc', 'supplier', 'invoice', 'category'].includes(k) ? 'asc' : 'desc' };
    else if ((s.dir === 'asc') === ['id', 'date', 'account', 'cc', 'supplier', 'invoice', 'category'].includes(k)) state.sort = { key: k, dir: s.dir === 'asc' ? 'desc' : 'asc' };
    else state.sort = { key: 'default', dir: 'desc' }; // third click: back to the register order
    update();
  });
  const open = (tr) => openEntry(Number(tr.dataset.reg), filteredIndices());
  $('#rows', el).addEventListener('click', (ev) => { const tr = ev.target.closest('tr[data-reg]'); if (tr) open(tr); });
  $('#rows', el).addEventListener('keydown', (ev) => {
    const tr = ev.target.closest('tr[data-reg]'); if (!tr) return;
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(tr); }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); tr.nextElementSibling?.focus(); }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); tr.previousElementSibling?.focus(); }
  });
  $('#pager', el).addEventListener('click', (ev) => { const b = ev.target.closest('[data-page]'); if (b) { state.page += Number(b.dataset.page); update(); } });
  $('#pager', el).addEventListener('change', (ev) => { if (ev.target.id === 'psize') { state.pageSize = Number(ev.target.value); state.page = 1; update(); } });
  document.addEventListener('keydown', function slash(ev) {
    if (!el.isConnected) return document.removeEventListener('keydown', slash);
    if (ev.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName) && $('#drawer').hidden) { ev.preventDefault(); $('#q', el).focus(); }
  });
  update();
}

function renderBody(el) {
  const reg = state.res.register;
  const f = state.filters;
  const idx = filteredIndices();
  const facet = filteredIndices('priority');
  const counts = Object.fromEntries(PRIORITIES.map((p) => [p, facet.filter((i) => reg[i].priority === p).length]));

  $('#prio', el).innerHTML = ['ALL', ...PRIORITIES].map((p) => `<button type="button" data-p="${p}" aria-pressed="${f.priority === p}">
    ${p === 'ALL' ? 'All' : `<i style="background:${PRIORITY_MARK[p]}"></i>${cap(p)}`} <span class="c">${p === 'ALL' ? facet.length : counts[p]}</span></button>`).join('');

  const chips = [];
  if (f.q.trim()) chips.push(['q', 'Search', `"${f.q.trim()}"`]);
  if (f.priority !== 'ALL') chips.push(['priority', 'Priority', cap(f.priority)]);
  if (f.category) chips.push(['category', 'Category', f.category]);
  if (f.month) chips.push(['month', 'Period', monthLabel(f.month)]);
  if (f.cc) chips.push(['cc', 'Cost centre', f.cc]);
  const active = $('#active', el);
  active.hidden = !chips.length;
  active.innerHTML = chips.length ? `<span>${icon('list', 13)} ${plural(idx.length, 'entry', 'entries')} match</span>
    ${chips.map(([k, l, v]) => `<span class="fchip">${esc(l)}: <b>${esc(v)}</b><button data-clear="${k}" aria-label="Remove filter ${esc(l)}">${icon('x', 12)}</button></span>`).join('')}
    <button class="link-btn" data-clear="all" style="font-size:12.5px;margin-left:4px">Clear all</button>` : '';

  $$('#tbl th[data-col]', el).forEach((th) => {
    const on = state.sort.key === th.dataset.col;
    if (on) th.setAttribute('aria-sort', state.sort.dir === 'asc' ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort');
    th.querySelector('.si').innerHTML = icon(on ? (state.sort.dir === 'asc' ? 'sortAsc' : 'sortDesc') : 'sort', 12);
  });

  const pages = Math.max(1, Math.ceil(idx.length / state.pageSize));
  state.page = Math.min(Math.max(1, state.page), pages);
  const start = (state.page - 1) * state.pageSize;
  const slice = idx.slice(start, start + state.pageSize);

  $('#rows', el).innerHTML = slice.length ? slice.map((i) => {
    const r = reg[i];
    const e = r.entry;
    const mainControl = r.findings[0]?.control || '';
    return `<tr class="click" tabindex="0" data-reg="${i}" aria-label="Investigate ${esc(e.id)}, ${cap(r.priority)} priority">
      <td>${badge(r.priority)}</td>
      <td class="id">${esc(e.id)}</td>
      <td class="nowrap tnum">${fmtDate(e.post)}</td>
      <td class="nowrap" title="${esc(e.account)} · ${esc(e.accountName)}">${esc(e.account)}<span class="sub clip" style="max-width:96px">${esc(e.accountName)}</span></td>
      <td class="nowrap" title="${esc(ccName(e.cc))}">${esc(e.cc)}</td>
      <td class="clip" title="${esc(e.supplier)}">${esc(e.supplier) || '<span class="faint">—</span>'}</td>
      <td class="nowrap">${esc(e.invoice) || '<span class="faint">—</span>'}</td>
      <td class="amt ${e.amount < 0 ? 'neg' : ''}">${esc(amt(e.amount))}</td>
      <td class="nowrap" title="${esc(r.categories.join(', '))}"><span class="clip" style="display:block;max-width:150px">${esc(r.categories[0])}${r.categories.length > 1 ? ` <span class="faint">+${r.categories.length - 1}</span>` : ''}</span><span class="sub clip" style="max-width:150px">${esc(mainControl)}${r.findings.length > 1 ? ` · ${r.findings.length} findings` : ''}</span></td>
      <td>${confidence(r.confidence)}</td>
    </tr>`;
  }).join('') : `<tr class="empty-row"><td colspan="${COLUMNS.length}">${icon('search', 18)}<br><b style="color:var(--ink)">No entry matches these filters</b><br>
      <button class="link-btn" data-clear-all>Clear all filters</button></td></tr>`;
  $('[data-clear-all]', el)?.addEventListener('click', () => { $('#active [data-clear="all"]', el)?.click(); });

  $('#pager', el).innerHTML = `
    <span>${idx.length ? `Showing <b>${int(start + 1)}–${int(start + slice.length)}</b> of <b>${int(idx.length)}</b>` : 'No entries'}${idx.length !== reg.length ? ` (filtered from ${int(reg.length)})` : ''}</span>
    <div class="ctrls">
      <label class="muted">Rows <select class="select" id="psize">${[25, 50, 100].map((n) => `<option ${n === state.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <button class="icon-btn" data-page="-1" aria-label="Previous page" ${state.page <= 1 ? 'disabled' : ''}>${icon('left', 16)}</button>
      <span class="tnum">${state.page} / ${pages}</span>
      <button class="icon-btn" data-page="1" aria-label="Next page" ${state.page >= pages ? 'disabled' : ''}>${icon('right', 16)}</button>
    </div>`;
}
