// =============================================================================
// main.js — application shell: navigation, top bar, routing.
// Pages live in src/views/*; state and actions in session.js; the engine
// (excel.js, detection.js, rules.js, report.js, firebase.js) is unchanged.
// =============================================================================
import './style.css';
import { state, onChange } from './session.js';
import { setRenderer, currentRoute } from './nav.js';
import { $, esc, icon, int, initTooltips } from './ui.js';
import { closeDrawer } from './views/drawer.js';
import * as overview from './views/overview.js';
import * as ledger from './views/ledger.js';
import * as anomalies from './views/anomalies.js';
import * as controls from './views/controls.js';
import * as reports from './views/reports.js';

const COMPANY = 'Atlasia Home Appliances SA';
const ROUTES = {
  overview: { title: 'Overview', icon: 'overview', view: overview },
  ledger: { title: 'Ledger Analysis', icon: 'sheet', view: ledger },
  anomalies: { title: 'Anomalies', icon: 'alert', view: anomalies },
  controls: { title: 'Custom Controls', icon: 'sliders', view: controls },
  reports: { title: 'Reports', icon: 'report', view: reports },
};

// ----------------------------------------------------------------------------- static chrome
$('#brandLogo').innerHTML = icon('logo', 18, 2.2);
$('#menuBtn').innerHTML = icon('menu', 18);
$('#company').innerHTML = `${icon('building', 15)}${COMPANY}`;
$('#sidebarFoot').innerHTML = `<div class="lock">${icon('shield', 14)}Local processing</div>
  Ledger data is read and analysed in this browser and is never uploaded. Only the text of a custom condition, with field names and codes, is sent to Gemini.`;

const sidebar = $('#sidebar');
const navScrim = $('#navScrim');
const setMenu = (open) => {
  sidebar.classList.toggle('open', open);
  navScrim.hidden = !open;
  $('#menuBtn').setAttribute('aria-expanded', String(open));
};
$('#menuBtn').addEventListener('click', () => setMenu(!sidebar.classList.contains('open')));
navScrim.addEventListener('click', () => setMenu(false));
$('#nav').addEventListener('click', (ev) => { if (ev.target.closest('a')) setMenu(false); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && sidebar.classList.contains('open')) setMenu(false); });

function renderNav(route) {
  const res = state.res;
  const crit = res ? res.register.filter((r) => r.priority === 'CRITICAL').length : 0;
  const item = (key, count = '', cls = '') => {
    const r = ROUTES[key];
    return `<a href="#/${key}" ${key === route ? 'aria-current="page"' : ''}>${icon(r.icon, 16)}<span>${r.title}</span>${count !== '' ? `<span class="count ${cls}">${count}</span>` : ''}</a>`;
  };
  $('#nav').innerHTML = `<p class="nav-label">Main</p>
    ${item('overview')}
    ${item('ledger')}
    ${item('anomalies', res ? int(res.register.length) : '', crit ? 'crit' : '')}
    ${item('controls', state.criteria.length ? state.criteria.length : '')}
    ${item('reports')}`;
}

function renderStatus() {
  const el = $('#dsStatus');
  const f = state.file ? esc(state.file.name) : '';
  const map = {
    empty: ['', 'No workbook loaded'],
    reading: ['busy', `Reading <b>${f}</b>…`],
    invalid: ['err', f ? `<b>${f}</b> · rejected` : 'Workbook rejected'],
    validated: ['ready', `<b>${f}</b> · validated, not analysed`],
    analysing: ['busy', `Analysing <b>${f}</b>…`],
    analysed: ['ok', `<b>${f}</b> · ${state.res ? `${int(state.res.entries.length)} entries · ${int(state.res.register.length)} flagged` : ''}`],
  };
  const [cls, html] = map[state.phase];
  el.className = `status-pill ${cls}`;
  el.innerHTML = `<span class="dot"></span><span>${html}</span>`;
  el.title = el.textContent;
}

// ----------------------------------------------------------------------------- routing
let lastRoute = null;
function render(focus = false) {
  let route = currentRoute();
  if (!ROUTES[route]) { history.replaceState(null, '', '#/overview'); route = 'overview'; }
  const r = ROUTES[route];
  const changed = route !== lastRoute;
  lastRoute = route;
  $('#pageTitle').textContent = r.title;
  document.title = `${r.title} · GL Anomaly Analyzer`;
  renderNav(route);
  renderStatus();
  const view = $('#view');
  const scroll = window.scrollY;
  const el = document.createElement('div');
  r.view.mount(el);
  view.replaceChildren(el);
  if (changed || focus) {
    window.scrollTo(0, 0);
    if (focus) view.focus({ preventScroll: true });
  } else window.scrollTo(0, scroll);
}

setRenderer(render);
onChange(() => render(false));
window.addEventListener('hashchange', () => { closeDrawer(false); render(true); });
initTooltips();
render(false);
