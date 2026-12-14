// api.js — 接真實 Worker API（取代 mock-api.js 的角色，對話C，2026-12-12；2026-12-13 依實測結果修正）
// ?mock=1 時維持原本行為，整個轉呼叫 window.MockAPI（本機假資料／_index.json）。
// 不是 mock 時，呼叫 Worker（still-meadow-0efd）。
//
// 2026-12-13 實測後修正的 3 個跟 TASKS-batch3.md「介面約定」表不一致的地方（對照 A 的
// worker.js 實際程式碼修正，不是猜的）：
// 1. 所有查詢端點實際回傳都包一層 `{ ok:true, <key>: ... }`，不是表裡寫的裸陣列/物件——
//    products 包在 `.products`、stores 包在 `.stores`、last 包在 `.last`、by-store 包在 `.quotes`。
// 2. 店家「類型」實際值是 `"開發中"`／`"正式"`，不是表裡的 `"正式客戶"`；這裡轉成 index.html
//    原本在用的 UI 值 `"正式客戶"`，呼叫端不用改。
// 3. `/api/quote/products` 其實有回「特色標籤」（比介面約定表寫的還多），直接用，不用像原本
//    計畫的那樣退化成空陣列。
// 日期欄位是 Google Sheets gviz 格式的字串（例：`Date(2026,11,13,0,32,51)`），這裡統一轉成
// 一般 Date 物件再轉回 index.html 原本預期的格式（ISO 給 `new Date()` 解析用的欄位、
// `YYYY/MM/DD` 給純文字顯示用的欄位）。
//
// 2026-12-14 修正「id 用檔名」的 bug（使用者回報：選富美樂 50 粒會把 100 粒一起選到）：
// 一個「檔名」（JSON 檔，對應產品庫一個基底產品）在 AppSheet 產品清單裡可能對到多列「產品ID」
// （同產品不同規格，例：富美樂 B 錠 50 粒＝6ES、100 粒＝6B，兩者檔名相同）。原本 `id` 用檔名去
// 副檔名，等於拿一個「一個基底產品一筆」的 key 去當「一個規格一筆」的清單的選取/項目 key，同檔名
// 的規格全部共用同一個 id，選其中一個等於選到全部——這才是真正的根因，不是單純「重複」而已。
// 現在 `id` 一律用 `產品ID`（AppSheet 每一列的唯一值，一個規格一個），`fileName` 專門留給查
// 「產品詳細資料／特色標籤」那組一對一的產品 JSON 用，兩者不再混用同一個欄位。
//
// 金鑰：由同資料夾 access-key-client.js 處理（照 pharmacy-smart-board/access-key-client.js
// 同一套做法，patch 過的 window.fetch 打到已知 Worker 網域時會自動帶 X-Access-Key），這裡
// 不用自己管理金鑰，直接用全域 fetch 即可。

