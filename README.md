# Aiyori Extension

**English** · [Português (Brasil)](README.pt-BR.md) · [Aiyori Hub](https://github.com/lecheyes/Aiyori-Hub)

[![Latest Release](https://img.shields.io/badge/release-v2.3.1-blue.svg)](https://github.com/lecheyes/aiyori-extension/releases/latest)
[![Manifest V3](https://img.shields.io/badge/manifest-V3-brightgreen.svg)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Companion](https://img.shields.io/badge/companion-Aiyori%20Hub%20v4.0.0-purple.svg)](https://github.com/lecheyes/Aiyori-Hub)

**Aiyori** is a **Manifest V3** browser extension for **Brave**, **Chrome**, and **Edge** delivering bilingual anime subtitles, AI-powered translation with automatic fallback, an **Immersion Study Mode** with built-in **SRS flashcards**, and a **Crunchyroll Remote Control & WebRTC Streaming** bridge paired with [**Aiyori Hub `v4.0.0`**](https://github.com/lecheyes/Aiyori-Hub).

> **Compatibility:** This release is paired with **Aiyori Hub `v4.0.0`** (`http://127.0.0.1:18770`).

## Features

- **AI Subtitle Translation:** Real-time translation via **Gemini**, **Groq**, **OpenRouter**, **xAI**, and offline fallback. Includes sliding context and mini-glossary continuity across batches (`llm-context.js`), automatic failover on `429`, `503`, or timeout to the next configured provider, and explicit `no_key` reporting when no API key is configured.
- **Immersion Study Mode (PC):** Larger study-language line paired with a subtle support translation, **Spoiler Mode** (`Alt+S`) that reveals the translation only while paused with `0px` layout shift, native caption toggle (`Alt+N`), and AI full-sentence explanations.
- **Built-in SRS Flashcards & Hub Sync:** Create and review flashcards directly inside the extension with bidirectional synchronization against Aiyori Hub (`POST /api/srs/sync`), `(word, lang)` deduplication, `updatedAt` conflict resolution, and tombstone (`deletedAt`) deletions.
- **Crunchyroll Catalog & Bitmovin `MAIN`-World Remote Control:** Browse *Explore / Browse* (`popular`, `new`, `simulcast` with genre filtering), *Continue Watching*, *Watchlist*, *Search*, *Seasons → Episodes*, and launch episodes (`open_episode`) from your phone. Switch audio versions (`episode_versions` / `switch_audio_version`), source subtitle tracks (`select_track`), and AI target languages (`set_target_lang`) mid-playback. Playback commands (`play`, `pause`, `toggle`, `seek`, `seek_relative`, `skip_intro` with `+1:30` fallback and safe end-of-episode clamp, `set_rate`, `set_volume`, `toggle_mute`) route directly through the Bitmovin player API in the `MAIN` world with automatic HTML5 `<video>` fallback to prevent MSE deadlocks on out-of-buffer seeks.
- **WebRTC Streaming & MV3 Keepalive:** Stream up to **`1080p`** (`1080p | 720p | 480p`) with clean, voice-filter-free audio (`128 kbps`), automatic Bitmovin `tabfill`, and a `chrome.alarms` keepalive that runs only while remote control is enabled.
- **10-Language Localization:** Full UI parity across `de`, `en`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR`, `ru`, and `zh-CN`.

## Installation

1. Download **`aiyori-extension-v2.3.1.zip`** from the [Releases page](https://github.com/lecheyes/aiyori-extension/releases/latest) and extract it to a permanent folder (or use the `extension/` folder from this repository directly).
2. Open `brave://extensions` (or `chrome://extensions` / `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. When upgrading from `v1.0.0`, the browser may prompt you to reload or re-confirm the extension due to the `alarms` permission.

### Pairing with Aiyori Hub
1. Start **Aiyori Hub `v4.0.0`** locally (`http://127.0.0.1:18770`).
2. Open the Aiyori extension popup → **Remote Control** settings and enable the bridge to connect to `/ws/remote`.
3. Open `#/remote` on your phone (paired via the Hub) to browse Crunchyroll, control playback, switch providers/tracks, and stream video.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Alt+S` | Toggle Spoiler Mode (reveals translation only while paused) |
| `Alt+N` | Toggle native player captions visibility |

## Privacy & Security

- **Zero telemetry:** Aiyori does not collect analytics, usage metrics, or tracking data.
- **Local-only API keys:** LLM API keys are stored strictly in `chrome.storage.local` and are never transmitted over `/ws/remote`. `ext_state` payloads are sanitized before emission.
- **No cookies or tokens on WebSocket:** Session cookies and auth tokens are never sent across `/ws/remote`.
- **Strict `/watch/` allowlist:** Remote `open_episode` navigation validates against a strict Crunchyroll `/watch/` allowlist.
- **Safe DOM rendering:** Zero `innerHTML` usage across the entire `extension/` directory.

See [PRIVACY.md](PRIVACY.md) for the privacy policy and [SECURITY.md](SECURITY.md) for responsible vulnerability reporting.

## Development & Testing

Requirements: **Node.js 18+** (no external build step required).

Check JavaScript syntax across all extension scripts:

```powershell
Get-ChildItem extension -Filter *.js | ForEach-Object { node --check $_.FullName }
```

Run all 10 automated Node test suites:

```powershell
node tests/test_srs_sync.mjs
node tests/test_cr_catalog.mjs
node tests/test_remote_bridge.mjs
node tests/test_remote_stream.mjs
node tests/test_ai_fallback.mjs
node tests/test_srs.mjs
node tests/test_study.mjs
node tests/test_capture.mjs
node tests/test_quickwins.mjs
node tests/test_remote_session.mjs
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for architectural invariants and contribution guidelines, [CHANGELOG.md](CHANGELOG.md) for release history, and [LICENSE](LICENSE) for license details (MIT).
