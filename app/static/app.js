import { h, fill, svg, icon, api, act, toast, ask, dialog, pick, hooks } from './dom.js';
import { control, label, mapBox } from './form.js';
import { wizard, STEPS } from './wizard.js';
import { filesPage, backupsPage, runPage } from './files.js';

const S = { config: {}, schemas: {}, catalog: null, found: null, types: {}, parked: {}, choices: {}, lib: null, draft: false, tests: new Set(['radarr', 'sonarr', 'tautulli', 'seerr', 'omdb', 'mdblist', 'github', 'gotify']) };
try { S.types = JSON.parse(localStorage.getItem('types')) || {}; } catch { /* storage off */ }
const main = document.getElementById('main'), nav = document.getElementById('nav'), top = document.getElementById('top'), foot = document.getElementById('foot');
const PAGES = [['files', 'Files'], ['settings', 'All settings'], ['run', 'Run and log'], ['backups', 'Backups']];

let timer = null, pending = Promise.resolve(), page = 'start';
const app = {
  S, guard: null, leave: null,
  /** Something in the config changed: autosave a draft. config.yml itself is only written on Save. */
  touch() { S.draft = true; saved.textContent = 'Saving draft…'; clearTimeout(timer); timer = setTimeout(() => app.flush().catch(() => {}), 500); drawNav(); },
  flush() {
    if (timer === null) return pending;
    clearTimeout(timer); timer = null;
    pending = pending.catch(() => {}).then(async () => {
      try { const r = await api('PUT', 'draft', { config: S.config, base: S.base }); S.draft = r.draft; saved.textContent = r.draft ? 'Draft kept. Not saved to Kometa yet.' : ''; drawNav(); } catch (e) { saved.textContent = "Draft couldn't be kept"; toast(e.message, true); throw e; }
    });
    return pending;
  },
  async save(force) {
    const r = await api('POST', 'save', { config: S.config, base: S.base, force });
    S.base = r.hash; S.exists = true; S.draft = false; S.config = r.config; saved.textContent = ''; drawNav();
  },
  async reload() { const st = await api('GET', 'state'); load(st); drawNav(); },
  async go(to, again) {
    if (location.hash.slice(1) !== to) location.hash = to; else if (again || to === page) await show(to);
  },
  openFile: (name) => app.go('file/' + encodeURIComponent(name)),
  newFile: (kind, lib) => files.create(kind, lib),
};
const saved = h('p', { class: 'saved', role: 'status' });
const wiz = wizard(app), files = filesPage(app), backups = backupsPage(app), run = runPage(app);

function load(st) {
  Object.assign(S, { config: st.config, base: st.base, exists: st.exists, draft: st.draft, stale: st.stale, broken: st.broken, runner: st.runner, log: st.log, info: st });
  saved.textContent = st.draft ? 'Draft kept. Not saved to Kometa yet.' : '';
}
function isDone(id) {
  const c = S.config, libs = Object.values(c.libraries || {});
  return { plex: !!(c.plex?.url && c.plex?.token) || !!c.media_servers, tmdb: !!c.tmdb?.apikey, libraries: libs.length > 0, collections: libs.some((l) => l?.collection_files?.length), overlays: libs.some((l) => l?.overlay_files?.length), playlists: !!c.playlist_files?.length,
    services: [...S.tests].some((k) => c[k]), upkeep: libs.some((l) => l?.operations), review: S.exists && !S.draft }[id];
}

