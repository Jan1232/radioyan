/**
 * Ссылки на элементы DOM и общий аудио-элемент.
 */
export function getDom() {
  return {
    wavesEl: document.getElementById('waves'),
    statusEl: document.getElementById('status'),
    soundBtn: document.getElementById('soundBtn'),
    soundIcon: document.getElementById('soundIcon'),
    volumeSlider: document.getElementById('volumeSlider'),
    shareCopyBtn: document.getElementById('shareCopy'),
    bgLayer: document.getElementById('bgLayer'),
    bgVideo: document.getElementById('bgVideo'),
    bgYouTube: document.getElementById('bgYouTube'),
    bgPreloader: document.getElementById('bgPreloader'),
    bgSelect: document.getElementById('bgSelect'),
    preloaderWrap: document.getElementById('preloaderWrap'),
    preloaderFill: document.getElementById('preloaderFill'),
    preloaderLabel: document.getElementById('preloaderLabel'),
    uiOverlay: document.getElementById('uiOverlay'),
    darkOverlay: document.getElementById('darkOverlay'),
    audioEl: new Audio(),
  };
}
