/**
 * Фон: картинка, локальное видео, YouTube iframe; инициализация селекта и логи.
 */
import { STORAGE_KEY_BG, YT_BACKGROUNDS, RUTUBE_BACKGROUNDS, DEBUG_BG_VIDEO, READY_STATE, NETWORK_STATE } from './config.js';

export function createBackground(dom, config) {
  const ytBackgrounds = config.YT_BACKGROUNDS || YT_BACKGROUNDS;
  const rutubeBackgrounds = config.RUTUBE_BACKGROUNDS || RUTUBE_BACKGROUNDS;

  function bgLabel(path) {
    const name = path.replace(/^\/bg\//i, '').replace(/\.[a-z0-9]+$/i, '');
    return name.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || name;
  }

  function buildYouTubeUrl(id) {
    const params = new URLSearchParams({
      autoplay: '1', mute: '1', controls: '0', loop: '1', playlist: id,
      modestbranding: '1', rel: '0', playsinline: '1', iv_load_policy: '3',
    });
    return `https://www.youtube.com/embed/${id}?${params.toString()}`;
  }

  function isRutubeVideoId(id) {
    return /^[a-f0-9]{20,}$/i.test(id);
  }

  function buildRutubeEmbedUrl(id) {
    const u = new URL(`https://rutube.ru/play/embed/${encodeURIComponent(id)}/`);
    u.searchParams.set('autoplay', 'true');
    /* старт без звука (политика автозапуска + тихий фон) — см. rutube.ru/info/embed */
    u.searchParams.set('autostartmute', 'true');
    return u.href;
  }

  function rutubeIframeActive() {
    const s = dom.bgYouTube?.getAttribute('src') || dom.bgYouTube?.src || '';
    return s.includes('rutube.ru/play/embed');
  }

  function loopRutubeFromMessage(e) {
    if (!dom.bgYouTube || e.source !== dom.bgYouTube.contentWindow) return;
    if (!rutubeIframeActive()) return;
    let msg;
    try {
      msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const ended =
      msg.type === 'player:playComplete' ||
      (msg.type === 'player:changeState' &&
        (msg.data?.state === 'completed' || msg.data?.state === 'complete'));
    if (!ended) return;
    const w = dom.bgYouTube.contentWindow;
    if (!w) return;
    w.postMessage(JSON.stringify({ type: 'player:setCurrentTime', data: { time: 0 } }), '*');
    w.postMessage(JSON.stringify({ type: 'player:play', data: {} }), '*');
    w.postMessage(JSON.stringify({ type: 'player:mute', data: {} }), '*');
  }

  window.addEventListener('message', loopRutubeFromMessage);

  function setBg(path) {
    dom.bgLayer.style.backgroundImage = '';
    dom.bgVideo.classList.remove('visible');
    dom.bgVideo.pause();
    dom.bgVideo.removeAttribute('src');
    dom.bgVideo.load();
    dom.bgYouTube.classList.remove('visible');
    dom.bgYouTube.removeAttribute('src');
    dom.bgPreloader.classList.remove('visible');
    dom.bgPreloader.setAttribute('aria-hidden', 'true');

    if (!path) return;

    if (path.startsWith('yt:')) {
      const ytId = path.slice(3);
      if (!ytId) return;
      dom.bgPreloader.classList.add('visible');
      dom.bgPreloader.setAttribute('aria-hidden', 'false');
      const onLoad = () => {
        dom.bgPreloader.classList.remove('visible');
        dom.bgPreloader.setAttribute('aria-hidden', 'true');
        dom.bgYouTube.classList.add('visible');
        dom.bgYouTube.removeEventListener('load', onLoad);
      };
      dom.bgYouTube.addEventListener('load', onLoad);
      dom.bgYouTube.src = buildYouTubeUrl(ytId);
      return;
    }

    if (path.startsWith('rutube:')) {
      const rid = path.slice(7);
      if (!rid || !isRutubeVideoId(rid)) return;
      dom.bgPreloader.classList.add('visible');
      dom.bgPreloader.setAttribute('aria-hidden', 'false');
      const onLoad = () => {
        dom.bgPreloader.classList.remove('visible');
        dom.bgPreloader.setAttribute('aria-hidden', 'true');
        dom.bgYouTube.classList.add('visible');
        dom.bgYouTube.removeEventListener('load', onLoad);
      };
      dom.bgYouTube.addEventListener('load', onLoad);
      dom.bgYouTube.src = buildRutubeEmbedUrl(rid);
      return;
    }

    const url = new URL(path, location.origin).href;
    const ext = (path.split('.').pop() || '').toLowerCase();

    if (ext === 'mp4' || ext === 'webm') {
      dom.bgPreloader.classList.add('visible');
      dom.bgPreloader.setAttribute('aria-hidden', 'false');
      const showAndPlay = () => {
        dom.bgPreloader.classList.remove('visible');
        dom.bgPreloader.setAttribute('aria-hidden', 'true');
        dom.bgVideo.classList.add('visible');
        dom.bgVideo.currentTime = 0;
        dom.bgVideo.play().catch(() => {});
      };
      dom.bgVideo.addEventListener('error', () => {
        dom.bgPreloader.classList.remove('visible');
        dom.bgPreloader.setAttribute('aria-hidden', 'true');
        dom.bgLayer.style.background = 'var(--bg)';
      }, { once: true });
      const onCanPlay = () => {
        const dur = dom.bgVideo.duration;
        if (!Number.isFinite(dur) || dur <= 1) { showAndPlay(); return; }
        dom.bgVideo.pause();
        let step = 0;
        const onSeeked = () => {
          step++;
          if (step === 1) dom.bgVideo.currentTime = 0;
          else {
            dom.bgVideo.removeEventListener('seeked', onSeeked);
            showAndPlay();
          }
        };
        dom.bgVideo.addEventListener('seeked', onSeeked);
        dom.bgVideo.currentTime = Math.max(0, dur - 0.5);
      };
      dom.bgVideo.addEventListener('canplay', onCanPlay, { once: true });
      dom.bgVideo.src = url;
      dom.bgVideo.load();
    } else {
      dom.bgLayer.style.backgroundImage = 'url(' + url + ')';
    }
  }

  function initBgSelect() {
    if (!dom.bgSelect) return;
    fetch('/api/bg').then(r => r.json()).then(({ files }) => {
      dom.bgSelect.innerHTML = '';
      const noneOpt = document.createElement('option');
      noneOpt.value = '';
      noneOpt.textContent = 'Без фона';
      dom.bgSelect.appendChild(noneOpt);

      if (files?.length) {
        const localGroup = document.createElement('optgroup');
        localGroup.label = 'Локальные фоны';
        files.forEach(path => {
          const opt = document.createElement('option');
          opt.value = path;
          opt.textContent = bgLabel(path);
          localGroup.appendChild(opt);
        });
        dom.bgSelect.appendChild(localGroup);
      }

      if (ytBackgrounds?.length) {
        const ytGroup = document.createElement('optgroup');
        ytGroup.label = 'YouTube фоны';
        ytBackgrounds.forEach(yt => {
          const opt = document.createElement('option');
          opt.value = yt.value;
          opt.textContent = yt.label;
          ytGroup.appendChild(opt);
        });
        dom.bgSelect.appendChild(ytGroup);
      }

      if (rutubeBackgrounds?.length) {
        const rtGroup = document.createElement('optgroup');
        rtGroup.label = 'RuTube фоны';
        rutubeBackgrounds.forEach((rt) => {
          const opt = document.createElement('option');
          opt.value = rt.value;
          opt.textContent = rt.label;
          rtGroup.appendChild(opt);
        });
        dom.bgSelect.appendChild(rtGroup);
      }

      const saved = localStorage.getItem(STORAGE_KEY_BG);
      if (saved) { dom.bgSelect.value = saved; setBg(saved); }

      dom.bgSelect.addEventListener('change', () => {
        const path = dom.bgSelect.value;
        try { localStorage.setItem(STORAGE_KEY_BG, path); } catch (_) {}
        setBg(path);
      });
    }).catch(() => {});
  }

  function initBgVideoLogging() {
    if (!DEBUG_BG_VIDEO) return;
    const events = ['loadstart', 'progress', 'suspend', 'abort', 'error', 'emptied', 'stalled', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'playing', 'waiting', 'seeking', 'seeked', 'ended', 'durationchange', 'pause', 'ratechange'];
    events.forEach(ev => {
      dom.bgVideo.addEventListener(ev, () => {
        console.log('[bgVideo] event:', ev);
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (dom.bgVideo.src) console.log('[bgVideo] visibility:', document.visibilityState);
    });
  }

  initBgVideoLogging();

  return { setBg, initBgSelect };
}
