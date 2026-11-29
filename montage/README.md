# montage/

Кит **WOPPS Montage**: движок, CLI, python-аудио, команда `/montage`, агент и скиллы. Монтаж кодом: одна фраза → бриф → раскадровка → голос → музыка → MP4.

```
montage/
├─ bin/montage.mjs        CLI: setup, doctor, init, plan, validate, build, status, qa, poster, studio, clean
├─ bin/lib/               ffmpeg, таймлайн, утилиты
├─ engine/                Remotion-движок: 13 типов сцен, шрифты, фон
├─ python/                voice.py, music.py, sfx.py, mix.py
├─ config/                command/, agent/, skill/ — ставится в ~/.config/uf0rs
└─ install.mjs            установка в глобальный конфиг WOPPS
```

Полная документация — [../docs/MONTAGE.md](../docs/MONTAGE.md).

## Быстрый старт

```powershell
node montage/install.mjs
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" setup
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" doctor
```

Дальше — новая сессия WOPPS и `/montage`, либо вручную:

```text
montage init my-video --title "Запуск" --seconds 60   создать проект (brief.json + scenes.json)
montage validate my-video                              проверить сцены до сборки (--json — отчёт для CI)
montage build my-video --profile draft                 черновик 0.5× за минуты
montage build my-video --profile final                 финал 1080p
montage qa my-video                                    приёмка: кодеки, громкость, чёрные кадры
montage poster my-video                                кадр-обложка PNG
```

## Как это устроено

- **Вход** — `brief.json` (формат, голос, музыка, бренд) и `scenes.json` (раскадровка, правится руками).
- **Голос** — edge-tts, кэш по хешу текста, `--force` переозвучивает всё заново.
- **Тайминг** — реальные длительности mp3 через `ffprobe`; из них живут сцены, субтитры и музыка.
- **Звук** — оригинальная партитура и SFX синтезируются numpy'ом, сайдчейн-дакинг держит голос поверх музыки.
- **Рендер** — Remotion кусками параллельно, ffmpeg склеивает и монтирует звук.
- **Кэш** — каждая стадия хешируется по контенту: правка одной сцены не переозвучивает и не рендерит ролик заново.

## Требования

- Node.js 22+
- `python` с `numpy` и `edge-tts` (`pip install numpy edge-tts`) — голос и музыка
- ffmpeg/ffprobe и Remotion ставятся один раз командой `setup` в `~/.cache/uf0rs/montage`

## Скиллы

`montage-director`, `montage-scenes`, `montage-sound`, `montage-pipeline`, `montage-qa` — ставятся в `~/.config/uf0rs/skill` и подключаются в сессии WOPPS автоматически. Читай их перед сборкой ролика.
