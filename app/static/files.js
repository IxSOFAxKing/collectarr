import { h, add, fill, icon, api, act, toast, dialog, ask, askText, pick, clone, isObj, uid } from './dom.js';
import { Schema, mapBox, label } from './form.js';

const KINDS = {
  collection: { main: 'collections', one: 'collection', title: 'Collections', def: 'collection-definition' },
  overlay: { main: 'overlays', one: 'overlay', title: 'Overlays' },
  metadata: { main: 'metadata', one: 'title', title: 'Title edits' },
  playlist: { main: 'playlists', one: 'playlist', title: 'Playlists' },
};
const KIND_LABEL = { config: 'Main config', collection: 'Collections', overlay: 'Overlays', metadata: 'Title edits', playlist: 'Playlists', template: 'Templates' };

export function filesPage(app) {
  const { S } = app;

  async function list(el) {
    const { files } = await api('GET', 'files');
    fill(el, h('h1', {}, 'Files'), h('p', {}, 'Everything in your Kometa config folder. Use these for collections of your own, beyond the ready-made ones.'),
      h('div', { class: 'actions left' }, h('button', { class: 'primary', onclick: () => create() }, icon('plus'), 'New file')),
      files.length ? h('div', { class: 'rows' }, files.map((f) => h('button', { class: 'row filerow', onclick: () => app.openFile(f.name) }, h('span', { class: 'rowmain' }, h('strong', {}, f.name, f.draft && h('span', { class: 'tag' }, 'Unsaved draft')),
        h('span', {}, f.error ? 'Has a mistake in it' : [KIND_LABEL[f.kind] || 'Unknown type', f.count && `${f.count} ${f.count === 1 ? 'entry' : 'entries'}`].filter(Boolean).join(', '), f.used.length ? ` in ${f.used.join(', ')}` : f.kind && !['config', 'template'].includes(f.kind) ? '. Not used by any library yet' : '')),
      f.error ? icon('alert') : icon('chevron')))) : h('p', { class: 'empty' }, 'The folder is empty. Finish setup to create config.yml, or make a file of your own.'));
  }

  async function create(kind = 'collection', library) {
    const made = await dialog('New file', (close) => {
      const name = h('input', { id: uid(), required: true, placeholder: 'my-movies.yml', autocapitalize: 'none', autocomplete: 'off' });
      const what = h('select', { id: uid() }, Object.entries(KINDS).map(([k, v]) => { const o = h('option', { value: k }, v.title); o.selected = k === kind; return o; }));
      const libs = Object.keys(S.config.libraries || {});
      const where = h('select', { id: uid() }, h('option', { value: '' }, 'No library yet'), libs.map((l) => { const o = h('option', { value: l }, l); o.selected = l === library || (!library && libs.length === 1); return o; }));
      const row = (t, i, hint) => h('div', { class: 'field' }, h('label', { htmlFor: i.id }, t), i, hint && h('p', { class: 'hint' }, hint));
      const whereRow = row('Use it in', where, 'Adds the file to that library. Save your setup afterwards to apply it.');
      const sync = () => { whereRow.hidden = what.value === 'playlist'; }; what.addEventListener('change', sync); sync();
      return h('form', { onsubmit: async (e) => { e.preventDefault(); try { const r = await api('POST', 'file', { name: name.value, kind: what.value }); close({ name: r.name, kind: what.value, lib: where.value }); } catch (err) { toast(err.message, true); } } },
        row('For', what), row('File name', name), whereRow, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'primary' }, 'Create file')));
    });
    if (!made) return;
    const entry = { file: 'config/' + made.name };
    if (made.kind === 'playlist') (S.config.playlist_files ||= []).push(entry);
    else if (made.lib) { const lib = isObj(S.config.libraries[made.lib]) ? S.config.libraries[made.lib] : (S.config.libraries[made.lib] = {}); (lib[made.kind + '_files'] ||= []).push(entry); }
    if (made.kind === 'playlist' || made.lib) app.touch();
    app.openFile(made.name);
  }

  // ---- one file ---------------------------------------------------------
  async function open(el, name) {
    if (name === 'config.yml') { await app.flush(); }
    const f = await api('GET', 'file?name=' + encodeURIComponent(name));
    let view = f.data && KIND_LABEL[f.kind] && f.kind !== 'config' ? 'form' : 'text';
    let dirty = false;
    const mark = () => { dirty = true; app.guard = () => dirty; bar(); };
    const body = h('div', {}), head = h('div', { class: 'tabs' }), foot = h('div', { class: 'savebar' });
    const payload = () => (view === 'form' ? { name, data: f.data } : { name, text: f.text });
    const bar = () => { foot.hidden = !dirty && !f.draft; };
    async function show(next) {
      if (next !== view) {
        try { const r = await api('POST', 'file/check', payload()); f.text = r.text; f.data = r.data; f.kind = r.kind; } catch (e) { return toast(e.message, true); }
        if (next === 'form' && !f.kind) return toast('Add a section such as collections: first, so the form knows what kind of file this is.', true);
        view = next;
      }
      draw();
    }
    function draw() {
      fill(head, f.kind !== 'config' && [['form', 'Form'], ['text', 'Text']].map(([k, t]) => h('button', { 'aria-pressed': String(view === k), onclick: () => show(k) }, t)));
      const problems = h('div', {});
      fill(foot, h('button', { onclick: act(async () => { const r = await api('POST', 'file/check', payload()); showProblems(problems, r.problems); toast(r.problems.length ? `${r.problems.length} thing(s) to look at` : 'No problems found', r.problems.length > 0); }) }, 'Check'),
        name !== 'config.yml' && h('button', { onclick: act(async () => { await api('PUT', 'file/draft', { ...payload(), hash: f.hash }); dirty = false; app.guard = null; app.go('test'); }) }, 'Test first'),
        h('button', { class: 'primary', onclick: act(() => save()) }, 'Save file'));
      fill(body, f.error && view === 'text' && h('p', { class: 'result bad' }, icon('alert'), f.error), problems, view === 'text' ? textView() : formView(f, mark));
      bar();
    }
    function textView() {
      const area = h('textarea', { class: 'code edit', spellcheck: 'false', autocapitalize: 'none', autocomplete: 'off', 'aria-label': `Contents of ${name}`, value: f.text, oninput: () => { f.text = area.value; if (!dirty) mark(); } });
      area.addEventListener('keydown', (e) => { if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); } });
      return [/hidden-[0-9a-f]{20}/.test(f.text) && h('p', { class: 'hint' }, 'Tokens show as hidden-… and are put back when you save. Type over one to change it.'), area];
    }
    async function save(hash = f.hash) {
      if (name === 'config.yml' && S.draft && !(await ask('Drop unsaved setup changes?', 'Setup has changes that aren\'t in this file yet. Saving here discards them.', 'Save this file', true))) return;
      let r;
      try { r = await api('PUT', 'file', { ...payload(), hash }); } catch (e) {
        if (e.info?.kind !== 'changed') throw e;
        const now = await api('GET', 'file?name=' + encodeURIComponent(name));
        if (await ask(`${name} changed on disk`, 'Something else edited it since you opened it. Saving puts your version in its place. The other version is kept in Backups.', 'Save my version', true)) return save(now.hash);
        return;
      }
      Object.assign(f, r, { error: null, draft: false }); dirty = false; app.guard = null; draw(); toast(`Saved ${name}`);
      if (name === 'config.yml') await app.reload();
    }
    const remove = act(async () => {
      if (!(await ask(`Delete ${name}?`, 'A copy is kept in Backups. Libraries that use the file will stop using it.', 'Delete file', true))) return;
      await api('DELETE', 'file?name=' + encodeURIComponent(name));
      const mine = (b) => String(b?.file || '').replace(/^\//, '') === 'config/' + name; let hit = false;
      const strip = (o, k) => { if (Array.isArray(o?.[k]) && o[k].some(mine)) { hit = true; o[k] = o[k].filter((b) => !mine(b)); if (!o[k].length) delete o[k]; } };
      for (const lib of Object.values(S.config.libraries || {})) for (const k of ['collection_files', 'overlay_files', 'metadata_files']) strip(lib, k);
      strip(S.config, 'playlist_files'); if (hit) app.touch();
      app.guard = null; app.go('files'); toast(`Deleted ${name}`);
    });
    fill(el, h('button', { class: 'quiet back', onclick: () => app.go('files') }, 'All files'), h('div', { class: 'filehead' }, h('h1', {}, name), name !== 'config.yml' && h('button', { class: 'quiet square', 'aria-label': `Delete ${name}`, onclick: remove }, icon('trash'))),
      f.kind === 'config' && h('p', {}, 'This is the text of your main config. For forms, use the setup steps or ', h('a', { href: '#settings' }, 'All settings'), '.'), f.draft && h('div', { class: 'notice' }, h('p', {}, 'This is your unsaved draft. Kometa still uses the saved version, except in tests.'), h('button', { onclick: act(async () => { if (!(await ask('Discard this draft?', `${name} goes back to the saved version.`, 'Discard draft', true))) return; await api('DELETE', 'file/draft?name=' + encodeURIComponent(name)); app.guard = null; app.go('file/' + encodeURIComponent(name), true); }) }, 'Discard draft')), head, body, foot);
    draw();
  }

  function showProblems(el, list) {
    fill(el, list.length > 0 && h('section', { class: 'problems' }, h('h2', {}, 'Worth a look'), h('ul', {}, list.map((p) => h('li', {}, h('span', {}, p.message, p.path.length > 0 && h('small', {}, p.path.map((x) => (/^\d+$/.test(x) ? `#${+x + 1}` : x)).join(' › ')))))) ));
  }

  // ---- form view --------------------------------------------------------
  function formView(f, mark) {
    const kind = KINDS[f.kind] || null;
    const S_ = new Schema(S.schemas[f.kind]);
    const root = S_.root;
    const wrap = h('div', {});
    const others = () => mapBox(S_, root, () => f.data, mark, { flat: true, skip: (k) => k === kind?.main, addTitle: 'Add a section', addLabel: 'Add a section' });
    if (!kind) return others();
    let entrySchema = S_.deref(root.properties[kind.main]);
    entrySchema = isObj(entrySchema.additionalProperties) ? entrySchema.additionalProperties : Object.values(entrySchema.patternProperties || {})[0] || {};
    const props = S_.deref(entrySchema).properties || S_.shapes(entrySchema).find((s) => s.kind === 'map')?.schema.properties || {};
    const builders = S.catalog.builders;
    const isBuilder = (k) => k in builders || /^(tmdb|imdb|tvdb|letterboxd|mdblist|anilist|mal|anidb|tautulli|tracearr|trakt|simkl|lastfm|serializd|flicklist|wetrakr|yamtrack|floppy|listrr|icheckmovies|mojo|boxofficemojo|stevenlu2?|text|track|spotify|apple|itunes|ytmusic|library|plex|jellyfin|emby|silo|radarr|sonarr|lidarr|seerr)_(?!.*(poster|background|summary|description|biography|profile|region|birthday|person|mode|logo|add|folder|monitor|search$|tag$|quality|availability|upgrade|season|series|language|cutoff|ignore|override|instance|shelf|path))/.test(k) || ['smart_filter', 'smart_label', 'library_search', 'plex_search', 'text', 'filters'].includes(k);
    const group = (k) => (isBuilder(k) ? 'What goes in it' : /poster|background|logo|summary|description|biography|profile|theme|art$|^name$|sort_title|content_rating|tmdb_person/.test(k) ? 'How it looks' : /^item_/.test(k) ? 'Changes to the titles in it' : /radarr|sonarr|lidarr|seerr/.test(k) ? 'Requests and downloads' : /visible|hub|collection_order|collection_mode|collection_filtering|schedule|sync_mode|minimum|limit|delete/.test(k) ? 'How it behaves' : 'More');
    const GROUPS = ['What goes in it', 'How it looks', 'How it behaves', 'Requests and downloads', 'Changes to the titles in it', 'More'];
    const order = (ks) => [...ks].sort((a, b) => GROUPS.indexOf(group(a)) - GROUPS.indexOf(group(b)));
    const map = () => (isObj(f.data[kind.main]) ? f.data[kind.main] : (f.data[kind.main] = {}));
    const openSet = new Set();

    const sources = () => order(Object.keys(props)).filter((k) => isBuilder(k) && S_.shapes(props[k]).length && k !== 'filters').map((k) => ({ key: k, title: label(k), desc: builders[k]?.desc || S_.deref(props[k]).description?.split('\n')[0], group: builders[k]?.service || label(k.split('_')[0]) })).sort((a, b) => FIRST(a.group) - FIRST(b.group) || a.group.localeCompare(b.group));
    const FIRST = (g) => { const i = ['TMDb', 'IMDb', 'MDBList', 'Letterboxd', 'Plex'].indexOf(g); return i < 0 ? 9 : i; };

    const draw = () => {
      const names = Object.keys(map());
      fill(wrap, names.length ? h('div', { class: 'rows' }, names.map(entry)) : h('p', { class: 'empty' }, `No ${kind.main === 'metadata' ? 'title edits' : kind.main} yet. Add the first one.`),
        h('div', { class: 'actions left' }, h('button', { class: names.length ? '' : 'primary', onclick: addEntry }, icon('plus'), kind.main === 'metadata' ? 'Add a title' : `Add ${/^[aeiou]/.test(kind.one) ? 'an' : 'a'} ${kind.one}`)),
        h('details', { open: false }, h('summary', {}, icon('chevron'), 'Other sections in this file'), h('p', { class: 'hint' }, 'Templates, dynamic collections and similar.'), others()));
    };
    function entry(name) {
      const row = h('div', { class: 'opt' });
      const paint = () => {
        const v = map()[name]; const keys = isObj(v) ? Object.keys(v) : [];
        const open = openSet.has(name);
        const what = keys.filter((k) => isBuilder(k)).map(label);
        fill(row, h('div', { class: 'row' }, h('button', { class: 'rowmain plainbtn', 'aria-expanded': String(open), onclick: () => { openSet[open ? 'delete' : 'add'](name); paint(); } }, h('strong', {}, name), h('span', {}, what.length ? what.join(', ') : keys.length ? keys.map(label).slice(0, 4).join(', ') : 'Nothing in it yet')),
          h('button', { class: 'quiet', onclick: () => { openSet[open ? 'delete' : 'add'](name); paint(); } }, open ? 'Done' : 'Edit')),
        open && h('div', { class: 'detail' }, mapBox(S_, entrySchema, () => map()[name], (x) => { map()[name] = x; mark(); }, { flat: true, group, order, notes: Object.fromEntries(keys.filter((k) => builders[k]).map((k) => [k, builders[k].desc])), addLabel: 'Add to this ' + kind.one, addTitle: `Add to ${name}` }),
          h('div', { class: 'actions left' }, h('button', { class: 'small', onclick: () => rename(name) }, 'Rename'), h('button', { class: 'small', onclick: () => copy(name) }, 'Duplicate'),
            h('button', { class: 'small danger', onclick: async () => { if (await ask(`Delete ${name}?`, `The ${kind.one} is taken out of this file when you save.`, 'Delete', true)) { delete map()[name]; mark(); draw(); } } }, 'Delete'))));
      };
      paint();
      return row;
    }
    async function rename(name) {
      const next = await askText('Rename', 'Name', name, 'Rename', kind.main === 'metadata' ? '' : 'Kometa treats a new name as a new item. The old one stays in Plex until you delete it there.');
      if (!next || next === name) return;
      if (next in map()) return toast('That name is taken.', true);
      f.data[kind.main] = Object.fromEntries(Object.entries(map()).map(([k, v]) => [k === name ? next : k, v]));
      if (openSet.delete(name)) openSet.add(next);
      mark(); draw();
    }
    function copy(name) { let n = `${name} copy`; while (n in map()) n += ' 2'; map()[n] = clone(map()[name]); openSet.add(n); mark(); draw(); }
    async function addEntry() {
      const name = await askText(kind.main === 'metadata' ? 'Add a title' : `Add ${/^[aeiou]/.test(kind.one) ? 'an' : 'a'} ${kind.one}`, 'Name', '', 'Next', kind.main === 'metadata' ? 'The movie or show title as it appears in Plex.' : 'What it will be called in Plex.');
      if (!name) return;
      if (name in map()) return toast('That name is taken.', true);
      const v = {};
      if (f.kind === 'collection' || f.kind === 'playlist') {
        const src = await pick('Where do its titles come from?', sources());
        if (src) {
          const first = S_.shapes(props[src])[0]; const many = S_.shapes(props[src]);
          v[src] = first.kind === 'number' && many.length === 1 ? 20 : first.kind === 'bool' ? true : first.kind === 'enum' ? first.schema.enum[0] : many.some((s) => s.kind === 'text') ? '' : many.some((s) => s.kind === 'map') ? {} : first.kind === 'number' ? null : [];
        }
        if (f.kind === 'collection' && !/^smart/.test(src || '')) v.sync_mode = 'sync';
        if (f.kind === 'playlist') v.libraries = Object.keys(S.config.libraries || {});
      }
      map()[name] = v; openSet.add(name); mark(); draw();
      wrap.querySelector('.opt:last-child .detail')?.scrollIntoView({ block: 'center' });
    }
    draw();
    return wrap;
  }
  return { list, open, create };
}

