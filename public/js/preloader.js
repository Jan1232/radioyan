/**
 * Прелоадер подключения к эфиру (прогресс-бар и подпись).
 * Если в разметке нет #preloaderWrap — вызовы безопасны (no-op).
 */
export function createPreloader(dom) {
  const wrap = dom.preloaderWrap;
  return {
    show() {
      if (!wrap) return;
      wrap.classList.add('visible');
      wrap.setAttribute('aria-hidden', 'false');
      this.setProgress(0, 'Подключение…');
    },
    hide() {
      if (!wrap) return;
      wrap.classList.remove('visible');
      wrap.setAttribute('aria-hidden', 'true');
    },
    setProgress(percent, label) {
      const p = Math.min(100, Math.max(0, percent));
      if (dom.preloaderFill) dom.preloaderFill.style.width = p + '%';
      const bar = wrap?.querySelector('[role="progressbar"]');
      if (bar) bar.setAttribute('aria-valuenow', Math.round(p));
      if (label !== undefined && dom.preloaderLabel) {
        dom.preloaderLabel.textContent = label;
      }
    },
  };
}
