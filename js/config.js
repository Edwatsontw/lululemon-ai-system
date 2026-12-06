/* =========================================================
 * 系統設定
 * 分析指令（Prompt）本身在 js/prompts.js，由委託方的 Google 文件匯入。
 * 這個檔案管理頁面文字、步驟資訊與圖表格式。
 * ========================================================= */
(() => {
  const P = window.CLIENT_PROMPTS;

  window.SYSTEM_CONFIG = {
    title: 'Lululemon AI 戰略決策系統',
    subtitle: '美洲市場復甦 vs. 中國市場擴張：成長資源配置決策',
    defaultModel: 'gemini-3.5-flash',

    coreQuestion:
      'Lululemon 應如何在美洲市場復甦與中國市場擴張之間配置資源，以兼顧短期營運表現與長期競爭優勢？',
    subQuestions: [
      { tag: '美洲市場復甦', text: 'Lululemon 應優先改善哪些市場競爭力與營運問題，才能重新帶動核心市場成長？' },
      { tag: '中國市場擴張', text: '中國市場未來是否仍有足夠的成長潛力，值得企業持續增加投資？' },
      { tag: '資源配置決策', text: '在不同市場發展情境下，應如何決定兩大市場的資源配置比例及投資優先順序？' }
    ],
    scope: ['門市布局', '產品開發', '品牌行銷', '通路發展'],

    /* 資料類別：對應委託方 Drive 的五個資料夾。每一步只送出 cats 列出的類別（依各步驟提示詞的「輸入資料」）。
     * 使用者自己上傳、未指定類別的資料（類別 0）每一步都會送出。 */
    dataCategories: [
      { id: 1, label: '財務與營運資料' },
      { id: 2, label: '市場與消費者資料' },
      { id: 3, label: '競爭環境資料' },
      { id: 4, label: '企業資源資料' },
      { id: 5, label: '未來市場情境' }
    ],

    /* 系統總指令 = 委託方的總指令 + 輸出格式補充 */
    systemInstruction: P.system + `

【輸出格式補充】
- 一律使用繁體中文回答，包括開頭第一句（專有名詞與財務術語可附英文）。
- 使用 Markdown 排版：以 ## 作為各段落（A、B、C…）標題，多用條列與 Markdown 表格整理比較內容。不要用文字框線（┌─┐ 等符號）畫圖或畫矩陣，改用 Markdown 表格。
- 引用使用者提供的資料時，註明資料來源與資料期間。來源寫法只能是「檔案名稱」或檔案內已有的來源編號（例如 S02、S06）；不要自創編號，也不要把檔案內的段落序號（如【15】）當成來源編號；引用這類段落時寫成「檔案名稱＋段落」，例如「2026 Q2 財務補充資料【15】」。
- 同一個數字要對應到它真正出自的檔案；不確定出處時寫「出處待確認」，不要猜。
- 資料中沒有的事實（例如沒有提供的競爭者數據）不得當作資料事實陳述；若要推論，須標明為推論或假設。`,

    steps: [
      {
        id: 's1', no: 1,
        title: '企業與市場現況診斷',
        short: '現況診斷',
        goal: '從使用者提供的資料中分析全球營運概況、美洲與中國市場差異，找出三至五項核心策略問題，並初步診斷四大資源面向的需求。',
        tools: ['全球營運概況', '美洲 vs. 中國比較', '策略問題診斷', '資源需求初診'],
        structured: 'kpi',
        cats: [1, 2, 3, 4, 5],
        prompt: P.s1
      },
      {
        id: 's2', no: 2,
        title: '外部環境與內部競爭優勢分析',
        short: '內外部分析',
        goal: '依 Step 1 發現的問題，由 AI 選用一至三項最適合的策略工具，分析外部競爭環境與內部資源，整合出機會、威脅與競爭優勢。',
        tools: ['PESTEL', "Porter's Five Forces", 'Value Chain', 'VRIO', 'SWOT／TOWS'],
        structured: 'forces',
        optionalViz: true,
        cats: [1, 2, 3, 4],
        prompt: P.s2
      },
      {
        id: 's3', no: 3,
        title: '競爭定位與主題式創新方案',
        short: '定位與創新',
        goal: '比較兩大市場的主要競爭者，找出消費者需求缺口，提出至少兩項主題式創新計畫（Theme-based Innovation Programs）並評估可行性。',
        tools: ['競爭者比較', '競爭定位', '需求缺口分析', 'Theme-based Innovation'],
        structured: null,
        cats: [2, 3, 4],
        prompt: P.s3
      },
      {
        id: 's4', no: 4,
        title: '情境模擬與資源配置方案評估',
        short: '情境模擬',
        goal: '建立方案 A／B／C 與「市場 × 資源面向」配置矩陣，以多準則決策分析（MCDA）評分，並進行情境模擬與敏感度分析；權重可手動調整。',
        tools: ['方案 A／B／C', '配置矩陣', 'MCDA', '情境模擬', '敏感度分析'],
        structured: 'scores',
        cats: [1, 2, 3, 4, 5],
        prompt: P.s4
      },
      {
        id: 's5', no: 5,
        title: '決策建議與未來策略預測',
        short: '決策建議',
        goal: '整合前四步提出最終方案與資源配置矩陣、三年執行計畫、KPI、風險調整機制，以及可供日後驗證的策略預測。',
        tools: ['最終決策', '配置矩陣', '三年執行計畫', 'KPI', '策略預測'],
        structured: 'final',
        cats: [1, 2],
        prompt: P.s5
      }
    ],

    /* 需要畫圖的步驟，系統會自動在 prompt 後面加上這些格式要求（一般不需要修改） */
    formats: {
      kpi: [
        '【系統輸出格式要求】',
        '在回答的最後，附上一個 JSON 程式碼區塊（以 ```json 開頭），列出 4–8 個最關鍵的指標，供系統繪製指標卡片，格式如下：',
        '```json',
        '{"kpis":[{"label":"美洲營收年增率","value":"-8%","trend":"down","note":"2026 Q2 財報"}]}',
        '```',
        'trend 只能是 up、down 或 flat。JSON 只放使用者資料中找得到的數字，不可編造。'
      ].join('\n'),
      forces: [
        '【系統輸出格式要求】',
        '如果本步驟有選用 Porter 五力分析，請在回答的最後附上一個 JSON 程式碼區塊（以 ```json 開頭），為美洲與中國市場的五種競爭力量打分數，供系統繪製雷達圖：',
        '```json',
        '{"forces":[{"name":"現有競爭者","americas":4,"china":5},{"name":"潛在進入者","americas":3,"china":4},{"name":"替代品威脅","americas":3,"china":3},{"name":"供應商議價力","americas":2,"china":2},{"name":"買方議價力","americas":4,"china":4}]}',
        '```',
        '分數為 1–5 的整數，5 代表競爭壓力最大；上面的數字只是格式範例。如果沒有選用五力分析，就不要附上這個區塊。'
      ].join('\n'),
      scores: [
        '【系統輸出格式要求】',
        '在回答的最後，附上一個 JSON 程式碼區塊（以 ```json 開頭），整理 MCDA 評估與資源配置矩陣，供系統建立互動式評估模型：',
        '```json',
        '{"criteria":[{"name":"市場成長潛力","weight":20,"desc":"一句話說明"}],',
        ' "options":[{"id":"A","name":"Americas First 優先復甦美洲市場","summary":"一句話重點","scores":[4],',
        '   "allocation":{"americas":{"store":15,"product":20,"brand":15,"channel":10},"china":{"store":10,"product":10,"brand":10,"channel":10}}}]}',
        '```',
        '規則：',
        '- criteria 為你採用的全部評估指標，weight 總和為 100。',
        '- options 必須依序包含 A、B、C 三個方案；scores 陣列的順序與 criteria 相同，每項為 1–5 分。',
        '- 分數一律代表「對企業越有利分數越高」：投資成本、市場風險這類指標請反向計分（成本越低、風險越低，分數越高），並在正文中說明。',
        '- allocation 為 100 個假設性資源單位的配置：store 門市布局、product 產品開發、brand 品牌行銷、channel 通路發展；美洲與中國共 8 格，總和為 100。',
        '- 加權總分由系統依 JSON 自動計算（Σ 分數 × 權重 ÷ 100），並顯示在下方圖表中。正文表格的「加權總分」列請填「見系統計算」，不要自行心算，以免正文與圖表的數字不一致；描述方案排名時以各指標的優劣說明即可。',
        '- 上面的數字只是格式範例，請依你的分析填寫。'
      ].join('\n'),
      final: [
        '【系統輸出格式要求】',
        '在回答的最後，附上一個 JSON 程式碼區塊（以 ```json 開頭），整理最終建議與資源配置矩陣，供系統繪製圖表：',
        '```json',
        '{"recommendation":{"option":"C","label":"Selective Balanced Growth 選擇性平衡成長","summary":"一句話說明推薦理由"},',
        ' "allocation":{"americas":{"store":15,"product":20,"brand":15,"channel":10},"china":{"store":10,"product":10,"brand":10,"channel":10}}}',
        '```',
        'allocation 為 100 個假設性資源單位：store 門市布局、product 產品開發、brand 品牌行銷、channel 通路發展；8 格總和為 100。option 若為整合方案，可寫 "A+C" 之類。上面的數字只是格式範例。'
      ].join('\n')
    }
  };
})();
