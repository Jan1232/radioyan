/**
 * Конфигурация приложения: ключи хранилища, списки, константы эфира.
 */
export const STORAGE_KEY = 'radioWave';
export const STORAGE_KEY_BG = 'radioBg';
/** Уровень громкости 0…1 (ползунок + Audio.volume) */
export const STORAGE_KEY_VOLUME = 'radioVolume';

export const YT_BACKGROUNDS = [
  { id: 'fW_NJUfAk9k', value: 'yt:fW_NJUfAk9k', label: 'YouTube: Midnight squad' },
  { id: 'u9fftcQGSa0', value: 'yt:u9fftcQGSa0', label: 'YouTube: JDM Cars' },
  { id: 'q5PPNZiu52w', value: 'yt:q5PPNZiu52w', label: 'YouTube: Honda NSX' },
  { id: 'TgW7WzTGV0Q', value: 'yt:TgW7WzTGV0Q', label: 'YouTube: Night drive JDM' },
  { id: '4edc0rHELE4', value: 'yt:4edc0rHELE4', label: 'YouTube: Dodge Challenger' },
];

export const RUTUBE_BACKGROUNDS = [
  {
    id: 'b5ecb43427d8807787729ee5d9265788',
    value: 'rutube:b5ecb43427d8807787729ee5d9265788',
    label: 'JDM Japan',
  },
];

/** Сколько секунд буфера считать готовностью к воспроизведению. */
export const TARGET_BUFFER_SEC = 4;
/** Если воспроизведение зависло дольше — переподключиться к эфиру (мс). */
export const STALL_RECOVERY_MS = 12000;
/** Через сколько мс бездействия скрывать UI. */
export const IDLE_HIDE_MS = 5000;

export const DEBUG_BG_VIDEO = true;
export const READY_STATE = ['HAVE_NOTHING', 'HAVE_METADATA', 'HAVE_CURRENT_DATA', 'HAVE_FUTURE_DATA', 'HAVE_ENOUGH_DATA'];
export const NETWORK_STATE = ['EMPTY', 'IDLE', 'LOADING', 'NO_SOURCE'];
