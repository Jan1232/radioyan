/**
 * Точка входа: сборка модулей, загрузка волн, кнопки волн, глобальный API для menu_item.
 */
import { getDom } from './dom.js';
import { createState } from './state.js';
import { createPreloader } from './preloader.js';
import { createUi } from './ui.js';
import { createRadio } from './radio.js';
import { createBackground } from './background.js';
import { STORAGE_KEY, YT_BACKGROUNDS, RUTUBE_BACKGROUNDS } from './config.js';

const dom = getDom();
const state = createState();

const preloader = createPreloader(dom);
const ui = createUi(dom, state);
const api = {
  setActive: (id) => ui.setActive(id),
  preloader,
};
const radio = createRadio(state, dom, api);
const background = createBackground(dom, { YT_BACKGROUNDS, RUTUBE_BACKGROUNDS });

ui.attachSoundAndVolume();
ui.attachShare(radio.getCurrentWave, radio.buildWaveShareUrl);

background.initBgSelect();
ui.initIdleHide();

fetch('/api/waves')
  .then(async (r) => {
    if (!r.ok) {
      throw new Error(
        `HTTP ${r.status}. Откройте приложение через сервер проекта (из корня: npm start — по умолчанию http://localhost:8080 ),` +
          ' а не как статический файл / чужой порт без /api/waves.',
      );
    }
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error('Ответ не JSON — страница, скорее всего, отдаётся без Node-сервера radio-app.');
    }
    return r.json();
  })
  .then(({ waves }) => {
    if (!waves?.length) {
      console.warn('[radio] Нет волн. Добавь папки с аудио в music/');
      return;
    }
    state.wavesList = waves;

    window.radioSwitchBySlug = (slug) => radio.switchToBySlug(slug);

    if (dom.wavesEl) {
      waves.forEach((w) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wave';
        btn.dataset.id = w.id;
        btn.textContent = w.name;
        btn.addEventListener('click', () => {
          const idx = state.wavesList.findIndex(x => x.id === w.id);
          if (idx >= 0) radio.switchTo(idx);
        });
        dom.wavesEl.appendChild(btn);
      });
    }

    const urlWaveSlug = new URL(location.href).searchParams.get('wave');
    const saved = localStorage.getItem(STORAGE_KEY);
    const initialByUrl = urlWaveSlug ? waves.findIndex(w => w.slug === urlWaveSlug) : -1;
    const initialByStorage = saved ? waves.findIndex(w => w.id === saved) : -1;
    state.currentIndex = Math.max(0, initialByUrl >= 0 ? initialByUrl : initialByStorage);
    const w = state.wavesList[state.currentIndex];
    ui.setActive(w.id);
    if (typeof window.applyRadioMenuTheme === 'function') {
      window.applyRadioMenuTheme(w.slug);
    }
    dom.soundBtn?.classList.toggle('on', false);
    radio.loadWaveStream(w.slug);
    state.wavesRefreshInterval = setInterval(() => radio.refreshWavesList(), 60 * 1000);
  })
  .catch((err) => console.warn('[radio] Ошибка загрузки /api/waves', err?.message || err));
