// nav.js — hash router helpers shared by the views (avoids circular imports with main.js).
import { state, DEFAULT_FILTERS } from './session.js';

let renderer = () => {};
export const setRenderer = (fn) => { renderer = fn; };
export const refresh = () => renderer(false);
export const currentRoute = () => location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'overview';
export function go(route) {
  if (currentRoute() === route) renderer(true);
  else location.hash = '#/' + route;
}

/** Open the anomaly register with one filter applied (used by charts and KPI tiles). */
export function showInRegister(key, value) {
  state.filters = DEFAULT_FILTERS();
  if (key) state.filters[key] = value;
  state.page = 1;
  go('anomalies');
}
