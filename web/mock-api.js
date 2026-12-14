// mock-api.js — 報價工具假資料與假 API
// 之後接真資料：把 API_BASE 換成 Worker 網址，並把下面各 function 改成 fetch(`${API_BASE}/api/quote/...`)
// 介面對應 SPEC.md 第 5 節端點：
//   GET  /api/quote/products        -> MockAPI.getProducts()（現在讀 ../data/products/_index.json，是任務1/2的真實產品清單，不是假資料）
//   GET  /api/quote/stores?q=       -> MockAPI.getStores({ q, filter })（店家仍是假資料）
//   GET  /api/quote/last?store=     -> MockAPI.getLastQuote(storeId)
//   POST /api/quote                 -> MockAPI.submitQuote(payload)
//   POST /api/quote/revoke          -> MockAPI.revokeQuote(quoteNo)
//
// 產品詳細資料（產地、特色標籤等，報價圖要用）另開 MockAPI.getProductDetail(idOrFileName)，
// 對照 SPEC.md 第 7 節「建置時轉成 products/{產品ID}.json」——這裡直接讀任務1/2產出的 data/products/*.json。

const API_BASE = ''; // 空字串＝使用假資料／本地 JSON；之後填 Worker 網址（例如 https://still-meadow-0efd.xxx.workers.dev）即可切換店家／報價端點

