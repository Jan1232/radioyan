#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { parseFile } = require('music-metadata');

const ROOT = __dirname;
const MUSIC_DIR = path.resolve(process.env.MUSIC_DIR || path.join(ROOT, 'music'));
const BG_DIR = path.resolve(process.env.BG_DIR || path.join(ROOT, 'bg'));
// В этой сборке CSS лежит в `public/css/`, а не в `css/`
const CSS_DIR = path.resolve(process.env.CSS_DIR || path.join(ROOT, 'public', 'css'));
const JS_DIR = path.resolve(process.env.JS_DIR || path.join(ROOT, 'public', 'js'));
const IMG_DIR = path.resolve(process.env.IMG_DIR || path.join(ROOT, 'public', 'img'));
const HLS_OUT_DIR = path.resolve(process.env.HLS_OUT_DIR || path.join(ROOT, 'hls-out'));
const PORT = parseInt(process.env.PORT || '8080', 10);
const RADIO_EPOCH = 1577836800;
/** Длительность в секундах для треков с неизвестной длительностью. */
const DURATION_FALLBACK_SEC = 600;
/** Длина сегмента HLS в секундах. 4 с — компромисс: быстрый старт и меньше запросов, клиент не отстаёт от эфира. */
const HLS_SEGMENT_DURATION = 4;
/** Сколько сегментов хранить в live-плейлисте (окно ~60 с — клиенты успевают подтянуть при просадках). */
const HLS_LIST_SIZE = 15;
/** Как часто пересканировать папку music (новые папки/треки подхватываются без перезапуска). */
const WAVES_REFRESH_INTERVAL_MS = 60 * 1000;
/** Сколько раз повторить плейлист в concat, чтобы FFmpeg не выходил каждые 30–60 мин (меньше рестартов = меньше просадок). */
const HLS_CONCAT_LOOPS = 24;

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.ogg', '.wav', '.opus']);
const BG_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.webm']);

let wavesCache = null;
/** По одному процессу FFmpeg на волну (slug -> ChildProcess). */
const hlsProcesses = {};
/** Отпечаток списка треков волны (slug -> string) для обнаружения изменений. */
const lastTrackFingerprint = {};

function genreToSlug(name) {
  return (name || '').replace(/\s+/g, '-');
}

function getGenreBySlug(slug) {
  if (!fs.existsSync(MUSIC_DIR)) return null;
  const dirs = fs.readdirSync(MUSIC_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => d.name);
  return dirs.find(g => genreToSlug(g) === slug) || null;
}

function getGenreFolders() {
  if (!fs.existsSync(MUSIC_DIR)) return [];
  return fs.readdirSync(MUSIC_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => d.name);
}

function getAudioFiles(genre) {
  const dir = path.join(MUSIC_DIR, genre);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && AUDIO_EXT.has(path.extname(f.name).toLowerCase()))
    .map(f => path.join(dir, f.name))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true }));
}

async function loadWaves() {
  const genres = getGenreFolders();
  const waves = [];
  for (const g of genres) {
    const files = getAudioFiles(g);
    if (files.length === 0) continue;
    const tracks = await Promise.all(files.map(async (f) => {
      let duration = null;
      try {
        const meta = await parseFile(f, { duration: true });
        duration = meta.format.duration;
      } catch (_) {}
      const name = path.basename(f, path.extname(f));
      return {
        url: '/music/' + encodeURIComponent(genreToSlug(g)) + '/' + encodeURIComponent(path.basename(f)),
        name,
        duration: duration != null ? Math.round(duration * 1000) / 1000 : null,
        filePath: f,
      };
    }));
    const totalDuration = tracks.reduce((s, t) => s + (t.duration ?? DURATION_FALLBACK_SEC), 0);
    waves.push({ id: g, name: g, slug: genreToSlug(g), tracks, totalDuration });
  }
  return waves;
}

function ensureWavesCache() {
  if (wavesCache) return Promise.resolve(wavesCache);
  return loadWaves().then(w => { wavesCache = w; return w; });
}

