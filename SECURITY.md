# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `2.0.x` | Yes |
| `< 2.0.0` | No |

## Security Architecture

Aiyori Extension is designed with local-first privacy and minimal attack surface:

- **API keys stay local:** User-configured LLM API keys (Gemini, Groq, OpenRouter, xAI) are stored strictly in `chrome.storage.local` and are sent only to the corresponding provider API endpoint declared in `manifest.json` `host_permissions`.
- **Sanitized remote state:** `ext_state` messages emitted to Aiyori Hub expose only non-sensitive metadata (configured provider names/booleans, active track, cache hit flag, keepalive state, and sanitized error codes such as `no_key`).
- **No credential traffic over WebSocket:** API keys, browser cookies, and streaming session tokens are never transmitted over `/ws/remote`.
- **Strict navigation allowlist:** Remote `open_episode` commands only allow validated Crunchyroll `/watch/` URLs.
- **No `innerHTML`:** Extension UI and subtitle overlays avoid `innerHTML` across all files in `extension/`.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories:

- **Advisory link:** https://github.com/lecheyes/aiyori-extension/security/advisories/new

Please include:

- Affected extension version (and Aiyori Hub version, if applicable)
- Browser and OS version
- Clear description of the vulnerability and potential impact
- Minimal reproduction steps or proof of concept

> **Reminder:** Never include real API keys, browser cookies, or live session tokens in bug reports or security advisories.

We will acknowledge receipt as promptly as possible, coordinate a fix, and publish an advisory once a patched release is available.
