// shared/api.js — q.html／p.html 共用資料存取
// 對照 TASKS-batch3.md「介面約定」：
//   GET /api/q/:token               -> QuoteAPI.getQuote(token)
//   GET /api/q/:token/product/:檔名  -> QuoteAPI.getProduct(token, fileName)
// 404（撤回或不存在）一律 reject 並帶 {status:404}，由頁面顯示「此報價已失效，請聯絡業務」。
//
// ?mock=1 時改讀本機 ../data/products/ 真實產品 JSON 拼出一組假報價，
// 方便在對話 A（Worker／gas-backend）完成前先做畫面（CLAUDE.md 分批3 對話B 第2點）。
//
// 2026-12-13 對照 pharmacy-smart-board/worker.js 的 handleQuotePublic() 修正兩點：
// 1. 這兩個端點的實際回應是「原本約定的物件 + 多一個 ok:true 的同層欄位」（例如
//    `{ ok:true, 店名, 報價單號, 日期, 整張備註, 品項 }`），不是像 /api/quote/products 等
//    端點那樣把資料包進另一層 key（如 `.products`）。所以不用解一層巢狀，data.店名／
//    data.品項 這樣直接讀就對了，原本的讀法沒有錯；錯的是下面第 2 點。
// 2. 原本 API_BASE 留空字串＝用相對路徑 fetch `/api/q/...`，但 q.html／p.html 實際跑在
//    GitHub Pages（跟 Worker 不同網域），相對路徑會打到 GitHub Pages 自己身上而不是
//    Worker，一定要打 Worker 的完整網址。改成跟 web/api.js 一樣的 workerBase() 判斷法。
//    同理，報價項目裡的 `產品圖片`（worker.js 回的是相對路徑 `/product-photo/xxx.jpg`，
//    要接在 Worker origin 後面，不是頁面自己的 origin）也要用同一個 base 組成絕對網址，
//    見 QuoteAPI.resolveUrl()。
// 3. 用 __TEST__ 測試報價實測發現：`日期` 欄位實際是 Google Sheets gviz 格式字串
//    （例：`Date(2026,11,13,1,0,2)`，月份 0-indexed），不是 SPEC 寫的 `YYYY/MM/DD`。
//    原本直接把 quote.日期 塞進浮水印文字，會整串原始字串印出來（「僅供 XX 參考
//    Date(2026,11,13,1,0,2)」）。跟 web/api.js 的 parseApiDate() 用同一招，在
//    getQuote() 回傳前就轉成 `YYYY/MM/DD`，頁面不用改。

