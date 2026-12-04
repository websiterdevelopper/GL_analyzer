// =============================================================================
// charts.js — small dependency-free charts (HTML/CSS), built only from the
// analysis results passed in. Single-series charts use one brand hue; the
// priority split uses the reserved status colours and always carries labels.
// Every mark has a tooltip (data-tip) and is a button that filters the register.
// =============================================================================
import { esc, int, cap, monthShort, monthLabel } from './ui.js';

export const PRIORITY_MARK = { CRITICAL: 'var(--crit-mark)', HIGH: 'var(--high-mark)', MEDIUM: 'var(--med-mark)', LOW: 'var(--low-mark)' };
const tip = (html) => `data-tip="${esc(html)}"`;

/** Ranked horizontal bars. items: [{ key, label, sub?, value, tip? }] */
export function hbars(items, { filter, unit = 'entries' } = {}) {
  if (!items.length) return '<p class="chart-empty">No flagged entries.</p>';
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<div class="hbars" role="list">${items.map((i) => `
    <button class="hbar" role="listitem" data-filter="${esc(filter)}" data-value="${esc(i.key)}"
      ${tip(`<b>${esc(i.label)}</b>${i.sub ? ` · ${esc(i.sub)}` : ''}<br>${int(i.value)} flagged ${unit}${i.tip ? `<br>${esc(i.tip)}` : ''}`)}
      aria-label="${esc(i.label)}: ${i.value} ${unit}. Show in register.">
      <span class="lbl">${esc(i.label)}${i.sub ? `<small>${esc(i.sub)}</small>` : ''}</span>
      <span class="track"><span class="fill" style="width:${(i.value / max) * 100}%;display:block"></span></span>
      <span class="val">${int(i.value)}</span>
    </button>`).join('')}</div>`;
}

/** Tall segmented bar (part-to-whole) + legend. counts: { CRITICAL: n, ... } */
export function prioritySplit(counts, order) {
  const total = order.reduce((s, p) => s + (counts[p] || 0), 0);
  if (!total) return '<p class="chart-empty">No flagged entries.</p>';
  const share = (n) => `${Math.round((n / total) * 100)} %`;
  const seg = order.filter((p) => counts[p]).map((p) => {
    const w = (counts[p] / total) * 100;
    return `<button class="seg ${p === 'MEDIUM' ? 'dark' : ''}" style="flex:${counts[p]} 1 0;background:${PRIORITY_MARK[p]}" data-filter="priority" data-value="${p}"
      ${tip(`<b>${cap(p)}</b><br>${int(counts[p])} entries · ${share(counts[p])}`)} aria-label="${cap(p)}: ${counts[p]} entries">${w >= 9 ? int(counts[p]) : ''}</button>`;
  }).join('');
  const legend = order.map((p) => `<button class="legend-row" data-filter="priority" data-value="${p}" ${counts[p] ? '' : 'disabled'}>
      <i style="background:${PRIORITY_MARK[p]}"></i><span>${cap(p)}</span><span class="n">${int(counts[p] || 0)}</span><span class="p">${share(counts[p] || 0)}</span></button>`).join('');
  return `<div class="segbar" role="img" aria-label="${order.map((p) => `${cap(p)} ${counts[p] || 0}`).join(', ')}">${seg}</div><div class="legend">${legend}</div>`;
}

/** Column chart by month. series: [{ ym: 'YYYY-MM', value }] (continuous, zero months included) */
export function monthColumns(series, { filter = 'month' } = {}) {
  if (!series.length) return '<p class="chart-empty">No posting dates available.</p>';
  const max = Math.max(...series.map((s) => s.value), 1);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const grid = ticks.map((v) => `<div class="gl ${v === 0 ? 'base' : ''}" style="bottom:${(v / top) * 100}%"><span>${int(v)}</span></div>`).join('');
  const cols = series.map((s) => `<button class="col ${s.value ? '' : 'zero'}" ${s.value ? `data-filter="${filter}" data-value="${s.ym}"` : 'tabindex="-1"'}
      ${tip(`<b>${monthLabel(s.ym)}</b><br>${int(s.value)} flagged entr${s.value === 1 ? 'y' : 'ies'}`)} aria-label="${monthLabel(s.ym)}: ${s.value} flagged entries">
      ${s.value ? `<b style="height:${(s.value / top) * 100}%"></b>` : ''}</button>`).join('');
  const every = series.length > 24 ? 3 : series.length > 14 ? 2 : 1;
  const labels = series.map((s, i) => {
    const first = i === 0 || s.ym.endsWith('-01');
    const txt = first ? `${monthShort(s.ym)} ${s.ym.slice(2, 4)}` : i % every === 0 ? monthShort(s.ym) : '';
    return `<span class="${first ? 'yr' : ''}">${txt}</span>`;
  }).join('');
  const table = `<table class="sr-only"><caption>Flagged entries by posting month</caption><tr><th>Month</th><th>Entries</th></tr>${series.map((s) => `<tr><td>${monthLabel(s.ym)}</td><td>${s.value}</td></tr>`).join('')}</table>`;
  return `<div class="cols">${grid}<div class="bars">${cols}</div></div><div class="xlabels" aria-hidden="true">${labels}</div>${table}`;
}

function niceStep(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  return [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
}

/** All months between two dates (inclusive) as YYYY-MM. */
export function monthRange(from, to) {
  if (!from || !to) return [];
  const out = [];
  let y = from.getUTCFullYear(), m = from.getUTCMonth();
  while (y < to.getUTCFullYear() || (y === to.getUTCFullYear() && m <= to.getUTCMonth())) {
    out.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m++; if (m === 12) { m = 0; y++; }
  }
  return out;
}
