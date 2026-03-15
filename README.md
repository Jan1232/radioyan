# radio.yanborovsky.com — многопоточное HLS-радио

Сервер поднимает по одному HLS-потоку на каждую папку в `music/` (жанры). При переключении «волны» слушатель подключается к текущему моменту эфира, а не к началу трека.

## Требования

- Node.js 18+
- **FFmpeg** (в PATH)

```bash
# Ubuntu/Debian
sudo apt install ffmpeg
```

## Структура музыки

```
music/
  lofi/          → волна "lofi"
    track1.mp3
    track2.flac
  40hz wave/     → волна "40hz wave"
    ...
```

Поддерживаемые форматы: `.mp3`, `.m4a`, `.aac`, `.flac`, `.ogg`, `.wav`, `.opus`.

## Запуск

```bash
cd /var/radio-app
npm start
```

Открой http://localhost:8080 (или твой порт). Переменные окружения:

| Переменная   | По умолчанию        | Описание              |
|-------------|---------------------|------------------------|
| `PORT`        | `8080`       | Порт HTTP-сервера        |
| `MUSIC_DIR`  | `./music`    | Папка с жанрами          |
| `HLS_OUT_DIR`| `./hls-out`  | Каталог HLS-сегментов и плейлистов по волнам |

## Логи

Сервер пишет в stdout. При падении FFmpeg для волны в лог попадает `[HLS] ffmpeg exited <slug>`. Поток перезапускается автоматически с актуальной позицией эфира.

## Прокси на поддомен (nginx)

Для radio.yanborovsky.com:

```nginx
server {
    listen 80;
    server_name radio.yanborovsky.com;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

С HTTPS — добавь `listen 443 ssl` и сертификаты (например Let's Encrypt).

## Как это устроено

- Для каждой волны (папки в `music/`) запускается **один процесс FFmpeg**: он читает **concat-файл** — один полный цикл плейлиста от текущей позиции эфира (позиция считается по общей эпохе: `(now - EPOCH) % totalDuration`). Вывод — HLS (сегменты 2 с, `-c copy`, без перекодирования).
- По окончании concat FFmpeg завершается; сервер заново считает позицию, перезаписывает concat и перезапускает FFmpeg. Так сохраняется синхронность «радио-времени» и один поток на волну.
- Клиент (hls.js) подключается к `/hls/<slug>/playlist.m3u8`. Все слушатели одной волны получают один и тот же поток — нагрузка на сервер не растёт с числом пользователей.
