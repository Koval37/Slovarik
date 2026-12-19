/* Английский словарик — приложение. Слова грузятся из slovarik_words.json. */
'use strict';

/* ===================== УТИЛИТЫ ===================== */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const V = () => $('#view');

/* Таймеры, которые нужно гасить при выходе из режима (иначе следующий вопрос
   может нарисоваться поверх другой вкладки). */
const timers = new Set();
const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); };
const clearTimers = () => { timers.forEach(clearTimeout); timers.clear(); clearInterval(Match.timer); };

/* ===================== ХРАНИЛИЩЕ (localStorage) ===================== */
const MEM = {};
const store = {
  get(k, d) {
    if (k in MEM) return MEM[k];
    try { const v = localStorage.getItem(k); if (v !== null) { MEM[k] = JSON.parse(v); return MEM[k]; } } catch (e) {}
    return d;
  },
  set(k, v) { MEM[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
function prog() { let p = store.get('vprog', null); if (!p || typeof p !== 'object') { p = {}; MEM.vprog = p; } return p; }
function saveProg(P) { store.set('vprog', P); }

const F = { deck: 'all' };

/* ===================== ДАННЫЕ ===================== */
let DECKS = [], WORDS = [], BYID = {}, BASE_DECKS = [], BASE_WORDS = [];
function loadData(json) {
  BASE_DECKS = json.decks.map(d => ({ id: d.id, name: d.name }));
  BASE_WORDS = [];
  for (const d of json.decks) for (const s of d.sections) for (const w of s.words) {
    BASE_WORDS.push({ id: w.id, deck: d.id, sec: s.name, en: w.en, ru: w.ru,
      s: w.example ? [w.example.sentence, w.example.answer] : null });
  }
  rebuildWords();
}
/* Слова из JSON + свои слова («Мои слова», id вида u:word). */
function rebuildWords() {
  const raw = Words.list().filter(w => w && typeof w.en === 'string' && typeof w.ru === 'string');
  const mine = raw.map(w => ({
    id: Words.idOf(w), deck: w.set ? 'set:' + w.set : 'user', sec: w.sec || w.set || 'Мои слова', en: w.en, ru: w.ru,
    s: Array.isArray(w.ex) && w.ex.length === 2 && w.ex[0] && w.ex[1] ? w.ex : null }));
  const sets = [...new Set(raw.filter(w => w.set).map(w => w.set))];
  const hasPlain = raw.some(w => !w.set);
  DECKS = [...BASE_DECKS, ...(hasPlain || !raw.length ? [{ id: 'user', name: 'Мои слова' }] : []), ...sets.map(n => ({ id: 'set:' + n, name: n }))];
  WORDS = [...BASE_WORDS, ...mine]; BYID = {};
  WORDS.forEach(x => { BYID[x.id] = x; });
  if (!DECKS.some(d => d.id === F.deck)) F.deck = 'all';
}
function fillDeckSelect() {
  const sel = $('#deckSel');
  sel.innerHTML = '<option value="all">Все слова</option>' + DECKS.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
  sel.value = F.deck;
}

/* ===================== ПРОВЕРКА ОТВЕТОВ (ТЗ, раздел 8) ===================== */
function norm(s) {
  return String(s).toLowerCase().replace(/ё/g, 'е').replace(/\([^)]*\)/g, ' ')
    .replace(/[.,!?;:'‘’"“”«»—–\-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^to /, '');
}
function variants(str) {
  const set = new Set();
  const base = String(str).replace(/\([^)]*\)/g, ' ');
  base.split(/[\/,;]/).forEach(p => { const n = norm(p); if (n) set.add(n); });
  set.add(norm(base.replace(/[\/,;]/g, ' ')));
  return set;
}
function lev(a, b) {
  const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function check(input, target) {
  const v = variants(target), n = norm(input);
  if (!n) return 'no';
  if (v.has(n)) return 'ok';
  const parts = String(input).split(/[\/,;]/).map(norm).filter(Boolean);
  if (parts.length > 1 && parts.every(p => v.has(p))) return 'ok';
  for (const t of v) { const d = lev(n, t); if ((t.length >= 5 && d <= 1) || (t.length >= 10 && d <= 2)) return 'almost'; }
  return 'no';
}
function overlap(a, b) {
  if (a.id === b.id) return true;
  const ra = variants(a.ru), rb = variants(b.ru); for (const x of ra) if (rb.has(x)) return true;
  const ea = variants(a.en), eb = variants(b.en); for (const x of ea) if (eb.has(x)) return true;
  return false;
}
/* Неправильные варианты: из текущего списка, потом — из всего набора того же типа. */
function distractors(w, pool, n) {
  const picked = [];
  const take = list => { for (const x of shuffle(list)) { if (picked.length >= n) break; if (!overlap(w, x) && picked.every(p => !overlap(p, x))) picked.push(x); } };
  take(pool);
  if (picked.length < n) take(WORDS.filter(x => x.deck === w.deck));
  return picked;
}
/* Варианты для «вставьте пропущенное слово»: ответы из примеров других слов, без повторов текста. */
const firstVar = s => s.split('/')[0].trim();
function blankOptions(w, pool) {
  const seen = new Set([norm(firstVar(w.s[1]))]), out = [];
  for (const x of shuffle(pool)) {
    if (out.length >= 3) break;
    if (!x.s || overlap(w, x)) continue;
    const t = norm(firstVar(x.s[1])); if (seen.has(t)) continue;
    seen.add(t); out.push(x);
  }
  return out.length >= 3 ? shuffle([w, ...out]) : null;
}
const clean = s => s.replace(/\s*\([^)]*\)/g, '').trim();

/* ===================== ОЗВУЧКА ===================== */
const canSpeak = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
function say(t) {
  if (!canSpeak) return;
  try { const u = new SpeechSynthesisUtterance(t.replace(/\//g, ', ').replace(/___/g, 'blank')); u.lang = 'en-GB'; u.rate = .95; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
}
const SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>';
const spkBtn = t => canSpeak ? `<button class="say" data-say="${esc(t)}" aria-label="Произношение">${SPK}</button>` : '';
document.addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) { e.stopPropagation(); say(b.dataset.say); } }, true);

/* ===================== ФИЛЬТР ===================== */
function getList() { return WORDS.filter(w => F.deck === 'all' || w.deck === F.deck); }
function renderFilters() {
  $('#deckSel').value = F.deck;
  const L = getList(), P = prog(), m = L.filter(w => P[w.id] && P[w.id].m).length;
  $('#count').textContent = `${L.length} слов · выучено ${m}`;
}

/* ===================== НАВИГАЦИЯ ===================== */
const MODES = ['cards', 'test', 'match', 'learn'];
let mode = 'cards';
function go(m) {
  if (!MODES.includes(m) && !['data', 'words'].includes(m)) m = 'cards';
  mode = m;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  if (MODES.includes(m)) store.set('vmode', m);
  if (location.hash !== '#' + m) { try { history.replaceState(null, '', '#' + m); } catch (e) {} }
  resetMode(); window.scrollTo(0, 0);
}
function resetMode() {
  clearTimers();
  ({ cards: Cards.start, test: Test.setup, match: Match.start, learn: Learn.setup, data: Data.render, words: Words.render })[mode]();
}

function emptyHtml() {
  return `<div class="panel center stack"><p style="margin:0">${WORDS.length ? 'В этом наборе нет слов.' : 'Пока нет слов.'}</p><p class="small muted" style="margin:0">Добавьте слова кнопкой «+» вверху или загрузите файл.</p><button class="btn primary" id="toWords">Добавить слова</button></div>`;
}
function wireEmpty() { const b = $('#toWords'); if (b) b.onclick = () => go('words'); }

/* ===================== 1. КАРТОЧКИ ===================== */
const Cards = {
  list: [], i: 0, front: 'en',
  start() { Cards.front = store.get('vfront', 'en'); Cards.list = getList(); Cards.i = 0; Cards.render(); },
  render() {
    const L = Cards.list; if (!L.length) { V().innerHTML = emptyHtml(); wireEmpty(); return; }
    const w = L[Cards.i], f = Cards.front === 'en';
    const a = f ? w.en : w.ru, b = f ? w.ru : w.en;
    V().innerHTML = `
      <div class="seg" style="margin-bottom:12px"><button data-f="en" class="${f ? 'on' : ''}">Сначала English</button><button data-f="ru" class="${!f ? 'on' : ''}">Сначала русский</button></div>
      <div class="prog"><div style="width:${(Cards.i + 1) / L.length * 100}%"></div></div>
      <div class="fc" id="fc"><div class="fc-in">
        <div class="face"><span class="lab">${esc(w.sec)}</span>${f ? spkBtn(w.en) : ''}<div class="big">${esc(a)}</div><span class="hint">нажмите, чтобы перевернуть</span></div>
        <div class="face back"><span class="lab">${esc(w.sec)}</span>${!f ? spkBtn(w.en) : ''}<div class="big">${esc(b)}</div>${w.s ? `<div class="small muted" style="margin-top:14px">${esc(w.s[0].replace('___', firstVar(w.s[1])))}</div>` : ''}</div>
      </div></div>
      <div class="row"><button class="btn" id="prev" ${Cards.i === 0 ? 'disabled' : ''}>← Назад</button><div class="grow center muted small">${Cards.i + 1} / ${L.length}</div><button class="btn primary" id="next">${Cards.i === L.length - 1 ? 'Сначала' : 'Далее →'}</button></div>
      <div class="row mt"><button class="btn ghost grow" id="shuf">Перемешать</button><button class="btn ghost grow" id="order">По порядку</button></div>`;
    const fc = $('#fc'); fc.onclick = () => fc.classList.toggle('flip');
    $('#prev').onclick = () => { Cards.i--; Cards.render(); };
    $('#next').onclick = () => { Cards.i = (Cards.i + 1) % L.length; Cards.render(); };
    $('#shuf').onclick = () => { Cards.list = shuffle(Cards.list); Cards.i = 0; Cards.render(); };
    $('#order').onclick = () => { Cards.list = getList(); Cards.i = 0; Cards.render(); };
    document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { Cards.front = b.dataset.f; store.set('vfront', Cards.front); Cards.render(); });
    let x0 = null;
    fc.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
    fc.addEventListener('touchend', e => {
      if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (dx < -50) { Cards.i = (Cards.i + 1) % L.length; Cards.render(); }
      else if (dx > 50 && Cards.i > 0) { Cards.i--; Cards.render(); }
    });
  }
};

/* ===================== 2. ТЕСТ ===================== */
const Test = {
  n: 10, dir: 'mix', qs: [], i: 0, score: 0, wrong: [],
  setup() {
    Test.n = store.get('vtn', 10); Test.dir = store.get('vtd', 'mix');
    const L = getList();
    V().innerHTML = `<h2>Тест</h2><div class="panel">
      <label class="lbl" style="margin-top:0">Количество вопросов</label>
      <div class="seg">${[10, 20, 30].map(n => `<button data-n="${n}" class="${Test.n === n ? 'on' : ''}">${n}</button>`).join('')}</div>
      <label class="lbl">Направление</label>
      <div class="seg"><button data-d="mix" class="${Test.dir === 'mix' ? 'on' : ''}">Смешанно</button><button data-d="en" class="${Test.dir === 'en' ? 'on' : ''}">EN → RU</button><button data-d="ru" class="${Test.dir === 'ru' ? 'on' : ''}">RU → EN</button></div>
      <button class="btn primary mt" style="width:100%" id="go" ${L.length < 4 ? 'disabled' : ''}>Начать тест</button>
      ${L.length < 4 ? '<p class="small muted">Нужно минимум 4 слова.</p>' : ''}</div>`;
    document.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { Test.n = +b.dataset.n; store.set('vtn', Test.n); Test.setup(); });
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { Test.dir = b.dataset.d; store.set('vtd', Test.dir); Test.setup(); });
    $('#go').onclick = Test.begin;
  },
  begin() {
    const L = getList(); let picks = shuffle(L); while (picks.length < Test.n && L.length) picks = picks.concat(shuffle(L));
    Test.qs = picks.slice(0, Test.n).map(w => {
      const d = Test.dir === 'mix' ? (Math.random() < .5 ? 'en' : 'ru') : Test.dir;
      return { w, d, opts: shuffle([w, ...distractors(w, L, 3)]) };
    });
    Test.i = 0; Test.score = 0; Test.wrong = []; Test.q();
  },
  q() {
    const Q = Test.qs[Test.i]; if (!Q) return Test.end();
    const { w, d, opts } = Q, pr = d === 'en' ? w.en : w.ru;
    V().innerHTML = `<div class="row small muted"><span>Вопрос ${Test.i + 1} из ${Test.qs.length}</span><span class="grow"></span><span>✓ ${Test.score}</span></div>
      <div class="prog" style="margin-top:6px"><div style="width:${Test.i / Test.qs.length * 100}%"></div></div>
      <div class="prompt">${d === 'en' ? spkBtn(w.en) : ''}${esc(pr)}<span class="sub">${d === 'en' ? 'выберите перевод' : 'выберите английский вариант'}</span></div>
      <div class="opts">${opts.map((o, k) => `<button class="opt" data-k="${k}">${esc(d === 'en' ? o.ru : o.en)}</button>`).join('')}</div><div id="tfb"></div>`;
    document.querySelectorAll('.opt').forEach(b => b.onclick = () => {
      const ok = opts[+b.dataset.k].id === w.id;
      document.querySelectorAll('.opt').forEach(x => { x.disabled = true; if (opts[+x.dataset.k].id === w.id) x.classList.add('ok'); });
      if (ok) { Test.score++; later(() => { Test.i++; Test.q(); }, 700); }
      else {
        b.classList.add('bad'); Test.wrong.push(w);
        $('#tfb').innerHTML = '<button class="btn primary mt" style="width:100%" id="tn2">Далее</button>';
        $('#tn2').onclick = () => { Test.i++; Test.q(); };
      }
    });
  },
  end() {
    const pct = Math.round(Test.score / Test.qs.length * 100);
    V().innerHTML = `<h2>Результат</h2><div class="stat"><div><b>${Test.score}/${Test.qs.length}</b><span>правильно</span></div><div><b>${pct}%</b><span>точность</span></div></div>
      ${Test.wrong.length ? `<div class="panel"><b>Ошибки</b><ul class="list">${Test.wrong.map(w => `<li><b>${esc(w.en)}</b> — ${esc(w.ru)}</li>`).join('')}</ul></div>` : '<p class="center">Без ошибок 👍</p>'}
      <div class="row mt"><button class="btn grow" id="set">Настройки</button><button class="btn primary grow" id="again">Ещё раз</button></div>`;
    $('#again').onclick = Test.begin; $('#set').onclick = Test.setup;
  }
};

