/* =========================================================
 * AI 連線模組：Google Gemini API（瀏覽器直接呼叫，串流輸出）
 * 金鑰填 demo 時改用內建示範輸出，方便離線測試介面。
 * ========================================================= */
window.AIClient = (() => {
  const BASE = 'https://generativelanguage.googleapis.com/v1beta';
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* 把 API 錯誤分類，讓主程式決定要不要換下一組金鑰
   * kind：quota-day（今日額度用完）、quota-minute（每分鐘上限）、invalid（金鑰無效）、
   *       overloaded（伺服器忙碌）、no-free（此模型免費版不能用）、fatal（換金鑰也沒用） */
  function apiError(status, msg) {
    let kind = 'fatal', text = msg;
    if (/API key not valid|API_KEY_INVALID|API key expired/i.test(msg) || status === 401 || status === 403) {
      kind = 'invalid'; text = 'API 金鑰無效或沒有權限。（' + msg + '）';
    } else if (status === 429 && /limit:\s*0\b/i.test(msg)) {
      kind = 'no-free'; text = '這個模型的免費額度是 0（免費版不能用），請到「設定」改選 Flash 或 Flash-Lite 系列。';
    } else if (status === 429) {
      kind = /PerDay|per day|daily/i.test(msg) ? 'quota-day' : 'quota-minute';
      text = (kind === 'quota-day' ? '今日免費額度已用完。' : '已達每分鐘請求上限。') + '（' + msg + '）';
    } else if (status === 500 || status === 503 || status === 504) {
      kind = 'overloaded'; text = 'Gemini 伺服器暫時忙碌，請稍後再試。（' + msg + '）';
    } else if (status === 404) {
      text = '找不到這個模型，請到「設定」按「讀取可用模型」重新選擇。（' + msg + '）';
    } else if (status === 413 || /too large|exceeds/i.test(msg)) {
      text = '送出的資料太大，請在資料庫中停用部分檔案後再試。（' + msg + '）';
    }
    const e = new Error(text);
    e.status = status; e.kind = kind;
    return e;
  }

  async function stream({ apiKey, model, system, parts, search, temperature, signal, onText, onThought, demoStep, demoText }) {
    const k = apiKey.trim().toLowerCase();
    if (k === 'demo') return demoStream({ demoStep, demoText, onText, signal });
    // 測試自動切換用的假金鑰
    if (k.startsWith('demo-quota')) { await sleep(300); throw apiError(429, 'Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel-FreeTier（示範）'); }
    if (k.startsWith('demo-bad')) { await sleep(300); throw apiError(400, 'API key not valid（示範）'); }

    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      // includeThoughts：AI 思考期間會先傳回思考摘要，畫面可顯示進度，連線也不會長時間閒置
      generationConfig: { temperature, thinkingConfig: { includeThoughts: true } }
    };
    if (search) body.tools = [{ google_search: {} }];

    // 逾時看門狗：太久沒收到任何資料就中斷，交給主程式換下一組金鑰重試
    // （複雜的步驟可能先思考 2–3 分鐘才開始輸出正文，正文開始前給較長的等待時間）
    const FIRST_MS = 240000, IDLE_MS = 90000;
    const ctl = new AbortController();
    let timedOut = false, timer = null;
    const onUserAbort = () => ctl.abort();
    if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', onUserAbort); }
    const arm = ms => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ctl.abort(); }, ms); };
    const timeoutError = () => {
      const e = new Error(`AI 超過 ${Math.round((text ? IDLE_MS : FIRST_MS) / 1000)} 秒沒有回應（這個模型可能暫時塞車）。可以稍後再試，或到「設定」改選其他 Flash 系列模型。`);
      e.status = 0; e.kind = 'overloaded';
      return e;
    };
    let text = '';
    arm(FIRST_MS);
    try {
      return await doStream();
    } catch (e) {
      if (timedOut && e.name === 'AbortError') throw timeoutError();
      throw e;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onUserAbort);
    }

    async function doStream() {
    const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
      body: JSON.stringify(body),
      signal: ctl.signal
    });
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* ignore */ }
      throw apiError(res.status, msg);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', finish = '';
    const sources = new Map();

    const handle = ev => {
      const data = ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
      if (!data) return;
      let j;
      try { j = JSON.parse(data); } catch (e) { return; }
      if (j.promptFeedback && j.promptFeedback.blockReason) throw new Error('AI 拒絕回應（' + j.promptFeedback.blockReason + '）');
      const c = j.candidates && j.candidates[0];
      if (!c) return;
      const ps = (c.content && c.content.parts) || [];
      for (const p of ps) {
        if (!p.text) continue;
        if (p.thought) { if (onThought) onThought(p.text); }
        else text += p.text;
      }
      if (c.finishReason) finish = c.finishReason;
      const chunks = (c.groundingMetadata && c.groundingMetadata.groundingChunks) || [];
      for (const g of chunks) if (g.web && g.web.uri) sources.set(g.web.uri, g.web.title || g.web.uri);
      onText(text);
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      arm(text ? IDLE_MS : FIRST_MS);
      buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
      const events = buf.split('\n\n');
      buf = events.pop();
      events.forEach(handle);
    }
    if (buf.trim()) handle(buf);

    if (!text) throw new Error('AI 沒有回傳內容' + (finish ? '（' + finish + '）' : '') + '，請再試一次。');
    if (finish === 'MAX_TOKENS') text += '\n\n> ⚠️ 輸出已達長度上限，內容可能不完整。';
    return { text, sources: [...sources].map(([uri, title]) => ({ uri, title })) };
    }
  }

  async function listModels(apiKey) {
    const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey.trim() } });
    const j = await res.json();
    if (!res.ok) throw apiError(res.status, (j.error && j.error.message) || 'HTTP ' + res.status);
    return (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name))
      .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }));
  }

  /* ---------------- 示範模式 ---------------- */
  async function demoStream({ demoStep, demoText, onText, signal }) {
    const full = (demoText || DEMO[demoStep] || DEMO.s3).replace(/%%%/g, '```');
    for (let i = 0; i < full.length; i += 8) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      onText(full.slice(0, i + 8));
      await sleep(10);
    }
    return { text: full, sources: [] };
  }

  const NOTE = '> 🧪 **示範輸出**：此內容為離線測試用的假資料，不是真實的 AI 分析。請在「設定」填入 Gemini API 金鑰以取得真實分析。\n\n';

  const DEMO = {
    s1: NOTE + `## 現況總結
Lululemon 正面臨「核心市場失速、海外市場放緩」的雙重壓力：美洲營收年減 8%、可比銷售額年減 12%；中國營收雖成長 4%，可比銷售額卻轉為 -2%。

## 兩大市場比較
| 指標 | 美洲市場 | 中國市場 |
|---|---|---|
| 營收年增率 | -8% | +4% |
| 可比銷售額 | -12% | -2% |
| 主要壓力 | 新品吸引力下降、競品搶市 | 本土品牌競爭、消費降級 |

## 關鍵問題
1. **核心市場產品新鮮度不足**，女性瑜伽褲品類面臨 Alo Yoga、Vuori 夾擊。
2. **中國成長動能放緩**，展店帶動的營收成長無法抵銷單店效率下滑。
3. **資源有限**，兩大市場同時加碼將稀釋投資效果。

%%%json
{"kpis":[{"label":"美洲營收年增率","value":"-8%","trend":"down","note":"2026 Q2（示範）"},{"label":"美洲可比銷售","value":"-12%","trend":"down","note":"2026 Q2（示範）"},{"label":"中國營收年增率","value":"+4%","trend":"up","note":"2026 Q2（示範）"},{"label":"中國可比銷售","value":"-2%","trend":"down","note":"2026 Q2（示範）"}]}
%%%`,
    s2: NOTE + `## 一、PESTEL 分析（節錄）
| 面向 | 美洲市場 | 中國市場 |
|---|---|---|
| 經濟 | 消費力分化，高價品需求趨緩（威脅） | 消費降級、重視性價比（威脅） |
| 社會 | 運動休閒穿搭常態化（機會） | 健身與戶外風潮興起（機會） |
| 政治／法律 | 關稅政策影響成本（威脅） | 地緣政治影響外資品牌好感（威脅） |

## 二、五力分析摘要
美洲現有競爭者強度高，Alo Yoga 與 Vuori 持續搶占高端市場；中國則有安踏、李寧以性價比與在地行銷快速追趕。

## 三、VRIO 摘要
| 資源 | V | R | I | O | 競爭意涵 |
|---|---|---|---|---|---|
| 品牌社群 | ✔ | ✔ | ✔ | ✔ | 持續性競爭優勢 |
| 布料技術 | ✔ | ✔ | ✘ | ✔ | 暫時性競爭優勢 |

## 四、SWOT 小結
- **S**：品牌社群、直營通路、高毛利
- **W**：產品線創新放緩、過度依賴美洲
- **O**：中國健身人口成長、男裝與戶外品類
- **T**：新興品牌競爭、關稅與匯率

%%%json
{"forces":[{"name":"現有競爭者","americas":5,"china":4},{"name":"潛在進入者","americas":4,"china":4},{"name":"替代品威脅","americas":3,"china":3},{"name":"供應商議價力","americas":2,"china":2},{"name":"買方議價力","americas":4,"china":5}]}
%%%`,
    s3: NOTE + `## 一、TOWS 矩陣
| | 機會 O | 威脅 T |
|---|---|---|
| **優勢 S** | SO：以社群活動帶動中國高線城市擴張 | ST：以品牌力推出差異化新品對抗新品牌 |
| **劣勢 W** | WO：發展男裝與戶外品類降低美洲依賴 | WT：精簡低效門市，集中資源 |

## 二、三大方案
- **方案 A：優先復甦美洲市場**：重整產品線、強化會員經濟，短期穩定獲利。
- **方案 B：優先擴張中國市場**：加速展店與在地化行銷，搶占成長窗口。
- **方案 C：選擇性平衡成長**：美洲聚焦產品創新，中國聚焦高效城市與電商。`,
    s4: NOTE + `## 評估準則與情境
依資料判斷，本決策最關鍵的是短期營收修復與長期成長潛力之間的取捨，並以投資風險作為約束條件。

| 情境 | 假設 | A | B | C |
|---|---|---|---|---|
| 樂觀 | 美洲快速復甦、中國穩定成長 | 佳 | 佳 | 最佳 |
| 基準 | 美洲緩慢復甦、中國成長放緩 | 中 | 中 | 佳 |
| 悲觀 | 美洲持續衰退、中國競爭加劇 | 中 | 差 | 中 |

**小結**：方案 C 在多數情境下最穩健；若美洲可比銷售連續兩季轉正，可提高美洲配置比例。

%%%json
{"criteria":[{"name":"短期營收貢獻","weight":20,"desc":"12 個月內對營收的修復效果"},{"name":"長期成長潛力","weight":25,"desc":"3–5 年的市場成長空間"},{"name":"獲利能力","weight":20,"desc":"對毛利率與營業利益率的影響"},{"name":"投資風險","weight":15,"desc":"分數越高代表風險越低"},{"name":"競爭優勢強化","weight":10,"desc":"對品牌與社群優勢的強化程度"},{"name":"執行可行性","weight":10,"desc":"組織與資源能否支撐"}],
 "options":[{"id":"A","name":"Americas First 優先復甦美洲市場","summary":"穩住核心市場與獲利","scores":[4,3,4,4,3,4],"allocation":{"americas":{"store":20,"product":25,"brand":15,"channel":10},"china":{"store":10,"product":5,"brand":10,"channel":5}}},{"id":"B","name":"China Expansion First 優先擴張中國市場","summary":"搶占長期成長窗口","scores":[2,5,3,2,4,3],"allocation":{"americas":{"store":10,"product":10,"brand":10,"channel":5},"china":{"store":25,"product":15,"brand":15,"channel":10}}},{"id":"C","name":"Selective Balanced Growth 選擇性平衡成長","summary":"兼顧修復與成長","scores":[4,4,4,4,4,3],"allocation":{"americas":{"store":10,"product":20,"brand":15,"channel":10},"china":{"store":15,"product":10,"brand":10,"channel":10}}}]}
%%%`,
    s5: NOTE + `## 一、最終建議
建議採用 **方案 C：選擇性平衡成長**，100 個假設性資源單位中，**美洲 55、中國 45**。

## 二、執行路徑圖
| 期間 | 美洲 | 中國 |
|---|---|---|
| 0–12 個月 | 產品線重整、會員經濟 | 聚焦一線城市坪效 |
| 1–3 年 | 男裝與戶外品類擴張 | 電商與社群行銷深化 |
| 3–5 年 | 恢復可比銷售成長 | 評估進入二線城市 |

## 三、給董事會的總結
在資源有限下，Lululemon 應先修復美洲核心市場的產品競爭力，同時以高效率方式維持中國的成長動能，並以可比銷售作為調整配置的觸發指標。

%%%json
{"recommendation":{"option":"C","label":"Selective Balanced Growth 選擇性平衡成長","summary":"在多數情境下最穩健，兼顧美洲修復與中國成長"},
 "allocation":{"americas":{"store":10,"product":20,"brand":12,"channel":13},"china":{"store":15,"product":10,"brand":10,"channel":10}}}
%%%`,
    s6: NOTE + `## 一、關鍵數字查核（節錄）
| 數字內容 | 步驟 | 分析中 | 資料中 | 出處 | 結果 |
|---|---|---|---|---|---|
| 美洲營收年增率 | Step 5 | -8% | -8% | 2026 Q2 財務補充資料（示範） | 一致 |
| 中國可比銷售 | Step 1 | -2% | 資料未提供 | — | 找不到出處 |

## 二、成本與資源可行性
示範內容：最終配置在公司資本支出範圍內，但缺少各市場分開的投資金額，無法精確換算。

## 六、總結判定
**大致合理但需修正**：Step 5 應補充中國可比銷售數字的出處。

%%%json
{"verdict":"大致合理但需修正","summary":"決策方向與資料大致一致，但有一個數字找不到出處（示範）",
 "checks":[{"item":"美洲營收年增率","step":"Step 5","claimed":"-8%","source_value":"-8%","source":"2026 Q2 財務補充資料（示範）","result":"一致"},{"item":"中國可比銷售","step":"Step 1","claimed":"-2%","source_value":"資料未提供","source":"—","result":"找不到出處"},{"item":"中國營收年增率","step":"Step 5","claimed":"+6%","source_value":"+4%","source":"2026 Q2 財務補充資料（示範）","result":"不一致"}],
 "fixes":[{"step":"Step 5","issue":"中國營收年增率寫成 +6%，資料為 +4%","suggestion":"改成 +4% 並檢查相關推論"}]}
%%%`
  };

  return { stream, listModels };
})();