export function backupsPage(app) {
  return async (el) => {
    const { backups } = await api('GET', 'backups');
    const what = { save: 'Before setup was saved', edit: 'Before an edit', delete: 'Before it was deleted', restore: 'Before a restore' };
    fill(el, h('h1', {}, 'Backups'), h('p', {}, 'A copy is kept each time this app changes or deletes a file. The last 40 per file are kept.'),
      backups.length ? h('div', { class: 'rows' }, backups.map((b) => h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, b.file), h('span', {}, `${new Date(b.when).toLocaleString()}. ${what[b.reason] || ''}`)),
        h('button', { 'aria-label': `Look at ${b.file}`, onclick: act(async () => {
          const r = await api('GET', 'backups/' + encodeURIComponent(b.id));
          const yes = await dialog(`Restore ${b.file}?`, (close) => [h('p', {}, r.diff ? 'Restoring makes these changes to the current file:' : 'This backup is the same as the current file.'),
            r.diff && h('pre', { class: 'code' }, r.diff.split('\n').slice(2).map((l) => h('span', { class: l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : '' }, l + '\n'))), h('div', { class: 'actions' }, h('button', { onclick: () => close(false) }, 'Close'), r.diff && h('button', { class: 'primary', onclick: () => close(true) }, 'Restore'))], { wide: true });
          if (!yes) return;
          await api('POST', `backups/${encodeURIComponent(b.id)}/restore`, {}); toast(`Restored ${b.file}`); if (b.file === 'config.yml') await app.reload(); app.go('backups', true);
        }) }, 'Look')))) : h('p', { class: 'empty' }, 'Nothing yet. The first backup is made when you change an existing file.'));
  };
}

