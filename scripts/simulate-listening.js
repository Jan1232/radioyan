#!/usr/bin/env node
'use strict';

/**
 * Симуляция непрерывного прослушивания эфира.
 * Сценарии: 2h, 24h, 7d — проверка, что поток жив и сегменты обновляются.
 *
 * Запуск (сервер должен быть запущен на localhost:8080):
 *   node scripts/simulate-listening.js 2h
 *   node scripts/simulate-listening.js 24h
 *   node scripts/simulate-listening.js 7d
 *
 * Переменные окружения:
 *   RADIO_URL=http://localhost:8080  — базовый URL радио
 *   RADIO_SLUG=lofi                   — волна (по умолчанию первая из /api/waves)
 */

const http = require('http');
const https = require('https');

const BASE_URL = process.env.RADIO_URL || 'http://localhost:8080';
const SCENARIOS = {
  '10s': 10,
  '1m': 60,
  '2h': 2 * 3600,
  '24h': 24 * 3600,
  '7d': 7 * 24 * 3600,
};
const CHECK_INTERVAL_MS = 15000;   // проверка плейлиста каждые 15 с
const STALL_THRESHOLD_MS = 120000; // если за 2 мин последовательность не обновилась — застой
const SEGMENT_CHECK_EVERY = 4;     // каждый N-й чек ещё и качать последний сегмент

function parseUrl(url) {
  const u = new URL(url);
  const request = (u.protocol === 'https:' ? https : http);
  return { origin: u.origin, path: u.pathname + u.search, request };
}