(function () {
  'use strict';

  const qs = new URLSearchParams(location.search);
  const isMock = qs.get('mock') === '1';

  const PRODUCT_DETAIL_DIR = '../data/products/';

  function workerBase() {
    try {
      if (window.SR_WORKER_URL) return window.SR_WORKER_URL;
      if (['localhost', '127.0.0.1', ''].includes(location.hostname)) return 'http://127.0.0.1:8787';
    } catch (e) { /* 取不到 location 就用預設值 */ }
    return 'https://still-meadow-0efd.bh06211301.workers.dev';
  }

  function notFound() {
    return Object.assign(new Error('404'), { status: 404 });
  }

  // Google Sheets gviz 日期字串："Date(2026,11,13,1,0,2)"（月份 0-indexed，跟 JS Date
  // 建構子一致）-> "2026/12/13"。不是這個格式（例：mock 資料已經是 YYYY/MM/DD）就原樣回傳。
  function formatApiDate(v) {
    if (!v) return v;
    const m = String(v).match(/^Date\((\d+),(\d+),(\d+)/);
    if (!m) return v;
    const d = new Date(Number(m[1]), Number(m[2]), Number(m[3]));
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}/${mm}/${dd}`;
  }

  // 搭贈字串「10+1」-> {買量:10,贈量:1}；空白／其他 -> {買量:1,贈量:0}（無搭贈）
  function parseGift(giftStr) {
    const m = String(giftStr || '').trim().match(/^(\d+)\s*\+\s*(\d+)$/);
    if (!m) return { buy: 1, gift: 0 };
    return { buy: parseInt(m[1], 10), gift: parseInt(m[2], 10) };
  }

  // 毛利%（2026-12-16 使用者確認，fix8）：(建議售價 − 報價單價) ÷ 建議售價 × 100，四捨五入到整數。
  // 一定要用報價單價算，不可用搭贈折算的實際成本；實際成本與業務內部毛利是店家不可見欄位
  // （2026-12-16 使用者確認），不得出現在 /api/q/* 回應或店家頁資料裡。
  // giftStr 參數保留只是不讓呼叫端改太多，毛利% 不使用搭贈；分母是建議售價，不是進價。
  function calc(price, giftStr, suggestedPrice) {
    const sell = Number(suggestedPrice);
    const storeMarginPct = (price != null && suggestedPrice != null && sell && !isNaN(sell) && !isNaN(Number(price)))
      ? Math.round(((sell - Number(price)) / sell) * 100)
      : null;
    return { storeMarginPct };
  }

  // 舊版 Worker 回應可能還帶著實際成本／毛利（用實際成本算的業務內部毛利）：進到頁面資料前一律剝除；
  // 舊版「店家毛利」金額欄一併刪除——店家頁（q.html／p.html）改用建議售價與報價單價即時重算毛利%，
  // 不再吃金額欄位，讓新舊 Worker 並存期也不會數字對不上、單位混淆。
  function sanitizePublicItem(item) {
    if (!item || typeof item !== 'object') return item;
    delete item.實際成本;
    delete item.毛利;
    delete item.店家毛利;
    return item;
  }

  function loadDetail(id) {
    const fileName = id.endsWith('.json') ? id : id + '.json';
    return fetch(PRODUCT_DETAIL_DIR + encodeURIComponent(fileName)).then((r) => {
      if (!r.ok) throw notFound();
      return r.json();
    });
  }

  // ---- mock 假報價（對照 mock-api.js 裡 S0000000001 的上次報價那組，方便互相核對）----
  const MOCK_STORE_NAME = '木木好藥局';
  const MOCK_QUOTE_NO = 'Q26121201';
  const MOCK_DATE = '2026/12/12';
  const MOCK_REMARK = '簽約方案：合約金額 5 萬，期末依累積進貨回饋 10%\n首次進貨滿 1 萬，加贈陳列架一座';
  // v2026-12-16-fix3：富美樂B錠同一份產品 JSON 共用 50粒／100粒 兩個規格；
  // 假報價刻意放兩筆（產品ID 6ES=50粒、6C=100粒、共用同一 detail id），
  // 用來驗證 p.html／q.html 依 &pid= 顯示對應的那一個規格，不可混淆。
  const MOCK_ITEMS = [
    { id: '葉黃素-新葉黃素第二代膠囊(易晶明)', price: 480, gift: '10+1' },
    { id: '葡萄糖胺-諾立維他鈣', price: 500, gift: '12+1' },
    { id: '檸檬酸鈣-新勇力優鈣', price: 380, gift: '' },
    // fix8：兩個包裝各帶自己這包的建議售價（6ES=50粒 550、6C=100粒 900），
    // 毛利% 驗證才會正確：6ES (550-280)/550=49%、6C (900-400)/900=56%。產品 JSON 只有單一建議售價（550），不能拿來算 6C。
    { id: 'b-50維他命-富美樂B錠(富維康B-50)', 產品ID: '6ES', price: 280, gift: '', suggestedPrice: 550 },
    { id: 'b-50維他命-富美樂B錠(富維康B-50)', 產品ID: '6C', price: 400, gift: '', suggestedPrice: 900 }
  ];
  // mock 版「產品清單」中這兩個規格的顯示規格（對應真實 /api/quote/products 每個產品ID 一列）
  const MOCK_PRODUCT_SPEC_ROWS = [
    { 產品ID: '6ES', 顯示規格: '50粒', 包裝: '' },
    { 產品ID: '6C', 顯示規格: '100粒', 包裝: '' }
  ];
  // fix9：mock 版依 pid 查那個包裝價格的對照列（對應真實 /api/quote/products 每列的批發單價／建議售價）。
  // 6ES：進價 280、建議 550 → 49%；6C：進價 400、建議 900 → 56%。
  const MOCK_PRODUCT_PRICING_ROWS = [
    { 產品ID: '6ES', 檔名: 'b-50維他命-富美樂B錠(富維康B-50)', 顯示規格: '50粒', 批發單價: 111, 建議售價: 550 },
    { 產品ID: '6C', 檔名: 'b-50維他命-富美樂B錠(富維康B-50)', 顯示規格: '100粒', 批發單價: 222, 建議售價: 900 }
  ];

  function mockGetQuote() {
    return Promise.all(
      MOCK_ITEMS.map((it) =>
        loadDetail(it.id).then((d) => {
          // fix8：建議售價優先用該包裝在 MOCK_ITEMS 自帶的 suggestedPrice，產品 JSON 單一值留作 fallback
          const sell = it.suggestedPrice != null ? it.suggestedPrice : d.建議售價;
          return {
            產品ID: it.產品ID || it.id,
            檔名: it.id + '.json',
            品名: d.產品名稱,
            顯示規格: d.顯示規格 || d.規格 || '',
            產地: d.產地 || '',
            特色標籤: d.特色標籤 || [],
            報價單價: it.price,
            搭贈: it.gift,
            建議售價: sell,
            產品圖片: ''
          };
        })
      )
    ).then((品項) => ({
      店名: MOCK_STORE_NAME,
      報價單號: MOCK_QUOTE_NO,
      日期: MOCK_DATE,
      整張備註: MOCK_REMARK,
      品項
    }));
  }

  function mockGetProduct(id, pid) {
    // v2026-12-16-fix3：同一個 detail id 可能有多個規格（6ES／6C）：
    // 有 &pid= 就優先找該產品ID 那筆的價格；沒有就找第一筆同 id 的（維持舊行為）。
    const item = (pid && MOCK_ITEMS.find((it) => it.id === id && it.產品ID === pid))
      || MOCK_ITEMS.find((it) => it.id === id);
    if (!item) return Promise.reject(notFound());
    return loadDetail(item.id).then((d) => {
      // fix8：建議售價用該包裝自帶值（無 pid 時第一筆同 id 品項）；階段二再改成真實端點依 pid 回傳
      const sell = item.suggestedPrice != null ? item.suggestedPrice : d.建議售價;
      return sanitizePublicItem(Object.assign({}, d, {
        報價單價: item.price,
        搭贈: item.gift,
        建議售價: sell,
        毛利百分比: calc(item.price, item.gift, sell).storeMarginPct
      }));
    });
  }

  // ---- 真實 API ----
  function realFetch(path) {
    return fetch(workerBase() + path).then((r) => {
      if (r.status === 404) throw notFound();
      if (!r.ok) throw new Error('API 錯誤：HTTP ' + r.status);
      return r.json();
    });
  }

  // 把 worker.js 回的相對路徑（例：`/product-photo/xxx.jpg`）接上 Worker origin；
  // mock 模式或空值原樣回傳（mock 資料的「產品圖片」本來就是空字串）。
  function resolveUrl(path) {
    if (!path || isMock || /^https?:\/\//i.test(path)) return path;
    return workerBase() + path;
  }

  // v2026-12-16-fix2：產品照片網址組裝（q.html 卡片縮圖／p.html 大圖共用）。
  // 背景（以程式碼確認，非抓真實回應）：GET /api/q/:token/product/:檔名（worker.js
  // handleQuotePublic 產品分支）只展開產品 JSON 並覆寫價格四項，沒有帶 產品ID、
  // 也沒有補 產品圖片（產品 JSON 的 產品圖片 欄位本來就是空的／不存在），所以
  // p.html 直接讀 p.產品圖片 永遠是空的 → 灰框。清單端點 GET /api/q/:token 的品項
  // 有正確的 產品ID（這張報價單上那個規格）與 產品圖片（/product-photo/<產品ID>.jpg）。
  // 因此：產品圖片 有值先用它；沒有就用 產品ID 組 /product-photo/<產品ID>.jpg，
  // 再經 resolveUrl() 接上 Worker origin。產品ID 格式保護（只允許短英數代碼）避免
  // 把 mock 的資料夾名（中文檔名）誤當 SKU 組出假網址。
  function photoUrl(item) {
    if (!item || typeof item !== 'object') return '';
    const direct = String(item.產品圖片 || '').trim();
    if (direct) return resolveUrl(direct);
    const pid = String(item.產品ID || '').trim();
    if (pid && pid.length <= 32 && /^[A-Za-z0-9_-]+$/.test(pid)) {
      return resolveUrl('/product-photo/' + encodeURIComponent(pid) + '.jpg');
    }
    return '';
  }

  // v2026-12-16-fix3：依「這張報價單上那個規格的產品ID」查它確切的顯示規格。
  // 優先序（不猜測）：
  // 1) GET /api/quote/products 裡該 產品ID 的「顯示規格」，沒有就用同列「包裝」；
  //    （Worker 目前每列產品ID 回 顯示規格，包裝欄尚未回傳，容錯讀取、之後補欄位自動生效）
  // 2) 都沒有時回 null，由呼叫端退回顯示產品 JSON 原本的顯示規格／規格 文字
  //    （那可能是「50粒／100粒」這種共用多規格字串）並提示重新從報價單點進來。
  // mock 模式改讀 MOCK_PRODUCT_SPEC_ROWS，不打任何真實端點。
  // 結果只在頁面生命週期內快取一次（q.html 一張單多品項共用），失敗回 null 不拋錯。
  let productSpecRowsPromise = null;
  function loadProductSpecRows() {
    if (!productSpecRowsPromise) {
      productSpecRowsPromise = isMock
        // 規格列與價格列用產品ID合併，讓 getProductSpec／getProductPricing 共用同一份 mock 快取
        // （真實模式一份 /api/quote/products 回應本來就同時帶這三個欄位）。
        ? Promise.resolve(MOCK_PRODUCT_SPEC_ROWS.map((r) => {
            const pricing = MOCK_PRODUCT_PRICING_ROWS.find((x) => x.產品ID === r.產品ID);
            return pricing ? Object.assign({}, r, pricing) : r;
          }))
        : realFetch('/api/quote/products').then((res) => (res && res.products) || []).catch(() => null);
    }
    return productSpecRowsPromise;
  }
  function cleanSpecText(v) {
    return String(v == null ? '' : v).replace(/\//g, '').trim();
  }
  function getProductSpec(pid) {
    const want = String(pid || '').trim();
    if (!want) return Promise.resolve(null);
    return loadProductSpecRows().then((rows) => {
      if (!rows) return null;
      const row = rows.find((r) => String(r.產品ID || '').trim() === want);
      if (!row) return null;
      return cleanSpecText(row.顯示規格) || cleanSpecText(row.包裝) || null;
    });
  }

  // fix9：依 &pid=（這張報價單上那個包裝的產品ID）查該包裝的批發價／建議售價。
  // 產品詳細端點（/api/q/:token/product/:檔名）只能依檔名取到報價單上第一個同檔名品項的價格
  // （Worker 尚未依 pid 選列），同一產品第 2 個包裝點進去會拿到第一個包裝的數字；
  // 因此 p.html 改用這支查詢覆寫價格列——批發價取自 /api/quote/products 該 pid 列，
  // 建議售價同列，沒有就退回產品 JSON／端點原本的 建議售價。查不到回 null 不拋錯。
  // mock 模式改讀 MOCK_PRODUCT_PRICING_ROWS，結果與 loadProductSpecRows 共用同一份快取 promise。
  function getProductPricing(pid) {
    const want = String(pid || '').trim();
    if (!want) return Promise.resolve(null);
    return loadProductSpecRows().then((rows) => {
      if (!rows) return null;
      const row = rows.find((r) => String(r.產品ID || '').trim() === want);
      if (!row) return null;
      const num = (v) => (v == null || v === '' || isNaN(Number(v))) ? null : Number(v);
      return {
        產品ID: want,
        批發價: num(row.批發單價),
        建議售價: num(row.建議售價),
        顯示規格: cleanSpecText(row.顯示規格) || cleanSpecText(row.包裝) || null
      };
    });
  }

  window.QuoteAPI = {
    isMock,
    calc,
    resolveUrl,
    photoUrl,
    getProductSpec,
    getProductPricing,
    getQuote(token) {
      if (isMock) return mockGetQuote();
      return realFetch('/api/q/' + encodeURIComponent(token)).then((q) => {
        q.日期 = formatApiDate(q.日期);
        (q.品項 || []).forEach(sanitizePublicItem);
        return q;
      });
    },
    getProduct(token, fileNameOrId, pid) {
      if (isMock) return mockGetProduct(fileNameOrId.replace(/\.json$/i, ''), pid);
      // fix9：把 &pid=（這張報價單上那個包裝的產品ID）帶給真實端點 ?pid=。
      // 目前 Worker 尚未讀此參數（仍依檔名取第一個同檔名品項），未來 Worker 補上依 pid 選列後自動生效；
      // 現在先由 p.html 呼叫 getProductPricing(pid) 覆寫價格列，兩條路徑並存不會重複覆寫錯誤。
      const pidText = String(pid || '').trim();
      const pidQuery = pidText ? ('?pid=' + encodeURIComponent(pidText)) : '';
      return realFetch('/api/q/' + encodeURIComponent(token) + '/product/' + encodeURIComponent(fileNameOrId) + pidQuery)
        .then((p) => sanitizePublicItem(p));
    }
  };
})();
