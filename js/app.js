/* =========================================================
 * 主程式：頁面、資料庫、步驟執行、圖表
 * ========================================================= */
(() => {
  const C = window.SYSTEM_CONFIG;
  const AI = window.AIClient;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const OPTION_COLORS = ['#2f5d8a', '#c8102e', '#5f8a63'];
  const MARKET = { americas: { label: '美洲', color: '#2f5d8a' }, china: { label: '中國', color: '#c8102e' }, other: { label: '其他', color: '#b9b2a8' } };

  /* ---------------- 狀態與儲存 ---------------- */
  const LS_KEY = 'lulu-sys-v1';
  const DEFAULT_SETTINGS = { apiKeys: [], model: C.defaultModel, search: false, temperature: 0.7 };
  let state;
  try { state = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { state = {}; }
  state.settings = Object.assign({}, DEFAULT_SETTINGS, state.settings);
  if (state.settings.apiKey) {           // 舊版只有一組金鑰，轉成清單
    state.settings.apiKeys = [{ label: '', key: state.settings.apiKey }];
    delete state.settings.apiKey;
  }
  state.prompts = state.prompts || {};
  state.results = state.results || {};
  state.chats = state.chats || {};          // { 步驟id: [{ role:'user'|'ai', text, time, adopted }] }
  state.weights = state.weights || null;
  state.keyStatus = state.keyStatus || {};   // { "模型|金鑰": { until, kind } }
  state.keyCursor = state.keyCursor || 0;
  const save = () => localStorage.setItem(LS_KEY, JSON.stringify(state));

  /* ---------------- 多組金鑰與自動切換 ---------------- */
  const keysList = () => (state.settings.apiKeys || []).filter(k => k.key && k.key.trim());
  const hasKey = () => keysList().length > 0;
  const keyLabel = k => k.label || ('金鑰 ' + (state.settings.apiKeys.indexOf(k) + 1));
  const statusId = (k, model) => model + '|' + k.key.trim();
  const KIND_TEXT = { 'quota-day': '今日額度已用完', 'quota-minute': '達到每分鐘上限', invalid: '金鑰無效', overloaded: '伺服器忙碌' };
  function keyCooling(k, model) {
    const s = state.keyStatus[statusId(k, model)];
    return s && s.until > Date.now() ? s : null;
  }
  // 免費額度在美國太平洋時間午夜重置
  function msToPacificMidnight() {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
    const g = t => +parts.find(p => p.type === t).value;
    return (86400 - (g('hour') * 3600 + g('minute') * 60 + g('second'))) * 1000;
  }
  function cooldownMs(kind) {
    if (kind === 'quota-day') return msToPacificMidnight() + 60000;
    if (kind === 'quota-minute') return 65000;
    if (kind === 'invalid') return 365 * 86400000;   // 儲存設定時會清除
    return 0;
  }
  const fmtTime = t => new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  function keyStatusText(k, model) {
    const s = keyCooling(k, model);
    if (!s) return '';
    return s.kind === 'invalid' ? '金鑰無效' : `${KIND_TEXT[s.kind]}，約 ${fmtTime(s.until)} 恢復`;
  }

  async function streamWithRotation(opts) {
    const keys = keysList();
    const model = state.settings.model;
    const n = keys.length;
    const start = state.keyCursor % n;
    const order = keys.map((_, i) => keys[(start + i) % n]);
    const queue = order.filter(k => !keyCooling(k, model));
    if (!queue.length) {
      const soonest = Math.min(...keys.map(k => keyCooling(k, model).until));
      throw new Error(`全部 ${n} 組金鑰在「${model}」上的額度都暫時用完，最快約 ${fmtTime(soonest)} 恢復。\n可以到「設定」改選 Flash-Lite 系列模型繼續使用（額度另外計算）。`);
    }
    let lastErr;
    for (let i = 0; i < queue.length; i++) {
      const k = queue[i];
      running.keyLabel = keyLabel(k);
      running.text = ''; running.thought = ''; running.thoughts = 0; running.t0 = Date.now();
      paintStream();
      try {
        const out = await AI.stream(Object.assign({}, opts, { apiKey: k.key }));
        state.keyCursor = keys.indexOf(k);
        save();
        out.keyLabel = keyLabel(k);
        out.demo = k.key.trim().toLowerCase() === 'demo';
        return out;
      } catch (e) {
        if (e.name === 'AbortError' || !KIND_TEXT[e.kind]) throw e;
        lastErr = e;
        const ms = cooldownMs(e.kind);
        if (ms) { state.keyStatus[statusId(k, model)] = { until: Date.now() + ms, kind: e.kind }; save(); }
        if (i < queue.length - 1) toast(`「${keyLabel(k)}」${KIND_TEXT[e.kind]}，已自動切換到「${keyLabel(queue[i + 1])}」`);
      }
    }
    throw new Error(`已嘗試全部 ${queue.length} 組可用金鑰，都無法完成分析。\n最後一組的錯誤：${lastErr.message}`);
  }

  const DB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('lulu-sys', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => rej(r.error);
      });
    },
    async run(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction('files', mode);
        const req = fn(t.objectStore('files'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    },
    all() { return this.run('readonly', st => st.getAll()); },
    put(f) { return this.run('readwrite', st => st.put(f)); },
    del(id) { return this.run('readwrite', st => st.delete(id)); },
    clear() { return this.run('readwrite', st => st.clear()); }
  };
  let files = [];

  /* ---------------- 資料類別與內建資料包 ---------------- */
  const CATS = C.dataCategories || [];
  const catLabel = id => (CATS.find(c => c.id === +id) || {}).label || '其他（每一步都使用）';
  const catShort = id => catLabel(id).replace(/資料$/, '');
  // 這一步要送出的資料：已啟用，且屬於這一步需要的類別（未分類的資料每一步都送）
  const filesFor = step => files
    .filter(f => f.enabled && (!+f.cat || !step.cats || step.cats.includes(+f.cat)))
    .sort((a, b) => (+a.cat || 0) - (+b.cat || 0));
  function b64ToAb(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  // 第一次開啟或資料包版本更新時，把 js/datapack.js 的資料寫入資料庫
  async function loadPack(force) {
    const P = window.DATA_PACK;
    if (!P || (!force && state.packVersion === P.version)) return false;
    const names = new Set(P.files.map(f => f.name));
    // 移除舊的內建資料，以及使用者先前手動上傳、與內建資料同名的檔案（避免重複送出）
    for (const f of files) if (f.builtin || names.has(f.name)) await DB.del(f.id);
    for (const [i, f] of P.files.entries()) {
      await DB.put({
        id: 'pack-' + String(i).padStart(2, '0'), name: f.name, kind: f.kind, size: f.size, enabled: true,
        data: f.kind === 'pdf' ? b64ToAb(f.b64) : f.text, cat: f.cat, desc: f.desc, path: f.path, builtin: true
      });
    }
    state.packVersion = P.version; save();
    files = await DB.all();
    return true;
  }

  let running = null;   // { stepId, controller, text }
  let charts = [];
  let currentPage = 'overview';

  /* ---------------- 工具函式 ---------------- */
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }
  const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  // AI 偶爾會輸出「## ## A.」這種重複的標題符號，先整理掉再轉換
  const tidy = text => (text || '').replace(/^(#{1,6})\s+(?:#{1,6}\s+)+/gm, '$1 ');
  const md = text => DOMPurify.sanitize(marked.parse(tidy(text)));
  function abToB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  // 從 AI 回覆中取出最後一個 ```json 區塊
  function splitJSON(text) {
    const re = /```json\s*([\s\S]*?)```/gi;
    let m, last = null;
    while ((m = re.exec(text || ''))) last = m;
    if (!last) return { body: text || '', data: null };
    try {
      const data = JSON.parse(last[1]);
      return { body: text.slice(0, last.index) + text.slice(last.index + last[0].length), data };
    } catch (e) {
      return { body: text, data: null };
    }
  }
  const stepById = id => C.steps.find(s => s.id === id);
  const promptOf = step => (state.prompts[step.id] != null ? state.prompts[step.id] : step.prompt);
  const destroyCharts = () => { charts.forEach(c => c.destroy()); charts = []; };
  // 結果最後一次變動的時間（重新分析、手動修改或採用討論修訂）
  const resTime = r => r.updatedAt || r.time;
  // 把正文和圖表資料（JSON）組回一份結果
  const joinJSON = (body, data) => body.trim() + (data ? '\n\n```json\n' + JSON.stringify(data) + '\n```' : '');
  // 討論回覆中的修訂版
  function splitRevision(t) {
    const m = (t || '').match(/<<<修訂版開始>>>([\s\S]*?)(?:<<<修訂版結束>>>|$)/);
    return m ? { say: t.slice(0, m.index).trim(), rev: m[1].trim() } : { say: t || '', rev: null };
  }
  const STEP_DONE_LABEL = r => r.edited === 'chat' ? '已採用討論修訂' : r.edited ? '已手動修改' : '';

  /* ---------------- 路由 ---------------- */
  function route() {
    currentPage = location.hash.replace(/^#\/?/, '') || 'overview';
    document.body.classList.remove('menu-open');
    render();
  }
  let lastPage = null;
  function render() {
    const main = $('#main');
    const samePage = lastPage === currentPage;
    const y = window.scrollY, my = main.scrollTop;
    lastPage = currentPage;
    destroyCharts();
    renderTop();
    renderSidebar();
    const step = stepById(currentPage);
    if (step) { main.innerHTML = renderStep(step); afterStep(step); }
    else if (currentPage === 'data') main.innerHTML = renderData();
    else if (currentPage === 'report') main.innerHTML = renderReport();
    else main.innerHTML = renderOverview();
    // 同一頁重新整理畫面（例如討論區送出、儲存修改）時維持捲動位置
    if (samePage) { main.scrollTop = my; window.scrollTo(0, y); }
    else { main.scrollTop = 0; window.scrollTo(0, 0); }
  }

  function renderTop() {
    const s = state.settings;
    const el = $('#keyStatus');
    const keys = keysList();
    const ok = keys.filter(k => !keyCooling(k, s.model)).length;
    if (!keys.length) el.innerHTML = '<span class="dot off"></span>未設定 API 金鑰';
    else if (keys.every(k => k.key.trim().toLowerCase().startsWith('demo'))) el.innerHTML = `<span class="dot demo"></span>示範模式 · 可用金鑰 ${ok}/${keys.length}`;
    else el.innerHTML = `<span class="dot ${ok ? 'on' : 'off'}"></span>${esc(s.model)} · 可用金鑰 ${ok}/${keys.length}`;
  }

  function renderSidebar() {
    const item = (href, label, extra, active) =>
      `<a class="nav-item ${active ? 'active' : ''}" href="#/${href}">${label}${extra || ''}</a>`;
    const steps = C.steps.map(s => {
      const st = running && running.stepId === s.id ? 'running' : state.results[s.id] ? 'done' : '';
      return `<a class="nav-step ${currentPage === s.id ? 'active' : ''} ${st}" href="#/${s.id}">
        <span class="nav-no">${st === 'done' ? '✓' : s.no}</span>
        <span class="nav-label"><small>STEP ${s.no}</small>${esc(s.title)}</span></a>`;
    }).join('');
    $('#sidebar').innerHTML = `
      ${item('overview', '系統總覽', '', currentPage === 'overview')}
      ${item('data', '資料庫', `<span class="badge">${files.filter(f => f.enabled).length}</span>`, currentPage === 'data')}
      <div class="nav-sep">AI 分析流程</div>
      <div class="nav-steps">${steps}</div>
      <div class="nav-sep">輸出</div>
      ${item('report', '完整分析報告', '', currentPage === 'report')}
      <div class="nav-foot">資料只存在這台電腦的瀏覽器中</div>`;
  }

  /* ---------------- 總覽頁 ---------------- */
  function renderOverview() {
    const done = C.steps.filter(s => state.results[s.id]).length;
    const keyOk = hasKey();
    const nFiles = files.filter(f => f.enabled).length;
    return `<section class="page">
      <div class="hero">
        <div class="eyebrow">STRATEGIC DECISION SYSTEM · LULULEMON ATHLETICA</div>
        <h1>${esc(C.subtitle)}</h1>
        <p class="hero-q">${esc(C.coreQuestion)}</p>
        <div class="hero-actions">
          <a class="btn primary lg" href="#/${keyOk && nFiles ? 's1' : keyOk ? 'data' : 'overview'}" ${keyOk ? '' : 'data-act="open-settings"'}>${keyOk ? (nFiles ? '開始 AI 分析 →' : '上傳分析資料 →') : '先設定 AI 金鑰 →'}</a>
          <span class="hero-meta">資源配置範圍：${C.scope.join('・')}</span>
        </div>
      </div>

      <div class="checklist">
        <div class="check-item ${keyOk ? 'ok' : ''}"><b>1</b><div><strong>連接 AI</strong><span>${keyOk ? `已設定 ${keysList().length} 組金鑰` : '<a href="#" data-act="open-settings">設定 Gemini API 金鑰</a>'}</span></div></div>
        <div class="check-item ${nFiles ? 'ok' : ''}"><b>2</b><div><strong>提供資料</strong><span>${nFiles ? `已啟用 ${nFiles} 份資料` : '<a href="#/data">上傳財報、新聞等資料</a>'}</span></div></div>
        <div class="check-item ${done === C.steps.length ? 'ok' : ''}"><b>3</b><div><strong>執行分析</strong><span>已完成 ${done} / ${C.steps.length} 步</span></div></div>
      </div>

      <h2 class="sec-title">三個核心策略議題</h2>
      <div class="q-grid">${C.subQuestions.map((q, i) => `
        <div class="q-card"><span class="q-no">Q${i + 1}</span><div class="q-tag">${esc(q.tag)}</div><p>${esc(q.text)}</p></div>`).join('')}
      </div>

      <h2 class="sec-title">AI 決策分析流程</h2>
      <p class="sec-sub">每一步都會把資料庫的資料與前面步驟的分析結果一起交給 AI，讓分析逐步累積、前後串接。</p>
      <div class="flow">${C.steps.map(s => `
        <a class="flow-card ${state.results[s.id] ? 'done' : ''}" href="#/${s.id}">
          <div class="flow-no">STEP ${s.no}${s.extra ? ' · 系統加做' : ''}</div>
          <h3>${esc(s.title)}</h3>
          <p>${esc(s.goal)}</p>
          <div class="chips">${s.tools.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
          <div class="flow-status">${state.results[s.id] ? '✓ 已完成' : '尚未分析'}</div>
        </a>`).join('')}
      </div>
    </section>`;
  }

  /* ---------------- 資料庫頁 ---------------- */
  function renderData() {
    const enabled = files.filter(f => f.enabled);
    const pdfBytes = enabled.filter(f => f.kind === 'pdf').reduce((a, f) => a + f.size, 0);
    const textBytes = enabled.filter(f => f.kind !== 'pdf').reduce((a, f) => a + f.size, 0);
    const approx = pdfBytes * 1.37 + textBytes;
    return `<section class="page">
      <div class="step-head">
        <div class="eyebrow">DATA LIBRARY</div>
        <h1>資料庫</h1>
        <p class="lead">系統已內建委託方整理的 Lululemon 資料，依五個類別分組。每個分析步驟只會送出該步驟需要的類別（見下表），可以關閉個別檔案，也可以自行上傳補充資料。</p>
      </div>

      <div class="card">
        <div class="card-head"><h2>各步驟使用的資料類別</h2>
          ${window.DATA_PACK ? `<button class="btn ghost sm" data-act="reload-pack">重新載入內建資料</button>` : ''}</div>
        <div class="table-wrap"><table class="cat-map">
          <tr><th>步驟</th>${CATS.map(c => `<th>${c.id}. ${esc(c.label)}</th>`).join('')}<th>送出量</th></tr>
          ${C.steps.map(s => {
            const fs = filesFor(s);
            const bytes = fs.reduce((a, f) => a + f.size * (f.kind === 'pdf' ? 1.37 : 1), 0);
            return `<tr><td>Step ${s.no} ${esc(s.short)}</td>${CATS.map(c => `<td class="c">${(s.cats || []).includes(c.id) ? '●' : ''}</td>`).join('')}<td>${fs.length} 份 · ${fmtSize(bytes)}</td></tr>`;
          }).join('')}
        </table></div>
        <p class="hint">依委託方各步驟提示詞的「輸入資料」設定；另外每一步都會帶入前面步驟的分析結果。自行上傳、類別設為「其他」的資料每一步都會送出。</p>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>資料清單（${files.length}）</h2>
          <span class="hint">已啟用 ${enabled.length} 份 · 全部合計約 ${fmtSize(approx || 0)}</span>
        </div>
        ${approx > 18 * 1048576 ? '<div class="warn">資料合計超過 18 MB，可能超過 Gemini 單次請求上限（約 20 MB），請停用部分檔案。</div>' : ''}
        ${files.length ? [...CATS.map(c => c.id), 0].map(cid => {
          const fs = files.filter(f => (+f.cat || 0) === cid);
          if (!fs.length) return '';
          return `<h3 class="cat-title">${cid ? cid + '. ' : ''}${esc(catLabel(cid))}</h3><div class="file-list">${fs.map(f => `
          <div class="file-row ${f.enabled ? '' : 'off'}">
            <span class="file-type">${f.kind === 'pdf' ? 'PDF' : 'TXT'}</span>
            <span class="file-name">${esc(f.name)}${f.builtin ? ' <span class="tag">內建</span>' : ''}${f.desc ? `<small>${esc(f.desc)}</small>` : ''}</span>
            <span class="file-size">${fmtSize(f.size)}</span>
            <select class="cat-select" data-act="set-cat" data-id="${f.id}" title="資料類別">
              ${[...CATS.map(c => c.id), 0].map(id => `<option value="${id}" ${(+f.cat || 0) === id ? 'selected' : ''}>${id ? id + '. ' + esc(catShort(id)) : '其他'}</option>`).join('')}
            </select>
            ${f.kind === 'pdf' ? (f.path ? `<a class="btn ghost sm" href="${esc(f.path)}" target="_blank" rel="noopener">開啟</a>` : '<span></span>') : `<button class="btn ghost sm" data-act="view-file" data-id="${f.id}">檢視</button>`}
            <label class="switch" title="分析時是否使用這份資料"><input type="checkbox" data-act="toggle-file" data-id="${f.id}" ${f.enabled ? 'checked' : ''}><span></span></label>
            <button class="icon-btn" data-act="del-file" data-id="${f.id}" title="刪除">✕</button>
          </div>`).join('')}</div>`;
        }).join('') : '<div class="empty">目前沒有任何資料。沒有資料時，AI 會依自身知識分析，但數據可能不是最新的。</div>'}
      </div>

      <label class="dropzone" id="dropzone">
        <input type="file" id="fileInput" multiple accept=".pdf,.txt,.md,.csv,.json">
        <div class="dz-icon">⬆</div>
        <div><strong>補充資料：點擊或拖曳檔案到這裡上傳</strong></div>
        <div class="hint">支援 PDF、TXT、MD、CSV、JSON</div>
      </label>

      <div class="card">
        <div class="card-head"><h2>貼上文字資料</h2></div>
        <input class="input" id="pasteTitle" placeholder="資料標題，例如：2026 Q2 財報新聞稿">
        <textarea class="input" id="pasteText" rows="5" placeholder="把網頁文章、新聞內容或筆記貼在這裡"></textarea>
        <div class="run-row"><button class="btn" data-act="add-paste">加入資料庫</button></div>
      </div>

    </section>`;
  }

  async function addFiles(list) {
    let added = 0;
    for (const file of list) {
      const ext = file.name.split('.').pop().toLowerCase();
      const isPdf = ext === 'pdf' || file.type === 'application/pdf';
      if (!isPdf && !['txt', 'md', 'csv', 'json'].includes(ext)) { toast(`不支援的格式：${file.name}`); continue; }
      const data = isPdf ? await file.arrayBuffer() : await file.text();
      await DB.put({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: file.name, kind: isPdf ? 'pdf' : 'text', size: file.size, enabled: true, data });
      added++;
    }
    files = await DB.all();
    if (added) toast(`已加入 ${added} 份資料`);
    render();
  }

  /* ---------------- 步驟頁 ---------------- */
  function renderStep(step) {
    const idx = C.steps.indexOf(step);
    const res = state.results[step.id];
    const prev = C.steps.slice(0, idx);
    const prevDone = prev.filter(s => state.results[s.id]).length;
    const stepFiles = filesFor(step);
    const nFiles = stepFiles.length;
    const stepCats = [...new Set(stepFiles.map(f => +f.cat || 0))];
    const isRunning = running && running.stepId === step.id && running.mode !== 'chat';
    const prevStep = C.steps[idx - 1], nextStep = C.steps[idx + 1];
    // 前面的步驟在這一步分析之後又被修改或重跑 → 這一步可能沒有用到最新內容
    const stale = res ? prev.filter(s => state.results[s.id] && resTime(state.results[s.id]) > res.time) : [];
    return `<section class="page">
      <div class="step-head">
        <div class="eyebrow">STEP ${step.no} / ${C.steps.length}${step.extra ? ' · 系統加做（不在委託方原本的五步指令中）' : ''}</div>
        <h1>${esc(step.title)}</h1>
        <p class="lead">${esc(step.goal)}</p>
        <div class="chips">${step.tools.map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
      </div>

      <div class="card">
        <details class="prompt-box" ${res ? '' : 'open'}>
          <summary><h2>分析指令（Prompt）</h2><span class="hint">點擊展開／收合</span></summary>
          <textarea id="promptBox" class="prompt" spellcheck="false" data-step="${step.id}">${esc(promptOf(step))}</textarea>
          <div class="prompt-tools">
            ${state.prompts[step.id] != null ? '<span class="hint">已修改</span>' : '<span class="hint">預設指令</span>'}
            <button class="btn ghost sm" data-act="reset-prompt" data-step="${step.id}">還原預設</button>
          </div>
          ${step.structured ? '<p class="hint">系統會在指令後自動加上圖表所需的資料格式要求。</p>' : ''}
        </details>
        <div class="context-line">
          本次會送出：<a class="ctx ${nFiles ? '' : 'warn-t'}" href="#/data" title="${esc(stepFiles.map(f => f.name).join('\n'))}">📄 ${nFiles} 份資料${stepCats.length ? '（' + stepCats.map(c => esc(catShort(c))).join('、') + '）' : ''}</a>
          ${prev.length ? `<span class="ctx">🔗 前面步驟結果 ${prevDone}/${prev.length}</span>` : ''}
          ${idx > 3 && state.weights ? '<span class="ctx">⚖ Step 4 調整後權重</span>' : ''}
          ${state.settings.search ? '<span class="ctx">🌐 Google 搜尋</span>' : ''}
        </div>
        ${prev.length && prevDone < prev.length ? '<div class="warn">前面還有步驟尚未完成，建議依序執行，分析結果才能前後串接。</div>' : ''}
        ${stale.length ? `<div class="warn">Step ${stale.map(s => s.no).join('、')} 在這一步分析之後有修改或重新分析，這一步的結果可能沒有用到最新內容，建議重新分析。</div>` : ''}
        <div class="run-row">
          <button class="btn primary" data-act="run" data-step="${step.id}" ${running ? 'disabled' : ''}>${isRunning ? '分析中…' : res ? '↻ 重新分析' : '▶ 執行 AI 分析'}</button>
          <button class="btn ghost" data-act="stop" ${isRunning ? '' : 'hidden'}>停止</button>
          ${isRunning ? '<span class="hint" id="keyNow"></span>' : ''}
          ${running && !isRunning ? `<span class="hint">Step ${stepById(running.stepId).no} 正在分析中</span>` : ''}
        </div>
      </div>

      <div class="card output-card ${res || isRunning ? '' : 'is-empty'}">
        <div class="card-head"><h2>AI 分析結果</h2>
          ${res && !isRunning ? `<div class="out-meta">${esc(res.model)}${res.keyLabel ? ' · ' + esc(res.keyLabel) : ''} · ${new Date(res.time).toLocaleString('zh-TW')} · ${res.secs}s
            ${res.edited ? `<span class="tag edited" title="最後修改：${esc(new Date(resTime(res)).toLocaleString('zh-TW'))}">${STEP_DONE_LABEL(res)}</span>` : ''}
            <button class="btn ghost sm" data-act="edit-result" data-step="${step.id}" ${running ? 'disabled' : ''}>✎ 編輯結果</button>
            ${res.original != null ? `<button class="btn ghost sm" data-act="revert-original" data-step="${step.id}" ${running ? 'disabled' : ''}>還原 AI 原始版本</button>` : ''}
            <button class="btn ghost sm" data-act="copy" data-step="${step.id}">複製</button></div>` : ''}
        </div>
        <div id="viz"></div>
        <div class="md" id="out">${res || isRunning ? '' : '<div class="empty">按下「執行 AI 分析」後，結果會顯示在這裡。</div>'}</div>
      </div>

      ${res && !isRunning ? renderChat(step) : ''}

      <div class="step-nav">
        ${prevStep ? `<a class="btn ghost" href="#/${prevStep.id}">← Step ${prevStep.no} ${esc(prevStep.short)}</a>` : '<span></span>'}
        ${nextStep ? `<a class="btn ${res ? 'primary' : 'ghost'}" href="#/${nextStep.id}">Step ${nextStep.no} ${esc(nextStep.short)} →</a>` : `<a class="btn ${res ? 'primary' : 'ghost'}" href="#/report">查看完整報告 →</a>`}
      </div>
    </section>`;
  }

  function afterStep(step) {
    if (running && running.stepId === step.id && running.mode !== 'chat') { paintStream(); return; }
    if (running && running.mode === 'chat') paintStream();
    const res = state.results[step.id];
    if (!res) { if (step.structured === 'audit') $('#viz').innerHTML = sysChecksHTML(); return; }
    const { body, data } = splitJSON(res.text);
    $('#out').innerHTML = md(body);
    if (data && step.structured) renderViz(step.structured, data);
    else if (step.structured && !step.optionalViz) $('#viz').innerHTML = '<div class="warn">這次 AI 回覆中沒有可用的圖表資料，可以重新分析一次，或用「編輯結果」補上。</div>';
    if (step.structured === 'audit') $('#viz').insertAdjacentHTML('afterbegin', sysChecksHTML());
  }

  const thinkingHTML = () => `<div class="thinking"><span></span><span></span><span></span> ${running.thoughts ? `AI 正在思考（第 ${running.thoughts} 段）：${esc(running.thought)}` : 'AI 正在閱讀資料…'}</div>`;
  let paintQueued = false;
  function paintStream() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      if (!running || currentPage !== running.stepId) return;
      const kn = $('#keyNow');
      if (kn) kn.textContent = running.keyLabel ? `使用金鑰：${running.keyLabel}` : '';
      if (running.mode === 'chat') {
        const live = $('#chatLive');
        if (!live) return;
        if (!running.text) { live.innerHTML = thinkingHTML(); return; }
        const { say, rev } = splitRevision(running.text);
        live.innerHTML = md(say) + (rev != null ? '<p class="hint">✍ 正在撰寫修訂版全文…</p>' : '<span class="cursor"></span>');
        return;
      }
      const out = $('#out');
      if (out) out.innerHTML = running.text ? md(running.text) + '<span class="cursor"></span>' : thinkingHTML() + '<p class="hint">複雜的步驟可能需要先思考 1–3 分鐘才開始輸出，請稍候。</p>';
    });
  }
  // 思考摘要通常以 **標題** 開頭，只顯示標題
  function onThought(t) {
    running.thoughts = (running.thoughts || 0) + 1;
    const m = t.match(/\*\*(.+?)\*\*/);
    running.thought = (m ? m[1] : t.trim().split(/\r?\n/)[0]).slice(0, 80);
    paintStream();
  }

  /* chat 有值時，送出資料與前面步驟後接上討論內容，而不是這一步的分析指令 */
  async function buildParts(step, chat) {
    const parts = [];
    const enabled = filesFor(step);
    for (const f of enabled) {
      const head = `【資料檔案｜${+f.cat ? f.cat + '. ' + catLabel(f.cat) : '補充資料'}｜${f.name}】`;
      if (f.kind === 'pdf') {
        parts.push({ text: head });
        parts.push({ inline_data: { mime_type: 'application/pdf', data: abToB64(f.data) } });
      } else {
        parts.push({ text: `${head}\n${f.data}` });
      }
    }
    const idx = C.steps.indexOf(step);
    const prev = C.steps.slice(0, idx).filter(s => state.results[s.id]);
    let ctx = '';
    if (!enabled.length) ctx += '（注意：使用者沒有提供資料檔案。請依你的知識分析，明確標示哪些是推估，並提醒資料時間點可能不是最新。）\n\n';
    if (prev.length) {
      ctx += '# 前面步驟的分析結果（請延續並引用）\n\n' +
        prev.map(s => `## Step ${s.no}：${s.title}${state.results[s.id].edited ? '（使用者已修訂，以此版本為準）' : ''}\n${splitJSON(state.results[s.id].text).body}`).join('\n\n') + '\n\n';
    }
    if (idx > 3) { const w = weightsSummary(); if (w) ctx += w + '\n\n'; }
    if (step.structured === 'audit') ctx += '# 系統自動檢查（程式計算，非 AI，請直接採用）\n' + sysChecks().map(c => `- [${SC_TEXT[c.ok]}] ${c.item}：${c.note}`).join('\n') + '\n\n';
    if (chat) { parts.push({ text: ctx + chat }); return parts; }
    let task = promptOf(step);
    if (step.structured) task += '\n\n' + C.formats[step.structured];
    parts.push({ text: ctx + `# 本步驟任務：Step ${step.no} ${step.title}\n\n` + task });
    return parts;
  }

  async function runStep(step) {
    if (running) return toast('已有分析正在進行中');
    const s = state.settings;
    if (!hasKey()) { openSettings(); return toast('請先設定 API 金鑰'); }
    const old = state.results[step.id];
    if (old && old.edited && !confirm('這一步的結果有修改過，重新分析會用新的 AI 結果取代，討論紀錄也會清除。確定要重新分析嗎？')) return;
    const controller = new AbortController();
    running = { stepId: step.id, mode: 'run', controller, text: '', keyLabel: '' };
    render();
    const t0 = Date.now();
    try {
      const parts = await buildParts(step);
      const out = await streamWithRotation({
        model: s.model, system: C.systemInstruction, parts,
        search: s.search, temperature: s.temperature, signal: controller.signal, demoStep: step.id,
        onText: t => { running.text = t; paintStream(); },
        onThought
      });
      let text = out.text;
      if (out.sources.length) text += '\n\n---\n**網路參考來源**\n\n' + out.sources.map((x, i) => `${i + 1}. [${x.title}](${x.uri})`).join('\n');
      state.results[step.id] = { text, model: out.demo ? '示範模式' : s.model, keyLabel: out.keyLabel, time: new Date().toISOString(), secs: ((Date.now() - t0) / 1000).toFixed(1) };
      delete state.chats[step.id];   // 討論是針對舊結果，重新分析後清除
      if (step.structured === 'scores') state.weights = null;
      save();
      toast(`Step ${step.no} 分析完成`);
    } catch (e) {
      if (e.name === 'AbortError') toast('已停止分析');
      else showError(e.message || String(e));
    } finally {
      running = null;
      render();
    }
  }

  function showError(msg) {
    $('#modal').innerHTML = `<div class="modal-card">
      <div class="card-head"><h2>分析失敗</h2><button class="icon-btn" data-act="close-modal">✕</button></div>
      <p class="err">${esc(msg)}</p>
      <div class="modal-foot"><button class="btn" data-act="open-settings">檢查設定</button><button class="btn primary" data-act="close-modal">知道了</button></div></div>`;
    $('#modal').hidden = false;
  }

  /* ---------------- 修改結果 ---------------- */
  // 用新內容取代某一步的結果；第一次修改時保留 AI 原始版本，之後可以還原
  function applyRevision(step, text, how) {
    const r = state.results[step.id];
    if (r.original == null) r.original = r.text;
    const before = splitJSON(r.text).data;
    r.text = text; r.edited = how; r.updatedAt = new Date().toISOString();
    // Step 4 的評估指標變了，使用者先前調整的權重就不再適用
    const after = splitJSON(text).data;
    if (step.structured === 'scores' && JSON.stringify((before || {}).criteria) !== JSON.stringify((after || {}).criteria)) state.weights = null;
    save();
  }

  function openEditor(step) {
    const res = state.results[step.id];
    const { body, data } = splitJSON(res.text);
    $('#viz').innerHTML = '';
    $('#out').innerHTML = `<div class="editor">
      <p class="hint">直接修改下面的內容（Markdown 格式：## 是標題、- 是條列、| 是表格）。儲存後，後面的步驟重新分析、討論和驗算都會使用修改後的版本；AI 原始版本會保留，可以隨時還原。</p>
      <textarea id="editBody" class="prompt editor-body" spellcheck="false">${esc(body.trim())}</textarea>
      ${data ? `<details class="editor-json"><summary>圖表資料（JSON，進階）</summary>
        <p class="hint">圖表、評分、權重與配置矩陣都來自這段資料。要改分數或配置比例時改這裡；格式錯誤會無法儲存。</p>
        <textarea id="editJSON" class="prompt mono" spellcheck="false">${esc(JSON.stringify(data, null, 2))}</textarea></details>` : ''}
      <div class="run-row">
        <button class="btn primary" data-act="save-edit" data-step="${step.id}">儲存修改</button>
        <button class="btn ghost" data-act="cancel-edit">取消</button>
      </div></div>`;
    $('#editBody').focus();
  }

  function saveEditor(step) {
    const body = $('#editBody').value;
    let data = null;
    const j = $('#editJSON');
    if (j) {
      try { data = JSON.parse(j.value); }
      catch (e) { return toast('圖表資料（JSON）格式有誤，請檢查逗號、引號與括號：' + e.message); }
    }
    const text = joinJSON(body, data);
    if (text === joinJSON(splitJSON(state.results[step.id].text).body, splitJSON(state.results[step.id].text).data)) { render(); return toast('內容沒有變動'); }
    applyRevision(step, text, 'manual');
    render();
    toast('已儲存修改');
  }

  /* ---------------- 討論區 ---------------- */
  const QUICK_QS = [
    '請檢查這一步有沒有數字錯誤、沒有出處或前後矛盾的地方。',
    '這一步哪些地方分析得不夠詳細？請具體補充，並附上修訂版。',
    '請說明這一步最主要的結論是根據哪些資料得出的。'
  ];
  function renderChat(step) {
    const msgs = state.chats[step.id] || [];
    const live = running && running.mode === 'chat' && running.stepId === step.id;
    return `<div class="card chat-card" id="chatCard">
      <div class="card-head"><h2>💬 與 AI 討論這一步</h2>
        ${msgs.length && !running ? '<button class="btn ghost sm" data-act="chat-clear">清除討論</button>' : ''}</div>
      <p class="hint">覺得哪裡不合理或不夠清楚，直接問 AI。它會回頭查資料庫再回答；需要修改時會附上修訂版，按「採用」就會取代上面的結果，後面的步驟也會改用新版本。</p>
      <div class="chat-list">
        ${msgs.map((m, i) => chatMsgHTML(m, i)).join('')}
        ${live ? '<div class="msg ai"><div class="msg-who">AI</div><div class="msg-body md" id="chatLive"></div></div>' : ''}
      </div>
      ${msgs.length || live ? '' : `<div class="quick-qs">${QUICK_QS.map(q => `<button class="chip-btn" data-act="chat-quick" data-q="${esc(q)}" ${running ? 'disabled' : ''}>${esc(q)}</button>`).join('')}</div>`}
      <div class="chat-input">
        <textarea id="chatBox" class="input" rows="3" placeholder="例如：中國市場的評分為什麼比美洲高？這個 -8% 是哪一份資料的？請把配置改成美洲 60、中國 40，並說明影響。" ${running ? 'disabled' : ''}></textarea>
        <div class="chat-send">
          ${live ? '<button class="btn ghost" data-act="stop">停止</button>' : `<button class="btn primary" data-act="chat-send" data-step="${step.id}" ${running ? 'disabled' : ''}>送出</button>`}
          <span class="hint" ${live ? 'id="keyNow"' : ''}>${live ? '' : 'Ctrl＋Enter 送出'}</span>
        </div>
      </div>
      <p class="hint">每次提問都會把這一步用到的資料、前面步驟的結果和討論紀錄一起送出。重新分析這一步後，討論紀錄會清除。</p>
    </div>`;
  }

  function chatMsgHTML(m, i) {
    if (m.role === 'user') return `<div class="msg user"><div class="msg-who">你</div><div class="msg-body">${esc(m.text)}</div></div>`;
    const { say, rev } = splitRevision(m.text);
    return `<div class="msg ai"><div class="msg-who">AI</div><div class="msg-body">
      <div class="md">${md(say)}</div>
      ${rev ? `<details class="rev"><summary>📝 修訂版全文（點擊展開檢查）</summary><div class="md">${md(splitJSON(rev).body)}</div></details>
        <div class="rev-actions">${m.adopted ? '<span class="tag ok">✓ 已採用</span>' : `<button class="btn primary sm" data-act="chat-adopt" data-i="${i}" ${running ? 'disabled' : ''}>採用這個修訂版（取代目前結果）</button>`}</div>` : ''}
    </div></div>`;
  }

  // 討論區要送給 AI 的內容：這一步的指令、目前結果、先前討論與新問題
  function chatPrompt(step, q) {
    const res = state.results[step.id];
    const hist = (state.chats[step.id] || []).slice(0, -1).map(m => {
      if (m.role === 'user') return `**使用者**：${m.text}`;
      const { say, rev } = splitRevision(m.text);
      return `**AI**：${say}${rev ? `\n（附上了修訂版，${m.adopted ? '使用者已採用，下方「目前的分析結果」就是採用後的版本' : '使用者尚未採用'}）` : ''}`;
    }).join('\n\n');
    return `# 討論中的步驟：Step ${step.no} ${step.title}

## 這一步的分析指令（供你了解這一步原本要做什麼）
${promptOf(step)}${step.structured ? '\n\n' + C.formats[step.structured] : ''}

## 這一步目前的分析結果${res.edited ? '（使用者已修訂）' : ''}
${res.text}

${hist ? '## 先前的討論\n' + hist + '\n\n' : ''}## 使用者的新問題
${q}`;
  }

  // 示範模式的討論回覆：附上一份修訂版，方便測試「採用」流程
  function demoChatReply(step) {
    const { body, data } = splitJSON(state.results[step.id].text);
    return `> 🧪 **示範回覆**：這不是真實的 AI 回答。\n\n已回頭查看資料庫。這個問題有道理，原結果的開頭少了一句結論摘要，建議補上。\n\n**修改內容**\n- 在開頭加上「討論後補充」段落\n\n<<<修訂版開始>>>\n## 討論後補充（示範）\n這一段是示範修訂內容。\n\n${joinJSON(body, data)}\n<<<修訂版結束>>>`;
  }

  async function runChat(step, q) {
    q = (q || '').trim();
    if (!q) return toast('請先輸入問題');
    if (running) return toast('已有分析正在進行中');
    if (!hasKey()) { openSettings(); return toast('請先設定 API 金鑰'); }
    const s = state.settings;
    const msgs = state.chats[step.id] = state.chats[step.id] || [];
    msgs.push({ role: 'user', text: q, time: new Date().toISOString() });
    save();
    const controller = new AbortController();
    running = { stepId: step.id, mode: 'chat', controller, text: '', keyLabel: '' };
    render();
    const live = $('#chatLive');
    if (live) live.scrollIntoView({ block: 'center', behavior: 'smooth' });
    try {
      const parts = await buildParts(step, chatPrompt(step, q));
      const out = await streamWithRotation({
        model: s.model, system: C.systemInstruction + '\n' + C.chatInstruction, parts,
        search: s.search, temperature: s.temperature, signal: controller.signal,
        demoStep: 'chat', demoText: demoChatReply(step),
        onText: t => { running.text = t; paintStream(); },
        onThought
      });
      msgs.push({ role: 'ai', text: out.text, time: new Date().toISOString(), keyLabel: out.keyLabel });
      save();
    } catch (e) {
      msgs.pop(); save();   // 沒有得到回覆，把問題放回輸入框
      running = null; render();
      $('#chatBox').value = q;
      if (e.name === 'AbortError') toast('已停止');
      else showError(e.message || String(e));
      return;
    } finally {
      running = null;
    }
    render();
  }

  function adoptRevision(step, i) {
    const m = (state.chats[step.id] || [])[i];
    const { rev } = splitRevision(m && m.text);
    if (!rev) return;
    let text = rev;
    // 修訂版漏了圖表資料時，沿用目前的圖表資料，避免圖表消失
    const cur = splitJSON(state.results[step.id].text).data;
    if (cur && !splitJSON(rev).data) text = joinJSON(rev, cur);
    applyRevision(step, text, 'chat');
    m.adopted = true; save();
    render();
    toast('已採用修訂版，上方結果已更新');
  }

  /* ---------------- 系統自動檢查（程式計算，不經過 AI） ---------------- */
  const SC_TEXT = { pass: '通過', warn: '注意', fail: '錯誤', info: '資訊' };
  function sysChecks() {
    const out = [];
    const add = (ok, item, note) => out.push({ ok, item, note });
    const am = a => FUNCS.reduce((t, [k]) => t + (+((a || {}).americas || {})[k] || 0), 0);
    const total = a => am(a) + FUNCS.reduce((t, [k]) => t + (+((a || {}).china || {})[k] || 0), 0);
    const r4 = state.results.s4, d4 = r4 && splitJSON(r4.text).data;
    const ok4 = d4 && Array.isArray(d4.criteria) && Array.isArray(d4.options) && d4.options.length;
    let bestId = null;
    if (!r4) add('fail', 'Step 4 評估模型', 'Step 4 尚未分析');
    else if (!ok4) add('fail', 'Step 4 評估模型', '找不到 Step 4 的圖表資料（JSON），無法檢查評分與配置');
    else {
      const ws = d4.criteria.reduce((s, c) => s + (+c.weight || 0), 0);
      add(ws === 100 ? 'pass' : 'warn', 'Step 4 權重總和', `AI 建議的權重合計 ${ws}${ws === 100 ? '' : '（應為 100）'}`);
      const ids = d4.options.map(o => String(o.id).trim().toUpperCase());
      add(['A', 'B', 'C'].every(x => ids.includes(x)) ? 'pass' : 'warn', 'Step 4 方案', `包含方案 ${ids.join('、')}`);
      const scale = scoreScale(d4);
      const bad = d4.options.filter(o => (o.scores || []).length !== d4.criteria.length || (o.scores || []).some(v => !(+v >= 1 && +v <= scale)));
      add(bad.length ? 'warn' : 'pass', 'Step 4 評分完整性', bad.length ? `方案 ${bad.map(o => o.id).join('、')} 的分數數量或範圍不正確` : `每個方案都有 ${d4.criteria.length} 項評分，都在 1–${scale} 分之間`);
      d4.options.forEach(o => {
        const t = total(o.allocation);
        add(t === 100 ? 'pass' : 'fail', `方案 ${o.id} 配置總和`, `${t} 單位（美洲 ${am(o.allocation)}、中國 ${t - am(o.allocation)}）${t === 100 ? '' : '，應為 100'}`);
      });
      const t = totals(d4, currentWeights(d4));
      const rank = d4.options.map((o, i) => ({ id: o.id, v: t[i] })).sort((a, b) => b.v - a.v);
      bestId = String(rank[0].id).toUpperCase();
      add('info', 'Step 4 加權總分（系統計算）', `${state.weights ? '使用者調整後的權重' : 'AI 建議權重'}：` + rank.map(x => `方案 ${x.id} ${x.v.toFixed(2)}`).join(' ＞ '));
    }
    const r5 = state.results.s5, d5 = r5 && splitJSON(r5.text).data;
    if (!r5) add('fail', 'Step 5 最終決策', 'Step 5 尚未分析');
    else if (!d5 || !d5.allocation) add('fail', 'Step 5 最終配置', '找不到 Step 5 的圖表資料（JSON），無法檢查配置');
    else {
      const t = total(d5.allocation);
      add(t === 100 ? 'pass' : 'fail', 'Step 5 最終配置總和', `${t} 單位（美洲 ${am(d5.allocation)}、中國 ${t - am(d5.allocation)}）${t === 100 ? '' : '，應為 100'}`);
      const rec = String((d5.recommendation || {}).option || '').trim().toUpperCase();
      if (bestId) {
        add(rec.includes(bestId) ? 'pass' : 'warn', '最終建議 vs. Step 4 最高分',
          rec.includes(bestId) ? `Step 5 建議方案 ${rec}，與 Step 4 加權總分最高的方案一致`
            : `Step 5 建議方案 ${rec || '（未標示）'}，但 Step 4 目前權重下最高分是方案 ${bestId}，請確認 Step 5 有說明理由`);
        const o = d4.options.find(x => rec.startsWith(String(x.id).trim().toUpperCase()));
        if (o) {
          const diff = am(d5.allocation) - am(o.allocation);
          add(Math.abs(diff) <= 10 ? 'pass' : 'warn', '最終配置 vs. Step 4 方案配置',
            `美洲比重：Step 4 方案 ${o.id} 為 ${am(o.allocation)}，Step 5 為 ${am(d5.allocation)}（${diff >= 0 ? '+' : ''}${diff}）${Math.abs(diff) > 10 ? '，差距超過 10 單位，請確認有說明調整理由' : ''}`);
        }
      }
    }
    // 前面步驟比後面步驟更新 → 後面步驟可能沒有用到最新內容
    const main = C.steps.filter(s => !s.extra);
    main.forEach((s, i) => {
      const r = state.results[s.id];
      if (!r) return;
      const newer = main.slice(0, i).filter(p => state.results[p.id] && resTime(state.results[p.id]) > r.time);
      if (newer.length) add('warn', `Step ${s.no} 是否使用最新內容`, `Step ${newer.map(p => p.no).join('、')} 在 Step ${s.no} 之後有修改或重跑，Step ${s.no} 建議重新分析`);
    });
    return out;
  }
  function sysChecksHTML() {
    const list = sysChecks();
    return `<div class="viz-box"><h3>系統自動檢查（程式計算，不經過 AI）</h3>
      <ul class="sys-checks">${list.map(c => `<li class="sc-${c.ok}"><span class="sc-ic">${{ pass: '✓', warn: '!', fail: '✗', info: 'i' }[c.ok]}</span><b>${esc(c.item)}</b><span>${esc(c.note)}</span></li>`).join('')}</ul>
      <p class="hint">這些項目由程式直接計算，數字是精確的；執行驗算時也會一併交給 AI 參考。</p></div>`;
  }

  /* ---------------- 圖表 ---------------- */
  function renderViz(type, data) {
    const el = $('#viz');
    if (type === 'kpi' && Array.isArray(data.kpis)) {
      el.innerHTML = `<div class="kpi-grid">${data.kpis.map(k => `
        <div class="kpi ${esc(k.trend)}">
          <div class="kpi-label">${esc(k.label)}</div>
          <div class="kpi-value">${esc(k.value)}<span class="kpi-arrow">${k.trend === 'up' ? '▲' : k.trend === 'down' ? '▼' : '■'}</span></div>
          <div class="kpi-note">${esc(k.note)}</div>
        </div>`).join('')}</div>`;
    }
    if (type === 'forces' && Array.isArray(data.forces)) {
      el.innerHTML = `<div class="viz-box"><h3>五力競爭強度比較（1–5，越高壓力越大）</h3><div class="chart-wrap radar"><canvas id="forceChart"></canvas></div></div>`;
      charts.push(new Chart($('#forceChart'), {
        type: 'radar',
        data: {
          labels: data.forces.map(f => f.name),
          datasets: ['americas', 'china'].map(k => ({
            label: MARKET[k].label + '市場', data: data.forces.map(f => +f[k] || 0),
            borderColor: MARKET[k].color, backgroundColor: MARKET[k].color + '22', pointBackgroundColor: MARKET[k].color
          }))
        },
        options: { maintainAspectRatio: false, scales: { r: { min: 0, max: 5, ticks: { stepSize: 1 } } }, plugins: { legend: { position: 'bottom' } } }
      }));
    }
    if (type === 'scores' && Array.isArray(data.criteria) && Array.isArray(data.options)) renderScores(el, data);
    if (type === 'final' && data.allocation) {
      const r = data.recommendation || {};
      el.innerHTML = `
        <div class="final-rec">
          <div class="eyebrow">AI 最終建議</div>
          <div class="final-opt">方案 ${esc(r.option || '—')}</div>
          <div class="final-label">${esc(r.label || '')}</div>
          ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
        </div>
        <div class="viz-box"><h3>最終資源配置矩陣（100 個假設性資源單位）</h3>${allocMatrix(data.allocation)}</div>`;
    }
    if (type === 'audit') {
      const tone = r => r === '一致' || r === '合理' ? 'ok' : r === '不一致' || r === '不合理' ? 'bad' : 'mid';
      const checks = Array.isArray(data.checks) ? data.checks : [];
      const fixes = Array.isArray(data.fixes) ? data.fixes : [];
      const cnt = r => checks.filter(c => c.result === r).length;
      el.innerHTML = `
        <div class="final-rec audit-${tone(data.verdict)}">
          <div class="eyebrow">AI 驗算判定</div>
          <div class="final-opt">${esc(data.verdict || '—')}</div>
          ${data.summary ? `<p>${esc(data.summary)}</p>` : ''}
          ${checks.length ? `<div class="audit-count"><span class="pill ok">一致 ${cnt('一致')}</span><span class="pill bad">不一致 ${cnt('不一致')}</span><span class="pill mid">找不到出處 ${cnt('找不到出處')}</span></div>` : ''}
        </div>
        ${checks.length ? `<div class="viz-box"><h3>關鍵數字查核</h3><div class="tbl-wrap"><table class="tbl audit-tbl">
          <thead><tr><th>數字</th><th>步驟</th><th>分析中</th><th>資料中</th><th>出處</th><th>結果</th></tr></thead>
          <tbody>${checks.map(c => `<tr class="r-${tone(c.result)}"><td>${esc(c.item)}</td><td>${esc(c.step)}</td><td>${esc(c.claimed)}</td><td>${esc(c.source_value)}</td><td>${esc(c.source)}</td><td><b>${esc(c.result)}</b></td></tr>`).join('')}</tbody>
        </table></div></div>` : ''}
        ${fixes.length ? `<div class="viz-box"><h3>必須修正的項目</h3><ol class="fix-list">${fixes.map(f => `<li><b>${esc(f.step)}</b>：${esc(f.issue)}<br><span class="hint">建議：${esc(f.suggestion)}</span></li>`).join('')}</ol>
          <p class="hint">可以到該步驟用「與 AI 討論」或「編輯結果」修正，再依序重跑後面的步驟。</p></div>` : ''}`;
    }
  }

  /* 「市場 × 資源面向」配置矩陣：allocation = { americas:{store,product,brand,channel}, china:{...} } */
  const FUNCS = [['store', '門市布局'], ['product', '產品開發'], ['brand', '品牌行銷'], ['channel', '通路發展']];
  function allocMatrix(a) {
    if (!a || typeof a.americas !== 'object' || typeof a.china !== 'object') return '<p class="hint">AI 沒有提供配置矩陣資料。</p>';
    const v = (m, k) => +(a[m] || {})[k] || 0;
    const sum = m => FUNCS.reduce((s, [k]) => s + v(m, k), 0);
    const am = sum('americas'), cn = sum('china'), tot = am + cn || 1;
    const max = Math.max(1, ...FUNCS.flatMap(([k]) => [v('americas', k), v('china', k)]));
    const cell = (x, m) => `<td><span class="heat" style="background:${MARKET[m].color}${Math.round(20 + (x / max) * 200).toString(16).padStart(2, '0')};color:${x / max > .55 ? '#fff' : 'inherit'}">${x}</span></td>`;
    return `
      <div class="alloc-bar">
        <span style="width:${am / tot * 100}%;background:${MARKET.americas.color}">美洲 ${am}</span>
        <span style="width:${cn / tot * 100}%;background:${MARKET.china.color}">中國 ${cn}</span>
      </div>
      <table class="tbl alloc-tbl">
        <thead><tr><th>資源面向</th><th>美洲</th><th>中國</th><th>合計</th></tr></thead>
        <tbody>${FUNCS.map(([k, l]) => `<tr><td>${l}</td>${cell(v('americas', k), 'americas')}${cell(v('china', k), 'china')}<td><b>${v('americas', k) + v('china', k)}</b></td></tr>`).join('')}
          <tr class="tot"><td>合計</td><td>${am}</td><td>${cn}</td><td>${am + cn}</td></tr>
        </tbody>
      </table>`;
  }

  function scoreScale(data) {
    const all = data.options.flatMap(o => o.scores || []).map(Number).filter(n => !isNaN(n));
    return Math.max(0, ...all) > 5 ? 10 : 5;
  }

  function currentWeights(data) {
    const def = data.criteria.map(c => +c.weight || 0);
    return state.weights && state.weights.length === def.length ? state.weights : def;
  }
  function totals(data, w) {
    const sum = w.reduce((a, b) => a + b, 0) || 1;
    return data.options.map(o => data.criteria.reduce((a, c, i) => a + (+((o.scores || [])[i]) || 0) * w[i], 0) / sum);
  }

  function renderScores(el, data) {
    const w = currentWeights(data);
    const crit = data.criteria, opts = data.options;
    const scale = scoreScale(data);
    el.innerHTML = `
      <div class="viz-grid">
        <div class="viz-box">
          <h3>MCDA 評估指標權重 <button class="btn ghost sm" data-act="reset-weights">還原 AI 建議</button></h3>
          ${crit.map((c, i) => `
            <label class="slider-row">
              <span class="sl-name">${esc(c.name)}<small>${esc(c.desc || '')}</small></span>
              <input type="range" min="0" max="50" value="${w[i]}" data-wi="${i}">
              <span class="sl-val" id="wv${i}">${w[i]}</span>
            </label>`).join('')}
          <p class="hint">拖動滑桿調整各指標的重要性，右側分數會即時更新；調整後的權重也會帶入 Step 5。</p>
        </div>
        <div class="viz-box">
          <h3>方案加權總分（滿分 ${scale}）</h3>
          <div class="chart-wrap"><canvas id="scoreChart"></canvas></div>
          <div class="winner" id="winner"></div>
        </div>
      </div>
      <div class="viz-box">
        <h3>各方案評分明細（1–${scale} 分，越高對企業越有利）</h3>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>評估指標</th><th>權重</th>${opts.map((o, i) => `<th style="color:${OPTION_COLORS[i]}">方案 ${esc(o.id)}</th>`).join('')}</tr></thead>
          <tbody>${crit.map((c, i) => `<tr><td>${esc(c.name)}</td><td id="wt${i}">${w[i]}</td>${opts.map(o => `<td>${esc((o.scores || [])[i])}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="viz-box">
        <h3>各方案「市場 × 資源面向」配置矩陣（100 個假設性資源單位）</h3>
        <div class="alloc-grid">${opts.map((o, i) => `
          <div class="alloc">
            <div class="alloc-head"><b style="color:${OPTION_COLORS[i]}">方案 ${esc(o.id)}</b><span>${esc(o.name)}</span></div>
            ${o.summary ? `<div class="hint">${esc(o.summary)}</div>` : ''}
            ${allocMatrix(o.allocation)}
          </div>`).join('')}
        </div>
      </div>`;
    const t = totals(data, w);
    charts.push(new Chart($('#scoreChart'), {
      type: 'bar',
      data: {
        labels: opts.map(o => `方案 ${o.id}`),
        datasets: [{ data: t.map(v => +v.toFixed(2)), backgroundColor: opts.map((o, i) => OPTION_COLORS[i]), borderRadius: 6 }]
      },
      options: { maintainAspectRatio: false, indexAxis: 'y', scales: { x: { min: 0, max: scale } }, plugins: { legend: { display: false } } }
    }));
    updateWinner(data, t);
  }

  function updateWinner(data, t) {
    const best = t.indexOf(Math.max(...t));
    const o = data.options[best];
    $('#winner').innerHTML = `目前權重下最佳方案：<b style="color:${OPTION_COLORS[best]}">方案 ${esc(o.id)} ${esc(o.name)}</b>（${t[best].toFixed(2)} 分）`;
  }

  function onWeightInput(input) {
    const res = state.results.s4;
    const data = res && splitJSON(res.text).data;
    if (!data) return;
    const w = currentWeights(data).slice();
    const i = +input.dataset.wi;
    w[i] = +input.value;
    state.weights = w;
    save();
    $('#wv' + i).textContent = w[i];
    $('#wt' + i).textContent = w[i];
    const t = totals(data, w);
    const ch = charts.find(c => c.canvas.id === 'scoreChart');
    if (ch) { ch.data.datasets[0].data = t.map(v => +v.toFixed(2)); ch.update(); }
    updateWinner(data, t);
  }

  function weightsSummary() {
    const res = state.results.s4;
    const data = res && splitJSON(res.text).data;
    if (!data || !data.criteria || !data.options) return '';
    const w = currentWeights(data);
    const t = totals(data, w);
    const changed = !!state.weights;
    return `# Step 4 評估模型（${changed ? '使用者已手動調整權重' : 'AI 建議權重'}）\n` +
      data.criteria.map((c, i) => `- ${c.name}：權重 ${w[i]}${changed ? `（AI 原建議 ${c.weight}）` : ''}`).join('\n') + '\n' +
      data.options.map((o, i) => `- 方案 ${o.id} ${o.name}：加權總分 ${t[i].toFixed(2)} / ${scoreScale(data)}`).join('\n') +
      (changed ? '\n請在建議中說明：依使用者調整後的權重，結論是否與 AI 原建議不同。' : '');
  }

  /* ---------------- 報告頁 ---------------- */
  function buildMarkdown() {
    const lines = [`# ${C.title}`, `## ${C.subtitle}`, '', `**核心策略議題：** ${C.coreQuestion}`, '', `產出時間：${new Date().toLocaleString('zh-TW')}`, ''];
    for (const s of C.steps) {
      const r = state.results[s.id];
      lines.push(`---`, '', `# Step ${s.no}　${s.title}${r && r.edited ? `（${STEP_DONE_LABEL(r)}）` : ''}`, '');
      lines.push(r ? tidy(splitJSON(r.text).body).trim() : '（尚未分析）', '');
      if (s.id === 's4' && r) { const w = weightsSummary(); if (w) lines.push(w.replace(/^# /, '### '), ''); }
    }
    return lines.join('\n');
  }

  function renderReport() {
    const done = C.steps.filter(s => state.results[s.id]).length;
    return `<section class="page report">
      <div class="step-head no-print">
        <div class="eyebrow">REPORT</div>
        <h1>完整分析報告</h1>
        <p class="lead">彙整 Step 1–${C.steps.length} 的 AI 分析結果（已完成 ${done} / ${C.steps.length} 步），可以下載成 Markdown，或列印、另存成 PDF。</p>
        <div class="run-row">
          <button class="btn primary" data-act="download-md">⬇ 下載 Markdown</button>
          <button class="btn" data-act="print">🖨 列印 / 存成 PDF</button>
        </div>
      </div>
      <article class="card report-body">
        <div class="report-cover">
          <div class="eyebrow">AI 戰略分析與決策報告</div>
          <h1>${esc(C.subtitle)}</h1>
          <p>${esc(C.coreQuestion)}</p>
        </div>
        ${C.steps.map(s => {
          const r = state.results[s.id];
          return `<section class="report-sec"><div class="eyebrow">STEP ${s.no}${r && r.edited ? ' · ' + STEP_DONE_LABEL(r) : ''}</div><h2>${esc(s.title)}</h2>
            <div class="md">${r ? md(splitJSON(r.text).body) + (s.id === 's4' ? md(weightsSummary().replace(/^# /, '### ')) : '') : '<p class="empty">尚未分析</p>'}</div></section>`;
        }).join('')}
      </article>
    </section>`;
  }

  /* ---------------- 設定 ---------------- */
  function openSettings() {
    const s = state.settings;
    $('#modal').innerHTML = `<div class="modal-card">
      <div class="card-head"><h2>系統設定</h2><button class="icon-btn" data-act="close-modal">✕</button></div>
      <div class="field"><span>Google Gemini API 金鑰（可放多組，額度用完會自動切換到下一組）</span>
        <div id="keyRows">${(s.apiKeys.length ? s.apiKeys : [{ label: '', key: '' }]).map(keyRowHTML).join('')}</div>
        <div class="row key-actions">
          <button class="btn ghost sm" data-act="add-key">＋ 新增一組</button>
          <button class="btn ghost sm" data-act="test-keys">檢查金鑰是否有效</button>
          <label class="check sm"><input type="checkbox" data-act="toggle-key"> 顯示金鑰</label>
        </div>
        <small>到 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a> 免費申請。免費額度是「每個 Google 帳號的專案」各自計算，<b>每組金鑰請用不同的 Google 帳號申請</b>，否則會共用同一份額度。<br>
        金鑰只會儲存在這台電腦的瀏覽器中。輸入 <code>demo</code> 可以用示範資料測試介面。</small>
      </div>
      <label class="field"><span>AI 模型</span>
        <div class="row"><select class="input" id="setModel"><option value="${esc(s.model)}">${esc(s.model)}</option></select>
        <button class="btn ghost sm" data-act="load-models">讀取可用模型</button></div>
        <small>正式分析建議用 Flash 系列；測試時改用 Flash-Lite（免費額度多很多，且與 Flash 分開計算）。</small>
      </label>
      <label class="check"><input type="checkbox" id="setSearch" ${s.search ? 'checked' : ''}> 允許 AI 使用 Google 搜尋補充最新資料（會列出參考來源）</label>
      <small class="hint">委託方的指令要求以使用者提供的資料為主，一般請保持關閉。</small>
      <label class="field"><span>創意程度（temperature）：<b id="tempVal">${s.temperature}</b></span>
        <input type="range" id="setTemp" min="0" max="1" step="0.1" value="${s.temperature}">
        <small>數值越低越保守穩定，越高越有創意。</small>
      </label>
      <div class="modal-foot">
        <button class="btn ghost danger" data-act="clear-all">清除所有資料</button>
        <button class="btn primary" data-act="save-settings">儲存</button>
      </div></div>`;
    $('#modal').hidden = false;
  }

  function keyRowHTML(k) {
    const st = k.key ? keyStatusText(k, state.settings.model) : '';
    return `<div class="key-row">
      <input class="input key-label" value="${esc(k.label)}" placeholder="名稱（例如組員姓名）">
      <input class="input key-val" type="password" value="${esc(k.key)}" placeholder="API 金鑰" autocomplete="off">
      <button class="icon-btn" data-act="del-key" title="刪除這組">✕</button>
      <div class="key-st ${st ? 'bad' : ''}">${esc(st)}</div>
    </div>`;
  }
  const readKeyRows = () => [...document.querySelectorAll('#keyRows .key-row')]
    .map(r => ({ label: $('.key-label', r).value.trim(), key: $('.key-val', r).value.trim() }))
    .filter(k => k.key);

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    if (!el) {
      if (e.target.id === 'modal') $('#modal').hidden = true;
      return;
    }
    const act = el.dataset.act;
    const step = stepById(el.dataset.step || currentPage);
    switch (act) {
      case 'toggle-menu': document.body.classList.toggle('menu-open'); break;
      case 'open-settings': e.preventDefault(); openSettings(); break;
      case 'close-modal': $('#modal').hidden = true; break;
      case 'toggle-key':
        document.querySelectorAll('.key-val').forEach(i => { i.type = el.checked ? 'text' : 'password'; });
        break;
      case 'add-key': {
        $('#keyRows').insertAdjacentHTML('beforeend', keyRowHTML({ label: '', key: '' }));
        const rows = document.querySelectorAll('#keyRows .key-row');
        $('.key-label', rows[rows.length - 1]).focus();
        break;
      }
      case 'del-key': {
        el.closest('.key-row').remove();
        if (!document.querySelector('#keyRows .key-row')) $('#keyRows').innerHTML = keyRowHTML({ label: '', key: '' });
        break;
      }
      case 'test-keys': {
        const rows = [...document.querySelectorAll('#keyRows .key-row')].filter(r => $('.key-val', r).value.trim());
        if (!rows.length) return toast('請先輸入金鑰');
        el.disabled = true;
        await Promise.all(rows.map(async r => {
          const key = $('.key-val', r).value.trim(), st = $('.key-st', r);
          if (key.toLowerCase().startsWith('demo')) { st.textContent = '示範金鑰'; st.className = 'key-st'; return; }
          st.textContent = '檢查中…'; st.className = 'key-st';
          try { await AI.listModels(key); st.textContent = '✓ 金鑰有效'; st.className = 'key-st good'; }
          catch (err) { st.textContent = '✗ ' + err.message; st.className = 'key-st bad'; }
        }));
        el.disabled = false;
        toast('檢查完成（這只確認金鑰有效，不會消耗分析額度）');
        break;
      }
      case 'load-models': {
        const k = readKeyRows().find(x => !x.key.toLowerCase().startsWith('demo'));
        if (!k) return toast('請先輸入真實的 API 金鑰');
        const key = k.key;
        el.disabled = true; el.textContent = '讀取中…';
        try {
          const models = await AI.listModels(key);
          const cur = $('#setModel').value;
          $('#setModel').innerHTML = models.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.label)}（${esc(m.id)}）</option>`).join('');
          toast(`找到 ${models.length} 個可用模型`);
        } catch (err) { toast(err.message); }
        el.disabled = false; el.textContent = '讀取可用模型';
        break;
      }
      case 'save-settings':
        state.settings = { apiKeys: readKeyRows(), model: $('#setModel').value, search: $('#setSearch').checked, temperature: +$('#setTemp').value };
        // 儲存時清掉「金鑰無效」的紀錄，讓修正過的金鑰可以重新嘗試；額度紀錄保留
        Object.keys(state.keyStatus).forEach(id => { if (state.keyStatus[id].kind === 'invalid' || state.keyStatus[id].until < Date.now()) delete state.keyStatus[id]; });
        save(); $('#modal').hidden = true; toast(`設定已儲存（${keysList().length} 組金鑰）`); render(); break;
      case 'clear-all':
        if (!confirm('確定要清除所有資料嗎？（API 金鑰、上傳的資料與所有分析結果都會刪除，無法復原）')) return;
        await DB.clear(); localStorage.removeItem(LS_KEY); location.hash = '#/overview'; location.reload(); break;
      case 'add-paste': {
        const title = $('#pasteTitle').value.trim() || '貼上的文字資料';
        const text = $('#pasteText').value.trim();
        if (!text) return toast('請先貼上文字內容');
        await DB.put({ id: Date.now() + '-p', name: title, kind: 'text', size: new Blob([text]).size, enabled: true, data: text });
        files = await DB.all(); toast('已加入資料庫'); render(); break;
      }
      case 'toggle-file': {
        const f = files.find(x => x.id === el.dataset.id);
        if (f) { f.enabled = el.checked; await DB.put(f); render(); }
        break;
      }
      case 'del-file': {
        const f = files.find(x => x.id === el.dataset.id);
        if (f && confirm(`確定刪除「${f.name}」？`)) { await DB.del(f.id); files = await DB.all(); render(); }
        break;
      }
      case 'reload-pack':
        if (!confirm('重新載入內建資料？內建檔案會恢復成原始內容並全部啟用（自行上傳的資料不受影響）。')) return;
        await loadPack(true); toast('已重新載入內建資料'); render(); break;
      case 'view-file': {
        const f = files.find(x => x.id === el.dataset.id);
        if (!f) return;
        $('#modal').innerHTML = `<div class="modal-card wide">
          <div class="card-head"><h2>${esc(f.name)}</h2><button class="icon-btn" data-act="close-modal">✕</button></div>
          <p class="hint">${esc(catLabel(f.cat))} · ${fmtSize(f.size)}${f.desc ? ' · ' + esc(f.desc) : ''}</p>
          <pre class="file-preview">${esc(f.data)}</pre></div>`;
        $('#modal').hidden = false;
        break;
      }
      case 'reset-prompt': delete state.prompts[step.id]; save(); render(); toast('已還原預設指令'); break;
      case 'run': runStep(step); break;
      case 'stop': if (running) running.controller.abort(); break;
      case 'copy':
        navigator.clipboard.writeText(splitJSON(state.results[step.id].text).body).then(() => toast('已複製到剪貼簿'));
        break;
      case 'reset-weights': state.weights = null; save(); render(); break;
      case 'edit-result': openEditor(step); break;
      case 'save-edit': saveEditor(step); break;
      case 'cancel-edit': render(); break;
      case 'revert-original': {
        const r = state.results[step.id];
        if (!r || r.original == null || !confirm('還原成 AI 原始版本？目前修改過的內容會被取代。')) return;
        applyRevision(step, r.original, null);
        delete r.original; delete r.edited; save();
        render(); toast('已還原 AI 原始版本'); break;
      }
      case 'chat-send': runChat(step, $('#chatBox').value); break;
      case 'chat-quick': runChat(step, el.dataset.q); break;
      case 'chat-adopt': adoptRevision(step, +el.dataset.i); break;
      case 'chat-clear':
        if (!confirm('清除這一步的討論紀錄？（已採用的修訂會保留在結果中）')) return;
        delete state.chats[step.id]; save(); render(); break;
      case 'download-md': {
        const blob = new Blob([buildMarkdown()], { type: 'text/markdown;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Lululemon-AI戰略分析報告-${new Date().toISOString().slice(0, 10)}.md`;
        a.click(); URL.revokeObjectURL(a.href); break;
      }
      case 'print': window.print(); break;
    }
  });

  document.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'promptBox') { state.prompts[t.dataset.step] = t.value; save(); }
    else if (t.dataset.wi != null) onWeightInput(t);
    else if (t.id === 'setTemp') $('#tempVal').textContent = t.value;
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'fileInput') addFiles([...e.target.files]);
    else if (e.target.dataset.act === 'set-cat') {
      const f = files.find(x => x.id === e.target.dataset.id);
      if (f) { f.cat = +e.target.value; DB.put(f).then(render); }
    }
  });
  document.addEventListener('dragover', e => {
    const dz = e.target.closest && e.target.closest('#dropzone');
    if (dz) { e.preventDefault(); dz.classList.add('over'); }
  });
  document.addEventListener('dragleave', e => {
    const dz = e.target.closest && e.target.closest('#dropzone');
    if (dz) dz.classList.remove('over');
  });
  document.addEventListener('drop', e => {
    const dz = e.target.closest && e.target.closest('#dropzone');
    if (dz) { e.preventDefault(); dz.classList.remove('over'); addFiles([...e.dataTransfer.files]); }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $('#modal').hidden = true;
    if (e.target.id === 'chatBox' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runChat(stepById(currentPage), e.target.value); }
  });

  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', e => { if (running) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------------- 啟動 ---------------- */
  marked.setOptions({ gfm: true, breaks: false });
  DB.all().then(async f => {
    files = f || [];
    try { if (await loadPack()) toast('已載入內建資料包'); } catch (e) { toast('內建資料載入失敗：' + e.message); }
    route();
  }).catch(() => { files = []; route(); toast('瀏覽器不支援本機資料庫，無法儲存上傳的檔案'); });
})();
