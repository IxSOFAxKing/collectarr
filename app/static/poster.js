// The overlay preview: a stand-in poster with each badge where Kometa will draw it (1000 x 1500 units).
import { h, svg, fill } from './dom.js';

const SAMPLE = {
  resolution: '4K HDR', audio_codec: 'TrueHD Atmos', video_format: 'WEB', streaming: 'Streaming', runtimes: 'Runtime: 2h 11m', mediastinger: 'MS', status: 'RETURNING', network: 'Network', studio: 'Studio',
  aspect: '2.35', language_count: 'DUAL', languages: 'EN', versions: '2x', direct_play: 'Direct play', commonsense: '13+', content_rating_us_movie: 'PG-13', content_rating_us_show: 'TV-14',
  content_rating_uk: '12', content_rating_au: 'M', content_rating_nz: 'M', content_rating_de: '12', episode_info: 'S01E04',
};
const SCORES = { imdb: ['IMDb', '7.8'], tmdb: ['TMDb', '76%'], mdb_tomatoes: ['RT critics', '91%'], mdb_tomatoesaudience: ['RT audience', '88%'], mdb_letterboxd: ['Letterboxd', '3.9'], mdb_metacritic: ['Metacritic', '74'], omdb_tomatoes: ['RT critics', '91%'], mal: ['MAL', '8.1'], critic: ['Critic', '7.9'], audience: ['Audience', '8.2'], user: ['User', '8.0'] };
const W = 1000, H = 1500;
const num = (v, d) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

/** Rectangles for one overlay block. */
export function boxes(def, tv) {
  if (def.id === 'ratings') {
    const picked = [1, 2, 3].filter((i) => tv[`rating${i}`]);
    const side = tv.horizontal_position || 'left', level = tv.vertical_position || 'center', across = tv.rating_alignment === 'horizontal';
    const step = across ? 315 : 205;
    const w = across ? 270 : 160, hh = across ? 80 : 160;
    return picked.map((i, n) => {
      const mid = (n - (picked.length - 1) / 2) * step;
      let x = side === 'left' ? 30 + (across ? n * step : 0) : side === 'right' ? W - 30 - w - (across ? (picked.length - 1 - n) * step : 0) : (W - w) / 2 + (across ? mid : 0);
      let y = level === 'top' ? 30 + (across ? 0 : n * step) : level === 'bottom' ? H - 30 - hh - (across ? 0 : (picked.length - 1 - n) * step) : (H - hh) / 2 + (across ? 0 : mid);
      const s = SCORES[tv[`rating${i}`]] || [String(tv[`rating${i}`]), '8.0'];
      return { id: def.id, x, y, w, h: hh, text: s[1], sub: s[0] };
    });
  }
  const p = def.pos, w = num(tv.back_width, p.w || 300), hh = num(tv.back_height, p.h || 105);
  if (def.id === 'ribbon') return [{ id: def.id, x: W - 330, y: H - 330, w: 330, h: 330, ribbon: true, text: 'Top 250' }];
  const ha = tv.horizontal_align || p.ha, va = tv.vertical_align || p.va, ho = num(tv.horizontal_offset, p.ho || 0), vo = num(tv.vertical_offset, p.vo || 0);
  const x = ha === 'left' ? ho : ha === 'right' ? W - w - ho : (W - w) / 2 + ho;
  const y = va === 'top' ? vo : va === 'bottom' ? H - hh - vo : (H - hh) / 2 + vo;
  return [{ id: def.id, x, y, w, h: hh, text: SAMPLE[def.id] || def.title, ha, va, movable: true }];
}

export function overlaps(list) {
  const pairs = new Map();
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
    if (a.id === b.id) return;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), hh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w <= 8 || hh <= 8) return;
    const ribbon = a.ribbon ? a : b.ribbon ? b : null, other = a.ribbon ? b : a;
    if (ribbon && (other.x + other.w - ribbon.x) + (other.y + other.h - ribbon.y) < 380) return; // clear of the diagonal
    pairs.set(`${a.id}|${b.id}`, [a.id, b.id]);
  }));
  return [...pairs.values()];
}

