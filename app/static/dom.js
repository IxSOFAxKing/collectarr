// Small helpers. Text always goes in as text nodes, never as HTML.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (['value', 'checked', 'disabled', 'open', 'hidden', 'indeterminate', 'htmlFor', 'textContent'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function add(el, kids) {
  for (const kid of [kids].flat(9)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
export const fill = (el, ...kids) => { el.replaceChildren(); return add(el, kids); };
export const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
export const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
let n = 0;
export const uid = () => 'f' + ++n;

const SVG = 'http://www.w3.org/2000/svg';
export function svg(tag, props, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props || {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids.flat(9)) if (kid != null) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
const ICONS = {
  menu: 'M4 7h16M4 12h16M4 17h16', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9 6l6 6-6 6', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', alert: 'M12 4l9 16H3zM12 10v4M12 17v.5',
};
export const icon = (name) => svg('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

export class ApiError extends Error {
  constructor(message, status, info) { super(message); this.status = status; this.info = info || {}; }
}
export const hooks = { login: null };
export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('api/' + path, {
      method, headers: { 'X-Collectarr': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError("Can't reach the app. Check that its container is running.", 0); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 401 && data.kind === 'login' && hooks.login) { await hooks.login(); return api(method, path, body); }
  throw new ApiError(data.error || `The app returned an error (${r.status}).`, r.status, data);
}

export function toast(message, bad) {
  const el = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: bad ? 'alert' : 'status' }, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), bad ? 8000 : 3500);
}
/** Run an action behind a button: it can't be pressed twice, and failures are shown. */
export const act = (fn) => async (e) => {
  const b = e.currentTarget;
  if (b.getAttribute('aria-busy') === 'true') return;
  b.setAttribute('aria-busy', 'true');
  try { await fn(e); } catch (err) { if (!(err instanceof ApiError)) console.error(err); toast(err.message, true); } finally { b.removeAttribute('aria-busy'); }
};

export function dialog(title, build, { wide } = {}) {
  return new Promise((done) => {
    const box = h('dialog', { class: wide ? 'wide' : '', 'aria-label': title });
    let result = null;
    const close = (value = null) => { result = value; box.close(); };
    box.append(h('header', {}, h('h2', {}, title), h('button', { class: 'quiet square', 'aria-label': 'Close', onclick: () => close() }, icon('close'))));
    add(box, [build(close)]);
    box.addEventListener('click', (e) => { if (e.target === box) close(); });
    box.addEventListener('close', () => { box.remove(); done(result); });
    document.body.append(box);
    box.showModal();
  });
}
export const ask = (title, text, yes, danger) => dialog(title, (close) => [
  h('p', {}, text),
  h('div', { class: 'actions' }, h('button', { onclick: () => close(false) }, 'Cancel'),
    h('button', { class: danger ? 'danger' : 'primary', onclick: () => close(true) }, yes))]);
export function askText(title, label, value, yes, hint) {
  return dialog(title, (close) => {
    const id = uid();
    const input = h('input', { id, value: value || '', autocomplete: 'off', required: true });
    queueMicrotask(() => input.select());
    return h('form', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) close(input.value.trim()); } },
      h('div', { class: 'field' }, h('label', { htmlFor: id }, label), input, hint && h('p', { class: 'hint' }, hint)),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'primary' }, yes)));
  });
}
/** A searchable list. items: [{key, title, desc, group, warn}] */
export function pick(title, items, { free } = {}) {
  return dialog(title, (close) => {
    const list = h('div', { class: 'picklist' });
    const input = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search', oninput: () => draw() });
    function draw() {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = items.filter((i) => words.every((w) => `${i.key} ${i.title} ${i.desc || ''} ${i.group || ''}`.toLowerCase().includes(w)));
      const rows = []; let group;
      for (const i of hits.slice(0, 250)) {
        if (i.group !== group) { group = i.group; if (group) rows.push(h('h3', {}, group)); }
        rows.push(h('button', { class: 'pickrow', onclick: () => close(i.key) }, h('strong', {}, i.title, i.warn && h('span', { class: 'tag warn' }, i.warn)), i.desc && h('span', {}, i.desc)));
      }
      const typed = input.value.trim();
      if (free && typed && !items.some((i) => i.key === typed)) rows.push(h('button', { class: 'pickrow', onclick: () => close(typed) }, h('strong', {}, `Use “${typed}”`), h('span', {}, free)));
      if (!rows.length) rows.push(h('p', { class: 'hint' }, free ? 'Type a name to add your own.' : 'Nothing matches. Try another word.'));
      fill(list, rows);
    }
    draw();
    return [h('div', { class: 'picksearch' }, input), list];
  });
}