// The comet's path: each step is a point on it, closest to the sun when the config is saved.
const PATH = 'M12 10 C 60 106, 60 364, 26 494';
function orbit() {
  const at = STEPS.findIndex(([id]) => id === page);
  const el = svg('svg', { viewBox: '0 0 64 514', class: 'orbit', 'aria-hidden': 'true' });
  const line = svg('path', { d: PATH, class: 'track' });
  el.append(line, svg('circle', { cx: 26, cy: 494, r: 13, class: 'sun' }));
  const len = line.getTotalLength ? (() => { document.body.append(el); const n = line.getTotalLength(); el.remove(); return n; })() : 460;
  const spot = (i) => line.getPointAtLength((len * (i + .35)) / STEPS.length);
  if (at >= 0) el.append(svg('path', { d: PATH, class: 'tail', 'stroke-dasharray': `${(len * (at + .35)) / STEPS.length} ${len}` }));
  STEPS.forEach(([id], i) => { const p = spot(i); el.append(svg('circle', { cx: p.x, cy: p.y, r: i === at ? 7 : 4, class: i === at ? 'here' : isDone(id) ? 'done' : 'todo' })); });
  return el;
}
function drawNav() {
  const item = (id, text, extra) => h('a', { href: '#' + id, 'aria-current': page === id || (id === 'files' && page.startsWith('file/')) ? 'page' : null, onclick: () => nav.classList.remove('open') }, text, extra);
  fill(nav, h('a', { class: 'brand', href: '#start', onclick: () => nav.classList.remove('open') }, 'Collectarr'), h('p', { class: 'hint' }, 'Setup for Kometa'),
    h('div', { class: 'path' }, orbit(), h('ol', {}, STEPS.map(([id, name]) => h('li', {}, item(id, name, isDone(id) && h('span', { class: 'sr' }, ' (done)')))))),
    h('div', { class: 'links' }, PAGES.map(([id, name]) => item(id, name))), saved);
}
function chrome() {
  const at = STEPS.findIndex(([id]) => id === page);
  const title = at >= 0 ? STEPS[at][1] : page.startsWith('file/') ? 'Files' : (PAGES.find(([id]) => id === page) || [0, 'Collectarr'])[1];
  fill(top, h('button', { class: 'quiet square', 'aria-label': 'Menu', onclick: () => nav.classList.toggle('open') }, icon('menu')), h('strong', {}, title), at >= 0 && h('span', { class: 'hint' }, `${at + 1} of ${STEPS.length}`),
    at >= 0 && h('div', { class: 'progress', 'aria-hidden': 'true' }, h('i', { style: { width: ((at + 1) / STEPS.length) * 100 + '%' } })));
  foot.hidden = at < 0;
  if (at >= 0) fill(foot, h('button', { onclick: () => app.go(at ? STEPS[at - 1][0] : 'start') }, 'Back'), at < STEPS.length - 1 && h('button', { class: 'primary', onclick: () => app.go(STEPS[at + 1][0]) }, `Next: ${STEPS[at + 1][1]}`));
}
const errorBox = (e) => h('div', { class: 'notice' }, h('p', {}, e.message), h('button', { onclick: () => show(page) }, 'Try again'));

async function show(to) {
  if (S.broken && !['files', 'backups', 'run', 'start'].includes(to) && !to.startsWith('file/')) to = 'start';
  app.leave?.(); app.leave = null; page = to;
  nav.classList.remove('open');
  drawNav(); chrome();
  const el = h('div', { class: 'page' });
  const at = STEPS.findIndex(([id]) => id === to);
  try {
    if (at >= 0) fill(el, h('h1', {}, STEPS[at][2]), wiz[to]());
    else if (to === 'files') await files.list(el);
    else if (to.startsWith('file/')) await files.open(el, decodeURIComponent(to.slice(5)));
    else if (to === 'backups') await backups(el);
    else if (to === 'run') await run(el);
    else if (to === 'settings') fill(el, h('h1', {}, 'All settings'), h('p', {}, 'Every setting in config.yml, including ones the setup steps leave out. Changes here are part of the same draft, so save them on the ', h('a', { href: '#review' }, 'Save step'), '.'),
      Object.keys({ plex: 1, tmdb: 1, libraries: 1, playlist_files: 1, settings: 1, ...S.config }).map((k) => k in S.config && wiz.more(k in S.schemas.config.properties ? names(k) : k, () => mapBoxFor(k))),
      h('button', { onclick: async () => { const k = await pick('Add a section', Object.keys(S.schemas.config.properties).filter((x) => !(x in S.config)).map((x) => ({ key: x, title: names(x), desc: S.schemas.config.properties[x].description }))); if (k) { S.config[k] = k === 'playlist_files' ? [] : {}; app.touch(); show('settings'); } } }, icon('plus'), 'Add a section'));
    else start(el);
  } catch (e) { console.error(e); fill(el, errorBox(e)); }
  if (page !== to) return;
  fill(main, el); window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
}
const names = (k) => ({ media_servers: 'Media servers (Jellyfin, Emby, Silo, more Plex)', playlist_files: 'Playlist files', settings: 'General settings' }[k] || label(k));
function mapBoxFor(k) {
  const props = S.schemas.config.properties;
  if (Array.isArray(S.config[k])) return control(wiz.schema(), props[k] || {}, () => S.config[k], (v) => { S.config[k] = v; app.touch(); });
  return mapBox(wiz.schema(), props[k] || {}, () => S.config[k], () => app.touch(), { flat: true });
}