function art() {
  return svg('svg', { viewBox: '0 0 1000 1500', class: 'art', 'aria-hidden': 'true' },
    svg('defs', {}, svg('linearGradient', { id: 'sky', x1: 0, y1: 0, x2: 0, y2: 1 }, svg('stop', { offset: 0, 'stop-color': '#1f3f52' }), svg('stop', { offset: .62, 'stop-color': '#5f8a96' }), svg('stop', { offset: 1, 'stop-color': '#e8c98f' })),
      svg('linearGradient', { id: 'tail', x1: 0, y1: 0, x2: 1, y2: 1 }, svg('stop', { offset: 0, 'stop-color': '#fff', 'stop-opacity': 0 }), svg('stop', { offset: 1, 'stop-color': '#fff3d2', 'stop-opacity': .9 }))),
    svg('rect', { width: 1000, height: 1500, fill: 'url(#sky)' }),
    svg('path', { d: 'M150 330 Q520 480 712 806 L742 780 Q560 430 150 330Z', fill: 'url(#tail)' }), svg('circle', { cx: 730, cy: 798, r: 26, fill: '#fff8e6' }),
    svg('path', { d: 'M0 1180 L240 1010 L410 1130 L640 930 L1000 1160 V1500 H0Z', fill: '#23424c' }), svg('path', { d: 'M0 1290 L300 1170 L560 1290 L820 1150 L1000 1240 V1500 H0Z', fill: '#142a33' }),
    svg('text', { x: 500, y: 1385, 'text-anchor': 'middle', class: 'arttitle' }, 'The Long Way Round'));
}

/** draw(blocks): blocks = [{def, tv}]. onmove(def, tv, {horizontal_offset, vertical_offset}) */
export function poster(onmove, onselect) {
  const stage = h('div', { class: 'poster', role: 'group', 'aria-label': 'Overlay preview' });
  const base = art();
  const pct = (b, el) => Object.assign(el.style, { left: b.x / 10 + '%', top: b.y / 15 + '%', width: b.w / 10 + '%', height: b.h / 15 + '%' });
  function offsets(b) {
    const ho = b.ha === 'left' ? b.x : b.ha === 'right' ? W - b.w - b.x : b.x - (W - b.w) / 2;
    const vo = b.va === 'top' ? b.y : b.va === 'bottom' ? H - b.h - b.y : b.y - (H - b.h) / 2;
    return { horizontal_offset: Math.round(ho), vertical_offset: Math.round(vo) };
  }
  const place = (b, x, y) => { b.x = Math.min(W - b.w, Math.max(0, Math.round(x / 5) * 5)); b.y = Math.min(H - b.h, Math.max(0, Math.round(y / 5) * 5)); };
  function draw(blocks) {
    const els = [base];
    for (const { def, tv } of blocks) for (const b of boxes(def, tv)) {
      const small = b.text.length * 27 > b.w ? Math.max(3.2, (b.w / b.text.length) / 6.2) : 5.4;
      const el = h(b.movable ? 'button' : 'div', { class: 'badge' + (b.ribbon ? ' ribbon' : ''), type: b.movable && 'button', title: b.movable ? `${def.title}: drag to move` : def.title, 'aria-label': b.movable ? `${def.title}. Arrow keys move it.` : def.title },
        h('b', { style: { fontSize: `${small}cqw` } }, b.text), b.sub && h('span', {}, b.sub));
      pct(b, el);
      if (b.movable) {
        el.addEventListener('pointerdown', (e) => {
          e.preventDefault(); el.focus(); el.setPointerCapture(e.pointerId);
          const r = stage.getBoundingClientRect(), k = W / r.width, from = { x: b.x, y: b.y, px: e.clientX, py: e.clientY }; let moved = false;
          const move = (ev) => { moved = true; place(b, from.x + (ev.clientX - from.px) * k, from.y + (ev.clientY - from.py) * k); pct(b, el); el.classList.add('moving'); };
          const up = () => { el.removeEventListener('pointermove', move); el.classList.remove('moving'); if (moved) onmove(def, tv, offsets(b)); else onselect?.(def); };
          el.addEventListener('pointermove', move); el.addEventListener('pointerup', up, { once: true }); el.addEventListener('pointercancel', up, { once: true });
        });
        el.addEventListener('keydown', (e) => {
          const d = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[e.key]; if (!d) return;
          e.preventDefault(); const m = e.shiftKey ? 5 : 1; place(b, b.x + d[0] * m, b.y + d[1] * m); pct(b, el); onmove(def, tv, offsets(b), true);
        });
      }
      els.push(el);
    }
    fill(stage, els);
  }
  return { el: stage, draw };
}