/* ===================== 3. ПАРЫ ===================== */
const Match = {
  tiles: [], sel: null, left: 0, miss: 0, t0: 0, timer: null,
  start() {
    clearInterval(Match.timer);
    const L = getList(), picked = [];
    for (const w of shuffle(L)) { if (picked.length >= 6) break; if (picked.every(p => !overlap(p, w))) picked.push(w); }
    if (picked.length < 3) { V().innerHTML = '<p class="muted center">Мало слов для игры — нужно хотя бы 3 разных по смыслу.</p>' + (WORDS.length ? '' : emptyHtml()); wireEmpty(); return; }
    Match.tiles = shuffle(picked.flatMap(w => [{ w, side: 'en', t: clean(w.en) }, { w, side: 'ru', t: clean(w.ru) }]));
    Match.sel = null; Match.left = picked.length; Match.miss = 0; Match.t0 = Date.now();
    V().innerHTML = `<div class="row small muted" style="margin-bottom:10px"><span>Соедините слово с переводом</span><span class="grow"></span><span id="mt">0.0 с</span><span>· ошибок <b id="mm">0</b></span></div>
      <div class="grid">${Match.tiles.map((x, i) => `<button class="tile ${x.side}" data-i="${i}">${esc(x.t)}</button>`).join('')}</div>`;
    Match.timer = setInterval(() => { const e = $('#mt'); if (e) e.textContent = ((Date.now() - Match.t0) / 1000).toFixed(1) + ' с'; else clearInterval(Match.timer); }, 100);
    document.querySelectorAll('.tile').forEach(b => b.onclick = () => Match.tap(b));
  },
  tap(b) {
    const i = +b.dataset.i, x = Match.tiles[i];
    if (Match.sel === null) { Match.sel = i; b.classList.add('sel'); return; }
    if (Match.sel === i) { b.classList.remove('sel'); Match.sel = null; return; }
    const pb = document.querySelector(`.tile[data-i="${Match.sel}"]`), px = Match.tiles[Match.sel];
    if (px.side === x.side) { pb.classList.remove('sel'); Match.sel = i; b.classList.add('sel'); return; }
    Match.sel = null; pb.classList.remove('sel');
    if (px.w.id === x.w.id) {
      say(x.w.en);
      [pb, b].forEach(e => { e.classList.add('ok'); later(() => e.classList.add('gone'), 300); });
      Match.left--; if (!Match.left) later(Match.end, 700);
    } else {
      Match.miss++; $('#mm').textContent = Match.miss;
      [pb, b].forEach(e => { e.classList.remove('bad'); void e.offsetWidth; e.classList.add('bad'); later(() => e.classList.remove('bad'), 450); });
    }
  },
  end() {
    clearInterval(Match.timer); const s = +((Date.now() - Match.t0) / 1000).toFixed(1);
    const best = store.get('vbest', null), isBest = !best || s < best; if (isBest) store.set('vbest', s);
    V().innerHTML = `<h2>Готово!</h2><div class="stat"><div><b>${s} с</b><span>время</span></div><div><b>${Match.miss}</b><span>ошибок</span></div><div><b>${isBest ? s : best} с</b><span>рекорд</span></div></div>
      <button class="btn primary" style="width:100%" id="again">Следующий раунд</button>`;
    $('#again').onclick = Match.start;
  }
};

