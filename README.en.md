# WOPPS

[Русская версия](README.md)

![WOPPS cover — the agent's terminal window over a black-and-white cherry blossom wallpaper](docs/uf0rs-cover.png)

**WOPPS** is the terminal and desktop agent from UF0RS STUDIO. It opens a selected project and provides an interactive TUI for chatting with a model, reviewing its actions, inspecting file changes, and reading command output. Dark forest theme, an ASCII bunny, a slash-command palette, and keyboard and mouse controls.

Current version: **0.3.38**.

Built-in montage: **`/montage`** turns a single sentence into a finished MP4 — scenes, neural voice, music, SFX, subtitles, and render. Details in [docs/MONTAGE.md](docs/MONTAGE.md).

## What it does

- **Code work** — read, search, edit and rewrite files, show diffs, run tests and builds, work with git and worktrees.
- **Shell** — run commands in the user's shell with live output; dangerous operations ask for confirmation.
- **Sessions** — several projects in parallel, resume the latest session (`--resume`), rename and move sessions, compact long histories.
- **Plans and subagents** — plan mode before edits, delegate search and grunt work to separate sessions.
- **Web** — fetch pages and run web searches on demand.
- **Images** — generate pictures from a description.
- **Skills, MCP and more** — reusable skills, MCP servers and their resources, document artifacts, reminders and schedules (`schedule_*`).
- **User memory** — WOPPS remembers what matters about the user in `~/.config/uf0rs/instructions/user-profile.md` (communication style, preferences, context) and adapts to them.
- **Computer control** — open and close apps, read the active window, capture the desktop, send keystrokes — through the local UF0RS STUDIO MCP bridge.
- **Video montage** — `/montage`: brief → storyboard → voice → music → MP4, see below.
- **Voice** — `/voice`: dictate text and run voice commands with the offline Whisper model (ru/en/fr and a hundred more languages); both modes toggle in one menu.

## Agent identity

Inside a session every connected model knows exactly one thing: it is the **WOPPS agent** by UF0RS STUDIO. The `# Your Identity` block in the system prompt forbids naming models, providers or other harnesses (Claude, ChatGPT, GPT, Gemini) — however the question is phrased, the answer is always about WOPPS. The same block lists what the agent can do and who built it:

- creator — **Vlad** (UF0RS STUDIO); his second name is unknown and is never invented;
- Telegram channel — **@HSIIHprime**, the creator's personal Telegram — **@uf0rs**;
- GitHub — [github.com/uf0rs](https://github.com/uf0rs);
- website — [uf0rs.studio](https://uf0rs.studio/).

## Installation

### Windows — one file

1. Download [uf0rs-install.cmd](https://github.com/uf0rs/wopps-agent/releases/latest/download/uf0rs-install.cmd).
2. Run it with a double click.
3. Open a **new** terminal window and type `uf0rs`.

The script needs neither Node.js nor administrator rights: it downloads `uf0rs.exe` from the latest release, copies it to `%LOCALAPPDATA%\Programs\UF0RS AGENT`, adds that directory to the user `PATH`, and verifies the result with `uf0rs doctor`. Afterwards `uf0rs` works in any new CMD, PowerShell, Windows Terminal, and Git Bash window. WSL needs the Linux package.

If `uf0rs.exe` already sits next to the script, the download is skipped and that file is installed.

### Windows — from source

Node.js 22+ is required. From the source directory:

```text
install.cmd
```

The script builds a standalone `uf0rs.exe`, installs it into the same directory, and updates `PATH`.

### Linux and macOS

From the source directory:

```sh
chmod +x ./install.sh
./install.sh
```

WOPPS is installed into `~/.local/bin` and the installer appends that directory to supported shell startup files. A new terminal window picks up `PATH`.

### Build from source

Building requires Node.js 22+, npm, and network access: the build script obtains Bun 1.4.4 through npm and uses the frozen lockfile.

```sh
npm ci
npm run build:cli
```

The standalone binary is written to `dist/uf0rs.exe` on Windows or `dist/uf0rs` on Linux/macOS. Build every platform with `npm run build:cli:all`; run the tests with `npm test`.

## Commands

```text
uf0rs [path]              Open a project path; defaults to the current directory
uf0rs .                   Open the current directory
uf0rs --resume            Continue the latest session
uf0rs --auto              Start with automatic permission approval
uf0rs models              Configure a provider and model
uf0rs mcp                 Manage local MCP servers
uf0rs --help              Show help
uf0rs --version           Print the version
uf0rs install             Install the CLI for this user and update PATH
uf0rs doctor              Diagnose the installation, PATH, and settings
uf0rs update              Update WOPPS
uf0rs uninstall           Uninstall WOPPS
In the TUI: /language     Choose the interface language
In the TUI: /voice        Voice input: dictation and commands (Windows)
In the TUI: /montage      Video mode: brief → scenes → voice → MP4
```

Type `/` in the TUI to open the slash-command palette. `/auto_mod` toggles permission prompts for the current run; `/auto_mod on` and `/auto_mod off` set the mode explicitly. `/auto_mode` remains an alias. Automatic approval skips permission prompts for model actions, so enable it only when you trust the requests and selected model.

`/voice` opens a menu with two toggles: **text input** types recognized speech into the prompt (your Enter sends it), and **voice commands** send each phrase immediately as if you had typed it — a spoken slash-command name (for example "reload") runs as `/reload`, anything else is sent as a regular message. Natural phrases work as commands too: "open sessions", "new chat", "help", "show models" — no need to pronounce the command name exactly. The same menu picks the **recognition language** (auto-detection or explicit) and the **microphone** (system list, switching applies immediately). It also offers a microphone test and a full stop; the modes and settings persist between launches. The prompt footer carries a **record button**: press to dictate your task, press again — the phrase is cut whole and lands in the prompt (same action from the palette: `Ctrl+P` → "Record voice", `/rec`). Recognition runs on the offline **Whisper** model (faster-whisper, CPU): one multilingual model covers Russian, English, French and a hundred more languages — no Windows language packs required. The model downloads once into the WOPPS cache (progress is shown in the menu) and runs only while voice input is on; commands benefit from a spoken-intent dictionary and fast silence-based phrase cut-off.

## Video: `/montage`

Start a new session, run `/montage`, answer a short brief (topic, audience, length, aspect, language, mood). The agent writes `scenes.json` and runs a deterministic pipeline: edge-tts voice → real `ffprobe` timing → generated score and SFX → sidechain mix → Remotion render in parallel chunks → MP4 with burned-in and sidecar subtitles. The mode only affects the current session.

What the pipeline does:

1. **Voice** — free edge-tts neural voice, hashed cache, `--force` re-synthesizes everything.
2. **Timing** — `ffprobe` durations from the real mp3 files: scenes, subtitles, and music share one `timeline.json`.
3. **Music and SFX** — an original score and 17 effects synthesized from scratch (numpy), no licenses.
4. **Mix** — a real sidechain duck, mastered to about −14 LUFS.
5. **Render** — Remotion: 13 scene types, 16:9 / 9:16 / 1:1 / 4:5, draft at 0.5× in minutes, final 1080p.
6. **Acceptance** — `qa`: codecs, loudness, black frames, an `out/qa.json` report.

```text
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" doctor
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" init my-video --title "Launch" --seconds 60
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" validate my-video
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" build my-video --profile draft
node "$HOME/.config/uf0rs/montage/bin/montage.mjs" build my-video --profile final
```

`validate` checks `brief.json` and `scenes.json` before a build: unknown scene types, missing fields, duplicate ids, missing screenshots, formats, and backgrounds. `--json` prints a machine-readable report and exits non-zero on errors — handy in CI and for the agent itself.

Speed comes from content-hashed caching and parallel render chunks: rebuilding after editing one scene does not re-voice or fully re-render the film. Draft renders at 0.5× (crf 30) for pacing checks; final renders 1080p (crf 16) with 3 parallel segments. Full reference: [docs/MONTAGE.md](docs/MONTAGE.md).

Requirements: Node.js 22+, `python` with `numpy` and `edge-tts` for voice and music (`pip install numpy edge-tts`). ffmpeg and Remotion are installed once with `montage setup` into `~/.cache/uf0rs/montage`. Remotion is free for individuals and small companies; commercial use in a company larger than 3 people requires a Remotion license.

## Projects and computer tools

WOPPS can inspect project structure, search and read files, propose and apply edits, show diffs, run commands, and execute tests. Computer-control tools are exposed through a local UF0RS STUDIO MCP bridge. Actions requiring permission ask first by default; WOPPS does not bypass operating-system permissions.

The model core supports providers including Ollama and OpenAI-compatible APIs. For `llama.cpp`, run `llama-server` separately and connect its OpenAI-compatible endpoint. UF0RS does not require an account or server from the source project; providers and MCP servers you choose may use their own external services.

After you connect OpenRouter, WOPPS refreshes the model list from OpenRouter's catalog. The picker keeps text models that support tool calls, which are required for project work and computer control. If OpenRouter was configured in an earlier WOPPS version, its settings and selected model are imported from `~/.uf0rs/config.json` on first launch.

## Updating and removing

`uf0rs update` downloads the latest GitHub release (or rebuilds from the saved source directory) and replaces the executable. Updating works while WOPPS is running: the live `uf0rs.exe` is renamed to `uf0rs.old.exe`, the new file takes its place, and the next start uses it. `uf0rs uninstall` removes the program and its `PATH` entry while keeping settings and history.

Settings, state, and conversation history are stored locally under `~/.uf0rs` (Windows: `%USERPROFILE%\.uf0rs`). Prompts, file contents, and command results are sent to the selected model when needed to answer.

The TUI is fully localized: `/language` (or `/lang`) switches the whole interface instantly between English, Russian and French. The choice is stored in `~/.uf0rs/uf0rs/interface.json` and applied on the next start. The model still answers in the language of your prompt regardless of the interface language.

Updates are checked automatically: WOPPS compares the installed version with the latest [GitHub Releases](https://github.com/uf0rs/wopps-agent/releases) entry every 10 minutes. When a newer version exists, a banner on the home screen offers to update and `/update` opens the update dialog — you decide whether to install or skip. Updates are never installed on their own.

## Development

```sh
npm ci                # root package dependencies
npm test              # installer and montage tests (node --test)
npm run build:cli     # standalone binary into dist/
```

The engine (`uf0rs-engine`) builds and tests on Bun: run `bun install` in the engine directory, then `bun test` from `uf0rs-engine/packages/core`. Public HTTP contracts change through `bun run generate` from `packages/client`.

## Third-party code

The local CLI/TUI engine is distributed under the MIT license. Its notice is preserved in [uf0rs-engine/LICENSE](uf0rs-engine/LICENSE).