/** Сброс кэша волн — следующий ensureWavesCache() перечитает папку music. */
function invalidateWavesCache() {
  wavesCache = null;
}

function getTrackFingerprint(wave) {
  return (wave.tracks || []).map(t => t.filePath).join('\n');
}

function computeRadioPosition(wave) {
  const tr = wave.tracks || [];
  if (!tr.length) return { index: 0, time: 0 };
  const total = wave.totalDuration || tr.reduce((s, t) => s + (t.duration ?? DURATION_FALLBACK_SEC), 0);
  const safe = total > 0 ? total : tr.length * DURATION_FALLBACK_SEC;
  const pos = ((Date.now() / 1000 - RADIO_EPOCH) % safe + safe) % safe;
  let left = pos;
  for (let i = 0; i < tr.length; i++) {
    const d = (tr[i].duration != null && tr[i].duration > 0) ? tr[i].duration : DURATION_FALLBACK_SEC;
    if (left <= d) return { index: i, time: left };
    left -= d;
  }
  return { index: 0, time: 0 };
}

function getBgList() {
  if (!fs.existsSync(BG_DIR)) return [];
  return fs.readdirSync(BG_DIR, { withFileTypes: true })
    .filter(f => f.isFile() && BG_EXT.has(path.extname(f.name).toLowerCase()))
    .map(f => f.name)
    .sort();
}