/* ===================== 4. УЧИТЬ ===================== */
const Learn = {
  size: 7, write: 'en', st: {}, queue: [], round: [], cur: null, P: {}, errs: 0,
  setup() {
    clearTimers(); Learn.write = store.get('vlw', 'en');
    const L = getList(), P = prog();
    const m = L.filter(w => P[w.id] && P[w.id].m).length, hard = L.filter(w => P[w.id] && !P[w.id].m && P[w.id].e > 0).length;
    V().innerHTML = `<h2>Учить</h2>
      <div class="stat"><div><b>${m}</b><span>выучено</span></div><div><b>${hard}</b><span>сложные</span></div><div><b>${L.length - m}</b><span>осталось</span></div></div>
      <div class="prog"><div style="width:${L.length ? m / L.length * 100 : 0}%"></div></div>
      <div class="panel mt">
        <p class="small muted" style="margin-top:0">Слова идут порциями по ${Learn.size}. Сначала выбор из вариантов, потом нужно написать ответ самому или вставить слово в предложение. Ошибки возвращаются, пока не ответите правильно.</p>
        <label class="lbl">Когда пишу ответ</label>
        <div class="seg"><button data-w="en" class="${Learn.write === 'en' ? 'on' : ''}">По-английски</button><button data-w="ru" class="${Learn.write === 'ru' ? 'on' : ''}">По-русски</button><button data-w="mix" class="${Learn.write === 'mix' ? 'on' : ''}">Оба</button></div>
        <button class="btn primary mt" style="width:100%" id="go" ${L.length - m === 0 || L.length < 4 ? 'disabled' : ''}>${m ? 'Продолжить' : 'Начать'}</button>
        ${L.length && L.length - m === 0 ? '<p class="center">Все слова этого набора выучены 🎉</p>' : ''}
        <button class="btn ghost mt small" style="width:100%" id="reset">Сбросить прогресс этого раздела</button>
        <div id="rc"></div>
      </div>`;
    document.querySelectorAll('[data-w]').forEach(b => b.onclick = () => { Learn.write = b.dataset.w; store.set('vlw', Learn.write); Learn.setup(); });
    $('#go').onclick = Learn.startRound;
    $('#reset').onclick = () => {
      $('#rc').innerHTML = '<div class="row mt"><span class="small grow">Точно сбросить?</span><button class="btn small" id="rn">Нет</button><button class="btn small primary" id="ry">Да</button></div>';
      $('#rn').onclick = () => { $('#rc').innerHTML = ''; };
      $('#ry').onclick = () => { const P = prog(); getList().forEach(w => delete P[w.id]); saveProg(P); renderFilters(); Learn.setup(); };
    };
  },
  startRound() {
    const L = getList(); Learn.P = prog(); const P = Learn.P;
    const rest = L.filter(w => !(P[w.id] && P[w.id].m));
    const hard = shuffle(rest.filter(w => P[w.id] && P[w.id].e > 0)), fresh = shuffle(rest.filter(w => !(P[w.id] && P[w.id].e > 0)));
    Learn.round = [...hard, ...fresh].slice(0, Learn.size);
    Learn.st = {}; Learn.round.forEach(w => Learn.st[w.id] = 0);
    Learn.queue = shuffle(Learn.round.map(w => w.id)); Learn.errs = 0;
    Learn.next();
  },
  bar() {
    const tot = Learn.round.length * 2, s = Object.values(Learn.st).reduce((a, b) => a + b, 0);
    return `<div class="row small muted"><span>Раунд: ${Learn.round.filter(w => Learn.st[w.id] >= 2).length} из ${Learn.round.length} выучено</span><span class="grow"></span><button class="btn ghost small" id="quit" style="padding:4px 8px">Выйти</button></div><div class="prog" style="margin-top:6px"><div style="width:${s / tot * 100}%"></div></div>`;
  },
  next() {
    if (!Learn.queue.length) return Learn.summary();
    const id = Learn.queue.shift(), w = BYID[id], stg = Learn.st[id]; Learn.cur = w;
    if (stg === 0) {
      const types = ['en', 'ru']; if (w.s) types.push('blank');
      Learn.mc(w, types[Math.floor(Math.random() * types.length)], getList());
    } else {
      const wl = Learn.write === 'mix' ? (Math.random() < .5 ? 'en' : 'ru') : Learn.write;
      const types = ['type-' + wl]; if (w.s) types.push('typeblank');
      Learn.typed(w, types[Math.floor(Math.random() * types.length)]);
    }
  },
  wire() { const q = $('#quit'); if (q) q.onclick = Learn.setup; },
  mc(w, t, pool) {
    let opts = null;
    if (t === 'blank') { opts = blankOptions(w, pool); if (!opts) t = 'en'; }
    if (!opts) opts = shuffle([w, ...distractors(w, pool, 3)]);
    let prompt, txt;
    const label = t === 'blank' ? 'Вставьте пропущенное слово' : 'Выбор ответа';
    if (t === 'en') { prompt = `${spkBtn(w.en)}${esc(w.en)}<span class="sub">выберите перевод</span>`; txt = o => o.ru; }
    else if (t === 'ru') { prompt = `${esc(w.ru)}<span class="sub">выберите английский вариант</span>`; txt = o => o.en; }
    else { prompt = `<span class="sent">${esc(w.s[0])}</span><span class="sub">Подсказка: ${esc(w.ru)}</span>`; txt = o => firstVar(o.s[1]); }
    V().innerHTML = `${Learn.bar()}<div class="prompt"><span class="tag">${label}</span><br>${prompt}</div>
      <div class="opts">${opts.map((o, k) => `<button class="opt" data-k="${k}">${esc(txt(o))}</button>`).join('')}</div><div id="lfb"></div>`;
    Learn.wire();
    document.querySelectorAll('.opt').forEach(b => b.onclick = () => {
      const ok = opts[+b.dataset.k].id === w.id;
      document.querySelectorAll('.opt').forEach(x => { x.disabled = true; if (opts[+x.dataset.k].id === w.id) x.classList.add('ok'); });
      if (!ok) b.classList.add('bad');
      Learn.result({ ok, bad: `Правильно: <b>${esc(w.en)}</b> — ${esc(w.ru)}` });
    });
  },
  typed(w, t) {
    let prompt, label, target, ph;
    if (t === 'type-en') { prompt = esc(w.ru); label = 'Напишите по-английски'; target = w.en; ph = 'English…'; }
    else if (t === 'type-ru') { prompt = `${spkBtn(w.en)}${esc(w.en)}`; label = 'Напишите перевод'; target = w.ru; ph = 'По-русски…'; }
    else { prompt = `<span class="sent">${esc(w.s[0])}</span><span class="sub">Подсказка: ${esc(w.ru)}</span>`; label = 'Впишите пропущенное слово'; target = w.s[1]; ph = 'Пропущенное слово…'; }
    V().innerHTML = `${Learn.bar()}<div class="prompt"><span class="tag">${label}</span><br>${prompt}</div>
      <form id="tf"><input class="ans" id="ans" placeholder="${ph}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div class="row mt"><button type="button" class="btn grow" id="dk">Не знаю</button><button class="btn primary grow">Проверить</button></div></form><div id="lfb"></div>`;
    Learn.wire();
    const inp = $('#ans'); later(() => inp.focus(), 50);
    const show = t === 'typeblank' ? firstVar(target) : target;
    const done = val => {
      $('#tf').querySelectorAll('button,input').forEach(e => e.disabled = true);
      const r = val === null ? 'no' : check(val, target);
      if (r === 'ok') Learn.result({ ok: true });
      else if (r === 'almost') Learn.result({ ok: true, note: `Почти! Правильно пишется: <b>${esc(show)}</b>` });
      else Learn.result({ ok: false, canOverride: !!val, bad: `${val ? `Ваш ответ: ${esc(val)}<br>` : ''}Правильно: <b>${esc(show)}</b>${t !== 'type-ru' ? ` — ${esc(w.ru)}` : ''}` });
    };
    $('#tf').onsubmit = e => { e.preventDefault(); if (!inp.value.trim()) return; done(inp.value); };
    $('#dk').onclick = () => done(null);
  },
  result({ ok, note, bad, canOverride }) {
    const w = Learn.cur, id = w.id, P = Learn.P; P[id] = P[id] || { m: false, e: 0 };
    const apply = good => {
      if (good) {
        Learn.st[id]++;
        if (Learn.st[id] >= 2) P[id].m = true;
        else Learn.queue.splice(Math.min(Learn.queue.length, 2 + Math.floor(Math.random() * 3)), 0, id);
      } else {
        Learn.errs++; P[id].e++; Learn.st[id] = 0;
        Learn.queue.splice(Math.min(Learn.queue.length, 2), 0, id);
      }
      saveProg(P); renderFilters();
    };
    if (ok) {
      apply(true); say(w.en);
      $('#lfb').innerHTML = `<div class="fb ok">${note || 'Верно!'}</div>`;
      later(Learn.next, note ? 1600 : 800);
    } else {
      $('#lfb').innerHTML = `<div class="fb bad">${bad}</div>
        <div class="row mt">${canOverride ? '<button class="btn grow" id="ovr">Я был прав</button>' : ''}<button class="btn primary grow" id="nx">Далее</button></div>`;
      $('#nx').onclick = () => { apply(false); Learn.next(); };
      if (canOverride) $('#ovr').onclick = () => { apply(true); Learn.next(); };
      later(() => { const n = $('#nx'); if (n) n.focus(); }, 50);
    }
  },
  summary() {
    renderFilters();
    const L = getList(), P = prog(), left = L.filter(w => !(P[w.id] && P[w.id].m)).length;
    V().innerHTML = `<h2>Раунд пройден</h2>
      <div class="stat"><div><b>${Learn.round.length}</b><span>слов выучено</span></div><div><b>${Learn.errs}</b><span>ошибок</span></div><div><b>${left}</b><span>осталось</span></div></div>
      <div class="panel"><ul class="list">${Learn.round.map(w => `<li><b>${esc(w.en)}</b> — ${esc(w.ru)}</li>`).join('')}</ul></div>
      <div class="row mt"><button class="btn grow" id="back">Меню</button><button class="btn primary grow" id="more" ${left ? '' : 'disabled'}>Следующие ${Learn.size}</button></div>`;
    $('#back').onclick = Learn.setup; $('#more').onclick = Learn.startRound;
  }
};

