// api.js — 接真實 Worker API（取代 mock-api.js 的角色，對話C，2026-12-12）
// ?mock=1 時維持原本行為，整個轉呼叫 window.MockAPI（本機假資料／_index.json）。
// 不是 mock 時，呼叫 Worker（still-meadow-0efd），介面對照 quote-system/TASKS-batch3.md
// 「介面約定」那張表的中文欄名，在這裡轉成 index.html 原本就在用的英文 key（跟 mock-api.js
// 回傳的形狀一致），index.html 不用改資料處理邏輯，只要把 `MockAPI.` 換成 `QuoteAPI.` 呼叫。
//
// 已知落差（真實模式目前做不到的部分，等 A（Worker/GAS）那邊補或使用者決定，不是這邊的 bug）：
// 1. 報價圖「特色標籤」：TASKS-batch3.md 的 `/api/quote/products` 只回「產地」，沒有「特色標籤」
//    （特色標籤只在 `/api/q/:token`——那是 B 的公開報價頁端點，不是這支手機工具在打的）。真實模式
//    下 getProductDetail() 只能給「產地」，特色標籤一律回空陣列，報價圖上就不會印特色標籤 chip。
// 2. 「紀錄」畫面：SPEC 只定義了 `/api/quote/by-store?store=`（依單一店家查），沒有「全部報價」
//    端點。真實模式下「紀錄」只顯示呼叫時傳入那個店代號的報價；沒有店代號就回空清單。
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

  const RealAPI = {
    // GET /api/quote/products -> [{產品ID,檔名,品名,顯示規格,產地,批發單價,建議售價,產品圖片,分類}]
    getProducts() {
      return callApi('/api/quote/products').then((list) => (list || []).map((p) => ({
        id: p.檔名 ? p.檔名.replace(/\.json$/i, '') : p.產品ID,
        fileName: p.檔名,
        productId: p.產品ID, // 送 POST /api/quote 要用這個 Ref id，不是檔名
        name: p.品名,
        category: p.分類 || '其他',
        displaySpec: p.顯示規格 || '',
        suggestedPrice: p.建議售價,
        wholesalePrice: p.批發單價,
        image: p.產品圖片 || '',
        origin: p.產地 || ''
      })));
    },

    // 真實模式沒有單獨的產品詳細端點（見檔頭「已知落差 1」），用 getProducts() 已經有的「產地」
    // 包成跟 mock-api.js 一樣的形狀給 attachProductDetail() 用；特色標籤固定回空陣列。
    getProductDetail(idOrFileName) {
      return this.getProducts().then((list) => {
        const match = list.find((p) => p.id === idOrFileName || p.fileName === idOrFileName || p.productId === idOrFileName);
        return { 產地: match ? match.origin : '', 特色標籤: [] };
      });
    },

    // GET /api/quote/stores?q=&lat=&lng= -> [{店代號,店名,類型,階段,地址,距離km,今日清單,上次報價日}]
    // filter（全部／開發中／正式客戶）SPEC 沒有定義伺服器端參數，一律前端自己篩。
    getStores({ q, filter, lat, lng } = {}) {
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (lat != null) qs.set('lat', lat);
      if (lng != null) qs.set('lng', lng);
      const suffix = qs.toString() ? `?${qs}` : '';
      return callApi(`/api/quote/stores${suffix}`).then((list) => {
        let rows = (list || []).map((s) => ({
          id: s.店代號,
          name: s.店名,
          type: s.類型,
          stage: s.階段,
          address: s.地址,
          distance: s.距離km,
          today: !!s.今日清單,
          lastQuote: s.上次報價日 ? { date: s.上次報價日, count: null } : null,
          customerId: s.類型 === '正式客戶' ? s.店代號 : undefined
        }));
        if (filter) rows = rows.filter((s) => s.type === filter);
        const today = rows.filter((s) => s.today);
        const nearby = rows.filter((s) => !s.today).sort((a, b) => (a.distance || 0) - (b.distance || 0));
        return { today, nearby };
      });
    },

    // GET /api/quote/last?store= -> {報價單號,日期,品項:[{產品ID,報價單價,搭贈}]} | null
    getLastQuote(storeId) {
      if (!storeId) return Promise.resolve(null);
      return callApi(`/api/quote/last?store=${encodeURIComponent(storeId)}`).then((r) => {
        if (!r) return null;
        return {
          quoteNo: r.報價單號,
          date: r.日期,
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

    // POST /api/quote/revoke {報價單號} -> {updated}
    revokeQuote(quoteNo) {
      return callApi('/api/quote/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 報價單號: quoteNo })
      }).then((r) => ({ ok: !!(r && r.updated) }));
    },

    // 非 SPEC 端點（「紀錄」畫面用）：真實模式只能依店家查，見檔頭「已知落差 2」。
    // storeId 不給就回空陣列，不會打一支「查全部」不存在的端點。
    getHistory(storeId) {
      if (!storeId) return Promise.resolve([]);
      return callApi(`/api/quote/by-store?store=${encodeURIComponent(storeId)}`).then((list) => (list || []).map((r) => ({
        quoteNo: r.報價單號,
        createdAt: r.日期,
        status: r.狀態,
        items: new Array(r.品項數 || 0), // 紀錄畫面只用 items.length，by-store 沒有逐項明細
        openCount: r.開啟次數,
        lastOpened: r.最後開啟,
        alert: r.異常提醒
      })));
    }
  };

  // mock 模式：MockAPI.getHistory() 不吃參數（回記憶體內全部紀錄），RealAPI.getHistory(storeId)
  // 需要店代號——呼叫端（index.html）一律傳 state.store?.id，mock 版忽略這個參數即可共用同一行呼叫。
  window.QuoteAPI = isMock ? window.MockAPI : RealAPI;
})();