/** Экранирование пути для concat-демуксера FFmpeg (одиночные кавычки). */
function escapeConcatPath(filePath) {
  return "'" + String(filePath).replace(/'/g, "'\\''") + "'";
}

/**
 * Одна петля с текущей позиции: текущий трек (с inpoint) + остальные до конца плейлиста + с начала до текущего.
 */
function buildConcatOneLoopFromPosition(wave, trackIndex, inpointSec) {
  const tr = wave.tracks || [];
  if (!tr.length) return [];
  const n = tr.length;
  const idx = ((trackIndex % n) + n) % n;
  const lines = [];
  lines.push('file ' + escapeConcatPath(tr[idx].filePath));
  if (inpointSec > 0) lines.push('inpoint ' + Number(inpointSec));
  for (let i = 1; i < n; i++) {
    const j = (idx + i) % n;
    lines.push('file ' + escapeConcatPath(tr[j].filePath));
  }
  return lines;
}

/** Одна полная петля с начала плейлиста (без inpoint) — для повторяющихся циклов. */
function buildConcatOneFullLoop(wave) {
  const tr = wave.tracks || [];
  return tr.map(t => 'file ' + escapeConcatPath(t.filePath));
}

/**
 * Первая петля с текущей позиции + (HLS_CONCAT_LOOPS - 1) полных петель. FFmpeg не выходит каждые 30–60 мин.
 */
function buildConcatContent(wave, trackIndex, inpointSec) {
  const firstLoop = buildConcatOneLoopFromPosition(wave, trackIndex, inpointSec);
  if (!firstLoop.length) return '';
  const fullLoop = buildConcatOneFullLoop(wave);
  if (!fullLoop.length) return firstLoop.join('\n') + '\n';
  const loops = Math.max(1, Math.min(100, HLS_CONCAT_LOOPS));
  const lines = [...firstLoop];
  for (let i = 0; i < loops - 1; i++) {
    lines.push(...fullLoop);
  }
  return lines.join('\n') + '\n';
}

function getHlsWaveDir(slug) {
  const dir = path.join(HLS_OUT_DIR, slug);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return dir;
}

function writeConcatAndSpawnFfmpeg(wave) {
  const slug = wave.slug;
  const dir = getHlsWaveDir(slug);
  const concatPath = path.join(dir, 'concat.txt');
  const pos = computeRadioPosition(wave);
  const content = buildConcatContent(wave, pos.index, pos.time);
  fs.writeFileSync(concatPath, content, 'utf8');

  const playlistPath = path.join(dir, 'playlist.m3u8');
  const segmentPattern = path.join(dir, 'seg_%03d.ts');
  const args = [
    '-re',
    '-f', 'concat', '-safe', '0', '-i', concatPath,
    '-map', '0:a:0',
    '-c:a', 'copy',
    '-f', 'hls',
    '-hls_time', String(HLS_SEGMENT_DURATION),
    '-hls_list_size', String(HLS_LIST_SIZE),
    '-hls_flags', 'delete_segments+append_list',
    '-hls_segment_filename', segmentPattern,
    playlistPath,
  ];
  const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', () => {}); // FFmpeg пишет прогресс в stderr
  child.on('error', (err) => {
    console.error('[HLS] ffmpeg error for', slug, err.message);
  });
  child.on('exit', (code, signal) => {
    delete hlsProcesses[slug];
    if (code !== 0 && code != null) {
      console.error('[HLS] ffmpeg exited', slug, 'code=', code, 'signal=', signal);
    }
    // Быстрый перезапуск: используем кэш, чтобы не ждать loadWaves() (избегаем просадки в несколько секунд).
    const doRestart = () => {
      const waves = wavesCache;
      if (waves && waves.length) {
        const w = waves.find(x => x.slug === slug);
        if (w && w.tracks && w.tracks.length) startHlsForWave(w);
        return;
      }
      ensureWavesCache().then(ws => {
        const w = ws.find(x => x.slug === slug);
        if (w && w.tracks && w.tracks.length) startHlsForWave(w);
      });
    };
    setTimeout(doRestart, 50);
  });
  hlsProcesses[slug] = child;
  lastTrackFingerprint[slug] = getTrackFingerprint(wave);
}

function startHlsForWave(wave) {
  if (!wave || !wave.tracks || !wave.tracks.length) return;
  if (hlsProcesses[wave.slug]) return; // уже запущен
  writeConcatAndSpawnFfmpeg(wave);
}

function ensureHlsRunning(waves) {
  if (!waves || !waves.length) return;
  waves.forEach((w) => startHlsForWave(w));
}

/** Пересканировать music в фоне, обновить кэш и HLS без сброса кэша (API и рестарт FFmpeg не блокируются). */
function refreshWavesAndHls() {
  loadWaves()
    .then(waves => {
      wavesCache = waves;
      waves.forEach(wave => {
        const proc = hlsProcesses[wave.slug];
        const fingerprint = getTrackFingerprint(wave);
        if (!proc) {
          startHlsForWave(wave);
        } else if (lastTrackFingerprint[wave.slug] !== fingerprint) {
          proc.kill('SIGTERM');
        }
      });
    })
    .catch(err => console.error('[HLS] refresh failed', err.message));
}

const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.opus': 'audio/opus',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.css': 'text/css',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/MP2T',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost:' + PORT);
  const pathname = url.pathname.replace(/\/$/, '') || '/';

  if (pathname === '/api/refresh' && req.method === 'POST') {
    refreshWavesAndHls();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify({ ok: true, message: 'Обновление списка волн запущено' }));
    return;
  }

  if (pathname === '/api/waves') {
    ensureWavesCache()
      .then(waves => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(JSON.stringify({ waves }));
      })
      .catch(err => {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: String(err.message) }));
      });
    return;
  }

  if (pathname === '/api/radio-position') {
    const slug = url.searchParams.get('wave');
    if (!slug) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: 'wave required' }));
      return;
    }
    ensureWavesCache()
      .then(waves => {
        const wave = waves.find(w => w.slug === slug);
        if (!wave) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        const pos = computeRadioPosition(wave);
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(JSON.stringify(pos));
      })
      .catch(err => {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(err.message) }));
      });
    return;
  }

  if (pathname === '/api/bg') {
    const list = getBgList().map(f => '/bg/' + encodeURIComponent(f));
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify({ files: list }));
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    const file = path.join(ROOT, 'public', pathname === '/' ? 'index.html' : pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(file, 'utf8'));
      return;
    }
  }

  const hlsMatch = pathname.match(/^\/hls\/([^/]+)\/(.+)$/);
  if (hlsMatch) {
    const [, slugEnc, file] = hlsMatch;
    const slug = decodeURIComponent(slugEnc);
    if (slug.includes('..') || /[\\/]/.test(slug) || file.includes('..') || /[\\/]/.test(file)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const base = path.resolve(HLS_OUT_DIR, slug);
    const fp = path.resolve(base, file);
    if (fp !== base && !fp.startsWith(base + path.sep)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (ext === '.m3u8') res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=60');
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  const musicMatch = pathname.match(/^\/music\/([^/]+)\/(.+)$/);
  if (musicMatch) {
    const [, slugEnc, fileEnc] = musicMatch;
    const slug = decodeURIComponent(slugEnc);
    const fileName = decodeURIComponent(fileEnc);
    if (fileName.includes('..') || /\//.test(fileName)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const genre = getGenreBySlug(slug);
    if (!genre) { res.statusCode = 404; res.end(); return; }
    const fp = path.join(MUSIC_DIR, genre, fileName);
    const genreDir = path.join(MUSIC_DIR, genre);
    if (!fp.startsWith(genreDir) || path.relative(genreDir, fp).startsWith('..')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  const bgMatch = pathname.match(/^\/bg\/(.+)$/);
  if (bgMatch) {
    const fileName = decodeURIComponent(bgMatch[1]);
    if (fileName.includes('..') || /\//.test(fileName)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const fp = path.join(BG_DIR, fileName);
    if (!fp.startsWith(BG_DIR) || path.relative(BG_DIR, fp).startsWith('..')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      if (!BG_EXT.has(ext)) { res.statusCode = 404; res.end(); return; }
      const contentType = MIME[ext] || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Accept-Ranges', 'bytes');
      const stat = fs.statSync(fp);
      const fileSize = stat.size;
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=/.test(rangeHeader)) {
        const parts = rangeHeader.replace(/^bytes=/, '').split('-');
        const start = parseInt(parts[0], 10) || 0;
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunkStart = Math.min(start, fileSize - 1);
        const chunkEnd = Math.min(end, fileSize - 1);
        if (chunkStart <= chunkEnd) {
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${chunkStart}-${chunkEnd}/${fileSize}`);
          res.setHeader('Content-Length', chunkEnd - chunkStart + 1);
          fs.createReadStream(fp, { start: chunkStart, end: chunkEnd }).pipe(res);
          return;
        }
      }
      res.setHeader('Content-Length', fileSize);
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  const cssMatch = pathname.match(/^\/css\/(.+)$/);
  if (cssMatch) {
    const fileName = decodeURIComponent(cssMatch[1]);
    if (fileName.includes('..') || /\//.test(fileName)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const fp = path.join(CSS_DIR, fileName);
    if (!fp.startsWith(CSS_DIR) || path.relative(CSS_DIR, fp).startsWith('..')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      const contentType = MIME[ext] || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      // Убираем кеширование CSS: чтобы браузер всегда подтягивал свежую версию.
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  const jsMatch = pathname.match(/^\/js\/(.+)$/);
  if (jsMatch) {
    const fileName = decodeURIComponent(jsMatch[1]);
    if (fileName.includes('..') || /\//.test(fileName)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const fp = path.join(JS_DIR, fileName);
    if (!fp.startsWith(JS_DIR) || path.relative(JS_DIR, fp).startsWith('..')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      const contentType = MIME[ext] || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  const imgMatch = pathname.match(/^\/img\/(.+)$/);
  if (imgMatch) {
    const fileName = decodeURIComponent(imgMatch[1]);
    if (fileName.includes('..') || /\//.test(fileName)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const fp = path.join(IMG_DIR, fileName);
    if (!fp.startsWith(IMG_DIR) || path.relative(IMG_DIR, fp).startsWith('..')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      const ext = path.extname(fp).toLowerCase();
      const contentType = MIME[ext] || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      fs.createReadStream(fp).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }

  res.statusCode = 404;
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log('Radio http://0.0.0.0:' + PORT);
  ensureWavesCache()
    .then(ensureHlsRunning)
    .then(() => {
      setInterval(refreshWavesAndHls, WAVES_REFRESH_INTERVAL_MS);
    })
    .catch((err) => console.error('[HLS] start failed', err.message));
});
