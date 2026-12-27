# Changelog

All notable changes to the **Aiyori** browser extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.3.1] - 2026-12-27

### Changed
- Popup and player overlay restyled after Aiyori Hub: dark theme updated to the Hub's Sapphire palette (Nord unchanged).
- Popup reorganized into five underlined tabs with a new Hub tab, a Hub status badge in the header, and a provider shortcut on the first tab.
- Emojis in the popup, player overlay, and UI locale strings (10 languages) replaced by monochrome icons.

### Fixed
- The Spoiler toggle no longer advertises `Alt+S`, which is used to save the current line.

## [2.3.0] - 2026-12-26

### Added
- **Remote Control protocol v2:** the extension introduces itself to Aiyori Hub (`hello` / `hello_ack`) and uses the capabilities the Hub announces.

### Changed
- **Lighter on the browser:** the `<video>` element is cached and scanned less often, the translation cache is pruned once a day and popup updates are debounced.
- **Per-provider AI settings:** the AI key and model are remembered for each provider, so switching providers no longer discards the other settings.

### Fixed
- The remote session state is kept in `chrome.storage.session`, so it survives the browser putting the extension's background worker to sleep.
- **Capture hardening (`offscreen`):** a capture cancelled while it was still starting no longer keeps the tab captured, a silent socket stops the stream, and an orphaned offscreen document is closed when the extension restarts.
- Captured subtitle messages (`postMessage`) are posted only to the page's own origin, and signed URLs are no longer logged.

### Upgrade Notes
- Paired with **Aiyori Hub `v4.0.0`**.

## [2.2.0] - 2026-12-22

### Added
- **Crunchyroll audio, subtitle & AI target language switching:** Added `episode_versions`, `switch_audio_version` (preserving playback position, volume, and rate), `select_track`, and `set_target_lang` across `cr-catalog.js`, `background.js`, `content.js`, and `remote-bridge.js`.
- **Skip Intro `+1:30` Bitmovin fallback:** Triggers the native Crunchyroll skip button when present, or safely jumps `+90s` via the Bitmovin `MAIN`-world bridge with end-of-episode clamping at `duration - 1`.

### Fixed
- **Long-session subtitle stability & reconnect resilience:** Verified zero cue loss or empty-interval flashes over continuous playback, safe `seq=1` controller reconnects, out-of-buffer MSE seek recovery, and clean `no_key` warning reporting.

### Upgrade Notes
- Paired with **Aiyori Hub `v2.2.0`**.

## [2.1.0] - 2026-12-22

### Added
- **Crunchyroll Explore / Browse catalog ops (`cr-catalog.js`, `background.js`, `tests/test_cr_catalog.mjs`):** Added `browse` and `categories` operations for the Aiyori Hub Explore tab, supporting `popular`, `new`, and `simulcast` (with `seasonal_tag`) feeds, genre filtering, safe pagination with TTL caching, and sanitized responses without leaking credentials.

### Upgrade Notes
- Paired with **Aiyori Hub `v2.1.0`**.

## [2.0.1] - 2026-12-22

### Fixed
- **Bitmovin `MAIN`-world remote control bridge (`interceptor.js`, `remote-bridge.js`):** Route `play`, `pause`, `toggle`, `seek`, `seek_relative`, `set_rate`, `set_volume`, and `toggle_mute` through the Crunchyroll Bitmovin player API in the `MAIN` world (`TA_PLAYER_CMD` / `TA_PLAYER_CMD_RESULT`, 150ms timeout) with automatic HTML5 `<video>` fallback, preventing MSE deadlocks on out-of-buffer seeks.
- **WebSocket `/ws/remote` ping-pong prevention (`background.js`):** Detect peer replacement close events (`remoteReplacedByPeer`), halt aggressive reconnect loops to avoid WebSocket ping-pong between tabs/windows, reclaim control cleanly on active playback (`play`/`playing`/`seeked`) or explicit actions, and keep the heartbeat active whenever remote control is enabled.
- **Unconfigured provider `no_key` reporting & stale error cleanup (`background.js`):** Immediately emit a sanitized `no_key` error in `ext_state` when switching remotely to an LLM provider without a configured API key, and clear stale tab errors when switching back to a configured provider or offline mode.
- **Remote bridge stress-test hardening (`remote-bridge.js`, `tests/test_remote_bridge.mjs`):** Debounce metadata diffs (`200ms`), cache DOM skip/next button scans (`400ms` TTL with invalidation), coalesce rapid video-state bursts (`50ms`), and enforce monotonic command sequence checks (`shouldAcceptCommandSeq`).

### Documentation
- Translated primary repository documentation to English (`README.md`, `CHANGELOG.md`) and preserved the Portuguese guide in `README.pt-BR.md`.
- Added open-source governance and community files (`CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, GitHub issue templates, and pull request template).

### Upgrade Notes
- Paired with **Aiyori Hub `v2.0.1`**.

## [2.0.0] - 2026-12-20

### Added
- **Crunchyroll catalog in `#/remote`:** `continue_watching`, `watchlist`, `search`, `series_seasons`, `season_episodes`, and `open_episode` command (strict `/watch/` allowlist, with no tokens or cookies sent over WebSocket).
- **`1080p` WebRTC streaming:** `1080p | 720p | 480p` presets, clean voice-filter-free audio (`echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled, `128 kbps`), bitrate control (`maintain-resolution`), and automatic tab fill (`tabfill`) on the Bitmovin player.
- **Remote extension controls:** Sanitized `ext_state` emission (configured providers without exposing API keys, tracks, cache hit, keepalive, and explicit error codes), provider/track switching, retranslation, and cache clearing from mobile.
- **MV3 keepalive via `chrome.alarms`:** Keeps the service worker alive only while remote control is enabled.
- **LLM translation quality:** Sliding context and mini-glossary across batches (`llm-context.js`) with automatic failover on `429`, `503`, or timeout to the next configured LLM provider.
- **PC Immersion Study Mode parity:** Larger study language and subtle support translation, **Spoiler Mode** (`Alt+S`) revealing strictly while paused with `0px` layout shift, and full-sentence AI explanations.
- **Bidirectional SRS sync:** `srs-sync.js` integrated with Aiyori Hub `POST /api/srs/sync` featuring `(word, lang)` deduplication, `updatedAt` resolution, and tombstone (`deletedAt`) deletions.

### Fixed
- Captured `captions` tracks (`caption.vtt`) on dubbed episodes.
- Added write locking on `chrome.storage.session` to avoid losing simultaneous tracks.
- Safe rollback on clean reload without hiding native captions before translated subtitles are ready.
- Persisted `volume`, `muted`, and `playbackRate` in `sessionStorage` after `next_episode`.
- Explicitly classified `no_key` errors when no translation API key is configured.

### Upgrade Notes
- Paired with **Aiyori Hub `v2.0.0`**.
- Added the `"alarms"` permission in `manifest.json` for MV3 service worker keepalive; browsers may prompt to reload or re-confirm the extension upon upgrading.

## [1.0.0]

- Initial Manifest V3 release with real-time subtitle translation, free-tier LLM providers + offline fallback, Study Mode with SRS flashcards, and 10-language UI.