(function () {
  'use strict';

  const PRODUCTS_INDEX_URL = '../data/products/_index.json';
  const PRODUCT_DETAIL_DIR = '../data/products/';

  let productsCache = null;
  let productsLoadError = null;
  const detailCache = {};

  // 真實產品沒有批發單價（SPEC 7 規則：產品JSON不寫進價/批發價/成本），
  // 這裡用建議售價估算一個假批發價只為了讓「編輯報價」畫面可以示範，正式串接時要換成 AppSheet 產品清單的真實批發單價。
  function estimateWholesale(suggestedPrice) {
    if (suggestedPrice == null) return null;
    return Math.max(50, Math.round((suggestedPrice * 0.35) / 10) * 10);
  }

  async function loadProductsIndex() {
    if (productsCache) return productsCache;
    if (productsLoadError) throw productsLoadError;
    const res = await fetch(PRODUCTS_INDEX_URL);
    if (!res.ok) throw new Error(`讀取 ${PRODUCTS_INDEX_URL} 失敗（HTTP ${res.status}）`);
    const raw = await res.json();
    // id 不能直接用「檔名去副檔名」：_index.json 目前是任務1/2的一對一清單（一個基底產品一筆），
    // 檔名本來就不重複，但真實 Worker 那邊同一個檔名可能對到多個規格（產品ID 不同，見 api.js
    // 檔頭 2026-12-14 說明的富美樂 50/100 粒 bug）。這裡加一層計數器保底：萬一以後 _index.json
    // 也改成多規格一筆（檔名重複），第二筆以後自動加 `__2`／`__3` 尾碼，id 永遠保證唯一，不會
    // 重演同一個 bug。目前資料沒有重複檔名，所以行為跟原本一樣。
    const seenBase_ = {};
    productsCache = raw.map((p) => {
      const base = p.檔名.replace(/\.json$/i, '');
      seenBase_[base] = (seenBase_[base] || 0) + 1;
      const id = seenBase_[base] > 1 ? `${base}__${seenBase_[base]}` : base;
      return {
        id,
        fileName: p.檔名,
        name: p.產品名稱,
        category: p.分類 || '其他',
        spec: p.規格 || '', // 完整規格（目前畫面都改顯示 displaySpec，這個留著備用，不要拿來顯示）
        displaySpec: p.顯示規格 || p.規格 || '', // 畫面上顯示規格的地方（報價圖、編輯畫面、選產品）一律用這個
        suggestedPrice: p.建議售價,
        wholesalePrice: estimateWholesale(p.建議售價)
      };
    });
    return productsCache;
  }

  async function loadProductDetail(idOrFileName) {
    const list = await loadProductsIndex();
    const match = list.find((p) => p.id === idOrFileName || p.fileName === idOrFileName);
    const fileName = match ? match.fileName : (idOrFileName.endsWith('.json') ? idOrFileName : idOrFileName + '.json');
    if (detailCache[fileName]) return detailCache[fileName];
    const res = await fetch(PRODUCT_DETAIL_DIR + encodeURIComponent(fileName));
    if (!res.ok) throw new Error(`讀取產品詳細資料失敗：${fileName}（HTTP ${res.status}）`);
    const data = await res.json();
    detailCache[fileName] = data;
    return data;
  }

  // ---- 店家清單（假資料，SPEC 分批2不含真實店家系統，先用假的）----
  const STORES = [
    { id: 'S0000000001', name: '木木好藥局', type: '開發中', stage: '初訪後', address: '新北市汐止區大同路二段 88 號', distance: 1.2, today: true, lastQuote: null },
    { id: 'S0000000002', name: '沐親藥局', type: '開發中', stage: '發現', address: '台北市內湖區康寧路三段', distance: 3.4, today: true, lastQuote: null },
    { id: 'S0000000003', name: '牧風藥局', type: '開發中', stage: '二訪後', address: '新北市汐止區忠孝東路', distance: 0.4, today: false, lastQuote: { date: '2026/12/02', count: 3 } },
    { id: 'C098', name: '○○健保藥局', type: '正式客戶', stage: null, address: '新北市汐止區建成路', distance: 0.8, today: false, customerId: 'C098', lastOrder: '2026/12/05', lastQuote: null },
    { id: 'S0000000004', name: '△△藥局', type: '開發中', stage: '發現', address: '新北市汐止區大同路一段', distance: 1.6, today: false, lastQuote: null },
    { id: 'C112', name: '安心藥局', type: '正式客戶', stage: null, address: '台北市士林區中正路', distance: 2.1, today: false, customerId: 'C112', lastOrder: '2026/11/28', lastQuote: null }
  ];

  // ---- 這家上次報價的品項（key＝店 id；productId 對照真實 data/products/_index.json 的檔名去掉 .json）----
  const LAST_QUOTE_ITEMS = {
    S0000000001: { date: '2026/11/20', quoteNo: 'Q26112001', items: [
      { productId: '葡萄糖胺-諾立維他鈣', price: 500, gift: '' },
      { productId: '檸檬酸鈣-新勇力優鈣', price: 380, gift: '' },
      { productId: '葉黃素-新葉黃素第二代膠囊(易晶明)', price: 500, gift: '' }
    ] },
    S0000000003: { date: '2026/12/02', quoteNo: 'Q26120201', items: [
      { productId: '魚油-健樂清', price: 420, gift: '6+1' },
      { productId: '納豆-循利能膠囊', price: 520, gift: '' },
      { productId: '納豆-納豆', price: 600, gift: '10+1' }
    ] }
  };

  // ---- 報價紀錄（提交後存這裡，記憶體內，重整會重置）----
  const QUOTE_HISTORY = [];
  let seq = 1;

  function genQuoteNo() {
    const d = new Date();
    const ymd = String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    return 'Q' + ymd + String(seq++).padStart(2, '0');
  }

  function genToken() {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let s = '';
    for (let i = 0; i < 28; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  function delay(v, ms) {
    return new Promise((resolve) => setTimeout(() => resolve(v), ms || 80));
  }

  window.MockAPI = {
    // GET /api/quote/products（現在讀真實 _index.json，不是硬寫的假清單）
    getProducts() {
      return loadProductsIndex().then((list) => list.slice());
    },

    // 給報價圖／編輯報價用：取單一產品完整 JSON（產地、特色標籤等）
    getProductDetail(idOrFileName) {
      return loadProductDetail(idOrFileName);
    },

    // GET /api/quote/stores?q=
    getStores({ q, filter } = {}) {
      let list = STORES.slice();
      if (filter === '開發中') list = list.filter((s) => s.type === '開發中');
      if (filter === '正式客戶') list = list.filter((s) => s.type === '正式客戶');
      if (q) {
        const needle = q.trim();
        list = list.filter((s) => (s.name + s.address).includes(needle));
      }
      const today = list.filter((s) => s.today);
      const nearby = list.filter((s) => !s.today).sort((a, b) => a.distance - b.distance);
      return delay({ today, nearby });
    },

    // GET /api/quote/last?store=
    getLastQuote(storeId) {
      return delay(LAST_QUOTE_ITEMS[storeId] || null);
    },

    // POST /api/quote
    submitQuote(payload) {
      const quoteNo = genQuoteNo();
      const token = genToken();
      const record = {
        quoteNo, token,
        createdAt: new Date().toISOString(),
        status: '有效',
        ...payload
      };
      QUOTE_HISTORY.unshift(record);
      return delay({ quoteNo, token });
    },

    // POST /api/quote/revoke（2026-12-14：跟 api.js 的 RealAPI 同一套呼叫方式，優先用 token）
    revokeQuote(quoteNo, token) {
      const rec = token ? QUOTE_HISTORY.find((r) => r.token === token) : QUOTE_HISTORY.find((r) => r.quoteNo === quoteNo);
      if (rec) rec.status = '已撤回';
      return delay({ ok: true });
    },

    // 給「紀錄」畫面用（非 SPEC 端點，純前端方便）
    getHistory() {
      return delay(QUOTE_HISTORY.slice());
    },

    // 2026-12-14：mock 模式沒有真的快取可清，給「重新載入產品與價格」按鈕一個不會壞的對象。
    clearCache() {
      return delay({ ok: true });
    }
  };
})();
