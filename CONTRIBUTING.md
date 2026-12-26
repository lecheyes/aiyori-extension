# Contributing to Aiyori Extension

Thank you for your interest in contributing to **Aiyori Extension**! Contributions are welcome—whether bug reports, localization improvements, tests, or pull requests.

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all interactions.

## Getting Started

1. Fork this repository on GitHub.
2. Create a feature or fix branch from `main`:
   ```bash
   git checkout -b fix/short-description
   ```
3. Make focused, minimal changes following the invariants below.
4. Run all syntax checks and test suites before opening a pull request.

## Repository Layout

- `extension/` — Unpacked Manifest V3 extension source (`manifest.json` at root).
  - `background.js` — Service worker, WebSocket remote bridge, provider failover, keepalive alarms.
  - `interceptor.js` — `MAIN`-world subtitle interceptor and Crunchyroll Bitmovin player API bridge.
  - `remote-bridge.js` — Crunchyroll remote control content script with HTML5 `<video>` fallback.
  - `content.js` / `styles.css` — Overlay renderer, Immersion Study Mode, Spoiler Mode (`Alt+S`).
  - `llm-context.js`, `cr-catalog.js`, `srs_engine.js`, `srs-sync.js` — Modular domain helpers loaded via `importScripts`.
  - `popup.html`, `popup.css`, `popup.js` — 4-tab popup and options UI.
  - `locales/*.json` — 10 UI locale dictionaries with exact key parity.
  - `_locales/*/messages.json` — Chrome Web Store / MV3 manifest metadata messages.
- `tests/` — 10 standalone Node.js test suites verifying sync, catalog, remote control, streaming, AI fallback, SRS, Study Mode, subtitle capture, and session persistence.

## Architectural Invariants

Every pull request must preserve these invariants:

1. **Manifest V3 Compliance:** No remote code execution; declare minimal required permissions.
2. **Zero `innerHTML`:** Always use safe DOM construction (`textContent`, `createElement`, etc.) inside `extension/`.
3. **10-Locale Parity:** Any change to UI strings in `extension/locales/*.json` must preserve identical key sets across all 10 locales (`de`, `en`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR`, `ru`, `zh-CN`).
4. **Popup & Controls Integrity:** Preserve the 4 popup tabs, `.switch` controls, critical inline `<style>`, and `loadSettings()` boot behavior.
5. **Strict Secret Isolation:** API keys remain strictly in `chrome.storage.local`. Never emit API keys, cookies, or session tokens over `/ws/remote` or in `ext_state`.
6. **Isolated Test Sandbox:** Keep `tests/test_ai_fallback.mjs` self-contained without touching host files or making real network requests.
7. **No Secrets or Personal Paths:** Do not commit API keys, tokens, `.env` files, or absolute personal filesystem paths.

## Validation

Before submitting a PR, verify from the repository root:

```powershell
# Syntax check every JS file in extension/
Get-ChildItem extension -Filter *.js | ForEach-Object { node --check $_.FullName }

# Run all 10 Node test suites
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

All commands must exit with code `0`.

## Pull Requests

- Keep commits and PRs focused on a single concern.
- Fill out `.github/PULL_REQUEST_TEMPLATE.md` clearly, including what changed and how it was tested.
- Update `CHANGELOG.md` only when preparing a release or if requested by a maintainer.