/* ===================== ПРОГРЕСС: ЭКСПОРТ / ИМПОРТ ===================== */
const Data = {
  msg: null,
  build() {
    return { app: 'slovarik', format: 1, exported: new Date().toISOString(), vprog: prog(), vbest: store.get('vbest', null), vcustom: Words.list() };
  },
  /* Слияние (ТЗ, п. 9): m — логическое ИЛИ, e — максимум, vbest — минимум. */
  merge(obj) {
    const okObj = obj && typeof obj === 'object';
    const src = okObj && obj.vprog && typeof obj.vprog === 'object' ? obj.vprog : null;
    const custom = okObj && Array.isArray(obj.vcustom) ? obj.vcustom.filter(w => w && typeof w.en === 'string' && typeof w.ru === 'string' && w.en.trim() && w.ru.trim()).map(w => ({ en: w.en, ru: w.ru,
      ...(typeof w.id === 'string' && w.id ? { id: w.id } : {}), ...(typeof w.set === 'string' && w.set ? { set: w.set } : {}),
      ...(typeof w.sec === 'string' && w.sec ? { sec: w.sec } : {}),
      ...(Array.isArray(w.ex) && w.ex.length === 2 && w.ex.every(x => typeof x === 'string' && x) ? { ex: w.ex } : {}) })) : [];
    if (!src && !custom.length) throw new Error('в файле нет прогресса.');
    const addedWords = Words.add(custom);
    if (!src) return { n: 0, skipped: 0, unknown: 0, addedWords };
    const P = prog(); let n = 0, skipped = 0;
    for (const id of Object.keys(src)) {
      const r = src[id];
      if (!r || typeof r !== 'object' || (r.m !== undefined && typeof r.m !== 'boolean') || (r.e !== undefined && !(Number.isInteger(r.e) && r.e >= 0))) { skipped++; continue; }
      const a = P[id] || { m: false, e: 0 };
      P[id] = { m: !!(a.m || r.m), e: Math.max(a.e || 0, r.e || 0) }; n++;
    }
    saveProg(P);
    const rb = obj.vbest, lb = store.get('vbest', null);
    if (typeof rb === 'number' && rb > 0) store.set('vbest', lb == null ? rb : Math.min(lb, rb));
    return { n, skipped, unknown: Object.keys(src).filter(id => !BYID[id]).length, addedWords };
  },
  async exportFile() {
    const text = JSON.stringify(Data.build(), null, 1);
    const name = `slovarik-progress-${new Date().toISOString().slice(0, 10)}.json`;
    try {
      const file = new File([text], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        store.set('vlastexp', Date.now()); return Data.show('ok', 'Файл передан. Сохраните его в «Файлы» или отправьте себе.');
      }
    } catch (e) { if (e && e.name === 'AbortError') return; /* иначе — обычное скачивание */ }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    store.set('vlastexp', Date.now()); Data.show('ok', `Файл «${name}» скачан.`);
  },
  async importFile(file) {
    if (!file) return;
    try {
      const r = Data.merge(JSON.parse(await file.text()));
      renderFilters();
      Data.show('ok', `Прогресс: записей ${r.n}.` + (r.addedWords ? ` Добавлено своих слов: ${r.addedWords}.` : '') + (r.skipped ? ` Пропущено повреждённых записей: ${r.skipped}.` : '') + (r.unknown ? ` Не найдено в словаре: ${r.unknown} (сохранены).` : ''));
    } catch (e) {
      const why = e instanceof SyntaxError ? 'это не файл прогресса (не JSON).' : (e && e.message ? e.message : 'неверный файл.');
      Data.show('bad', 'Не удалось импортировать: ' + why + ' Прогресс не изменён.');
    }
  },
  show(kind, text) { Data.msg = { kind, text }; if (mode === 'data') Data.render(); },
  render() {
    const P = prog(), learned = Object.values(P).filter(r => r && r.m).length, last = store.get('vlastexp', null);
    const m = Data.msg; Data.msg = null;
    V().innerHTML = `<h2>Прогресс</h2>
      <div class="panel stack">
        <p class="small muted" style="margin:0">Прогресс хранится в этом браузере (на этом устройстве). Если очистить данные Safari или переустановить приложение, он пропадёт — поэтому время от времени сохраняйте файл.</p>
        <div class="stat" style="margin:0"><div><b>${learned}</b><span>выучено слов</span></div><div><b>${last ? new Date(last).toLocaleDateString('ru-RU') : '—'}</b><span>последний экспорт</span></div></div>
        <button class="btn primary" style="width:100%" id="exp">Экспорт прогресса</button>
        <button class="btn" style="width:100%" id="imp">Импорт прогресса</button>
        <input type="file" id="impf" accept="application/json,.json" hidden>
        <p class="small muted" style="margin:0">Импорт объединяет файл с текущим прогрессом: слово «выучено», если оно выучено хотя бы там или здесь; число ошибок — большее; рекорд — лучший. Ничего не стирается.</p>
        ${m ? `<div class="note ${m.kind}">${esc(m.text)}</div>` : ''}
      </div>`;
    $('#exp').onclick = Data.exportFile;
    $('#imp').onclick = () => $('#impf').click();
    $('#impf').onchange = e => Data.importFile(e.target.files[0]);
  }
};

/* ===================== СТАРТ ===================== */
async function start() {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  let json;
  try {
    const r = await fetch('slovarik_words.json'); if (!r.ok) throw new Error(r.status);
    json = await r.json(); loadData(json);
  } catch (e) {
    V().innerHTML = '<div class="panel center"><p>Не удалось загрузить слова. Для первого запуска нужен интернет.</p><button class="btn primary" onclick="location.reload()">Повторить</button></div>';
    return;
  }
  const sel = $('#deckSel');
  const saved = store.get('vf', null); if (saved && saved.deck && DECKS.some(d => d.id === saved.deck)) F.deck = saved.deck;
  fillDeckSelect();
  sel.onchange = e => { F.deck = e.target.value; store.set('vf', { deck: F.deck }); renderFilters(); resetMode(); };
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => go(b.dataset.m));
  $('#dataBtn').onclick = () => go('data');
  $('#wordsBtn').onclick = () => go('words');
  window.addEventListener('hashchange', () => { const m = location.hash.slice(1); if (m !== mode) go(m); });
  renderFilters();
  go(location.hash.slice(1) || (WORDS.length ? store.get('vmode', 'cards') : 'words'));
}
start();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
