/**
 * Эфир: HLS, список волн, переключение, шаринг-URL.
 */
import { STORAGE_KEY, TARGET_BUFFER_SEC, STALL_RECOVERY_MS } from './config.js';

export function createRadio(state, dom, api) {
  const { setActive, preloader } = api;

  function getHlsUrl(slug) {
    const u = new URL('/hls/' + encodeURIComponent(slug) + '/playlist.m3u8', location.origin);
    u.searchParams.set('_', Date.now());
    return u.href;
  }

  function clearStallRecovery() {
    if (state.stallRecoveryTimeout) {
      clearTimeout(state.stallRecoveryTimeout);
      state.stallRecoveryTimeout = null;
    }
  }

  function refreshWavesList() {
    if (!state.wavesList.length) return;
    fetch('/api/waves')
      .then(r => r.json())
      .then(({ waves }) => {
        if (waves && waves.length) {
          state.wavesList = waves;
        }
      })
      .catch(() => {});
  }

  function loadWaveStream(slug) {
    state.currentStreamSlug = slug;
    clearStallRecovery();
    preloader.show();
    if (state.preloaderBufferCheckInterval) {
      clearInterval(state.preloaderBufferCheckInterval);
      state.preloaderBufferCheckInterval = null;
    }
    const url = getHlsUrl(slug);
    if (state.hls) {
      state.hls.destroy();
      state.hls = null;
    }
    dom.audioEl.removeAttribute('src');
    dom.audioEl.load();

    const stopBufferCheck = () => {
      if (state.preloaderBufferCheckInterval) clearInterval(state.preloaderBufferCheckInterval);
      state.preloaderBufferCheckInterval = null;
    };

    if (typeof Hls !== 'undefined' && Hls.isSupported()) {
      let loadedSec = 0;
      state.hls = new Hls({
        enableWorker: true,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 8,
      });
      state.hls.loadSource(url);
      state.hls.attachMedia(dom.audioEl);
      state.hls.on(Hls.Events.MANIFEST_PARSED, () => {
        preloader.setProgress(0, 'Загрузка сегментов…');
        state.preloaderBufferCheckInterval = setInterval(() => {
          if (!dom.preloaderWrap?.classList?.contains('visible')) { stopBufferCheck(); return; }
          const b = dom.audioEl.buffered;
          const bufSec = b.length > 0 ? b.end(0) - b.start(0) : 0;
          const p = (bufSec / TARGET_BUFFER_SEC) * 100;
          preloader.setProgress(p, bufSec >= TARGET_BUFFER_SEC ? 'Готово' : `Буфер ${bufSec.toFixed(1)} с`);
          if (bufSec >= TARGET_BUFFER_SEC) {
            stopBufferCheck();
            preloader.hide();
          }
        }, 100);
      });
      state.hls.on(Hls.Events.FRAG_LOADED, (_, data) => {
        const dur = data.frag?.duration ?? 0;
        if (dur > 0) {
          loadedSec += dur;
          const p = (loadedSec / TARGET_BUFFER_SEC) * 100;
          preloader.setProgress(p, loadedSec >= TARGET_BUFFER_SEC ? 'Готово' : `Буфер ${loadedSec.toFixed(1)} с`);
          if (loadedSec >= TARGET_BUFFER_SEC) {
            stopBufferCheck();
            preloader.hide();
          }
        }
      });
      state.hls.on(Hls.Events.BUFFER_APPENDED, () => {
        const b = dom.audioEl.buffered;
        const bufSec = b.length > 0 ? b.end(0) - b.start(0) : 0;
        if (bufSec >= TARGET_BUFFER_SEC && dom.preloaderWrap?.classList?.contains('visible')) {
          stopBufferCheck();
          preloader.hide();
        }
      });
      state.hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        preloader.setProgress(0, 'Переподключение…');
        setTimeout(() => loadWaveStream(slug), 2000);
      });
    } else if (dom.audioEl.canPlayType('application/vnd.apple.mpegurl')) {
      dom.audioEl.src = url;
      dom.audioEl.addEventListener('loadedmetadata', () => preloader.setProgress(50, 'Загрузка…'), { once: true });
      dom.audioEl.addEventListener('canplay', () => {
        preloader.hide();
      }, { once: true });
    } else {
      preloader.hide();
      return;
    }

    dom.audioEl.muted = !state.soundOn;
    if (state.soundOn) dom.audioEl.play().catch(() => {});
  }

  function getCurrentWave() {
    if (!state.wavesList.length || state.currentIndex < 0 || state.currentIndex >= state.wavesList.length) return null;
    return state.wavesList[state.currentIndex];
  }

  function switchTo(i) {
    if (i === state.currentIndex) return;
    state.currentIndex = i;
    const w = state.wavesList[i];
    setActive(w.id);
    try { localStorage.setItem(STORAGE_KEY, w.id); } catch (_) {}
    if (typeof window.applyRadioMenuTheme === 'function') {
      window.applyRadioMenuTheme(w.slug);
    }
    loadWaveStream(w.slug);
  }

  function switchToBySlug(slug) {
    if (!slug || !state.wavesList.length) return;
    const idx = state.wavesList.findIndex(w => w.slug === slug || w.slug.startsWith(slug + '-') || w.slug.endsWith('-' + slug));
    if (idx >= 0) switchTo(idx);
  }

  function buildWaveShareUrl(wave) {
    const url = new URL(location.href);
    url.searchParams.set('wave', wave.slug);
    return url.toString();
  }

  dom.audioEl.addEventListener('waiting', () => {
    if (!state.currentStreamSlug || state.stallRecoveryTimeout) return;
    state.stallRecoveryTimeout = setTimeout(() => {
      state.stallRecoveryTimeout = null;
      if (state.currentStreamSlug) {
        loadWaveStream(state.currentStreamSlug);
      }
    }, STALL_RECOVERY_MS);
  });
  dom.audioEl.addEventListener('playing', clearStallRecovery);
  dom.audioEl.addEventListener('canplay', clearStallRecovery);

  return {
    loadWaveStream,
    switchTo,
    switchToBySlug,
    getCurrentWave,
    buildWaveShareUrl,
    refreshWavesList,
    clearStallRecovery,
  };
}