function fetch(url) {
  const { origin, path, request } = parseUrl(url);
  return new Promise((resolve, reject) => {
    const req = request.get(origin + path, { timeout: 10000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ statusCode: res.statusCode, body });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function parsePlaylist(body) {
  const mediaSeqMatch = body.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
  const segments = body.match(/^seg_\d+\.ts$/gm) || [];
  return {
    mediaSequence: mediaSeqMatch ? parseInt(mediaSeqMatch[1], 10) : null,
    segments,
    lastSegment: segments.length ? segments[segments.length - 1] : null,
  };
}

function formatDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `${d}д ${h % 24}ч ${m}м`;
  }
  return `${h}ч ${m}м ${s}с`;
}

async function getWaves() {
  const url = `${BASE_URL}/api/waves`;
  const res = await fetch(url);
  if (res.statusCode !== 200) throw new Error(`waves ${res.statusCode}`);
  const data = JSON.parse(res.body);
  if (!data.waves || !data.waves.length) throw new Error('нет волн');
  return data.waves;
}

async function getPlaylist(slug) {
  const url = `${BASE_URL}/hls/${encodeURIComponent(slug)}/playlist.m3u8`;
  const res = await fetch(url);
  if (res.statusCode !== 200) return { ok: false, statusCode: res.statusCode };
  const parsed = parsePlaylist(res.body);
  return { ok: true, ...parsed };
}

async function getSegment(slug, segmentName) {
  const url = `${BASE_URL}/hls/${encodeURIComponent(slug)}/${segmentName}`;
  const res = await fetch(url);
  return res.statusCode === 200 && res.body && res.body.length > 0;
}

async function runScenario(durationSec, slug) {
  const start = Date.now();
  const endAt = start + durationSec * 1000;
  let lastMediaSeq = null;
  let lastSeqTime = null;
  let checks = 0;
  let errors = 0;
  let stalls = 0;
  let segmentChecks = 0;
  let segmentFailures = 0;
  const stallEvents = [];

  const log = (msg) => {
    const elapsed = (Date.now() - start) / 1000;
    console.log(`[${formatDuration(elapsed).padStart(10)}] ${msg}`);
  };

  log(`Сценарий: ${formatDuration(durationSec)}, волна: ${slug}`);
  log(`Проверка каждые ${CHECK_INTERVAL_MS / 1000} с, застой если нет обновления ${STALL_THRESHOLD_MS / 1000} с`);
  log('---');

  while (Date.now() < endAt) {
    const now = Date.now();
    try {
      const pl = await getPlaylist(slug);
      checks++;

      if (!pl.ok) {
        errors++;
        log(`Ошибка плейлиста: HTTP ${pl.statusCode}`);
        lastSeqTime = null;
        lastMediaSeq = null;
      } else {
        const seq = pl.mediaSequence;
        if (seq != null) {
          if (lastMediaSeq != null && seq > lastMediaSeq) {
            if (lastSeqTime != null && (now - lastSeqTime) > STALL_THRESHOLD_MS) {
              stalls++;
              stallEvents.push({ at: formatDuration((lastSeqTime - start) / 1000), gapMs: now - lastSeqTime });
            }
            lastSeqTime = now;
          }
          lastMediaSeq = seq;
        }

        if (pl.lastSegment && checks % SEGMENT_CHECK_EVERY === 0) {
          segmentChecks++;
          const ok = await getSegment(slug, pl.lastSegment);
          if (!ok) segmentFailures++;
        }
      }
    } catch (err) {
      errors++;
      log(`Исключение: ${err.message}`);
      lastSeqTime = null;
    }

    const elapsed = (Date.now() - start) / 1000;
    if (Math.floor(elapsed) > 0 && Math.floor(elapsed) % 60 === 0 && Math.floor(elapsed / 60) > Math.floor((elapsed - CHECK_INTERVAL_MS / 1000) / 60)) {
      log(`Проверок: ${checks}, ошибок: ${errors}, застоев: ${stalls}, сегменты: ${segmentChecks} (неудач: ${segmentFailures}), seq: ${lastMediaSeq ?? '—'}`);
    }

    const wait = Math.min(CHECK_INTERVAL_MS, endAt - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  if (lastSeqTime != null && (Date.now() - lastSeqTime) > STALL_THRESHOLD_MS) {
    stalls++;
    stallEvents.push({ at: formatDuration(durationSec), gapMs: Date.now() - lastSeqTime });
  }

  return {
    durationSec,
    slug,
    checks,
    errors,
    stalls,
    stallEvents,
    segmentChecks,
    segmentFailures,
    lastMediaSeq,
  };
}

async function main() {
  const scenario = process.argv[2] && process.argv[2].toLowerCase();
  const durationSec = scenario && SCENARIOS[scenario];
  if (!durationSec) {
    console.error('Использование: node scripts/simulate-listening.js <10s|1m|2h|24h|7d>');
    console.error('  RADIO_URL=http://localhost:8080  RADIO_SLUG=lofi  node scripts/simulate-listening.js 24h');
    process.exit(1);
  }

  let slug = process.env.RADIO_SLUG;
  if (!slug) {
    const waves = await getWaves();
    slug = waves[0].slug;
    console.log('Волна не задана (RADIO_SLUG), выбрана первая:', slug);
  }

  console.log('Симуляция прослушивания:', scenario, '(', formatDuration(durationSec), ')');
  console.log('URL:', BASE_URL);
  console.log('');

  const result = await runScenario(durationSec, slug);

  console.log('');
  console.log('========== ИТОГ ==========');
  console.log('Длительность:    ', formatDuration(result.durationSec));
  console.log('Волна:           ', result.slug);
  console.log('Проверок:        ', result.checks);
  console.log('Ошибок запросов: ', result.errors);
  console.log('Застоев (>2 мин):', result.stalls);
  console.log('Проверок сегментов:', result.segmentChecks, '(неудач:', result.segmentFailures, ')');
  console.log('Последний seq:   ', result.lastMediaSeq ?? '—');
  if (result.stallEvents.length) {
    console.log('События застоя:  ', result.stallEvents.slice(0, 5).map((e) => `${e.at} (gap ${(e.gapMs / 1000).toFixed(0)}с)`).join('; '), result.stallEvents.length > 5 ? '...' : '');
  }
  const ok = result.errors === 0 && result.stalls === 0 && result.segmentFailures === 0;
  console.log(ok ? 'Результат: УСПЕХ' : 'Результат: ЕСТЬ ПРОБЛЕМЫ');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
