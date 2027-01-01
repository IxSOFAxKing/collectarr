// Turns Kometa's JSON schemas into form controls, so every setting Kometa has can be edited without YAML.
import { h, fill, uid, icon, isObj, pick, ask, clone } from './dom.js';

const NAMES = {
  url: 'Address', apikey: 'API key', api_key: 'API key', token: 'Token', tmdb: 'TMDb', imdb: 'IMDb', tvdb: 'TVDb', omdb: 'OMDb', mdblist: 'MDBList', mal: 'MyAnimeList',
  anidb: 'AniDB', anilist: 'AniList', ids: 'IDs', id: 'ID', sonarr: 'Sonarr', radarr: 'Radarr', lidarr: 'Lidarr', seerr: 'Seerr', plex: 'Plex', tautulli: 'Tautulli', tracearr: 'Tracearr',
  ssl: 'SSL', db: 'database', trakt: 'Trakt', letterboxd: 'Letterboxd', simkl: 'Simkl', github: 'GitHub', ntfy: 'ntfy', gotify: 'Gotify', yamtrack: 'Yamtrack', flicklist: 'FlickList', wetrakr: 'WeTrakr',
  serializd: 'Serializd', lastfm: 'Last.fm', ytmusic: 'YouTube Music', listrr: 'Listrr', floppy: 'Floppy', silo: 'Silo', jellyfin: 'Jellyfin', emby: 'Emby', mojo: 'Box Office Mojo', boxofficemojo: 'Box Office Mojo',
  notifiarr: 'Notifiarr', stevenlu: "StevenLu", icheckmovies: 'iCheckMovies', mdb: 'MDB',
};
export function label(key) {
  const words = String(key).replace(/\.(not|remove|sync|gte?|lte?|before|after|regex|any|all|is|count_\w+)\b/g, ' ($1)').split(/[_\s]+/).filter(Boolean);
  return words.map((w, i) => NAMES[w] || (i === 0 && /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}
const SECRET = /^(token|apikey|api_key|password|client_secret|access_token|refresh_token|user_token)$/;
export const hidden = (v) => typeof v === 'string' && /^hidden-[0-9a-f]{20}$/.test(v);
const DANGER = { delete_collections: 'Deletes', delete_collections_named: 'Deletes', radarr_remove_by_tag: 'Deletes', sonarr_remove_by_tag: 'Deletes', lidarr_remove_by_tag: 'Deletes', delete_playlist: 'Deletes' };

export class Schema {
  constructor(root) { this.root = root; }
  deref(s) {
    const notes = {};
    for (let i = 0; i < 20 && s; i++) {
      if (s.description && !notes.description) notes.description = s.description;
      if (s.$ref) s = s.$ref.slice(2).split('/').reduce((a, k) => a?.[k], this.root);
      else if (s.allOf?.length === 1 && !s.properties) s = s.allOf[0];
      else break;
    }
    return { ...(s || {}), ...notes };
  }
  /** Every shape a value may take: [{kind, schema}] */
  shapes(s, out = []) {
    s = this.deref(s);
    const many = s.oneOf || s.anyOf;
    if (many && !s.properties) { for (const v of many) this.shapes(v, out); return out; }
    if (s.deprecated) return out;
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const put = (kind, schema = s) => {
      const old = out.find((x) => x.kind === kind);
      if (!old) out.push({ kind, schema }); else if (kind === 'enum') old.schema = { enum: [...old.schema.enum, ...schema.enum] };
    };
    if (s.enum || s.const !== undefined) {
      const opts = (s.enum || [s.const]).filter((x) => x !== null && x !== '');
      if (opts.length && opts.every((x) => typeof x === 'boolean')) put('bool');
      else if (opts.length) put('enum', { enum: opts });
      return out;
    }
    for (const t of types) {
      if (t === 'null') continue;
      if (t === 'boolean') put('bool');
      else if (t === 'integer' || t === 'number') put('number');
      else if (t === 'string') put('text');
      else if (t === 'array') {
        const inner = s.items ? this.shapes(s.items) : [];
        if (inner.some((x) => ['map', 'list', 'any'].includes(x.kind))) put('list');
        else {
          const opts = inner.find((x) => x.kind === 'enum')?.schema.enum;
          put('tags', { ...s, options: opts, open: inner.some((x) => x.kind === 'text') || !inner.length, numeric: inner.length > 0 && inner.every((x) => x.kind === 'number') });
        }
      } else if (t === 'object' || s.properties || s.patternProperties || isObj(s.additionalProperties)) put('map');
      else put('any');
    }
    return out;
  }
}

const kindOf = (v) => (typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'number' : Array.isArray(v) ? (v.every((x) => !isObj(x) && !Array.isArray(x)) ? 'tags' : 'list') : isObj(v) ? 'map' : 'text');
const KIND_NAMES = { bool: 'On or off', number: 'Number', text: 'Text', enum: 'One of the choices', tags: 'List', list: 'List of groups', map: 'Group of settings' };
const BLANK = { bool: true, number: 0, text: '', enum: '', tags: [], list: [], map: {} };
/** A starting value: filled in when there's one obvious answer, empty when the person has to choose. */
export function blank(kinds) {
  const has = (k) => kinds.find((s) => s.kind === k);
  if (kinds[0]?.kind === 'bool') return true;
  if (has('text') || (has('enum') && kinds.length > 1)) return null;
  if (has('enum')) return has('enum').schema.enum[0];
  if (has('number')) return has('number').schema.minimum ?? 1;
  return clone(BLANK[kinds[0]?.kind] ?? null);
}
export const parseScalar = (t, like) => (like && /^-?\d+(\.\d+)?$/.test(t) && String(Number(t)) === t ? Number(t) : t);

/** One control. get()/set(v) read and write the value; set(undefined) removes it. */
export function control(S, schema, get, set, opt = {}) {
  const wrap = h('div', { class: 'control' });
  const draw = () => {
    let shapes = S.shapes(schema);
    if (!shapes.length || shapes.some((s) => s.kind === 'any')) shapes = ['text', 'number', 'bool', 'tags', 'map', 'list'].map((kind) => ({ kind, schema: {} }));
    const has = (k) => shapes.find((s) => s.kind === k);
    const v = get();
    // A single value and a list of values are one control: a list box.
    const tags = has('tags');
    if (tags) shapes = shapes.filter((s) => !['text', 'number', 'enum'].includes(s.kind));
    else if (has('enum') && (has('text') || has('number'))) shapes = shapes.filter((s) => !['text', 'number'].includes(s.kind));
    else if (has('text') && has('number')) shapes = shapes.filter((s) => s.kind !== 'number');
    const all = S.shapes(schema);
    const match = (k) => shapes.find((s) => s.kind === k);
    let now = v == null ? shapes[0] : match(kindOf(v)) || (['text', 'number'].includes(kindOf(v)) ? match('tags') || match('enum') || match('text') || match('number') : kindOf(v) === 'tags' && match('list'));
    if (!now) { now = { kind: kindOf(v), schema: {} }; shapes = [...shapes, now]; }
    const parts = [];
    if (shapes.length > 1) {
      parts.push(h('select', { class: 'kind', 'aria-label': 'Kind of value', onchange: (e) => { const s = shapes.find((x) => x.kind === e.target.value); set(clone(s.kind === 'enum' ? s.schema.enum[0] : BLANK[s.kind])); draw(); } },
        shapes.map((s) => { const o = h('option', { value: s.kind }, opt.kinds?.[s.kind] || (shapes.length === 2 && has('bool') && s.kind === 'tags' ? 'On a schedule' : KIND_NAMES[s.kind])); o.selected = s === now; return o; })));
    }
    parts.push(editor(S, now, get, set, { ...opt, open: all.some((s) => s.kind === 'text'), numeric: all.some((s) => s.kind === 'number'), redraw: draw }));
    fill(wrap, parts);
  };
  draw();
  return wrap;
}

function editor(S, { kind, schema }, get, set, opt) {
  const v = get();
  const id = opt.id;
  if (kind === 'bool') return toggle(v === true, (x) => set(x), opt.name, id);
  if (kind === 'enum') {
    if (opt.open || opt.numeric) return combo(id, v, schema.enum, (t) => set(t === '' ? null : parseScalar(t, opt.numeric)), opt);
    const sel = h('select', { id, onchange: (e) => set(e.target.value === '' ? null : schema.enum[e.target.selectedIndex - 1]) }, h('option', { value: '' }, 'Not set'), schema.enum.map((o) => h('option', { value: String(o) }, String(o))));
    sel.value = v == null ? '' : String(v);
    if (sel.value === '' && v != null && v !== '') { sel.append(h('option', { value: String(v) }, `${v} (not a known choice)`)); sel.value = String(v); }
    return sel;
  }
  if (kind === 'number') return h('input', { id, type: 'number', step: 'any', min: schema.minimum, max: schema.maximum, value: v ?? '', onchange: (e) => set(e.target.value === '' ? null : Number(e.target.value)) });
  if (kind === 'text') {
    if (opt.secret) return secret(id, v, set);
    if (opt.choices) return combo(id, v, opt.choices, (t) => set(t === '' ? null : t), opt);
    const long = /summary|description|^text$/.test(opt.key || '') || (typeof v === 'string' && (v.includes('\n') || v.length > 90));
    return h(long ? 'textarea' : 'input', { id, rows: long ? 3 : null, type: long ? null : 'text', autocomplete: 'off', spellcheck: long ? 'true' : 'false', autocapitalize: long ? null : 'none', value: v ?? '',
      onchange: (e) => set(e.target.value === '' ? null : parseScalar(e.target.value, opt.numeric)) });
  }
  if (kind === 'tags') return tagBox(id, v, set, schema, opt);
  if (kind === 'list') return listBox(S, schema, get, set);
  return mapBox(S, schema, get, set, opt);
}

export function toggle(on, set, name, id) {
  return h('label', { class: 'toggle' }, h('input', { type: 'checkbox', role: 'switch', id, checked: on, 'aria-label': name, onchange: (e) => set(e.target.checked) }), h('span', {}));
}
function combo(id, v, options, set, opt) {
  const list = uid();
  return h('span', { class: 'combo' }, h('input', { id, list, value: v ?? '', autocomplete: 'off', placeholder: opt.placeholder, onchange: (e) => set(e.target.value.trim()) }), h('datalist', { id: list }, options.map((o) => h('option', { value: String(o) }))));
}
export function secret(id, v, set) {
  const input = h('input', { id, type: 'text', class: 'secret', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'none', 'data-1p-ignore': true, 'data-lpignore': 'true', value: hidden(v) ? '' : v ?? '', placeholder: hidden(v) ? 'Saved. Type to replace it.' : '',
    onchange: (e) => { const t = e.target.value.trim(); if (t || !hidden(v)) set(t || null); } });
  return input;
}
function tagBox(id, v, set, schema, opt) {
  // Commas already in the file stay a single value; new values become a list.
  let items = v == null || v === '' ? [] : Array.isArray(v) ? [...v] : typeof v === 'string' && v.includes(',') && !v.includes('<<') ? v.split(',').map((x) => x.trim()) : [v];
  const box = h('div', { class: 'tags' });
  const single = !Array.isArray(v) && v != null;
  const save = () => { set(!items.length ? null : items.length === 1 && (single || v == null) && opt.open ? items[0] : [...items]); };
  const list = uid();
  const draw = (focus) => {
    const input = h('input', { id, list: schema.options && list, placeholder: items.length ? 'Add another' : 'Add', autocomplete: 'off', autocapitalize: 'none' });
    const take = () => {
      const t = input.value.trim(); if (!t) return false;
      input.value = ''; // redrawing fires change again
      const nums = schema.numeric || opt.numeric;
      items.push(...(t.includes('://') ? [t] : t.split(',').map((x) => x.trim()).filter(Boolean)).map((x) => parseScalar(x, nums)));
      save(); return true;
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || (e.key === ',' && !input.value.includes('://'))) { e.preventDefault(); if (take()) draw(true); } else if (e.key === 'Backspace' && !input.value && items.length) { items.pop(); save(); draw(true); } });
    input.addEventListener('change', () => { if (take()) draw(); });
    fill(box, items.map((t, i) => h('span', { class: 'chip' }, String(t ?? '(empty)'), h('button', { type: 'button', 'aria-label': `Remove ${t}`, onclick: () => { items.splice(i, 1); save(); draw(true); } }, icon('close')))), input,
      schema.options && h('datalist', { id: list }, schema.options.map((o) => h('option', { value: String(o) }))));
    if (focus) input.focus();
  };
  draw();
  return box;
}
function listBox(S, schema, get, set) {
  const wrap = h('div', { class: 'nest' });
  const draw = () => {
    const items = Array.isArray(get()) ? get() : [];
    fill(wrap, items.map((_, i) => h('div', { class: 'listitem' },
      control(S, schema.items || {}, () => items[i], (v) => { items[i] = v === undefined ? null : v; set(items); }, { name: `Item ${i + 1}` }),
      h('button', { type: 'button', class: 'quiet square', 'aria-label': `Remove item ${i + 1}`, onclick: () => { items.splice(i, 1); set(items); draw(); } }, icon('trash')))),
    h('button', { type: 'button', class: 'small', onclick: () => {
      const kinds = S.shapes(schema.items || {}); const k = (kinds.find((x) => x.kind === 'map') || kinds[0])?.kind || 'map';
      set([...items, clone(BLANK[k])]); draw();
    } }, icon('plus'), 'Add item'));
  };
  draw();
  return wrap;
}

