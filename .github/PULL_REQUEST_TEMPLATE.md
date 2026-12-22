## Summary

<!-- Briefly describe what this PR changes and why. -->

## Related Issue

<!-- e.g., Fixes #123 -->

## Type of Change

- [ ] Bug fix
- [ ] Feature
- [ ] Refactor / Hardening
- [ ] Documentation / Localization
- [ ] Tests

## Testing Performed

<!-- List the commands run and any manual verification steps. -->

- [ ] `Get-ChildItem extension -Filter *.js | ForEach-Object { node --check $_.FullName }`
- [ ] All 7 Node test suites (`test_srs_sync`, `test_cr_catalog`, `test_remote_bridge`, `test_remote_stream`, `test_ai_fallback`, `test_srs`, `test_study`)

## Invariants Checklist

- [ ] Zero `innerHTML` introduced in `extension/`
- [ ] Exact key parity preserved across all 10 `extension/locales/*.json` files (if UI strings changed)
- [ ] 4 popup tabs, `.switch` controls, critical `<style>`, and `loadSettings()` preserved
- [ ] No API keys, cookies, or session tokens sent over `/ws/remote` or logged in `ext_state`
- [ ] No secrets, tokens, or personal filesystem paths committed