function start(el) {
  const next = STEPS.find(([id]) => ['plex', 'tmdb', 'libraries'].includes(id) && !isDone(id)) || (S.draft || !S.exists ? STEPS.find(([id]) => id === (isDone('collections') ? 'review' : 'collections')) : null);
  const ran = S.log?.when && new Date(S.log.when * 1000).toLocaleString();
  if (S.broken) return fill(el, h('h1', {}, "config.yml can't be read"), h('p', {}, S.broken), h('p', {}, 'Kometa can\'t read it either until this is fixed. Setup is paused so nothing gets overwritten.'), h('div', { class: 'actions left' }, h('button', { class: 'primary', onclick: () => app.openFile('config.yml') }, 'Fix it in the text view'), h('button', { onclick: () => app.go('backups') }, 'Restore a backup')));
  fill(el, h('div', { class: 'hero' }, h('h1', {}, S.exists ? 'Your Kometa setup' : 'Set up Kometa without touching YAML'),
    h('p', { class: 'lead' }, S.exists ? 'Your existing config.yml is loaded. Your comments and anything not shown here are kept when you save.' : 'Kometa builds collections and draws badges on your posters in Plex. Work through ten short steps, test the result, and its config file is written for you.')),
  S.stale && h('div', { class: 'notice' }, h('p', {}, 'config.yml changed on disk after you started these edits.'), h('button', { onclick: discard }, 'Load the file and drop my edits')),
  h('div', { class: 'actions left' }, h('button', { class: 'primary big', onclick: () => app.go(next ? next[0] : 'collections') }, !S.exists && !S.draft ? 'Start with Plex' : next ? `Continue: ${next[2]}` : 'Change collections'), S.exists && !next && h('button', { class: 'big', onclick: () => app.go('run') }, 'Run and log'),
    S.draft && !S.stale && h('button', { class: 'big', onclick: discard }, 'Discard unsaved changes')),
  h('dl', { class: 'facts' }, [['Config folder', S.info.writable ? 'Connected' : "Can't be written to. Check the user in the compose file."], ['Kometa last ran', ran || 'Not yet'], S.log?.version && ['Kometa version', S.log.version], ['Options from', `Kometa ${S.info.kometa}`]].filter(Boolean).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
  h('p', { class: 'hint' }, `Signed in as ${S.info.user}.`), h('div', { class: 'actions left' }, h('button', { class: 'small', onclick: changePassword }, 'Change password'), h('button', { class: 'small', onclick: act(signOut) }, 'Sign out')));
}
async function discard() {
  if (!(await ask('Discard your changes?', 'Setup goes back to what\'s in config.yml.', 'Discard changes', true))) return;
  clearTimeout(timer); timer = null; await pending.catch(() => {});
  await api('DELETE', 'draft'); S.parked = {}; await app.reload(); show('start');
}

let asking = null;
/** Sign in, or create the login when there isn't one yet. */
hooks.login = (kind) => (asking ||= new Promise((ok) => {
  const make = kind === 'create';
  const box = (id, name, type, complete, hint) => { const input = h('input', { id, name: id, type, autocomplete: complete, required: true, autocapitalize: 'none', spellcheck: 'false', minlength: make && type === 'password' ? 8 : null }); return { input, row: h('div', { class: 'field' }, h('label', { htmlFor: id }, name), input, hint && h('p', { class: 'hint' }, hint)) }; };
  const user = box('username', 'User name', 'text', 'username');
  const pw = box('password', 'Password', 'password', make ? 'new-password' : 'current-password', make && 'At least 8 characters.');
  const again = make && box('password2', 'Password again', 'password', 'new-password');
  const err = h('p', { class: 'result bad', role: 'alert' });
  const done = () => { form.remove(); document.body.classList.remove('locked'); asking = null; ok(); };
  const form = h('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault(); fill(err);
    if (make && pw.input.value !== again.input.value) { fill(err, "The two passwords don't match."); again.input.focus(); return; }
    const button = form.querySelector('button'); button.disabled = true;
    try { await api('POST', make ? 'account/create' : 'login', { user: user.input.value, password: pw.input.value }); done(); } catch (x) {
      if (x.info?.kind === 'exists') { toast(x.message, true); setTimeout(() => location.reload(), 1500); }
      fill(err, x.message);
    } finally { button.disabled = false; }
  } }, h('h1', {}, make ? 'Create your login' : 'Collectarr'), make && h('p', {}, "You'll use this to open Collectarr from now on. Write it down somewhere safe."),
    user.row, pw.row, again && again.row, err, h('button', { class: 'primary' }, make ? 'Create login' : 'Sign in'));
  document.body.classList.add('locked'); document.body.append(form); user.input.focus();
}));
async function changePassword() {
  const done = await dialog('Change password', (close) => {
    const box = (id, name, complete) => { const input = h('input', { id, type: 'password', autocomplete: complete, required: true, minlength: complete === 'new-password' ? 8 : null }); return [input, h('div', { class: 'field' }, h('label', { htmlFor: id }, name), input)]; };
    const [old, oldRow] = box('pw0', 'Current password', 'current-password'), [pw, pwRow] = box('pw1', 'New password', 'new-password'), [again, againRow] = box('pw2', 'New password again', 'new-password');
    const err = h('p', { class: 'result bad', role: 'alert' });
    return h('form', { onsubmit: async (e) => { e.preventDefault(); if (pw.value !== again.value) return fill(err, "The two new passwords don't match."); try { await api('POST', 'account/password', { current: old.value, password: pw.value }); close(true); } catch (x) { fill(err, x.message); } } },
      h('input', { type: 'text', autocomplete: 'username', value: S.info.user, hidden: true }), oldRow, pwRow, againRow, err, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'primary' }, 'Change password')));
  });
  if (done) toast('Password changed. Other browsers are signed out.');
}
async function signOut() {
  if (app.guard?.() && !(await ask('Sign out without saving?', "This file has changes you haven't saved.", 'Sign out', true))) return;
  app.guard = null; await app.flush().catch(() => {});
  await api('POST', 'logout', {}); location.reload();
}

let was = '';
window.addEventListener('hashchange', async () => {
  const to = location.hash.slice(1) || 'start';
  if (to === was) return;
  if (app.guard?.() && !(await ask('Leave without saving?', 'This file has changes you haven\'t saved.', 'Leave', true))) { history.replaceState(null, '', '#' + was); return; }
  app.guard = null; was = to; show(to);
});
window.addEventListener('beforeunload', (e) => { if (app.guard?.() || timer) { app.flush(); e.preventDefault(); } });

(async () => {
  try {
    const [st, cat, ...sch] = [await api('GET', 'state'), ...(await Promise.all([api('GET', 'catalog'), ...['config', 'collection', 'overlay', 'metadata', 'playlist', 'template'].map((n) => api('GET', 'schema/' + n))]))];
    S.catalog = cat; ['config', 'collection', 'overlay', 'metadata', 'playlist', 'template'].forEach((n, i) => { S.schemas[n] = sch[i]; });
    load(st);
    was = location.hash.slice(1) || 'start';
    await show(was);
  } catch (e) { fill(main, h('div', { class: 'page' }, h('h1', {}, "The app can't start"), h('p', {}, e.message), h('button', { onclick: () => location.reload() }, 'Try again'))); }
})();
