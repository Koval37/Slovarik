/* Тонкая обёртка над API Claude. Всё, что связано с ИИ, живёт здесь —
   чтобы модель или провайдера можно было заменить, не трогая остальное приложение.
   Вызов идёт прямо из браузера с ключом пользователя (ключ хранится только на устройстве). */
'use strict';

const LLM = {
  endpoint: 'https://api.anthropic.com/v1/messages',
  version: '2023-06-01',
  defaultModel: 'claude-sonnet-5-5',

  getKey() { try { return localStorage.getItem('vapikey') || ''; } catch (e) { return ''; } },
  setKey(k) { try { k ? localStorage.setItem('vapikey', k.trim()) : localStorage.removeItem('vapikey'); } catch (e) {} },
  getModel() { try { return localStorage.getItem('vapimodel') || LLM.defaultModel; } catch (e) { return LLM.defaultModel; } },
  setModel(m) { try { m && m.trim() && m.trim() !== LLM.defaultModel ? localStorage.setItem('vapimodel', m.trim()) : localStorage.removeItem('vapimodel'); } catch (e) {} },

  /* content: строка или массив блоков Claude (text / image / document). Возвращает текст ответа. */
  async call({ system, content, maxTokens = 4096, signal }) {
    const key = LLM.getKey();
    if (!key) throw new Error('Не задан ключ API.');
    let res;
    try {
      res = await fetch(LLM.endpoint, {
        method: 'POST', signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': LLM.version,
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({ model: LLM.getModel(), max_tokens: maxTokens, system, messages: [{ role: 'user', content }] })
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error('Нет связи с сервером ИИ. Проверьте интернет.');
    }
    if (!res.ok) {
      let detail = ''; try { detail = (await res.json()).error.message || ''; } catch (e) {}
      if (res.status === 401) throw new Error('Ключ API не подходит (401). Проверьте ключ.');
      if (res.status === 403) throw new Error('Доступ запрещён (403). Проверьте права ключа.');
      if (res.status === 404) throw new Error('Модель не найдена (404). Проверьте название модели в настройках.');
      if (res.status === 429) throw new Error('Слишком много запросов или закончился лимит (429). Подождите или проверьте баланс.');
      if (res.status === 413) throw new Error('Слишком большой запрос (413). Берите меньше файлов за раз.');
      throw new Error(`Ошибка сервера ИИ (${res.status}). ${detail}`.trim());
    }
    const data = await res.json();
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  },

  /* Достаёт JSON-массив из ответа модели (с учётом ```-ограждений и лишнего текста). */
  parseJsonArray(text) {
    const a = text.indexOf('['), b = text.lastIndexOf(']');
    if (a < 0 || b <= a) throw new Error('ИИ вернул ответ в неожиданном виде. Попробуйте ещё раз.');
    try { const arr = JSON.parse(text.slice(a, b + 1)); if (Array.isArray(arr)) return arr; } catch (e) {}
    throw new Error('Не удалось разобрать ответ ИИ. Попробуйте ещё раз.');
  },

  /* Файл -> блок сообщения. Картинки уменьшаются (iPhone-фото тяжёлые), PDF отправляется как есть. */
  async fileToBlock(file) {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (file.size > 20 * 1024 * 1024) throw new Error(`«${file.name}»: PDF больше 20 МБ.`);
      return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: await LLM.b64(file) } };
    }
    if (file.type.startsWith('image/')) {
      const data = await LLM.shrinkImage(file, 1800);
      return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
    }
    throw new Error(`«${file.name}»: этот тип файла не поддерживается (нужны фото или PDF).`);
  },
  b64(blob) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(new Error('Не удалось прочитать файл.')); r.readAsDataURL(blob); });
  },
  async shrinkImage(file, max) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url;
      try { await img.decode(); } catch (e) { throw new Error(`«${file.name}»: не удалось открыть изображение.`); }
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.85).split(',')[1];
    } finally { URL.revokeObjectURL(url); }
  }
};
