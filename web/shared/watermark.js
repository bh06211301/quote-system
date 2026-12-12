// shared/watermark.js — q.html／p.html 共用浮水印：「僅供 {店名} 參考 {日期}」斜向鋪滿全頁
window.renderWatermark = function renderWatermark(frameEl, text) {
  const layer = document.createElement('div');
  layer.className = 'watermark-layer';
  layer.setAttribute('aria-hidden', 'true');
  frameEl.appendChild(layer);

  const GAP = 160; // 每行間距（px）
  const rows = Math.max(3, Math.ceil(frameEl.scrollHeight / GAP) + 1);
  for (let i = 0; i < rows; i++) {
    const span = document.createElement('span');
    span.textContent = text;
    span.style.top = i * GAP + 'px';
    span.style.left = (i % 2 === 0 ? -60 : -20) + 'px';
    layer.appendChild(span);
  }
};
