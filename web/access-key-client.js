// ============================================================
// 存取金鑰登入框——照 pharmacy-smart-board/access-key-client.js 同一套做法原樣搬過來（對話C，
// 2026-12-12）。quote-system 跟 pharmacy-smart-board 都打同一個 Worker（still-meadow-0efd），
// 用一樣的 localStorage key 名稱（smartroute_access_key）是故意的：GitHub Pages 的使用者頁面
// 專案（bh06211301.github.io/xxx/）同一個網域下 localStorage 是跨路徑共用的，所以手機上如果已經
// 在 smart-board 登入過一次，quote-system 這邊會直接沿用同一把金鑰，不用再登入第二次。
//
// 行為總覽（跟 smart-board 版本完全一致）：
// 1. 不顯示固定角標／狀態文字，登入成功後畫面乾淨。
// 2. 跳登入框的三種情況：本機沒有金鑰／背景驗證回來是「不正確」／任何請求收到 401。
// 3. 登入框單例，不疊第二個。
// 4. 驗證一律用原生 fetch（nativeFetch_），不經過自己 patch 過的 window.fetch。
// 5. ?resetkey=1：清掉本機金鑰＋跳登入框，處理完把參數從網址拿掉。
// 6. localStorage／sessionStorage 失敗都退回只存記憶體。
// ============================================================
(function () {
  // ?mock=1 時完全不裝（不跳登入框、不 patch fetch）——mock 模式不打真實 Worker，不需要金鑰。
  try {
    if (new URLSearchParams(location.search).get('mock') === '1') return;
  } catch (e) { /* 取不到網址就當作不是 mock，照常繼續 */ }

  const STORAGE_KEY_ = 'smartroute_access_key';
  const DISMISS_KEY_ = 'smartroute_access_login_dismissed';
  const HEADER_NAME_ = 'X-Access-Key';
  const GUARD_HEADER_NAME_ = 'X-Access-Guard';
  const KNOWN_WORKER_ORIGINS_ = [
    'https://still-meadow-0efd.bh06211301.workers.dev',
    'http://127.0.0.1:8787',
    'http://localhost:8787',
  ];
  const MODAL_Z_INDEX_ = 2000;

  // ---------- 純函式（可測試，不碰 DOM/localStorage/fetch） ----------

  function toUrlString_(input) {
    if (typeof input === 'string') return input;
    if (typeof URL !== 'undefined' && input instanceof URL) return input.href;
    if (input && typeof input.url === 'string') return input.url;
    return String(input == null ? '' : input);
  }

  function originOf_(urlString, baseHref) {
    try { return new URL(urlString, baseHref || undefined).origin; }
    catch (e) { return ''; }
  }

  function isWorkerUrl_(input, extraOrigins, baseHref) {
    const origin = originOf_(toUrlString_(input), baseHref);
    if (!origin) return false;
    const candidates = KNOWN_WORKER_ORIGINS_.concat(Array.isArray(extraOrigins) ? extraOrigins.filter(Boolean) : []);
    return candidates.some(c => originOf_(c) === origin);
  }

  function buildMergedHeaders_(input, init, key) {
    let base;
    if (init && init.headers !== undefined) base = init.headers;
    else if (typeof Request !== 'undefined' && input instanceof Request) base = input.headers;
    const headers = new Headers(base || {});
    if (key && !headers.has(HEADER_NAME_)) headers.set(HEADER_NAME_, key);
    return headers;
  }

  function parseAndStripResetKeyParam_(urlString) {
    try {
      const url = new URL(urlString);
      const had = url.searchParams.has('resetkey');
      if (had) url.searchParams.delete('resetkey');
      return { hadResetKey: had, newUrl: url.toString() };
    } catch (e) {
      return { hadResetKey: false, newUrl: urlString };
    }
  }

  function shouldAutoPromptOnLoad_({ hasKey, dismissed }) {
    return !hasKey && !dismissed;
  }

  function shouldPromptAfterBackgroundCheck_({ outcome, dismissed }) {
    return outcome === 'wrong' && !dismissed;
  }

  function shouldPromptOn401_() {
    return true;
  }

  function shouldAutoReloadOnLogin_({ isInitialLoad }) {
    return !!isInitialLoad;
  }

  function describeLoginFailureMessage_(kind) {
    switch (kind) {
      case 'wrong': return '金鑰不正確';
      case 'network': return '連線失敗，請稍後再試';
      case 'expired': return '金鑰已失效，請重新登入';
      default: return '';
    }
  }

  // ---------- localStorage／sessionStorage：失敗就退回只存記憶體 ----------

  let memoryKeyFallback_ = '';
  function getStoredKey_() {
    try {
      const v = localStorage.getItem(STORAGE_KEY_);
      return v == null ? memoryKeyFallback_ : v;
    } catch (e) {
      return memoryKeyFallback_;
    }
  }
  function setStoredKey_(key) {
    const v = String(key || '');
    memoryKeyFallback_ = v;
    try { localStorage.setItem(STORAGE_KEY_, v); } catch (e) { /* 退回只存記憶體 */ }
  }
  function clearStoredKey_() {
    memoryKeyFallback_ = '';
    try { localStorage.removeItem(STORAGE_KEY_); } catch (e) { /* 同上 */ }
  }

  let memoryDismissFallback_ = false;
  function getDismissedFlag_() {
    try { return sessionStorage.getItem(DISMISS_KEY_) === '1'; }
    catch (e) { return memoryDismissFallback_; }
  }
  function setDismissedFlag_(v) {
    memoryDismissFallback_ = !!v;
    try { sessionStorage.setItem(DISMISS_KEY_, v ? '1' : '0'); } catch (e) { /* 退回只存記憶體 */ }
  }

  // ---------- Worker 來源判斷（跟 api.js 的 workerBase() 同一套邏輯） ----------

  function resolveWorkerBase_() {
    try {
      if (window.SR_WORKER_URL) return window.SR_WORKER_URL;
      if (['localhost', '127.0.0.1', ''].includes(location.hostname)) return 'http://127.0.0.1:8787';
    } catch (e) { /* 取不到 location 就用預設值 */ }
    return KNOWN_WORKER_ORIGINS_[0];
  }

  async function checkKeyAgainstServer_(candidateKey) {
    const base = resolveWorkerBase_();
    const headers = buildMergedHeaders_(base + '/access-check', {}, candidateKey);
    const res = await nativeFetch_(base + '/access-check', { headers });
    return res.headers.get(GUARD_HEADER_NAME_) || '';
  }

  // ---------- 登入框（單例） ----------

  let modalEl_ = null;
  let modalIsInitialLoad_ = false;

  function closeLoginModal_() {
    try { if (modalEl_) { modalEl_.remove(); modalEl_ = null; } } catch (e) {}
  }

  function setModalMessage_(text) {
    try {
      if (!modalEl_) return;
      const el = modalEl_.querySelector('[data-role="msg"]');
      if (el) el.textContent = text || '';
    } catch (e) {}
  }

  function showPostLoginNotice_() {
    try {
      const el = document.createElement('div');
      el.setAttribute('style', [
        'position:fixed', 'left:50%', 'bottom:20px', 'transform:translateX(-50%)',
        `z-index:${MODAL_Z_INDEX_ - 1}`, 'background:#1a1a1a', 'color:#fff',
        'padding:10px 14px', 'border-radius:8px', 'font-size:13px',
        'font-family:system-ui,-apple-system,sans-serif', 'display:flex', 'align-items:center',
        'gap:10px', 'box-shadow:0 2px 10px rgba(0,0,0,.3)', 'max-width:90vw', 'box-sizing:border-box',
      ].join(';'));
      el.innerHTML = `
        <span>已登入</span>
        <button style="padding:4px 10px;border:none;border-radius:6px;background:#2a6;color:#fff;font-size:12px;">重新整理</button>
      `;
      el.querySelector('button').addEventListener('click', () => location.reload());
      document.body.appendChild(el);
      setTimeout(() => { try { el.remove(); } catch (e) {} }, 6000);
    } catch (e) { /* 提示顯示失敗不影響已經成功的登入狀態 */ }
  }

  function showLoginModal_(message, isInitialLoad) {
    try {
      if (modalEl_) { setModalMessage_(message); return; }
      modalIsInitialLoad_ = !!isInitialLoad;

      const backdrop = document.createElement('div');
      backdrop.setAttribute('style', [
        'position:fixed', 'inset:0', `z-index:${MODAL_Z_INDEX_}`,
        'background:rgba(0,0,0,.4)', 'display:flex', 'align-items:center', 'justify-content:center',
        'padding:16px', 'box-sizing:border-box',
      ].join(';'));

      const box = document.createElement('div');
      box.setAttribute('style', [
        'background:#fff', 'color:#1a1a1a', 'border-radius:10px', 'padding:18px',
        'width:100%', 'max-width:300px', 'box-shadow:0 4px 20px rgba(0,0,0,.3)',
        'font-size:14px', 'font-family:system-ui,-apple-system,sans-serif', 'box-sizing:border-box',
      ].join(';'));
      box.innerHTML = `
        <div style="margin-bottom:8px;">請輸入存取金鑰</div>
        <div data-role="msg" style="min-height:16px;margin-bottom:8px;color:#c33;font-size:13px;">${message ? String(message) : ''}</div>
        <input type="password" autocomplete="off" style="width:100%;box-sizing:border-box;padding:8px;margin-bottom:10px;border:1px solid #ccc;border-radius:6px;font-size:14px;">
        <div style="display:flex;gap:8px;">
          <button data-act="later" style="flex:1;padding:8px;border:1px solid #ccc;border-radius:6px;background:#fff;font-size:14px;">稍後</button>
          <button data-act="login" style="flex:1;padding:8px;border:none;border-radius:6px;background:#2a6;color:#fff;font-size:14px;">登入</button>
        </div>
      `;
      backdrop.appendChild(box);
      document.body.appendChild(backdrop);
      modalEl_ = backdrop;

      const input = box.querySelector('input');
      const doLogin = async () => {
        const candidate = input.value.trim();
        input.value = '';
        if (!candidate) return;
        setModalMessage_('驗證中…');
        let outcome = '';
        try {
          outcome = await checkKeyAgainstServer_(candidate);
        } catch (e) {
          setModalMessage_(describeLoginFailureMessage_('network'));
          return;
        }
        if (outcome === 'ok') {
          setStoredKey_(candidate);
          const reloadAfterClose = shouldAutoReloadOnLogin_({ isInitialLoad: modalIsInitialLoad_ });
          closeLoginModal_();
          if (reloadAfterClose) {
            location.reload();
          } else {
            showPostLoginNotice_();
          }
        } else if (outcome === 'wrong') {
          setModalMessage_(describeLoginFailureMessage_('wrong'));
        } else {
          setStoredKey_(candidate);
          closeLoginModal_();
        }
      };
      box.querySelector('[data-act="login"]').addEventListener('click', doLogin);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
      box.querySelector('[data-act="later"]').addEventListener('click', () => {
        setDismissedFlag_(true);
        closeLoginModal_();
      });
    } catch (e) { /* 登入框顯示失敗不影響頁面其他功能 */ }
  }

  // ---------- 啟動流程 ----------

  function handleResetKeyParamOnLoad_() {
    try {
      const { hadResetKey, newUrl } = parseAndStripResetKeyParam_(location.href);
      if (hadResetKey) {
        clearStoredKey_();
        history.replaceState(null, '', newUrl);
      }
      return hadResetKey;
    } catch (e) {
      return false;
    }
  }

  function runStartupFlow_() {
    const wasReset = handleResetKeyParamOnLoad_();
    const hasKey = !!getStoredKey_();
    const dismissed = !wasReset && getDismissedFlag_();

    if (shouldAutoPromptOnLoad_({ hasKey, dismissed })) {
      showLoginModal_('', true);
      return;
    }
    if (hasKey) {
      checkKeyAgainstServer_(getStoredKey_())
        .then(outcome => {
          if (shouldPromptAfterBackgroundCheck_({ outcome, dismissed: getDismissedFlag_() })) {
            showLoginModal_(describeLoginFailureMessage_('expired'), false);
          }
        })
        .catch(() => { /* 網路失敗或離線：靜默 */ });
    }
  }

  // ---------- 掛上 window.fetch（只掛一次） ----------

  let nativeFetch_ = (typeof window !== 'undefined' && typeof window.fetch === 'function')
    ? window.fetch.bind(window)
    : null;

  function installFetchPatch_() {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
    if (window.__accessKeyFetchPatched__) return;
    window.__accessKeyFetchPatched__ = true;
    nativeFetch_ = window.fetch.bind(window);
    window.fetch = function (input, init) {
      let patchedInit = init;
      let isWorker = false;
      try {
        const extraOrigins = window.SR_WORKER_URL ? [window.SR_WORKER_URL] : [];
        isWorker = isWorkerUrl_(input, extraOrigins, location.href);
        if (isWorker) {
          const key = getStoredKey_();
          if (key) {
            const headers = buildMergedHeaders_(input, init, key);
            patchedInit = { ...(init || {}), headers };
          }
        }
      } catch (e) {
        patchedInit = init;
      }

      return nativeFetch_(input, patchedInit).then(res => {
        try {
          if (isWorker && res.status === 401 && shouldPromptOn401_()) {
            showLoginModal_('', false);
          }
        } catch (e) {}
        return res;
      });
    };
  }

  function installLoginFlow_() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const run = () => runStartupFlow_();
    if (document.body) run();
    else document.addEventListener('DOMContentLoaded', run, { once: true });
  }

  const api = {
    toUrlString_, originOf_, isWorkerUrl_, buildMergedHeaders_,
    parseAndStripResetKeyParam_,
    shouldAutoPromptOnLoad_, shouldPromptAfterBackgroundCheck_, shouldPromptOn401_,
    shouldAutoReloadOnLogin_,
    describeLoginFailureMessage_,
    getStoredKey_, setStoredKey_, clearStoredKey_,
    getDismissedFlag_, setDismissedFlag_,
  };
  if (typeof window !== 'undefined') {
    window.AccessKeyClient = api;
    installFetchPatch_();
    installLoginFlow_();
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
