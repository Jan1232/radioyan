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
const HLS_OUT_DIR = path.resolve(process.env.HLS_OUT_DIR || path.join(ROOT, 'hls-out'));
const PORT = parseInt(process.env.PORT || '8080', 10);
const RADIO_EPOCH = 1577836800;
/** Длительность в секундах для треков с неизвестной длительностью. */
const DURATION_FALLBACK_SEC = 600;
/** Длина сегмента HLS в секундах. 4 с — компромисс: быстрый старт и меньше запросов, клиент не отстаёт от эфира. */
const HLS_SEGMENT_DURATION = 4;
/** Сколько сегментов хранить в live-плейлисте (окно ~60 с — клиенты успевают подтянуть при просадках). */
const HLS_LIST_SIZE = 15;

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.ogg', '.wav', '.opus']);
const BG_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.webm']);

let wavesCache = null;
/** По одному процессу FFmpeg на волну (slug -> ChildProcess). */
const hlsProcesses = {};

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
 * Собирает содержимое concat-файла для одной «петли» эфира:
 * от текущего трека (с inpoint) до конца плейлиста, затем с начала до текущего.
 */
function buildConcatContent(wave, trackIndex, inpointSec) {
  const tr = wave.tracks || [];
  if (!tr.length) return '';
  const n = tr.length;
  const idx = ((trackIndex % n) + n) % n;
  const lines = [];
  // Текущий трек с inpoint
  lines.push('file ' + escapeConcatPath(tr[idx].filePath));
  if (inpointSec > 0) lines.push('inpoint ' + Number(inpointSec));
  // Остальные треки по порядку
  for (let i = 1; i < n; i++) {
    const j = (idx + i) % n;
    lines.push('file ' + escapeConcatPath(tr[j].filePath));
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
    // Перезапуск с актуальной позицией эфира (короткая пауза — меньше просадка при перезапуске)
    setTimeout(() => startHlsForWave(wave), 300);
  });
  hlsProcesses[slug] = child;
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

const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.opus': 'audio/opus',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.json': 'application/json',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/MP2T',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost:' + PORT);
  const pathname = url.pathname.replace(/\/$/, '') || '/';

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

  res.statusCode = 404;
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log('Radio http://0.0.0.0:' + PORT);
  ensureWavesCache()
    .then(ensureHlsRunning)
    .catch((err) => console.error('[HLS] start failed', err.message));
});
