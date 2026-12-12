// shared/api.js — q.html／p.html 共用資料存取
// 真實串接：把 API_BASE 換成 Worker 網址（例如 https://still-meadow-0efd.xxx.workers.dev）。
// 對照 TASKS-batch3.md「介面約定」：
//   GET /api/q/:token               -> QuoteAPI.getQuote(token)
//   GET /api/q/:token/product/:檔名  -> QuoteAPI.getProduct(token, fileName)
// 404（撤回或不存在）一律 reject 並帶 {status:404}，由頁面顯示「此報價已失效，請聯絡業務」。
//
// ?mock=1 時改讀本機 ../data/products/ 真實產品 JSON 拼出一組假報價，
// 方便在對話 A（Worker／gas-backend）完成前先做畫面（CLAUDE.md 分批3 對話B 第2點）。

const API_BASE = ''; // 空字串＝相對路徑占位，之後貼 Worker 網址

(function () {
  'use strict';

  const qs = new URLSearchParams(location.search);
  const isMock = qs.get('mock') === '1';

  const PRODUCT_DETAIL_DIR = '../data/products/';

  function notFound() {
    return Object.assign(new Error('404'), { status: 404 });
  }

  // 搭贈字串「10+1」-> {買量:10,贈量:1}；空白／其他 -> {買量:1,贈量:0}（無搭贈）
  function parseGift(giftStr) {
    const m = String(giftStr || '').trim().match(/^(\d+)\s*\+\s*(\d+)$/);
    if (!m) return { buy: 1, gift: 0 };
    return { buy: parseInt(m[1], 10), gift: parseInt(m[2], 10) };
  }

  // 實際成本＝進價×買量÷(買量＋贈量)，四捨五入；毛利＝建議售價－實際成本
  function calc(price, giftStr, suggestedPrice) {
    const { buy, gift } = parseGift(giftStr);
    const actualCost = Math.round((price * buy) / (buy + gift));
    const profit = suggestedPrice != null ? suggestedPrice - actualCost : null;
    return { actualCost, profit };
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
  const MOCK_ITEMS = [
    { id: '葉黃素-新葉黃素第二代膠囊(易晶明)', price: 480, gift: '10+1' },
    { id: '葡萄糖胺-諾立維他鈣', price: 500, gift: '12+1' },
    { id: '檸檬酸鈣-新勇力優鈣', price: 380, gift: '' }
  ];

  function mockGetQuote() {
    return Promise.all(
      MOCK_ITEMS.map((it) =>
        loadDetail(it.id).then((d) => {
          const { actualCost, profit } = calc(it.price, it.gift, d.建議售價);
          return {
            產品ID: it.id,
            檔名: it.id + '.json',
            品名: d.產品名稱,
            顯示規格: d.顯示規格 || d.規格 || '',
            產地: d.產地 || '',
            特色標籤: d.特色標籤 || [],
            報價單價: it.price,
            搭贈: it.gift,
            建議售價: d.建議售價,
            實際成本: actualCost,
            毛利: profit,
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

  function mockGetProduct(id) {
    const item = MOCK_ITEMS.find((it) => it.id === id);
    if (!item) return Promise.reject(notFound());
    return loadDetail(item.id).then((d) => {
      const { actualCost, profit } = calc(item.price, item.gift, d.建議售價);
      return Object.assign({}, d, {
        報價單價: item.price,
        搭贈: item.gift,
        實際成本: actualCost,
        毛利: profit
      });
    });
  }

  // ---- 真實 API ----
  function realFetch(path) {
    return fetch(API_BASE + path).then((r) => {
      if (r.status === 404) throw notFound();
      if (!r.ok) throw new Error('API 錯誤：HTTP ' + r.status);
      return r.json();
    });
  }

  window.QuoteAPI = {
    isMock,
    calc,
    getQuote(token) {
      if (isMock) return mockGetQuote();
      return realFetch('/api/q/' + encodeURIComponent(token));
    },
    getProduct(token, fileNameOrId) {
      if (isMock) return mockGetProduct(fileNameOrId.replace(/\.json$/i, ''));
      return realFetch('/api/q/' + encodeURIComponent(token) + '/product/' + encodeURIComponent(fileNameOrId));
    }
  };
})();
