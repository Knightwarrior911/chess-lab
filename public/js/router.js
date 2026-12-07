// Hash router shared by every screen. Paths look like '/puzzles/rush/3?x=1' (stored as '#/puzzles/rush/3?x=1').
import { h, icon } from '/js/ui.js';

const listeners = new Set();
const stack = []; // in-app navigation history (paths), used by back()

export function currentPath() {
  const raw = location.hash.replace(/^#/, '');
  return raw.startsWith('/') ? raw : '/';
}

export function navigate(path, { replace = false } = {}) {
  if (path === currentPath()) {
    for (const fn of listeners) fn(path);
    return;
  }
  if (replace) {
    location.replace('#' + path);
  } else {
    location.hash = path;
  }
}

export function back(fallback = '/') {
  if (stack.length > 1) {
    history.back();
  } else {
    navigate(fallback, { replace: true });
  }
}

export function onRouteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function parse(path) {
  const [p, q = ''] = path.split('?');
  const query = {};
  for (const [k, v] of new URLSearchParams(q)) query[k] = v;
  return { path: p.replace(/\/+$/, '') || '/', query };
}

export function buildPath(path, query = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') qs.set(k, v);
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

window.addEventListener('hashchange', () => {
  const path = currentPath();
  if (stack.length > 1 && stack[stack.length - 2] === path) stack.pop();
  else stack.push(path);
  for (const fn of listeners) fn(path);
});
stack.push(currentPath());

/**
 * Standard screen frame: header (back chevron, title, optional right-side buttons) + scrollable body.
 * Returns { header, body, title(text) }. Pass back:false for top-level tab screens.
 */
export function frame(root, { title = '', back: backTo = '/', right = [], bodyClass = '' } = {}) {
  const titleEl = h('div', { class: 'screen-header-title' }, title);
  const header = h('header', { class: 'screen-header' },
    backTo === false
      ? h('div', { class: 'screen-header-spacer' })
      : h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back(backTo) }, icon('back')),
    titleEl,
    h('div', { class: 'screen-header-right' }, right),
  );
  const body = h('div', { class: `screen-body ${bodyClass}` });
  root.append(h('div', { class: 'screen' }, header, body));
  return { header, body, title: (t) => { titleEl.textContent = t; } };
}

/** Header icon button helper for frame({right}). */
export function headerButton(name, onClick, label = name) {
  return h('button', { class: 'screen-header-btn', 'aria-label': label, onclick: onClick }, icon(name));
}