(function () {
  'use strict';

  const params = new URLSearchParams(location.search);
  const isMock = params.get('mock') === '1';

  function workerBase() {
    try {
      if (window.SR_WORKER_URL) return window.SR_WORKER_URL;
      if (['localhost', '127.0.0.1', ''].includes(location.hostname)) return 'http://127.0.0.1:8787';
    } catch (e) { /* 取不到 location 就用預設值 */ }
    return 'https://still-meadow-0efd.bh06211301.workers.dev';
  }

  // 把 worker.js 回的相對路徑（例：`/product-photo/xxx.jpg`）接上 Worker origin；
  // mock 模式或空值原樣回傳（mock 資料的「產品圖片」本來就是空字串）。跟 shared/api.js 的
  // resolveUrl 是同一套邏輯（q.html/p.html 已經在用），這裡補給 index.html 用。
  function resolveUrl(path) {
    if (!path || isMock || /^https?:\/\//i.test(path)) return path;
    return workerBase() + path;
  }

  async function callApi(path, opts) {
    const res = await fetch(workerBase() + path, opts);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { const body = await res.json(); if (body && body.error) msg = body.error; } catch (e) { /* 回應不是 JSON 就用狀態碼 */ }
      throw new Error(`${path} 失敗：${msg}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  function genRequestId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  // Google Sheets gviz 格式的日期字串長這樣："Date(2026,11,13,0,32,51)"（月份 0-indexed，跟 JS
  // Date 建構子一致）。一般 ISO 字串、null 都原樣交給 new Date() 處理。
  function parseApiDate(v) {
    if (!v) return null;
    if (typeof v === 'string') {
      const m = v.match(/^Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+),(\d+))?\)$/);
      if (m) return new Date(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    }
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function toIsoOrNull(v) {
    const d = parseApiDate(v);
    return d ? d.toISOString() : null;
  }
  function toSlashOrNull(v) {
    const d = parseApiDate(v);
    if (!d) return null;
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  }

  const RealAPI = {
    // GET /api/quote/products -> { ok, products:[{產品ID,檔名,品名,顯示規格,產地,批發單價,建議售價,產品圖片,分類,特色標籤}] }
    // id 一律用「產品ID」（每個規格唯一），fileName 是基底產品的檔名（同產品多規格會重複，只拿
    // 來查產品詳細資料／特色標籤，不當選取用的 key——見檔頭 2026-12-14 說明）。
    getProducts() {
      return callApi('/api/quote/products').then((res) => (res.products || []).map((p) => ({
        id: p.產品ID,
        fileName: p.檔名 || '',
        name: p.品名,
        category: p.分類 || '其他',
        displaySpec: p.顯示規格 || '',
        suggestedPrice: p.建議售價,
        wholesalePrice: p.批發單價,
        image: resolveUrl(p.產品圖片 || ''),
        origin: p.產地 || '',
        tags: p.特色標籤 || []
      })));
    },

    // 真實模式沒有單獨的產品詳細端點，用 getProducts() 已經有的「產地」「特色標籤」包成跟
    // mock-api.js 一樣的形狀給 attachProductDetail() 用。傳進來的是 product.id（產品ID）。
    getProductDetail(idOrFileName) {
      return this.getProducts().then((list) => {
        const match = list.find((p) => p.id === idOrFileName || p.fileName === idOrFileName);
        return { 產地: match ? match.origin : '', 特色標籤: match ? match.tags : [] };
      });
    },

    // GET /api/quote/stores?q=&lat=&lng= -> { ok, stores:[{店代號,店名,類型:"開發中"|"正式",階段,地址,距離km,今日清單,上次報價日}] }
    // filter（全部／開發中／正式客戶）SPEC 沒有定義伺服器端參數，一律前端自己篩；「正式客戶」是
    // index.html 用的 UI 值，API 實際回的是「正式」，這裡做轉換。
    getStores({ q, filter, lat, lng } = {}) {
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (lat != null) qs.set('lat', lat);
      if (lng != null) qs.set('lng', lng);
      const suffix = qs.toString() ? `?${qs}` : '';
      return callApi(`/api/quote/stores${suffix}`).then((res) => {
        let rows = (res.stores || []).map((s) => {
          const isOfficial = s.類型 === '正式';
          return {
            id: s.店代號,
            name: s.店名,
            type: isOfficial ? '正式客戶' : '開發中',
            stage: s.階段,
            address: s.地址,
            distance: s.距離km,
            today: !!s.今日清單,
            lastQuote: s.上次報價日 ? { date: toSlashOrNull(s.上次報價日), count: null } : null,
            customerId: isOfficial ? s.店代號 : undefined
          };
        });
        if (filter) rows = rows.filter((s) => s.type === filter);
        const today = rows.filter((s) => s.today);
        const nearby = rows.filter((s) => !s.today).sort((a, b) => (a.distance || 0) - (b.distance || 0));
        return { today, nearby };
      });
    },

    // GET /api/quote/last?store= -> { ok, last: {報價單號,日期,品項:[{產品ID,報價單價,搭贈}]} | null }
    getLastQuote(storeId) {
      if (!storeId) return Promise.resolve(null);
      return callApi(`/api/quote/last?store=${encodeURIComponent(storeId)}`).then((res) => {
        const r = res.last;
        if (!r) return null;
        return {
          quoteNo: r.報價單號,
          date: toSlashOrNull(r.日期),
          items: (r.品項 || []).map((i) => ({ productId: i.產品ID, price: i.報價單價, gift: i.搭贈 || '' }))
        };
      });
    },

    // POST /api/quote body {店代號,店名,Customer_ID?,品項:[{產品ID,報價單價,搭贈}],整張備註,requestId}
    // -> {報價單號,token,url}
    submitQuote(payload) {
      const body = {
        店代號: payload.storeId,
        店名: payload.storeName,
        品項: (payload.items || []).map((i) => ({ 產品ID: i.productId, 報價單價: i.price, 搭贈: i.gift || '' })),
        整張備註: payload.note || '',
        requestId: genRequestId()
      };
      if (payload.customerId) body.Customer_ID = payload.customerId;
      return callApi('/api/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then((r) => ({ quoteNo: r.報價單號, token: r.token, url: r.url }));
    },

    // POST /api/quote/revoke {token} 或 {報價單號} -> {updated}
    // 2026-12-14：Worker 現在優先吃 token（同一單號理論上只對應一張報價，但跟先前撞號事件一樣，
    // 報價單號不保證在任何情況下都唯一；token 是建立時產生的隨機值，才是真正鎖定「這一張」報價
    // 的 key）——有 token 一律用 token，只有舊資料真的沒有 token 時才退回用報價單號。
    revokeQuote(quoteNo, token) {
      const body = token ? { token } : { 報價單號: quoteNo };
      return callApi('/api/quote/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then((r) => ({ ok: !!(r && r.updated) }));
    },

    // 非 SPEC 端點（「紀錄」畫面用）：真實模式只能依店家查（SPEC 只定義 by-store，沒有「全部
    // 報價」端點），storeId 不給就回空陣列，不會打一支「查全部」不存在的端點。
    // -> { ok, quotes:[{報價單號,日期,品項數,狀態,token,url,開啟次數,最後開啟,異常提醒}] }
    getHistory(storeId) {
      if (!storeId) return Promise.resolve([]);
      return callApi(`/api/quote/by-store?store=${encodeURIComponent(storeId)}`).then((res) => (res.quotes || []).map((r) => ({
        quoteNo: r.報價單號,
        token: r.token || '', // 撤回要用這個，不是報價單號（見 revokeQuote 註解）
        createdAt: toIsoOrNull(r.日期) || new Date().toISOString(),
        status: r.狀態,
        items: new Array(r.品項數 || 0), // 紀錄畫面只用 items.length，by-store 沒有逐項明細
        openCount: r.開啟次數,
        lastOpened: r.最後開啟,
        alert: r.異常提醒
      })));
    },

    // POST /api/cache/clear：手機工具「重新載入產品與價格」按鈕用。只清 Worker 端的 KV 快取，
    // 不碰任何資料列；清完呼叫端要自己重打 getProducts()/getStores() 才會拿到新資料，這支
    // 本身不會自動重整畫面。
    clearCache() {
      return callApi('/api/cache/clear', { method: 'POST' });
    }
  };

  // mock 模式：MockAPI.getHistory() 不吃參數（回記憶體內全部紀錄），RealAPI.getHistory(storeId)
  // 需要店代號——呼叫端（index.html）一律傳 state.store?.id，mock 版忽略這個參數即可共用同一行呼叫。
  window.QuoteAPI = isMock ? window.MockAPI : RealAPI;
})();