export function runPage(app) {
  const { S } = app;
  return async (el) => {
    let at = null, live = true;
    app.leave = () => { live = false; };
    const status = h('div', {}), log = h('pre', { class: 'code log', tabindex: 0, 'aria-label': 'Kometa log' }), when = h('p', { class: 'hint' });
    const follow = h('input', { type: 'checkbox', checked: true });
    let mode = 'all', lib = '';
    const option = (v, t) => h('option', { value: v }, t);
    let last = '';
    const draw = (r) => {
      const key = JSON.stringify(r); if (key === last) return; last = key;
      if (!r.enabled) {
        fill(status, h('div', { class: 'notice' }, h('p', {}, 'Kometa runs by itself every day at 5:00 AM, or at the KOMETA_TIMES you set. To run it now, use this on the Docker host:'), command('docker exec -it kometa /.venv/bin/python3 kometa.py --run'),
          h('p', { class: 'hint' }, r.configured ? "KOMETA_CONTAINER is set, but the Docker socket isn't mounted, so there's no Run button here." : 'To get a Run button here instead, turn on the optional Docker access described in the README.')));
        return;
      }
      if (r.running) { fill(status, h('div', { class: 'notice' }, h('p', {}, h('span', { class: 'pulse' }), 'Kometa is running. Big libraries can take hours the first time.'))); return; }
      fill(status, r.error && h('p', { class: 'result bad' }, icon('alert'), r.error), r.exit != null && h('p', { class: 'result ' + (r.exit === 0 ? 'good' : 'bad') }, icon(r.exit === 0 ? 'check' : 'alert'), r.exit === 0 ? 'The last run ended. Check the log for errors.' : `The last run stopped early (code ${r.exit}). The log shows why.`),
        S.draft && h('p', { class: 'result bad' }, icon('alert'), 'Your setup has unsaved changes. Kometa uses the saved file.'),
        h('div', { class: 'runbar' }, h('select', { 'aria-label': 'What to run', onchange: (e) => { mode = e.target.value; } }, option('all', 'Everything'), option('collections', 'Collections only'), option('overlays', 'Overlays only'), option('operations', 'Upkeep only'), option('playlists', 'Playlists only')),
          h('select', { 'aria-label': 'Library', onchange: (e) => { lib = e.target.value; } }, option('', 'All libraries'), Object.keys(S.config.libraries || {}).map((l) => option(l, l))),
          h('button', { class: 'primary', disabled: !!r.error, onclick: act(async () => { draw(await api('POST', 'run', { mode, libraries: lib ? [lib] : [] })); }) }, 'Run now')));
    };
    const command = (t) => h('div', { class: 'command' }, h('code', {}, t), h('button', { class: 'small', onclick: async () => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying needs https. Select the text instead.', true); } } }, 'Copy'));
    fill(el, h('h1', {}, 'Run and log'), status, h('div', { class: 'fieldhead' }, h('h2', {}, 'Latest log'), h('label', { class: 'inline' }, follow, 'Follow')), when, log);
    const tick = async () => {
      if (!live) return;
      try {
        const [r, l] = await Promise.all([api('GET', 'run'), api('GET', 'log' + (at === null ? '' : '?at=' + at))]);
        if (!live) return;
        draw(r); S.runner = r;
        if (!l.exists) fill(log, 'No log yet. It appears after Kometa runs for the first time.');
        else {
          if (l.reset) fill(log);
          if (l.text) { add(log, l.text.split('\n').filter((x) => x.trim()).map((x) => h('span', { class: /\[(ERROR|CRITICAL)/.test(x) ? 'minus' : /\[WARN/.test(x) ? 'at' : '' }, x.replace(/^\[[\d\-: ,]+\]\s*\[[^\]]*\]\s*/, '').replace(/\s*\|\s*$/, '') + '\n'))); while (log.childNodes.length > 5000) log.firstChild.remove(); if (follow.checked) log.scrollTop = log.scrollHeight; }
          at = l.at; fill(when, `Last written ${new Date(l.changed * 1000).toLocaleString()}`);
        }
      } catch (e) { if (live && e.status !== 0) toast(e.message, true); }
      if (live) setTimeout(tick, 3000);
    };
    await tick();
  };
}
