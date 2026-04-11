/**
 * Мутабельное состояние приложения: волны, индекс, звук, HLS, таймеры.
 */
export function createState() {
  return {
    wavesList: [],
    currentIndex: 0,
    soundOn: false,
    hls: null,
    preloaderBufferCheckInterval: null,
    wavesRefreshInterval: null,
    stallRecoveryTimeout: null,
    currentStreamSlug: null,
    idleHideTimer: null,
  };
}
