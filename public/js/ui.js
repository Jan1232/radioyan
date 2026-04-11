/**
 * UI: статус, активная волна, скрытие при бездействии, звук, громкость, шаринг.
 */
import { STORAGE_KEY, STORAGE_KEY_VOLUME, IDLE_HIDE_MS } from './config.js';

export function createUi(dom, state) {
  function setStatus(text, cls = '') {
    if (!dom.statusEl) return;
    dom.statusEl.textContent = text;
    dom.statusEl.className = 'status ' + cls;
  }

  function setActive(id) {
    if (!dom.wavesEl) return;
    dom.wavesEl.querySelectorAll('.wave').forEach((el) => {
      el.classList.toggle('active', el.dataset.id === id);
    });
  }

  function resetIdleHide() {
    if (dom.uiOverlay) dom.uiOverlay.classList.remove('hidden');
    if (dom.darkOverlay) {
      dom.darkOverlay.classList.remove('hidden');
      dom.darkOverlay.setAttribute('aria-hidden', 'false');
    }
    if (state.idleHideTimer) clearTimeout(state.idleHideTimer);
    state.idleHideTimer = setTimeout(() => {
      if (dom.uiOverlay) dom.uiOverlay.classList.add('hidden');
      if (dom.darkOverlay) {
        dom.darkOverlay.classList.add('hidden');
        dom.darkOverlay.setAttribute('aria-hidden', 'true');
      }
    }, IDLE_HIDE_MS);
  }

  function initIdleHide() {
    resetIdleHide();
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach((ev) => {
      document.addEventListener(ev, resetIdleHide, { passive: true });
    });
  }

  function updateSoundIcon() {
    if (!dom.soundIcon) return;
    const v = parseFloat(dom.volumeSlider.value || '0');
    const clamped = Math.min(1, Math.max(0, v));
    let src = '/img/full_sound.svg';
    if (!state.soundOn || dom.audioEl.muted || clamped === 0) {
      src = '/img/no_sound.svg';
    } else if (clamped <= 0.5) {
      src = '/img/medium_sound.svg';
    }
    if (dom.soundIcon.getAttribute('src') !== src) {
      dom.soundIcon.src = src;
    }
  }

  function syncVolumeSliderCss() {
    if (!dom.volumeSlider) return;
    const v = parseFloat(dom.volumeSlider.value || '0');
    const pct = Math.min(100, Math.max(0, v * 100));
    dom.volumeSlider.style.setProperty('--volume-pct', pct + '%');
  }

  function readSavedVolume() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_VOLUME);
      if (raw == null || raw === '') return null;
      const v = parseFloat(raw);
      if (!Number.isFinite(v)) return null;
      return Math.min(1, Math.max(0, v));
    } catch (_) {
      return null;
    }
  }

  function persistVolume(v) {
    try {
      localStorage.setItem(STORAGE_KEY_VOLUME, String(Math.min(1, Math.max(0, v))));
    } catch (_) {}
  }

  function spaceTargetIsTextField(target) {
    if (!target || target.nodeType !== Node.ELEMENT_NODE) return false;
    if (target.isContentEditable || target.closest('[contenteditable="true"]')) return true;
    const field = target.closest('input, textarea, select');
    if (!field) return false;
    if (field.tagName === 'TEXTAREA' || field.tagName === 'SELECT') return true;
    const type = (field.type || '').toLowerCase();
    return ['text', 'email', 'password', 'search', 'url', 'tel', 'number', 'date', 'time', 'datetime-local', 'month', 'week'].includes(type);
  }

  function attachSoundAndVolume() {
    if (!dom.soundBtn || !dom.volumeSlider) return;

    const isTouchDevice = () => window.matchMedia('(hover: none), (pointer: coarse)').matches;

    function toggleSound() {
      if (!state.wavesList.length) return;
      state.soundOn = !state.soundOn;
      dom.audioEl.muted = !state.soundOn;
      dom.soundBtn.classList.toggle('on', state.soundOn);
      if (state.soundOn) dom.audioEl.play().catch(() => {});
      updateSoundIcon();
    }

    // Клик по кнопке — теперь всегда просто toggle (и на мобиле тоже)
    dom.soundBtn.addEventListener('click', () => toggleSound());

    // Space — только для десктопа
    document.addEventListener('keydown', (e) => {
      if (isTouchDevice()) return;

      if (e.code !== 'Space' && e.key !== ' ') return;
      if (dom.soundBtn.contains(e.target)) return;
      if (spaceTargetIsTextField(e.target)) return;
      e.preventDefault();
      toggleSound();
    });

    // Ползунок — полностью отключаем на мобильных
    dom.volumeSlider.addEventListener('input', () => {
      if (isTouchDevice()) return;

      const v = parseFloat(dom.volumeSlider.value || '0');
      const clamped = Math.min(1, Math.max(0, v));
      dom.audioEl.volume = clamped;
      persistVolume(clamped);

      if (v === 0 && state.soundOn) {
        state.soundOn = false;
        dom.audioEl.muted = true;
        dom.soundBtn.classList.remove('on');
      } else if (v > 0 && !state.soundOn) {
        state.soundOn = true;
        dom.audioEl.muted = false;
        dom.soundBtn.classList.add('on');
        dom.audioEl.play().catch(() => {});
      }

      updateSoundIcon();
      syncVolumeSliderCss();
    });

    const soundControl = dom.soundBtn.closest('.sound-control');
    if (soundControl) {
      soundControl.addEventListener('mouseleave', (ev) => {
        if (isTouchDevice()) return;

        if (ev.buttons !== 0) return;
        if (document.activeElement === dom.volumeSlider) dom.volumeSlider.blur();
      });
    }

    dom.volumeSlider.addEventListener('pointerup', () => {
      if (isTouchDevice()) return;

      queueMicrotask(() => {
        if (document.activeElement !== dom.volumeSlider) return;
        if (soundControl && !soundControl.matches(':hover')) dom.volumeSlider.blur();
      });
    });

    // Инициализация громкости — только десктоп
    if (!isTouchDevice()) {
      const savedVol = readSavedVolume();
      if (savedVol !== null) {
        dom.volumeSlider.value = String(savedVol);
        dom.audioEl.volume = savedVol;
      } else {
        dom.audioEl.volume = parseFloat(dom.volumeSlider.value || '1');
      }
      syncVolumeSliderCss();
    }

    updateSoundIcon();
  }

  function attachShare(getCurrentWave, buildWaveShareUrl) {
    function shareNative() {
      const wave = getCurrentWave();
      if (!wave || !navigator.share) return false;
      const shareUrl = buildWaveShareUrl(wave);
      const text = `Слушаю волну "${wave.name}" на radio.yanborovsky.com`;
      navigator.share({ title: 'radio.yanborovsky.com', text, url: shareUrl }).catch(() => {});
      return true;
    }
    function copyLink() {
      const wave = getCurrentWave();
      if (!wave) return;
      const shareUrl = buildWaveShareUrl(wave);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(shareUrl).catch(() => {});
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (_) {}
        document.body.removeChild(ta);
      }
    }
    if (!dom.shareCopyBtn) return;
    dom.shareCopyBtn.addEventListener('click', () => {
      if (!shareNative()) copyLink();
    });
  }

  return {
    setStatus,
    setActive,
    initIdleHide,
    attachSoundAndVolume,
    attachShare,
  };
}
