import { h, add, fill, svg, icon, api, act, toast, dialog, ask, askText, pick, clone, isObj, uid } from './dom.js';
import { Schema, mapBox, control, toggle, secret, label, hidden } from './form.js';
import { poster, boxes, overlaps } from './poster.js';

export const STEPS = [
  ['plex', 'Plex', 'Connect to Plex'], ['tmdb', 'TMDb', 'Add a TMDb key'], ['libraries', 'Libraries', 'Choose your libraries'], ['collections', 'Collections', 'Choose collections'],
  ['overlays', 'Overlays', 'Put badges on posters'], ['playlists', 'Playlists', 'Add playlists'], ['services', 'Services', 'Connect other services'], ['upkeep', 'Upkeep', 'Settings and upkeep'], ['test', 'Test', 'Test before saving'], ['review', 'Save', 'Review and save'],
];
const field = (name, input, hint) => { const id = input.id || uid(); input.id = id; return h('div', { class: 'field' }, h('label', { htmlFor: id }, name), input, hint && h('p', { class: 'hint' }, hint)); };
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
const text = (obj, key, touch, props) => h('input', { autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: obj[key] ?? '', onchange: (e) => { obj[key] = e.target.value.trim() || null; touch(); }, ...props });

export function wizard(app) {
  const { S } = app;
  const cfg = () => S.config;
  const touch = () => app.touch();
  const part = (key) => { if (!isObj(cfg()[key])) cfg()[key] = {}; return cfg()[key]; };
  const libs = () => part('libraries');
  const schema = () => new Schema(S.schemas.config);
  const def = (name) => ({ $ref: `#/definitions/${name}` });
  const libType = (name) => S.types[name] || guess(name);
  function guess(name) {
    const lib = libs()[name] || {};
    if (/music|audio/i.test(name)) return 'music';
    if (/show|tv|series|anime|kids tv/i.test(name) || lib.sonarr) return 'show';
    return 'movie';
  }
  const setType = (name, type) => { S.types[name] = type; try { localStorage.setItem('types', JSON.stringify(S.types)); } catch { /* storage off */ } };

  /** Test button with its result line. */
  function tester(service, settings, done) {
    const out = h('p', { class: 'result', role: 'status' });
    const btn = h('button', { onclick: act(async () => {
      fill(out); out.className = 'result';
      const r = await api('POST', 'test/' + service, { settings: settings() });
      out.className = 'result ' + (r.ok ? 'good' : 'bad'); fill(out, icon(r.ok ? 'check' : 'alert'), r.message);
      if (r.ok) done?.(r);
    }) }, 'Test connection');
    return h('div', { class: 'tester' }, btn, out);
  }

  // ---- 1. Plex ----------------------------------------------------------
  function plexStep() {
    const p = part('plex');
    const learned = (r) => { S.found = r.libraries; for (const l of r.libraries) setType(l.name, l.type); };
    const body = h('div', {});
    const draw = () => fill(body,
      h('section', {}, h('p', {}, 'Signing in finds your server and its token for you. Your password goes to Plex, not to this app.'),
        h('button', { class: 'primary', onclick: act(signin) }, 'Sign in with Plex')),
      h('section', {}, h('h2', {}, 'Server'),
        field('Address', text(p, 'url', touch, { placeholder: 'http://192.168.1.20:32400', inputmode: 'url' }), "Your server's own address, not app.plex.tv. From inside Docker, localhost won't reach Plex."),
        field('Token', secret(null, p.token, (v) => { p.token = v; touch(); }), h('span', {}, 'Filled in when you sign in. ', link('https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/', 'Find it by hand'), '.')),
        tester('plex', () => p, learned),
        more('More Plex settings', () => mapBox(schema(), def('plex-server'), () => p, touch, { flat: true, skip: (k) => k === 'url' || k === 'token', show: ['verify_ssl', 'timeout', 'db_cache', 'clean_bundles', 'empty_trash', 'optimize'] }))),
      h('p', { class: 'hint' }, 'Using Jellyfin, Emby or Silo instead? Add it under All settings, in Media servers.'));
    async function signin() {
      const tab = window.open('about:blank', '_blank');
      let start;
      try { start = await api('POST', 'plex/signin', {}); } catch (e) { tab?.close(); throw e; }
      if (tab) { tab.opener = null; tab.location = start.link; }
      let stop = false;
      const servers = await dialog('Sign in with Plex', (close) => {
        const note = h('p', {}, tab ? 'Finish signing in on the Plex tab. This closes by itself.' : 'Your browser blocked the Plex tab. Open it here, then come back.');
        (async () => {
          for (let i = 0; i < 150 && !stop; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            if (stop) return;
            try { const r = await api('GET', 'plex/signin/' + start.ticket); if (r.done) { tab?.close(); return close(r.servers); } } catch (e) { return fill(note, e.message); }
          }
        })();
        return [note, h('div', { class: 'actions' }, h('a', { class: 'button', href: start.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open Plex sign-in'))];
      });
      stop = true;
      if (!servers) return;
      if (!servers.length) return toast("That account doesn't own a Plex server. Sign in as the server's owner.", true);
      let server = servers[0];
      if (servers.length > 1) { const name = await pick('Which server?', servers.map((s) => ({ key: s.name, title: s.name, desc: s.urls[0] }))); server = servers.find((s) => s.name === name); if (!server) return; }
      let url = server.urls[0];
      // Use the first address that answers from where this app runs.
      for (const u of server.urls) { const r = await api('POST', 'test/plex', { settings: { url: u, token: server.token, verify_ssl: p.verify_ssl } }); if (r.ok) { url = u; learned(r); break; } }
      p.url = url; p.token = server.token; touch(); draw();
      toast(S.found ? `Connected to ${server.name}` : `Signed in, but ${server.name} didn't answer. Check the address.`, !S.found);
    }
    draw();
    return body;
  }

  // ---- 2. TMDb ----------------------------------------------------------
  function tmdbStep() {
    const t = part('tmdb');
    return [h('p', {}, 'Kometa looks titles up on TMDb, so this key is required. It\'s free: ', link('https://www.themoviedb.org/settings/api', 'open your TMDb API settings'), ', ask for a Developer key and copy the one labelled API Key.'),
      h('section', {}, field('API key', secret(null, t.apikey, (v) => { t.apikey = v; touch(); })), tester('tmdb', () => t),
        field('Language', control(schema(), def('tmdb-api/properties/language'), () => t.language, (v) => { t.language = v; touch(); }), 'Two-letter code for titles and summaries.'),
        field('Region', text(t, 'region', touch, { placeholder: 'US', maxlength: 2 }), 'Two-letter country, used for release dates and what\'s in cinemas. Optional.'))];
  }

  // ---- 3. Libraries -----------------------------------------------------
  function librariesStep() {
    const body = h('div', {});
    const draw = () => {
      const names = [...new Set([...(S.found || []).map((l) => l.name), ...Object.keys(libs())])];
      fill(body, h('p', {}, 'Kometa only touches the libraries you turn on here.'),
        !S.found && h('div', { class: 'notice' }, h('p', {}, 'Load the list from Plex so the names match exactly.'), h('button', { onclick: act(async () => {
          const r = await api('POST', 'test/plex', { settings: part('plex') });
          if (!r.ok) throw new Error(r.message);
          S.found = r.libraries; for (const l of r.libraries) setType(l.name, l.type); draw();
        }) }, 'Load from Plex')),
        h('div', { class: 'rows' }, names.map((name) => {
          const on = name in libs(), gone = S.found && !S.found.some((l) => l.name === name);
          return h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, name),
            S.found && !gone ? h('span', {}, { movie: 'Movies', show: 'TV shows', music: 'Music' }[libType(name)])
              : h('select', { 'aria-label': `Type of ${name}`, onchange: (e) => setType(name, e.target.value) }, [['movie', 'Movies'], ['show', 'TV shows'], ['music', 'Music']].map(([v, t]) => { const o = h('option', { value: v }, t); o.selected = libType(name) === v; return o; })),
            gone && h('span', { class: 'warntext' }, "Plex has no library with this name.")),
          on && h('button', { class: 'quiet', onclick: () => librarySettings(name) }, 'Settings'),
          toggle(on, async (yes) => {
            if (yes) libs()[name] = S.parked[name] || {};
            else { S.parked[name] = libs()[name]; delete libs()[name]; }
            touch(); draw();
          }, name));
        })),
        !names.length && h('p', { class: 'empty' }, 'No libraries yet. Load them from Plex, or add one by name.'),
        h('button', { onclick: async () => { const n = await askText('Add a library', 'Library name', '', 'Add library', 'Exactly as it appears in Plex.'); if (n && !(n in libs())) { libs()[n] = {}; touch(); draw(); } } }, icon('plus'), 'Add by name'));
    };
    draw();
    return body;
  }
  const librarySettings = (name) => dialog(`${name} settings`, () => [h('p', {}, 'These override the main settings for this library only.'),
    mapBox(schema(), Object.values(S.schemas.config.definitions['library-section'].patternProperties)[0], () => libs()[name], touch, { flat: true, skip: (k) => ['collection_files', 'overlay_files', 'operations'].includes(k) })], { wide: true });

  // ---- shared: one library at a time ------------------------------------
  function perLibrary(allowed, build) {
    const names = Object.keys(libs()).filter((n) => allowed.includes(libType(n)));
    if (!names.length) return h('div', { class: 'notice' }, h('p', {}, 'Turn on a movie or TV library first.'), h('button', { onclick: () => app.go('libraries') }, 'Go to Libraries'));
    if (!names.includes(S.lib)) S.lib = names[0];
    const body = h('div', {});
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const draw = () => {
      fill(tabs, names.map((n) => h('button', { role: 'tab', 'aria-selected': String(n === S.lib), onclick: () => { S.lib = n; draw(); } }, n)));
      if (!isObj(libs()[S.lib])) libs()[S.lib] = {};
      fill(body, build(S.lib, libs()[S.lib], names, draw));
    };
    draw();
    return [tabs, body];
  }
  const filesOf = (lib, key) => (Array.isArray(lib[key]) ? lib[key] : []);
  const put = (lib, key, list) => { if (list.length) lib[key] = list; else delete lib[key]; touch(); };
  const tvars = (block) => block.template_variables || {};
  const cleanVars = (block) => { if (isObj(block.template_variables) && !Object.keys(block.template_variables).length) delete block.template_variables; touch(); };

  /** Check boxes for the items inside a default. Off means use_<key>: false. */
  function parts(entry, block) {
    const tv = () => { if (!isObj(block.template_variables)) block.template_variables = {}; return block.template_variables; };
    const off = new Set(entry.off || []);
    const isOn = (k) => { const v = tvars(block)['use_' + k]; return v === undefined ? !off.has(k) : v !== false; };
    const set = (k, on) => { if (on === !off.has(k)) delete tv()['use_' + k]; else tv()['use_' + k] = on; };
    const grid = h('div', { class: 'checks' });
    const draw = () => fill(grid, entry.keys.map(([k, name]) => h('label', {}, h('input', { type: 'checkbox', checked: isOn(k), onchange: (e) => { set(k, e.target.checked); cleanVars(block); } }), name)));
    const all = (on) => { for (const [k] of entry.keys) set(k, on); cleanVars(block); draw(); };
    draw();
    return h('div', { class: 'field' }, h('div', { class: 'fieldhead' }, h('span', { class: 'flabel' }, 'Included'), h('span', {}, h('button', { class: 'quiet tiny', onclick: () => all(true) }, 'All'), h('button', { class: 'quiet tiny', onclick: () => all(false) }, 'None'))), grid);
  }
  function options(entry, block, ref, opt = {}) {
    const keys = new Set(entry.keys.map(([k]) => 'use_' + k));
    return [entry.keys.length > 1 && entry.id !== 'languages' && parts(entry, block),
      mapBox(schema(), def(ref), () => tvars(block), (v) => { block.template_variables = v; cleanVars(block); opt.changed?.(); }, { flat: true, ...opt, skip: (k) => keys.has(k) || opt.skip?.(k) }),
      h('p', { class: 'hint' }, link(`https://kometa.wiki/en/latest/defaults/${entry.docs}/`, `${entry.title} in the Kometa wiki`))];
  }
  function otherFiles(name, lib, key, kind, redraw) {
    const own = filesOf(lib, key).filter((b) => !isObj(b) || !b.default);
    const place = (b) => (isObj(b) ? Object.entries(b).find(([k]) => ['file', 'folder', 'url', 'git', 'repo', 'pmm'].includes(k)) : ['file', b]) || ['entry', JSON.stringify(b)];
    return h('section', {}, h('h2', {}, 'Your own files'), h('p', { class: 'hint' }, 'Files you made, or links to other people\'s.'),
      h('div', { class: 'rows' }, own.map((b) => { const [k, v] = place(b); const mine = typeof v === 'string' && k === 'file' && v.replace(/^\//, '').startsWith('config/');
        return h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, String(v)), h('span', {}, { file: 'File', folder: 'Folder', url: 'Web address', git: 'Community config', repo: 'Custom repository' }[k] || k)),
          mine && h('button', { class: 'quiet', onclick: () => app.openFile(v.replace(/^\//, '').slice(7)) }, 'Edit'),
          h('button', { class: 'quiet square', 'aria-label': `Remove ${v}`, onclick: () => { put(lib, key, filesOf(lib, key).filter((x) => x !== b)); redraw(); } }, icon('trash'))); })),
      h('button', { onclick: act(async () => {
        const { files } = await api('GET', 'files');
        const items = files.filter((f) => f.kind === kind && !own.some((b) => String(place(b)[1]).endsWith('config/' + f.name))).map((f) => ({ key: 'config/' + f.name, title: f.name, desc: `${f.count} ${f.count === 1 ? 'entry' : 'entries'}`, group: 'In your config folder' }));
        const v = await pick('Add a file', [{ key: '+new', title: 'Make a new file', desc: 'Build your own with the editor' }, ...items], { free: 'Use this path or web address' });
        if (!v) return;
        if (v === '+new') return app.newFile(kind, name);
        put(lib, key, [...filesOf(lib, key), /^https?:/.test(v) ? { url: v } : { file: v }]); redraw();
      }) }, icon('plus'), 'Add a file'));
  }
  const NEED = { mdblist: 'MDBList', tautulli: 'Tautulli', tracearr: 'Tracearr', mal: 'MyAnimeList' };
  const needNote = (entry, lib) => entry.needs && !['apikey', 'token', 'client_id'].some((k) => cfg()[entry.needs]?.[k] || lib[entry.needs]?.[k]) && h('span', { class: 'warntext' }, `Needs ${NEED[entry.needs]}, set up in Services`);

  // ---- 4. Collections ---------------------------------------------------
  const START = { movie: ['basic', 'imdb', 'franchise', 'universe', 'seasonal', 'streaming'], show: ['basic', 'imdb', 'tmdb', 'franchise', 'network', 'streaming'] };
  function collectionsStep() {
    const intro = h('p', {}, 'Kometa builds these from what\'s already in each library, and keeps them up to date. It doesn\'t download anything unless you connect Radarr or Sonarr and turn that on.');
    return [intro, perLibrary(['movie', 'show'], (name, lib, names, redraw) => {
      const type = libType(name);
      const list = () => filesOf(lib, 'collection_files');
      const find = (id) => list().find((b) => b?.default === id);
      const groups = Object.groupBy ? Object.groupBy(S.catalog.collections, (c) => c.group) : S.catalog.collections.reduce((a, c) => ((a[c.group] ??= []).push(c), a), {});
      const count = list().filter((b) => b?.default).length;
      const total = h('span', {}, `${count} on`);
      const recount = () => fill(total, `${list().filter((b) => b?.default).length} on`);
      return [h('div', { class: 'toolbar' }, total,
        !count && h('button', { onclick: () => { put(lib, 'collection_files', [...START[type].map((id) => ({ default: id })), ...list()]); redraw(); } }, 'Start with a good set'),
        names.filter((n) => n !== name && filesOf(libs()[n] || {}, 'collection_files').length).map((n) => h('button', { onclick: async () => {
          if (count && !(await ask('Replace these choices?', `${name} will get the same collections as ${n}.`, 'Replace'))) return;
          const fits = new Set(S.catalog.collections.filter((c) => c.types.includes(type)).map((c) => c.id));
          put(lib, 'collection_files', clone(libs()[n].collection_files).filter((b) => !b?.default || fits.has(b.default))); redraw();
        } }, `Copy from ${n}`))),
      Object.entries(groups).map(([group, items]) => {
        const fit = items.filter((c) => c.types.includes(type) || find(c.id)); if (!fit.length) return null;
        return h('section', { class: 'group' }, h('h2', {}, group), h('div', { class: 'rows' }, fit.map((c) => optionRow(c, () => find(c.id),
          (on) => { put(lib, 'collection_files', on ? [...list(), S.parked[name + c.id] || { default: c.id }] : list().filter((b) => { if (b?.default === c.id) S.parked[name + c.id] = b; return b?.default !== c.id; })); recount(); },
          (block) => options(c, block, c.vars, { group: varGroup, order: varOrder }), needNote(c, lib)))));
      }), otherFiles(name, lib, 'collection_files', 'collection', redraw)];
    })];
  }
  const varGroup = (k) => (/^(radarr|sonarr|seerr|item_)/.test(k) ? 'Requests and downloads' : /poster|background|logo|art|style|image/.test(k) ? 'Artwork' : /visible|hub|sort|order|section|mode|schedule/.test(k) ? 'Where and when it shows' : 'Contents');
  const GROUP_ORDER = ['Contents', 'Where and when it shows', 'Artwork', 'Requests and downloads'];
  const varOrder = (keys) => [...keys].sort((a, b) => GROUP_ORDER.indexOf(varGroup(a)) - GROUP_ORDER.indexOf(varGroup(b)));

  function optionRow(entry, get, set, detail, note) {
    const row = h('div', { class: 'opt', 'data-id': entry.id });
    let open = false;
    const draw = () => {
      const block = get();
      fill(row, h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, entry.title), h('span', {}, entry.desc), block && note),
        block && h('button', { class: 'quiet', 'aria-expanded': String(open), onclick: () => { open = !open; draw(); } }, open ? 'Done' : 'Customize'),
        toggle(!!block, (on) => { set(on); open = false; draw(); }, entry.title)),
      block && open && h('div', { class: 'detail' }, detail(block)));
    };
    draw();
    row.expand = () => { if (get()) { open = true; draw(); row.scrollIntoView({ block: 'center' }); } };
    return row;
  }

  // ---- 5. Overlays ------------------------------------------------------
  const RATINGS = [['', 'None'], ['imdb', 'IMDb'], ['tmdb', 'TMDb'], ['mdb_tomatoes', 'Rotten Tomatoes critics (MDBList)'], ['mdb_tomatoesaudience', 'Rotten Tomatoes audience (MDBList)'], ['mdb_metacritic', 'Metacritic (MDBList)'], ['mdb_letterboxd', 'Letterboxd (MDBList)'], ['mal', 'MyAnimeList'], ['plex_tomatoes', 'Rotten Tomatoes critics (from Plex)'], ['plex_tomatoesaudience', 'Rotten Tomatoes audience (from Plex)'], ['critic', "Plex's critic slot"], ['audience', "Plex's audience slot"], ['user', "Plex's user slot"]];
  const IMAGE = { imdb: 'imdb', tmdb: 'tmdb', mdb_tomatoes: 'rt_tomato', mdb_tomatoesaudience: 'rt_popcorn', plex_tomatoes: 'rt_tomato', plex_tomatoesaudience: 'rt_popcorn', mdb_metacritic: 'metacritic', mdb_letterboxd: 'letterboxd', mal: 'mal' };
  function overlaysStep() {
    return [h('p', {}, 'Kometa draws these on your posters in Plex and keeps the originals, so they can be taken off again. Drag a badge to move it.'),
      perLibrary(['movie', 'show'], (name, lib, _names, redraw) => {
        const type = libType(name);
        const list = () => filesOf(lib, 'overlay_files');
        const level = (b) => tvars(b).builder_level || (type === 'movie' ? 'movie' : 'show');
        const find = (id, lv = type) => list().find((b) => b?.default === id && level(b) === lv) || (lv === type && id === 'episode_info' ? list().find((b) => b?.default === id) : undefined);
        const any = (id) => list().filter((b) => b?.default === id);
        const shown = S.catalog.overlays.filter((o) => o.levels.includes(type) || (type === 'show' && o.levels.some((l) => l !== 'movie')) || any(o.id).length).filter((o) => (type === 'movie' ? o.id !== 'content_rating_us_show' : o.id !== 'content_rating_us_movie') || any(o.id).length);
        const warn = h('p', { class: 'hint', role: 'status' });
        const rows = new Map();
        const view = poster((o, tv, offsets, keep) => { const b = any(o.id).find((x) => tvars(x) === tv) || find(o.id); b.template_variables = { ...tvars(b), ...offsets }; touch(); if (keep) check(); else repaint(); },
          (o) => rows.get(o.id)?.expand());
        const current = () => S.catalog.overlays.map((o) => ({ def: o, b: find(o.id) })).filter((x) => x.b).map((x) => ({ def: x.def, tv: tvars(x.b) }));
        const check = () => {
          const pairs = overlaps(current().flatMap((x) => boxes(x.def, x.tv))); const title = (id) => S.catalog.overlays.find((o) => o.id === id).title;
          warn.className = 'hint' + (pairs.length ? ' warntext' : '');
          fill(warn, pairs.length ? `${pairs.slice(0, 2).map(([a, b]) => `${title(a)} and ${title(b)}`).join(', and ')} cover each other. Drag one of them clear.` : current().length ? 'Approximate. Kometa uses its own logos and fonts.' : 'Turn on a badge to see it here.');
        };
        const repaint = () => { view.draw(current()); check(); };
        const make = (id, lv) => { const b = { default: id }; const tv = lv && lv !== 'show' && lv !== 'movie' && id !== 'episode_info' ? { builder_level: lv } : {}; if (id === 'ratings') Object.assign(tv, { rating1: 'imdb', rating1_image: 'imdb', rating2: 'tmdb', rating2_image: 'tmdb', horizontal_position: 'right' }); if (Object.keys(tv).length) b.template_variables = tv; return b; };
        const detail = (o) => () => {
          const box = h('div', {}); const levels = type === 'show' ? o.levels.filter((l) => l !== 'movie') : [];
          let at = find(o.id) ? type : level(any(o.id)[0]);
          const draw = () => {
            const block = find(o.id, at) || any(o.id)[0]; const nice = { show: 'Show poster', season: 'Season posters', episode: 'Episode cards' };
            fill(box, levels.length > 1 && o.id !== 'episode_info' && h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Draw it on'), h('div', { class: 'checks' }, levels.map((l) => h('label', {}, h('input', { type: 'checkbox', checked: !!find(o.id, l), onchange: (e) => {
              if (e.target.checked) { const src = clone(any(o.id)[0]) || make(o.id, l); const tv = { ...tvars(src) }; delete tv.builder_level; delete tv.horizontal_offset; delete tv.vertical_offset; if (l !== 'show') tv.builder_level = l; src.template_variables = tv; if (!Object.keys(tv).length) delete src.template_variables; put(lib, 'overlay_files', [...list(), src]); at = l; } else if (any(o.id).length > 1) { put(lib, 'overlay_files', list().filter((b) => !(b?.default === o.id && level(b) === l))); at = level(any(o.id)[0]); } else { e.target.checked = true; toast('Turn the overlay off with its switch to remove it everywhere.'); return; }
              draw(); repaint();
            } }), nice[l]))), any(o.id).length > 1 && h('div', { class: 'tabs small' }, any(o.id).map((b) => h('button', { 'aria-pressed': String(level(b) === at), onclick: () => { at = level(b); draw(); } }, `Options for ${nice[level(b)].toLowerCase()}`)))),
            o.id === 'ratings' && ratingPicker(block, repaint, at),
            options(o, block, 'template-variables-overlays', { changed: repaint, skip: (k) => k === 'builder_level' || (o.id === 'ratings' && /^rating[123](_image)?$|^horizontal_position$/.test(k)) || (o.id !== 'ratings' && /^rating/.test(k)) }));
          };
          draw();
          return box;
        };
        const sec = h('div', { class: 'rows' }, shown.map((o) => {
          const r = optionRow(o, () => any(o.id)[0], (on) => {
            const key = `${name}/ov/${o.id}`;
            if (on) put(lib, 'overlay_files', [...list(), ...(S.parked[key] || [make(o.id, o.levels.includes(type) ? type : o.levels[0])])]);
            else { S.parked[key] = any(o.id); put(lib, 'overlay_files', list().filter((b) => b?.default !== o.id)); }
            repaint();
          }, detail(o), needNote(o, lib));
          rows.set(o.id, r); return r;
        }));
        repaint();
        return h('div', { class: 'split' }, h('aside', {}, view.el, warn), h('div', {}, sec,
          h('section', {}, h('h2', {}, 'Take overlays off'), h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, 'Remove all overlays'), h('span', {}, 'The next run puts the original posters back. Turn it off again to bring badges back.')), toggle(lib.remove_overlays === true, (v) => { if (v) lib.remove_overlays = true; else delete lib.remove_overlays; touch(); }, 'Remove all overlays'))),
          otherFiles(name, lib, 'overlay_files', 'overlay', redraw)));
      })];
  }
  function ratingPicker(block, repaint, at) {
    const tv = block.template_variables ||= {};
    const save = () => { touch(); repaint(); };
    return h('div', { class: 'trio' }, [1, 2, 3].map((i) => field(`Rating ${i}`, h('select', { onchange: (e) => { const v = e.target.value; if (v) { tv[`rating${i}`] = v; if (IMAGE[v]) tv[`rating${i}_image`] = IMAGE[v]; else delete tv[`rating${i}_image`]; } else { delete tv[`rating${i}`]; delete tv[`rating${i}_image`]; } save(); } },
      [...RATINGS, ...(tv[`rating${i}`] && !RATINGS.some(([v]) => v === tv[`rating${i}`]) ? [[tv[`rating${i}`], label(tv[`rating${i}`])]] : [])].filter(([v]) => at !== 'episode' || !v.startsWith('mdb_')).map(([v, t]) => { const o = h('option', { value: v }, t); o.selected = v === (tv[`rating${i}`] || ''); return o; })))),
      field('Side', h('select', { onchange: (e) => { tv.horizontal_position = e.target.value; save(); } }, [['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([v, t]) => { const o = h('option', { value: v }, t); o.selected = v === (tv.horizontal_position || 'left'); return o; }))));
  }

  // ---- 6. Playlists -----------------------------------------------------
  function playlistsStep() {
    const entry = { id: 'playlist', title: 'Playlists', keys: S.catalog.playlists.map(([k, n]) => [k, n.replace(' (Timeline Order)', '')]), docs: 'playlist' };
    const list = () => (Array.isArray(cfg().playlist_files) ? cfg().playlist_files : []);
    const find = () => list().find((b) => b?.default === 'playlist');
    const body = h('div', {});
    const names = () => { const v = tvars(find()).libraries; return Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : ['Movies', 'TV Shows']; };
    const video = Object.keys(libs()).filter((n) => libType(n) !== 'music');
    const draw = () => fill(body, h('p', {}, 'Watch-order playlists for big franchises, such as Marvel or Star Wars. Titles you don\'t have are skipped.'),
      h('div', { class: 'row lone' }, h('div', { class: 'rowmain' }, h('strong', {}, 'Franchise playlists')), toggle(!!find(), (on) => {
        const next = on ? [...list(), S.parked.playlist || { default: 'playlist', template_variables: { libraries: video } }] : list().filter((b) => b?.default !== 'playlist');
        if (!on) S.parked.playlist = find();
        if (next.length) cfg().playlist_files = next; else delete cfg().playlist_files; touch(); draw();
      }, 'Franchise playlists')),
      find() && h('section', {}, h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Look in'), h('div', { class: 'checks' }, video.map((n) => h('label', {}, h('input', { type: 'checkbox', checked: names().includes(n), onchange: (e) => { const cur = names().filter((x) => x in libs() && x !== n); (find().template_variables ||= {}).libraries = e.target.checked ? [...cur, n] : cur; touch(); } }), n)))),
        options(entry, find(), 'template-variables-playlists', { skip: (k) => k === 'libraries', show: ['sync_to_users'], names: { sync_to_users: 'Share with' }, notes: { sync_to_users: 'Plex user names, or “all” for everyone. Leave empty to keep them to yourself.' } })),
      list().length > (find() ? 1 : 0) && h('p', { class: 'hint' }, `${list().length - (find() ? 1 : 0)} other playlist file(s) are kept as they are. Change them under All settings.`));
    draw();
    return body;
  }

  // ---- 7. Services ------------------------------------------------------
  const SERVICES = {
    mdblist: ['MDBList', 'Rotten Tomatoes, Metacritic and Letterboxd scores, plus thousands of lists. Free.', 'https://mdblist.com/preferences/'], radarr: ['Radarr', 'Lets collections add missing movies to Radarr. Off until you turn it on.'], sonarr: ['Sonarr', 'Lets collections add missing shows to Sonarr. Off until you turn it on.'],
    tautulli: ['Tautulli', "Collections of what's popular on your own server."], seerr: ['Seerr', 'Requests missing titles through Seerr, Overseerr or Jellyseerr.'], omdb: ['OMDb', 'Another source for ratings. Free keys allow 1,000 lookups a day.', 'https://www.omdbapi.com/apikey.aspx'], github: ['GitHub', "Avoids GitHub's download limit when you use community configs.", 'https://github.com/settings/tokens'],
    notifiarr: ['Notifiarr', 'Sends run results to Discord through Notifiarr.'], gotify: ['Gotify', 'Sends run results to your Gotify server.'], ntfy: ['ntfy', 'Sends run results to an ntfy topic.'], webhooks: ['Webhooks', 'Which messages to send, and where: a web address, or notifiarr, gotify or ntfy.'],
    mal: ['MyAnimeList', 'Anime charts and ratings.', 'https://myanimelist.net/apiconfig'], anidb: ['AniDB', 'Anime lookups.'], tracearr: ['Tracearr', 'Collections from watch history in Tracearr.'], lidarr: ['Lidarr', 'Lets music collections add missing albums to Lidarr.'],
  };
  const NEW = { radarr: { url: null, token: null, root_folder_path: null, quality_profile: null, add_missing: false, search: false }, sonarr: { url: null, token: null, root_folder_path: null, quality_profile: null, add_missing: false, search: false } };
  const FRONT = { radarr: ['url', 'token', 'root_folder_path', 'quality_profile', 'add_missing', 'search'], sonarr: ['url', 'token', 'root_folder_path', 'quality_profile', 'add_missing', 'search'] };
  const ORDER = Object.keys(SERVICES);
  function servicesStep() {
    const known = Object.keys(S.schemas.config.properties).filter((k) => !['libraries', 'plex', 'tmdb', 'media_servers', 'settings', 'playlist_files', 'people_posters', 'trakt'].includes(k));
    const body = h('div', {}); const choices = S.choices;
    const card = (k) => {
      const [title, desc, url] = SERVICES[k] || [label(k), ''];
      const s = part(k); const props = Object.keys(S.schemas.config.definitions[`${k}-api`]?.properties || {});
      const show = FRONT[k] || props.filter((p) => /^(url|apikey|token|client_id|client_secret|topic|user_token|username|password)$/.test(p));
      const form = h('div', {});
      const draw = () => fill(form, mapBox(schema(), S.schemas.config.properties[k], () => s, touch, { flat: true, show, choices: choices[k], names: { token: k === 'radarr' || k === 'sonarr' || k === 'lidarr' ? 'API key' : 'Token', add_missing: `Add missing titles to ${title}`, search: 'Search for them straight away', root_folder_path: 'Root folder' },
        notes: { add_missing: `Every collection may add titles you don't have. For just some, leave this off and turn it on in that collection's options.`, search: '', root_folder_path: choices[k] ? '' : `Test the connection to pick from what ${title} has.`, quality_profile: '' }, compact: true }));
      draw();
      return h('section', { class: 'card' }, h('div', { class: 'fieldhead' }, h('h2', {}, title), h('button', { class: 'quiet tiny', onclick: async () => { if (await ask(`Remove ${title}?`, 'Its settings are taken out of the config when you save.', 'Remove', true)) { delete cfg()[k]; touch(); redraw(); } } }, 'Remove')),
        h('p', { class: 'hint' }, desc, url && [' ', link(url, 'Get a key'), '.']), form, S.tests.has(k) && tester(k, () => s, (r) => { if (r.choices) { choices[k] = r.choices; draw(); } }));
    };
    const redraw = () => {
      const on = known.filter((k) => cfg()[k] != null).sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
      const off = known.filter((k) => !on.includes(k)).sort((a, b) => (ORDER.includes(a) ? ORDER.indexOf(a) : 99) - (ORDER.includes(b) ? ORDER.indexOf(b) : 99));
      const start = (k) => { cfg()[k] = clone(NEW[k]) || {}; touch(); redraw(); [...body.querySelectorAll('.card h2')].find((x) => x.textContent === (SERVICES[k]?.[0] || label(k)))?.scrollIntoView({ block: 'center' }); };
      fill(body, h('p', {}, 'All optional. Kometa works without any of these.'), on.map(card), off.length > 0 && h('section', {}, h('h2', {}, 'Add a service'), h('div', { class: 'rows' }, off.filter((k) => SERVICES[k]).slice(0, 8).map((k) => h('div', { class: 'row' }, h('div', { class: 'rowmain' }, h('strong', {}, SERVICES[k][0]), h('span', {}, SERVICES[k][1])), h('button', { 'aria-label': `Add ${SERVICES[k][0]}`, onclick: () => start(k) }, 'Add')))),
        h('button', { onclick: async () => { const k = await pick('Add a service', off.map((x) => ({ key: x, title: SERVICES[x]?.[0] || label(x), desc: SERVICES[x]?.[1] }))); if (k) start(k); } }, 'Show all services')));
    };
    redraw();
    return body;
  }

  // ---- 8. Upkeep --------------------------------------------------------
  const FRIENDLY = { sync_mode: ['When a title drops off a list', 'append keeps it in the collection. sync takes it out.'], minimum_items: ['Smallest collection to make', 'Collections with fewer titles than this are skipped.'], delete_below_minimum: ['Delete collections that get too small', ''], delete_not_scheduled: ['Delete seasonal collections out of season', ''], missing_only_released: ['Ignore unreleased titles when listing what\'s missing', ''], default_collection_order: ['Order inside collections', 'release, alpha, or a sort such as audience_rating.desc.'], asset_directory: ['Folder for your own posters', 'As Kometa sees it. config/assets is the assets folder in your config folder.'], prioritize_assets: ['Prefer your own posters', 'Use images from that folder over any others.'], cache_expiration: ['Days to remember lookups', ''] };
  function upkeepStep() {
    const s = part('settings');
    const keys = Object.keys(FRIENDLY);
    return [h('section', {}, h('h2', {}, 'For every library'), h('p', { class: 'hint' }, 'The defaults suit most people.'),
      mapBox(schema(), def('settings'), () => s, touch, { flat: true, show: keys, skip: (k) => !keys.includes(k), names: Object.fromEntries(keys.map((k) => [k, FRIENDLY[k][0]])), notes: Object.fromEntries(keys.map((k) => [k, FRIENDLY[k][1]])) }),
      more('More settings', () => mapBox(schema(), def('settings'), () => s, touch, { flat: true, skip: (k) => keys.includes(k) }))),
    h('section', {}, h('h2', {}, 'Library upkeep'), h('p', {}, 'Jobs that change the titles themselves, such as filling in ratings or tidying genres. Leave this empty unless you want one.'),
      perLibrary(['movie', 'show', 'music'], (name, lib) => mapBox(schema(), def('operations'), () => lib.operations || {}, (v) => { if (Object.keys(v).length) lib.operations = v; else delete lib.operations; touch(); }, { flat: true, compact: true, addTitle: `Upkeep for ${name}`, addLabel: 'Add a job', skip: (k) => /silo/.test(k), group: (k) => (/^mass_/.test(k) ? 'Update every title' : /arr_/.test(k) ? 'Radarr, Sonarr and Lidarr' : /delete|split|remove/.test(k) ? 'Clean up' : 'Other'), order: (ks) => [...ks].sort((a, b) => (/^mass_/.test(b) - /^mass_/.test(a)) || (/arr_/.test(b) - /arr_/.test(a)) || (/delete|split|remove/.test(b) - /delete|split|remove/.test(a))) })))];
  }

  // ---- 9. Test ----------------------------------------------------------
  function testStep() {
    let live = true, st = null, at = null, source = null, target = null, last = '';
    app.leave = () => { live = false; };
    const top = h('div', {}), forms = h('div', {}), log = h('pre', { class: 'code log', tabindex: 0, 'aria-label': 'Test log' });
    const logBox = h('details', {}, h('summary', {}, icon('chevron'), 'Test log'), log);
    const video = () => Object.keys(libs()).filter((n) => libType(n) !== 'music');
    const used = () => new Set(Object.entries(libs()).flatMap(([n, l]) => [n, l?.library_name].filter(Boolean).map((x) => String(x).toLowerCase())));
    const spare = () => (S.found || []).filter((l) => l.type === libType(source) && !used().has(l.name.toLowerCase()));
    const pickOne = (label_, value, names, set) => field(label_, h('select', { onchange: (e) => set(e.target.value) }, names.map((n) => { const o = h('option', { value: n }, n); o.selected = n === value; return o; })));
    async function begin(body) {
      await app.flush();
      show(await api('POST', 'trial', body)); at = null; fill(log); logBox.open = true;
    }
    function result(kind) {
      const r = st.results[kind]; if (!r) return null;
      const when = new Date(r.finished * 1000).toLocaleString();
      const good = kind === 'check' ? 'Kometa found no mistakes.' : `The trial finished. Look at ${r.target} in Plex to see the result.`;
      const bad = r.reason || (kind === 'check' ? 'Kometa found mistakes.' : 'The trial ran into problems.');
      return h('div', { class: 'notice' }, h('p', { class: 'result ' + (r.ok ? 'good' : 'bad') }, icon(r.ok ? 'check' : 'alert'), r.ok ? good : bad),
        r.ok && r.count > 0 && h('p', {}, `It logged ${r.count} ${r.count === 1 ? 'error' : 'errors'} along the way. Some are normal, such as a list with no matches in a small library.`),
        r.problems.length > 0 && h('ul', { class: 'found' }, r.problems.slice(0, 12).map((p) => h('li', {}, p.message)), r.count > 12 && h('li', {}, `${r.count - 12} more in the log`)),
        h('p', { class: 'hint' + (r.fresh ? '' : ' warntext') }, r.fresh ? `Tested ${when}. Covers your current settings.` : `Tested ${when}. You've changed things since, so test again.`));
    }
    function draw() {
      const cur = st.current, busy = !!cur;
      const copy = (t) => h('div', { class: 'command' }, h('code', {}, t), h('button', { class: 'small', onclick: async () => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying needs https. Select the text instead.', true); } } }, 'Copy'));
      fill(top, h('p', {}, 'Tests use a separate copy of your setup. Your saved config.yml stays as it is until you press Save on the next step.'),
        st.drafts.length > 0 && h('p', {}, `Includes your unsaved edits to ${st.drafts.join(', ')}.`),
        busy && h('div', { class: 'notice' }, st.runner.enabled
          ? h('p', {}, h('span', { class: 'pulse' }), cur.kind === 'check' ? 'Kometa is checking your setup…' : `Kometa is trying the setup in ${cur.target}…`)
          : [h('p', {}, 'The test copy is ready. Run this on the Docker host, and the result shows up here:'), copy(cur.command)],
        !st.runner.running && h('button', { class: 'small', onclick: act(async () => show(await api('DELETE', 'trial'))) }, 'Cancel test')));
      const names = video(); if (!names.includes(source)) source = names.includes(S.lib) ? S.lib : names[0];
      const options_ = spare(); if (!options_.some((l) => l.name === target)) target = options_.find((l) => /test/i.test(l.name))?.name || '';
      fill(forms,
        h('section', {}, h('h2', {}, 'Check for mistakes'), h('p', {}, 'Kometa reads the whole setup and reports anything it can\'t use. Nothing in Plex changes.'), result('check'),
          h('button', { class: 'primary', disabled: busy, onclick: act(() => begin({ kind: 'check' })) }, 'Check my setup')),
        h('section', {}, h('h2', {}, 'Try it in a test library'), h('p', {}, 'Kometa builds the real collections and overlays from one library\'s setup, but in a test library you choose.'), result('trial'),
          names.length > 0 && pickOne('Use the setup from', source, names, (v) => { source = v; draw(); }),
          names.length > 0 && (!S.found ? h('div', { class: 'field' }, h('button', { onclick: act(async () => { const r = await api('POST', 'test/plex', { settings: part('plex') }); if (!r.ok) throw new Error(r.message); S.found = r.libraries; for (const l of r.libraries) setType(l.name, l.type); draw(); }) }, 'Load test libraries from Plex'))
            : options_.length ? pickOne('Test library', target, ['', ...options_.map((l) => l.name)], (v) => { target = v; draw(); })
              : h('div', { class: 'notice' }, h('p', {}, `There's no spare ${libType(source) === 'show' ? 'TV' : 'movie'} library to test in. In Plex, add one called “Kometa Test” that points to a folder with a few titles copied in. Don't add it on the Libraries step.`), h('button', { onclick: () => { S.found = null; draw(); } }, 'Look again'))),
          S.found && options_.length > 0 && h('button', { class: 'primary', disabled: busy || !target, onclick: act(async () => {
            if (await ask(`Run the trial in ${target}?`, `Kometa will make collections and change posters in ${target}. Only pick a library you don't mind being changed. ${source} isn't touched.`, 'Run trial')) await begin({ kind: 'trial', source, target });
          }) }, 'Run trial'),
          more('What a trial leaves out', () => h('p', {}, 'Upkeep jobs, playlists, Radarr, Sonarr, Seerr, notifications, and pinning collections to home screens. Those reach beyond the test library, so they only run after you save.'))));
    }
    function show(next) { st = next; S.runner = st.runner; const key = JSON.stringify([st.current, st.results, st.drafts, st.runner]); if (key !== last) { last = key; draw(); } }
    async function tick() {
      if (!live) return;
      try {
        const [next, l] = await Promise.all([api('GET', 'trial'), api('GET', 'log?test=1' + (at === null ? '' : '&at=' + at))]);
        if (!live) return;
        show(next);
        if (l.exists) { if (l.reset) fill(log); if (l.text) { add(log, l.text.split('\n').filter((x) => x.trim()).map((x) => h('span', { class: /\[(ERROR|CRITICAL)/.test(x) ? 'minus' : /\[WARN/.test(x) ? 'at' : '' }, x.replace(/^\[[\d\-: ,]+\]\s*\[[^\]]*\]\s*/, '').replace(/\s*\|\s*$/, '') + '\n'))); while (log.childNodes.length > 5000) log.firstChild.remove(); log.scrollTop = log.scrollHeight; } at = l.at; } else { at = null; fill(log, 'The log appears once Kometa starts.'); }
      } catch (e) { if (live && e.status !== 0) { if (!st) fill(top, h('p', { class: 'result bad' }, icon('alert'), e.message)); else toast(e.message, true); } }
      if (live) setTimeout(tick, 2500);
    }
    app.flush().catch(() => {}).then(tick);
    return [top, forms, logBox];
  }

  // ---- 10. Review --------------------------------------------------------
  function reviewStep() {
    const body = h('div', {}, h('p', {}, 'Checking your setup…'));
    (async () => {
      let r;
      try { r = await api('POST', 'review', { config: cfg() }); } catch (e) { fill(body, h('p', { class: 'result bad' }, icon('alert'), e.message)); return; }
      const errors = r.problems.filter((p) => p.level === 'error'), warns = r.problems.filter((p) => p.level !== 'error');
      const line = (p) => h('li', {}, h('span', {}, p.message, !p.step && p.path.length > 0 && h('small', {}, p.path.map((x) => (/^\d+$/.test(x) ? `#${+x + 1}` : x)).join(' › '))), p.step && h('button', { class: 'small', onclick: () => (p.step === 'files' ? app.go('files') : app.go(p.step)) }, 'Fix'));
      const names = Object.keys(libs());
      let tab = S.exists ? 'diff' : 'yaml'; const code = h('pre', { class: 'code', tabindex: 0 });
      const tabs = h('div', { class: 'tabs' });
      const draw = () => { fill(tabs, [['diff', 'What changes'], ['yaml', 'Whole file']].map(([k, t]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; draw(); } }, t))); fill(code, tab === 'yaml' ? r.yaml : r.diff ? r.diff.split('\n').slice(2).map((l) => h('span', { class: l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : l[0] === '@' ? 'at' : '' }, l + '\n')) : r.drafts.length ? 'config.yml itself hasn\'t changed.' : 'Nothing has changed since the last save.'); };
      draw();
      fill(body,
        errors.length > 0 && h('section', { class: 'problems bad' }, h('h2', {}, errors.length === 1 ? 'One thing to fix' : `${errors.length} things to fix`), h('ul', {}, errors.map(line))),
        warns.length > 0 && h('section', { class: 'problems' }, h('h2', {}, 'Worth a look'), h('ul', {}, warns.map(line))),
        !errors.length && h('p', { class: 'result good' }, icon('check'), `Ready. ${names.length} ${names.length === 1 ? 'library' : 'libraries'}, ${names.reduce((a, n) => a + filesOf(libs()[n] || {}, 'collection_files').length, 0)} collection sets, ${names.reduce((a, n) => a + new Set(filesOf(libs()[n] || {}, 'overlay_files').map((b) => b?.default || b)).size, 0)} overlays.`),
        (r.diff || r.drafts.length > 0) && ((r.tested.trial || r.tested.check)?.ok && r.tested.check?.ok !== false
          ? h('p', { class: 'result good' }, icon('check'), r.tested.trial?.ok ? 'Tried in your test library with these exact settings.' : 'Kometa checked these exact settings and found no mistakes.')
          : h('div', { class: 'notice' }, h('p', {}, r.tested.trial || r.tested.check ? 'The last test of these settings found problems.' : 'These changes haven\'t been tested yet.'), h('button', { onclick: () => app.go('test') }, 'Test first'))),
        h('div', { class: 'actions left' }, h('button', { class: 'primary big', disabled: !r.diff && S.exists && !S.draft && !r.drafts.length, onclick: act(save) }, errors.length ? 'Save anyway' : 'Save to Kometa')),
        r.drafts.length > 0 && h('p', {}, `Also saves your edits to ${r.drafts.join(', ')}.`),
        h('p', { class: 'hint' }, S.exists ? 'The current file is backed up first.' : 'This creates config.yml in your Kometa config folder.'),
        h('section', {}, tabs, code));
      async function save(_e, force) {
        await app.flush();
        try { await app.save(force); } catch (e) {
          if (e.info?.kind !== 'changed') throw e;
          if (await ask('Files changed on disk', `${e.message} Saving now puts your version in its place. The other version is kept in Backups.`, 'Save my version', true)) return save(null, true);
          return;
        }
        fill(body, h('section', { class: 'finished' }, comet(), h('h2', {}, 'Saved'), h('p', {}, 'Kometa picks this up on its next run, at 5:00 AM unless you set KOMETA_TIMES.'),
          h('div', { class: 'actions left' }, h('button', { class: 'primary', onclick: () => app.go('run') }, S.runner.enabled ? 'Run Kometa now' : 'See how to run it now'), h('button', { onclick: () => app.go('files') }, 'Make your own collections'))));
      }
    })();
    return body;
  }
  const comet = () => svg('svg', { viewBox: '0 0 120 60', class: 'comet', 'aria-hidden': 'true' }, svg('path', { d: 'M4 8 Q70 14 100 42 L94 48 Q60 20 4 8Z' }), svg('circle', { cx: 99, cy: 46, r: 7 }));

  function more(title, build) {
    let made = false; const inner = h('div', {});
    return h('details', { ontoggle: (e) => { if (e.target.open && !made) { made = true; add(inner, [build()]); } } }, h('summary', {}, icon('chevron'), title), inner);
  }
  return { plex: plexStep, tmdb: tmdbStep, libraries: librariesStep, collections: collectionsStep, overlays: overlaysStep, playlists: playlistsStep, services: servicesStep, upkeep: upkeepStep, test: testStep, review: reviewStep, more, schema };
}
