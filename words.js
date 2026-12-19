/* «Мои слова»: свои слова на этом устройстве. Добавление вручную, списком, файлом и через ИИ. */
'use strict';

const Words = {
  draft: '', staged: null, msg: null, busy: null, ctrl: null, confirmAll: false,

  list() { const a = store.get('vcustom', []); return Array.isArray(a) ? a : []; },
  idOf: w => w.id || 'u:' + w.en,
  key: w => (w.set || '') + '\n' + String(w.en).trim().toLowerCase(),

  /* ---------- разбор текста ---------- */
  isEn: s => /[A-Za-z]/.test(s) && !/[А-Яа-яЁё]/.test(s),
  isRu: s => /[А-Яа-яЁё]/.test(s),
  pair(a, b) {
    a = a.trim(); b = b.trim(); if (!a || !b) return null;
    if (Words.isEn(a) && Words.isRu(b)) return { en: a, ru: b };
    if (Words.isRu(a) && Words.isEn(b)) return { en: b, ru: a };
    return null;
  },
  parseLine(line) {
    const l = line.replace(/^\s*(?:\d+[.)]|[-•*])\s+/, '').trim(); if (!l) return null;
    const seps = [/\t+/, /\s*\|\s*/, /\s+[—–]\s+/, /\s+-\s+/, /\s*=\s*/, /\s*[—–]\s*/];
    for (const re of seps) {
      const p = l.split(re);
      if (p.length >= 2) { const r = Words.pair(p[0], p.slice(1).join(' ')); if (r) return r; }
    }
    const m = l.match(/^([^А-Яа-яЁё]*[A-Za-z][^А-Яа-яЁё]*?)\s+([А-Яа-яЁё].*)$/); // «get up встать»
    if (m) { const r = Words.pair(m[1], m[2]); if (r) return r; }
    const m2 = l.match(/^([^А-Яа-яЁё;]*[A-Za-z][^А-Яа-яЁё;]*?)\s*;\s*([А-Яа-яЁё].*)$/); // «get up;встать»
    if (m2) { const r = Words.pair(m2[1], m2[2]); if (r) return r; }
    return undefined;
  },
  /* Файл в формате slovarik_words.json (наборы → разделы → слова) или массив [{en, ru}]. */
  parseJson(text) {
    let d; try { d = JSON.parse(text); } catch (e) { return null; }
    const items = [];
    const clean = (w, extra) => {
      if (!w || typeof w.en !== 'string' || typeof w.ru !== 'string') return;
      const it = { en: w.en, ru: w.ru, ...extra };
      if (typeof w.id === 'string' && w.id) it.id = w.id;
      if (w.example && typeof w.example.sentence === 'string' && typeof w.example.answer === 'string') it.ex = [w.example.sentence, w.example.answer];
      items.push(it);
    };
    if (Array.isArray(d)) d.forEach(w => clean(w, {}));
    else if (d && Array.isArray(d.decks)) d.decks.forEach(k => (k.sections || []).forEach(s => (s.words || []).forEach(w => clean(w, { set: String(k.name || ''), sec: String(s.name || '') }))));
    else return null;
    return { items, bad: [] };
  },
  parseText(text) {
    if (/^\s*[\[{]/.test(text)) { const j = Words.parseJson(text); if (j) return j; }
    const items = [], bad = [];
    for (const raw of String(text).split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const r = Words.parseLine(raw);
      if (r) items.push(r); else bad.push(raw.trim());
    }
    return { items, bad };
  },

  /* Убирает повторы внутри пачки и уже существующие слова. */
  filterNew(items) {
    const have = new Set(Words.list().map(Words.key)), out = []; let dup = 0;
    for (const it of items) {
      const k = Words.key(it);
      if (!it.en.trim() || !it.ru.trim()) continue;
      if (have.has(k)) { dup++; continue; }
      have.add(k); out.push({ ...it, en: it.en.trim(), ru: it.ru.trim() });
    }
    return { out, dup };
  },
  /* Сохраняет слова в «Мои слова». Возвращает число добавленных. */
  add(items) {
    const { out } = Words.filterNew(items);
    if (!out.length) return 0;
    store.set('vcustom', Words.list().concat(out));
    rebuildWords(); fillDeckSelect(); renderFilters();
    return out.length;
  },
  remove(w0) {
    store.set('vcustom', Words.list().filter(w => w !== w0 && Words.idOf(w) !== Words.idOf(w0)));
    const P = prog(); delete P[Words.idOf(w0)]; saveProg(P);
    rebuildWords(); fillDeckSelect(); renderFilters();
  },

  /* ---------- ИИ ---------- */
  SYSTEM: `Ты помощник приложения для изучения английского. Из присланных материалов (фото рукописных или печатных списков, PDF, текст) извлеки пары: английское слово или устойчивая фраза и её перевод на русский.
Правила:
- Верни ТОЛЬКО JSON-массив вида [{"en":"...","ru":"..."}], без пояснений и без markdown.
- Если рядом написан перевод — используй его как есть. Если есть только английское слово — добавь краткий общеупотребительный русский перевод. Если только русское — добавь английский вариант.
- Фразовые глаголы и устойчивые выражения оставляй целиком (например "get up", "on top of that").
- Не придумывай слов, которых нет в материалах. Нечитаемое пропускай. Явные опечатки исправляй только когда уверен.
- Английский пиши со строчной буквы (кроме имён собственных и «I»). Без нумерации и без повторов.`,

  async runAI(files, text) {
    if (!LLM.getKey()) return;
    const ctrl = new AbortController(); Words.ctrl = ctrl;
    const results = []; const errors = [];
    try {
      const jobs = [];
      const imgs = files.filter(f => f.type.startsWith('image/')), others = files.filter(f => !f.type.startsWith('image/'));
      for (let i = 0; i < imgs.length; i += 4) jobs.push({ label: `фото ${i + 1}–${Math.min(i + 4, imgs.length)} из ${imgs.length}`, files: imgs.slice(i, i + 4) });
      others.forEach(f => jobs.push({ label: f.name, files: [f] }));
      if (text && text.trim()) jobs.push({ label: 'текст', files: [], text: text.trim() });
      for (let j = 0; j < jobs.length; j++) {
        Words.busy = `ИИ читает: ${jobs[j].label} (запрос ${j + 1} из ${jobs.length})…`; Words.render();
        try {
          const content = [];
          for (const f of jobs[j].files) content.push(await LLM.fileToBlock(f));
          content.push({ type: 'text', text: jobs[j].text ? `Вот текст:\n\n${jobs[j].text}` : 'Извлеки слова из этих материалов.' });
          const out = await LLM.call({ system: Words.SYSTEM, content, maxTokens: 8000, signal: ctrl.signal });
          for (const r of LLM.parseJsonArray(out)) if (r && typeof r.en === 'string' && typeof r.ru === 'string') results.push({ en: r.en, ru: r.ru });
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          errors.push(`${jobs[j].label}: ${e.message}`);
          if (/ключ|401|403|429|баланс|Нет связи/i.test(e.message)) break; // дальше смысла нет
        }
      }
      Words.busy = null;
      Words.stage(results, errors);
    } catch (e) {
      Words.busy = null;
      Words.msg = e && e.name === 'AbortError' ? { kind: 'note', text: 'Отменено.' } : { kind: 'bad', text: e.message };
      Words.render();
    } finally { Words.ctrl = null; }
  },

  /* Кладёт слова на экран проверки (ничего не сохраняет, пока вы не подтвердите). */
  stage(items, errors = [], bad = []) {
    const { out, dup } = Words.filterNew(items);
    Words.staged = out;
    const notes = [];
    if (dup) notes.push(`Уже есть и пропущено: ${dup}.`);
    if (bad.length) notes.push(`Не удалось разобрать строк: ${bad.length} (${bad.slice(0, 3).join('; ')}${bad.length > 3 ? '…' : ''}).`);
    errors.forEach(e => notes.push(e));
    if (!out.length) { Words.staged = null; if (!errors.length) notes.unshift('Новых слов не найдено.'); }
    Words.msg = notes.length ? { kind: errors.length || !out.length ? 'bad' : 'note', text: notes.join(' ') } : null;
    Words.render();
  },

  /* ---------- экран ---------- */
  render() {
    const mine = Words.list(), key = LLM.getKey(), m = Words.msg; Words.msg = null;
    const busy = Words.busy;
    const staged = Words.staged;
    V().innerHTML = `<h2>Слова</h2>
      ${m ? `<div class="note ${m.kind}" style="margin:0 0 12px">${esc(m.text)}</div>` : ''}
      ${busy ? `<div class="panel stack"><div>${esc(busy)}</div><button class="btn" style="width:100%" id="cancel">Отмена</button></div>` : staged ? Words.previewHtml() : `
      <div class="panel stack">
        <b>Добавить слово</b>
        <input class="ans sm" id="wen" placeholder="English" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
        <input class="ans sm" id="wru" placeholder="Перевод по-русски" autocomplete="off">
        <button class="btn primary" style="width:100%" id="wadd">Добавить</button>
      </div>
      <div class="panel stack mt">
        <b>Добавить списком или файлом</b>
        <p class="small muted" style="margin:0">По одному слову в строке: <code>get up — вставать</code>, <code>get up - вставать</code>, <code>get up | вставать</code> или <code>get up вставать</code>. Файл .txt, .csv или .json (в формате slovarik_words.json: наборы, разделы и примеры сохранятся).</p>
        <textarea class="ans sm" id="wtxt" rows="5" placeholder="word — слово&#10;another word — другое слово" autocapitalize="off" spellcheck="false">${esc(Words.draft)}</textarea>
        <div class="row"><button class="btn grow" id="wfile">Файл со словами</button><button class="btn primary grow" id="wparse">Разобрать</button></div>
        <input type="file" id="wfilein" accept=".txt,.csv,.json,text/plain,text/csv,application/json" hidden>
      </div>
      <div class="panel stack mt">
        <b>Из фото, PDF или текста — через ИИ</b>
        <p class="small muted" style="margin:0">ИИ прочитает фото (в том числе рукописные) или PDF и предложит список слов. Вы проверите его перед добавлением. Каждый запрос платный (оплата с вашего ключа API).</p>
        ${key ? '' : '<div class="note bad" style="margin:0">Сначала введите ключ API: нажмите «Ввести ключ» ниже. Ключ берут на console.anthropic.com → API keys; оплата отдельная, не входит в подписку Claude. Ключ хранится только на этом устройстве и не попадает в экспорт.</div>'}
        <button class="btn primary" style="width:100%" id="aiphotos">📷 Фото из галереи</button>
        <input type="file" id="aiphotoin" accept="image/*" multiple hidden>
        <button class="btn" style="width:100%" id="aipdf">📄 PDF из «Файлов»</button>
        <input type="file" id="aipdfin" accept="application/pdf,.pdf" multiple hidden>
        <button class="btn" style="width:100%" id="aitext" ${Words.draft.trim() ? '' : 'disabled'}>Разобрать текст из поля выше через ИИ</button>
        <details ${key ? '' : 'open'}><summary class="small muted" style="cursor:pointer">${key ? 'Ключ и модель' : 'Ввести ключ'}</summary>
          <div class="stack" style="margin-top:10px">
            <input class="ans sm" id="akey" type="password" placeholder="${key ? 'Ключ сохранён (••••' + esc(key.slice(-4)) + ')' : 'sk-ant-…'}" autocomplete="off" autocapitalize="off" spellcheck="false">
            <input class="ans sm" id="amodel" value="${esc(LLM.getModel())}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Модель">
            <div class="row"><button class="btn primary grow" id="asave">Сохранить</button>${key ? '<button class="btn grow" id="adel">Удалить ключ</button>' : ''}</div>
          </div></details>
      </div>
      <div class="panel mt">
        <div class="row"><b class="grow">Слова в приложении (${mine.length})</b>${mine.length ? '<button class="btn ghost small" id="delall">Удалить все</button>' : ''}</div>
        <div id="dac"></div>
        ${mine.length ? `<ul class="list">${mine.map((w, i) => `<li class="row"><span class="grow"><b>${esc(w.en)}</b> — ${esc(w.ru)}</span><button class="btn ghost small" data-del="${i}" aria-label="Удалить слово ${esc(w.en)}">×</button></li>`).join('')}</ul>`
          : '<p class="small muted">Пока пусто. Добавьте слова выше — они появятся во всех режимах.</p>'}
      </div>`}`;
    Words.wire();
  },

  previewHtml() {
    const s = Words.staged;
    return `<div class="panel stack"><b>Проверьте список (${s.length})</b>
      <p class="small muted" style="margin:0">Можно поправить текст или убрать лишнее крестиком. Сохранится только после кнопки «Добавить».</p>
      ${s.map((w, i) => `<div class="row"><div class="grow stack"><input class="ans sm" data-i="${i}" data-k="en" value="${esc(w.en)}" autocapitalize="off" spellcheck="false" aria-label="English"><input class="ans sm" data-i="${i}" data-k="ru" value="${esc(w.ru)}" aria-label="Перевод"></div><button class="btn ghost" data-rm="${i}" aria-label="Убрать">×</button></div>`).join('')}
      <div class="row"><button class="btn grow" id="pcancel">Отмена</button><button class="btn primary grow" id="pok">Добавить ${s.length}</button></div></div>`;
  },

  wire() {
    const on = (id, fn) => { const e = $('#' + id); if (e) e.onclick = fn; };
    on('cancel', () => Words.ctrl && Words.ctrl.abort());
    // предпросмотр
    document.querySelectorAll('input[data-i]').forEach(inp => inp.oninput = () => { Words.staged[+inp.dataset.i][inp.dataset.k] = inp.value; });
    document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { Words.staged.splice(+b.dataset.rm, 1); if (!Words.staged.length) Words.staged = null; Words.render(); });
    on('pcancel', () => { Words.staged = null; Words.render(); });
    on('pok', () => {
      const before = Words.staged.length, n = Words.add(Words.staged);
      Words.staged = null; Words.draft = '';
      Words.msg = { kind: 'ok', text: `Добавлено слов: ${n}.` + (n < before ? ` Повторы и пустые строки пропущены: ${before - n}.` : '') };
      Words.render();
    });
    if (Words.staged || Words.busy) return;
    // одно слово
    const add1 = () => {
      const en = $('#wen').value, ru = $('#wru').value;
      const p = Words.pair(en, ru);
      if (!p) { Words.msg = { kind: 'bad', text: 'Нужно английское слово (латиницей) и русский перевод (кириллицей).' }; Words.draft = $('#wtxt').value; return Words.render(); }
      const n = Words.add([p]); Words.draft = $('#wtxt').value;
      Words.msg = n ? { kind: 'ok', text: `Добавлено: ${p.en} — ${p.ru}` } : { kind: 'bad', text: `«${p.en}» уже есть в «Моих словах».` };
      Words.render(); const e = $('#wen'); if (e && n) e.focus();
    };
    on('wadd', add1);
    $('#wru').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add1(); } });
    $('#wtxt').oninput = e => { Words.draft = e.target.value; const b = $('#aitext'); if (b) b.disabled = !Words.draft.trim(); };
    on('wparse', () => {
      Words.draft = $('#wtxt').value;
      const { items, bad } = Words.parseText(Words.draft);
      if (!items.length) { Words.msg = { kind: 'bad', text: Words.draft.trim() ? 'Не удалось найти пары «слово — перевод». Проверьте формат или используйте ИИ.' : 'Поле пустое.' }; return Words.render(); }
      Words.stage(items, [], bad);
    });
    on('wfile', () => $('#wfilein').click());
    $('#wfilein').onchange = async e => { const f = e.target.files[0]; if (!f) return; Words.draft = (await f.text()).replace(/^\uFEFF/, ''); Words.msg = { kind: 'note', text: `Файл «${f.name}» загружен. Нажмите «Разобрать».` }; Words.render(); };
    // ИИ
    const needKey = () => {
      if (LLM.getKey()) return false;
      const d = document.querySelector('details'); if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); const k = $('#akey'); if (k) k.focus(); }
      return true;
    };
    on('aiphotos', () => { if (!needKey()) $('#aiphotoin').click(); });
    on('aipdf', () => { if (!needKey()) $('#aipdfin').click(); });
    ['aiphotoin', 'aipdfin'].forEach(id => { const el = $('#' + id); el.onchange = e => { const fs = [...e.target.files]; if (fs.length) { Words.draft = $('#wtxt').value; Words.runAI(fs, ''); } }; });
    on('aitext', () => { if (needKey()) return; Words.draft = $('#wtxt').value; Words.runAI([], Words.draft); });
    on('asave', () => {
      const k = $('#akey').value.trim(); if (k) LLM.setKey(k); LLM.setModel($('#amodel').value);
      Words.msg = { kind: 'ok', text: 'Сохранено.' }; Words.draft = $('#wtxt').value; Words.render();
    });
    on('adel', () => { LLM.setKey(''); Words.msg = { kind: 'ok', text: 'Ключ удалён с этого устройства.' }; Words.draft = $('#wtxt').value; Words.render(); });
    // список
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const w = Words.list()[+b.dataset.del]; if (w) { Words.draft = $('#wtxt').value; Words.remove(w); Words.render(); } });
    on('delall', () => {
      $('#dac').innerHTML = '<div class="row mt"><span class="small grow">Удалить все мои слова и их прогресс?</span><button class="btn small" id="dn">Нет</button><button class="btn small primary" id="dy">Да</button></div>';
      $('#dn').onclick = () => { $('#dac').innerHTML = ''; };
      $('#dy').onclick = () => { const P = prog(); Words.list().forEach(w => delete P[Words.idOf(w)]); saveProg(P); store.set('vcustom', []); rebuildWords(); fillDeckSelect(); renderFilters(); Words.msg = { kind: 'ok', text: 'Все слова удалены.' }; Words.render(); };
    });
  }
};