const firstLine = (t) => (t || '').replace(/^true\/false - /, '').split('\n').find((x) => x.trim())?.trim() || '';
/** A group of named settings. opt.show: always visible, opt.skip: names handled elsewhere. */
export function mapBox(S, schema, get, set, opt = {}) {
  schema = S.deref(schema);
  if (!schema.properties && (schema.oneOf || schema.anyOf)) schema = S.shapes(schema).find((s) => s.kind === 'map')?.schema || schema;
  const props = schema.properties || {};
  const patterns = Object.entries(schema.patternProperties || {});
  const extra = schema.additionalProperties;
  const free = patterns.length > 0 || isObj(extra) || extra === true || (extra === undefined && !Object.keys(props).length);
  const skip = opt.skip || (() => false);
  const wrap = h('div', { class: opt.flat ? 'fields' : 'nest fields' });
  const typeOf = (k) => props[k] || patterns.find(([re]) => new RegExp(re, 'u').test(k))?.[1] || (isObj(extra) ? extra : {});
  const usable = Object.keys(props).filter((k) => !skip(k) && S.shapes(props[k]).length);
  const showAll = !free && usable.length <= 7 && !opt.compact;
  const draw = () => {
    const obj = isObj(get()) ? get() : {};
    // Always change the current value: another control may have replaced the group since this was drawn.
    const change = (k, v) => { const now = isObj(get()) ? get() : {}; if (v === undefined || (v === null && !(k in now))) delete now[k]; else now[k] = v; set(now); };
    const shown = [...new Set([...(opt.show || []), ...(showAll ? usable : []), ...Object.keys(obj)])].filter((k) => !skip(k));
    const rows = shown.map((k) => {
      const id = uid(); const s = typeOf(k); const known = k in props || opt.show?.includes(k);
      const name = opt.names?.[k] || (known || patterns.length ? label(k) : k);
      const note = opt.notes?.[k] ?? firstLine(S.deref(s).description);
      const pinned = opt.show?.includes(k) || showAll;
      const kinds = S.shapes(s), flip = kinds.length === 1 && kinds[0].kind === 'bool' && (obj[k] == null || typeof obj[k] === 'boolean');
      return h('div', { class: 'field' + (flip ? ' flip' : ''), 'data-key': k },
        h('div', { class: 'fieldhead' }, h('label', { htmlFor: id, title: k }, name, DANGER[k] && h('span', { class: 'tag warn' }, DANGER[k])),
          !pinned && h('button', { type: 'button', class: 'quiet tiny', 'aria-label': `Remove ${name}`, onclick: () => { change(k, undefined); draw(); } }, 'Remove')),
        control(S, s, () => (isObj(get()) ? get()[k] : undefined), (v) => change(k, v), { id, key: k, name, secret: SECRET.test(k), choices: opt.choices?.[k], placeholder: opt.placeholders?.[k] }),
        note && h('p', { class: 'hint' }, note));
    });
    const left = usable.filter((k) => !shown.includes(k));
    if (left.length || free) {
      rows.push(h('button', { type: 'button', class: 'small', onclick: async () => {
        const k = await pick(opt.addTitle || 'Add a setting', (opt.order ? opt.order(left) : left).map((key) => ({ key, title: label(key), desc: firstLine(S.deref(props[key]).description), group: opt.group?.(key), warn: DANGER[key] })), { free: free && 'Add a setting with this name' });
        if (!k || k in (get() || {})) return;
        if (DANGER[k] && !(await ask(`${label(k)} removes things`, 'Kometa will delete items or collections when this runs. Kometa\'s wiki explains exactly what each option removes.', 'Add it anyway', true))) return;
        const now = isObj(get()) ? get() : {};
        now[k] = blank(S.shapes(typeOf(k))); set(now); draw();
        const row = [...wrap.children].find((x) => x.dataset.key === k); row?.scrollIntoView({ block: 'center' }); row?.querySelector('input,select,textarea')?.focus();
      } }, icon('plus'), opt.addLabel || (free && !usable.length ? 'Add' : 'Add a setting')));
    }
    fill(wrap, rows);
  };
  draw();
  return wrap;
}
