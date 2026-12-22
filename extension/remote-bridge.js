(() => {
  'use strict';

  if (globalThis.__aiyoriRemoteBridgeLoaded) return;
  globalThis.__aiyoriRemoteBridgeLoaded = true;

  const PORT_NAME = 'aiyori-remote';
  const TIMEUPDATE_THROTTLE_MS = 500;
  const MUTATION_DEBOUNCE_MS = 150;
  const META_POLL_MS = 1000;
  const META_DEBOUNCE_MS = 200;
  const BUTTON_SCAN_TTL_MS = 400;
  const VIDEO_BURST_COALESCE_MS = 50;
  const PLAYER_CMD_TIMEOUT_MS = 150;
  const CUES_PATCH_DEBOUNCE_MS = 180;
  const RECONNECT_MIN_MS = 1000;
  const RECONNECT_MAX_MS = 15000;

  const IS_TOP = (() => {
    try {
      return window === window.top;
    } catch (_) {
      return false;
    }
  })();

  const SHOW_SELECTORS = [
    'h4.title a',
    '.show-title-link',
    '[data-t="show-title"]',
    '[class*="show-title"]',
  ];

  const EPISODE_SELECTORS = [
    'h1.title',
    '[data-t="episode-title"]',
    'h1[class*="title"]',
  ];

  const SKIP_SELECTORS = [
    'button[data-testid="skipButton"]',
    'button[data-testid="skip-button"]',
    'button[data-testid="vilos-skip_intro_button"]',
    '[role="button"][data-testid="vilos-skip_intro_button"]',
    'button[data-testid*="skip" i]',
    '[role="button"][data-testid*="skip" i]',
    'button[class*="skip-button" i]',
    'button[class*="skipButton" i]',
  ];

  const SKIP_TEXT_RE = /^(skip(\s+(intro|opening|recap|credits|ending|op|ed))?|pular(\s+(abertura|intro|introdu[çc][ãa]o|resumo|encerramento|cr[ée]ditos))?|saltar(\s+(intro|introducci[óo]n|apertura|resumen))?)$/i;

  const NEXT_EPISODE_SELECTORS = [
    '[data-testid="vilos-next_episode_button"]',
    '[data-testid="nextEpisodeButton"]',
    '[data-testid="next-episode-button"]',
    '[data-testid="up-next-button"]',
    '[data-testid="upNextButton"]',
    'button[data-testid*="next" i]',
    '[role="button"][data-testid*="next" i]',
    '[data-testid*="next-episode" i]',
    '[data-testid*="next_episode" i]',
    '[data-testid*="up-next" i]',
    '[aria-label*="next episode" i]',
    '[aria-label*="up next" i]',
    '[aria-label*="próximo episódio" i]',
    '[aria-label*="proximo episodio" i]',
    '[aria-label*="siguiente episodio" i]',
    '[aria-label*="次のエピソード"]',
    '[class*="next-episode" i]',
    '[class*="nextEpisode" i]',
    '[class*="up-next" i]',
    '[class*="upNext" i]',
  ];

  const NEXT_TEXT_RE = /^(next(\s+episode)?|up\s+next|pr[óo]ximo(\s+epis[óo]dio)?|a\s+seguir|siguiente(\s+episodio)?|次のエピソード|次へ)$/i;

  const TOP_NEXT_LINK_SELECTORS = [
    '[data-t="next-episode"] a[href*="/watch/"]',
    '[data-t*="next-episode" i] a[href*="/watch/"]',
    '[data-t*="up-next" i] a[href*="/watch/"]',
    '[data-testid*="next-episode" i] a[href*="/watch/"]',
    '[data-testid*="up-next" i] a[href*="/watch/"]',
    '[data-testid*="upNext" i] a[href*="/watch/"]',
    'a[data-t*="next-episode" i][href*="/watch/"]',
    'a[data-testid*="next" i][href*="/watch/"]',
    '[class*="up-next" i] a[href*="/watch/"]',
    '[class*="upNext" i] a[href*="/watch/"]',
    '[class*="next-episode" i] a[href*="/watch/"]',
    '[class*="nextEpisode" i] a[href*="/watch/"]',
    '[class*="erc-up-next" i] a[href*="/watch/"]',
    'a[aria-label*="next" i][href*="/watch/"]',
    'a[aria-label*="próximo" i][href*="/watch/"]',
    'a[aria-label*="proximo" i][href*="/watch/"]',
    'a[aria-label*="siguiente" i][href*="/watch/"]',
    'a[aria-label*="次の" i][href*="/watch/"]',
  ];

  const TOP_NEXT_LABEL_RE = /(next(\s+episode)?|up\s+next|pr[óo]ximo(\s+epis[óo]dio)?|a\s+seguir|siguiente(\s+episodio)?|次のエピソード|次の)/i;
  const PREV_LABEL_RE = /(prev(ious)?(\s+episode)?|epis[óo]dio\s+anterior|anterior|前のエピソード)/i;
  const NEXT_ATTR_RE = /(next[-_ ]?episode|up[-_ ]?next|nextepisode|upnext)/i;
  const PREV_ATTR_RE = /(prev(ious)?[-_ ]?episode|prevepisode|previous[-_ ]?episode)/i;
  const VALID_SUB_STATUS = new Set(['waiting_track', 'translating', 'ready']);
  const TRANSITION_GUARD_MS = 2500;
  const PLAYBACK_PREFS_STORAGE_KEY = 'aiyori-remote-playback-prefs';
  const AUDIO_HANDOFF_STORAGE_KEY = 'aiyori_remote_audio_handoff_v1';
  const AUDIO_HANDOFF_TTL_MS = 30000;
  const SEQ_RESET_WINDOW_MS = 5000;
  const SKIP_INTRO_FALLBACK_SEC = 90;
  const RTC_TABFILL_CLASS = 'aiyori-rtc-tabfill';
  const RTC_PLAYER_FILL_CLASS = 'aiyori-rtc-player-fill';

  const IMMEDIATE_EVENTS = [
    'play',
    'playing',
    'pause',
    'seeked',
    'ratechange',
    'volumechange',
    'loadedmetadata',
    'durationchange',
    'ended',
  ];

  let enabled = false;
  let port = null;
  let reconnectTimer = null;
  let reconnectBackoff = RECONNECT_MIN_MS;

  // Top-frame metadata tracking
  let metaPollTimer = null;
  let metaDebounceTimer = null;
  let titleObserver = null;
  let lastMetaUrl = '';
  let lastMetaTitle = '';
  let lastMetaSentKey = '';

  // Video tracking
  let video = null;
  let rtcTabFillActive = false;
  let domObserver = null;
  let mutationTimer = null;
  let timeupdateTimer = null;
  let lastTimeupdateSentAt = 0;
  let lastHasSkipButton = false;
  let lastHasNextEpisode = false;
  let lastButtonScanAt = 0;
  let cachedHasSkipButton = false;
  let cachedHasNextEpisode = false;
  let lastVideoEmitSig = '';
  let lastVideoEmitAt = 0;
  let lastCommandSeq = 0;
  let playerCmdSeq = 0;
  let pendingAudioHandoff = null;

  // Subtitle / cues forwarding (Phase 2)
  let knownEpisodeId = '';
  const pendingPatchMap = new Map();
  let pendingPatchEpId = '';
  let patchDebounceTimer = null;

  function resolveDefaultSessionStorage() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
    } catch (_) { /* ignore */ }
    return null;
  }

  function findPlayerFillTarget(videoEl, docRef) {
    if (!videoEl) return null;
    try {
      if (typeof videoEl.closest === 'function') {
        const bm = videoEl.closest('.bitmovinplayer-container');
        if (bm) return bm;
        const wrap = videoEl.closest('[class*="player-container"], [data-testid*="player"]');
        if (wrap && wrap !== (docRef && docRef.body)) return wrap;
      }
    } catch (_) { /* ignore */ }
    if (videoEl.parentElement && (!docRef || videoEl.parentElement !== docRef.body)) {
      return videoEl.parentElement;
    }
    return videoEl;
  }

  function applyRtcTabFill(active, docRef, videoEl) {
    const doc = docRef || (typeof document !== 'undefined' ? document : null);
    if (!doc || !doc.documentElement || !doc.documentElement.classList) return false;
    const htmlCl = doc.documentElement.classList;
    if (typeof doc.querySelectorAll === 'function') {
      try {
        for (const el of doc.querySelectorAll(`.${RTC_PLAYER_FILL_CLASS}`)) {
          if (el && el.classList) el.classList.remove(RTC_PLAYER_FILL_CLASS);
        }
      } catch (_) { /* ignore */ }
    }
    if (!active) {
      htmlCl.remove(RTC_TABFILL_CLASS);
      return false;
    }
    const target = findPlayerFillTarget(videoEl, doc);
    if (!target || !target.classList) {
      htmlCl.remove(RTC_TABFILL_CLASS);
      return false;
    }
    target.classList.add(RTC_PLAYER_FILL_CLASS);
    htmlCl.add(RTC_TABFILL_CLASS);
    return true;
  }

  // Pure helper: guarda de preferências de volume/muted/playbackRate na troca de episódio (persistido em sessionStorage)
  function createPlaybackPreferenceGuard(options = {}) {
    const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    const guardMs = Number.isFinite(options.guardMs) ? options.guardMs : TRANSITION_GUARD_MS;
    const storage = Object.prototype.hasOwnProperty.call(options, 'storage')
      ? options.storage
      : resolveDefaultSessionStorage();
    const storageKey = options.storageKey || PLAYBACK_PREFS_STORAGE_KEY;
    let desiredVolume = null;
    let desiredMuted = null;
    let desiredRate = null;
    let transitionUntil = 0;
    let needsReapply = false;
    let reapplying = false;
    let lastReappliedKey = '';
    let transitionReapplyCount = 0;

    function hasAnyPreference() {
      return desiredVolume !== null || desiredMuted !== null || desiredRate !== null;
    }

    function persist() {
      if (!storage || typeof storage.setItem !== 'function') return;
      try {
        if (!hasAnyPreference()) {
          if (typeof storage.removeItem === 'function') storage.removeItem(storageKey);
          return;
        }
        storage.setItem(storageKey, JSON.stringify({ desiredVolume, desiredMuted, desiredRate }));
      } catch (_) { /* ignore quota / private mode */ }
    }

    function hydrate() {
      if (!storage || typeof storage.getItem !== 'function') return;
      try {
        const raw = storage.getItem(storageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        if (typeof parsed.desiredVolume === 'number' && Number.isFinite(parsed.desiredVolume)) {
          desiredVolume = clamp(parsed.desiredVolume, 0, 1);
        }
        if (typeof parsed.desiredMuted === 'boolean') {
          desiredMuted = parsed.desiredMuted;
        }
        if (typeof parsed.desiredRate === 'number' && Number.isFinite(parsed.desiredRate) && parsed.desiredRate > 0) {
          desiredRate = clamp(parsed.desiredRate, 0.25, 4);
        }
        if (hasAnyPreference()) {
          needsReapply = true;
          transitionUntil = nowFn() + guardMs;
        }
      } catch (_) { /* ignore malformed storage */ }
    }

    hydrate();

    return {
      recordRemoteVolume(vol, muted) {
        if (typeof vol === 'number' && Number.isFinite(vol)) {
          desiredVolume = clamp(vol, 0, 1);
        }
        if (typeof muted === 'boolean') {
          desiredMuted = muted;
        }
        persist();
      },
      recordRemoteMute(muted) {
        if (typeof muted === 'boolean') {
          desiredMuted = muted;
        }
        persist();
      },
      recordRemoteRate(rate) {
        if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
          desiredRate = clamp(rate, 0.25, 4);
        }
        persist();
      },
      onManualMediaChange(media) {
        if (reapplying || !media) return false;
        if (nowFn() < transitionUntil) return false;
        if (typeof media.volume === 'number' && Number.isFinite(media.volume)) {
          desiredVolume = clamp(media.volume, 0, 1);
        }
        if (typeof media.muted === 'boolean') {
          desiredMuted = media.muted;
        }
        if (typeof media.playbackRate === 'number' && Number.isFinite(media.playbackRate) && media.playbackRate > 0) {
          desiredRate = clamp(media.playbackRate, 0.25, 4);
        }
        persist();
        return true;
      },
      markEpisodeTransition() {
        transitionUntil = nowFn() + guardMs;
        transitionReapplyCount = 0;
        if (hasAnyPreference()) {
          needsReapply = true;
          lastReappliedKey = '';
        }
      },
      reapplyIfInTransition(media) {
        if (reapplying || !media || !hasAnyPreference()) return false;
        if (nowFn() >= transitionUntil || transitionReapplyCount >= 10) return false;
        reapplying = true;
        let changed = false;
        try {
          if (desiredVolume !== null && Math.abs(finiteNum(media.volume, 1) - desiredVolume) > 0.01) {
            media.volume = desiredVolume;
            changed = true;
          }
          if (desiredMuted !== null && Boolean(media.muted) !== desiredMuted) {
            media.muted = desiredMuted;
            changed = true;
          }
          if (desiredRate !== null && Math.abs(finiteNum(media.playbackRate, 1) - desiredRate) > 0.01) {
            media.playbackRate = desiredRate;
            changed = true;
          }
          if (changed) transitionReapplyCount += 1;
        } catch (_) {
          // Ignore media property errors
        } finally {
          reapplying = false;
        }
        return changed;
      },
      reapplyOnLoadedMetadata(media, transitionKey = '') {
        if (!media || !hasAnyPreference()) return false;
        const key = String(transitionKey || '');
        if (!needsReapply && (!key || key === lastReappliedKey)) return false;
        reapplying = true;
        transitionUntil = Math.max(transitionUntil, nowFn() + 1000);
        let changed = false;
        try {
          if (desiredVolume !== null && Math.abs(finiteNum(media.volume, 1) - desiredVolume) > 0.01) {
            media.volume = desiredVolume;
            changed = true;
          }
          if (desiredMuted !== null && Boolean(media.muted) !== desiredMuted) {
            media.muted = desiredMuted;
            changed = true;
          }
          if (desiredRate !== null && Math.abs(finiteNum(media.playbackRate, 1) - desiredRate) > 0.01) {
            media.playbackRate = desiredRate;
            changed = true;
          }
        } catch (_) {
          // Ignore media property errors
        } finally {
          reapplying = false;
          needsReapply = false;
          if (key) lastReappliedKey = key;
        }
        return changed;
      },
      getPreferences() {
        return { desiredVolume, desiredMuted, desiredRate };
      },
      reset() {
        desiredVolume = null;
        desiredMuted = null;
        desiredRate = null;
        transitionUntil = 0;
        needsReapply = false;
        reapplying = false;
        lastReappliedKey = '';
        persist();
      },
    };
  }

  const prefGuard = createPlaybackPreferenceGuard();

  function safeRuntimeValid() {
    try {
      return Boolean(chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function post(msg) {
    if (!port) return;
    try {
      port.postMessage(msg);
    } catch (_) {
      // Port disconnected; onDisconnect handles cleanup/reconnect.
    }
  }

  function finiteNum(n, fallback) {
    return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  // ---------- Subtitle / cues bridge (Phase 2) ----------

  function extractEpisodeIdFromUrl(href) {
    const m = String(href || '').match(/crunchyroll\.com\/(?:[a-z-]+\/)?watch\/([A-Z0-9]+)/i);
    return m ? m[1].toUpperCase() : '';
  }

  function resolveEpisodeId(hint) {
    const clean = String(hint || '').trim().toUpperCase();
    if (clean) return clean;
    if (knownEpisodeId) return knownEpisodeId;
    return IS_TOP ? extractEpisodeIdFromUrl(location.href) : '';
  }

  function clearPendingPatch() {
    if (patchDebounceTimer) {
      clearTimeout(patchDebounceTimer);
      patchDebounceTimer = null;
    }
    pendingPatchMap.clear();
    pendingPatchEpId = '';
  }

  function flushPendingPatch() {
    if (patchDebounceTimer) {
      clearTimeout(patchDebounceTimer);
      patchDebounceTimer = null;
    }
    if (!enabled || pendingPatchMap.size === 0) return;
    const cues = Array.from(pendingPatchMap.values()).sort((a, b) => a.id - b.id);
    const ep = resolveEpisodeId(pendingPatchEpId);
    pendingPatchMap.clear();
    pendingPatchEpId = '';
    post({ type: 'remote:cues', mode: 'patch', episodeId: ep, cues });
  }

  function onContentCues(e) {
    if (!enabled || !e || !e.detail) return;
    const d = e.detail;
    const mode = d.mode === 'patch' ? 'patch' : 'full';
    const ep = resolveEpisodeId(d.episodeId);
    const cues = Array.isArray(d.cues) ? d.cues : [];
    const forceClear = Boolean(d.forceClear);
    if (mode === 'full') {
      clearPendingPatch();
      post({ type: 'remote:cues', mode: 'full', episodeId: ep, cues, forceClear });
      return;
    }
    if (ep) pendingPatchEpId = ep;
    for (const c of cues) {
      const idNum = c && Number(c.id);
      if (c && Number.isFinite(idNum)) {
        pendingPatchMap.set(Math.trunc(idNum), c);
      }
    }
    if (pendingPatchMap.size > 0 && !patchDebounceTimer) {
      patchDebounceTimer = setTimeout(flushPendingPatch, CUES_PATCH_DEBOUNCE_MS);
    }
  }

  function onContentSubtitleState(e) {
    if (!enabled || !e || !e.detail) return;
    const d = e.detail;
    const rawStatus = String(d.status || '');
    const status = VALID_SUB_STATUS.has(rawStatus) ? rawStatus : (d.active ? 'ready' : 'waiting_track');
    const translatedCount = Math.max(0, Math.trunc(finiteNum(Number(d.translatedCount), 0)));
    const totalCount = Math.max(0, Math.trunc(finiteNum(Number(d.totalCount), 0)));
    post({
      type: 'remote:subtitle_state',
      episodeId: resolveEpisodeId(d.episodeId),
      active: Boolean(d.active),
      studentMode: Boolean(d.studentMode),
      swapEmphasis: Boolean(d.swapEmphasis),
      srcLang: String(d.srcLang || ''),
      targetLang: String(d.targetLang || ''),
      offset: Number.isFinite(Number(d.offset)) ? Number(d.offset) : 0,
      status,
      translatedCount,
      totalCount,
    });
  }

  function requestContentSync() {
    try {
      window.dispatchEvent(new CustomEvent('aiyori:remote:sync_request'));
    } catch (_) {
      // Ignore if content script is not present
    }
  }

  // ---------- Element visibility & Skip Intro detection ----------

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled) return false;
    try {
      const style = window.getComputedStyle(el);
      if (!style) return false;
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (_) {
      return false;
    }
  }

  function isClickableSkipCandidate(el) {
    if (!el || !isElementVisible(el)) return false;
    const tag = String(el.tagName || '').toUpperCase();
    const role = String(getAttr(el, 'role') || '').toLowerCase();
    if (tag !== 'BUTTON' && tag !== 'A' && role !== 'button') return false;
    if (String(getAttr(el, 'aria-disabled') || '').toLowerCase() === 'true') return false;
    const tid = String(getAttr(el, 'data-testid') || '').toLowerCase();
    if (tid.includes('icon')) return false;
    return true;
  }

  function findSkipButton() {
    try {
      for (const sel of SKIP_SELECTORS) {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (isClickableSkipCandidate(el)) return el;
        }
      }
      const buttons = document.querySelectorAll('button, [role="button"]');
      for (const btn of buttons) {
        if (!isClickableSkipCandidate(btn)) continue;
        const text = String(btn.textContent || '').trim().replace(/\s+/g, ' ');
        const aria = String(btn.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
        if ((text && text.length <= 40 && SKIP_TEXT_RE.test(text))
          || (aria && aria.length <= 40 && SKIP_TEXT_RE.test(aria))) {
          return btn;
        }
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function getAttr(el, name) {
    if (!el) return '';
    try {
      if (typeof el.getAttribute === 'function') {
        const val = el.getAttribute(name);
        if (val != null) return String(val);
      }
    } catch (_) { /* ignore */ }
    if (name === 'class' && typeof el.className === 'string') return el.className;
    if (name === 'href' && typeof el.href === 'string') return el.href;
    return '';
  }

  function isElementUsable(el) {
    if (!el) return false;
    if (el.isConnected === false) return false;
    if (el.disabled === true) return false;
    if (getAttr(el, 'aria-disabled').trim().toLowerCase() === 'true') return false;
    return true;
  }

  function findNextEpisodeButton(docRef, visibleFn) {
    const doc = docRef || (typeof document !== 'undefined' ? document : null);
    const checkVis = typeof visibleFn === 'function' ? visibleFn : isElementVisible;
    if (!doc) return null;
    let hiddenFallback = null;
    const isPrevEl = (el) => {
      const text = String(el.textContent || '').trim().replace(/\s+/g, ' ');
      const aria = getAttr(el, 'aria-label').trim().replace(/\s+/g, ' ');
      const attrs = `${getAttr(el, 'data-testid')} ${getAttr(el, 'data-t')} ${getAttr(el, 'class')}`;
      return (PREV_LABEL_RE.test(text) && !TOP_NEXT_LABEL_RE.test(text))
        || (PREV_LABEL_RE.test(aria) && !TOP_NEXT_LABEL_RE.test(aria))
        || (PREV_ATTR_RE.test(attrs) && !NEXT_ATTR_RE.test(attrs));
    };

    try {
      for (const sel of NEXT_EPISODE_SELECTORS) {
        const list = doc.querySelectorAll(sel) || [];
        for (const el of list) {
          if (!isElementUsable(el) || isPrevEl(el)) continue;
          if (checkVis(el)) return el;
          if (!hiddenFallback) hiddenFallback = el;
        }
      }
      const buttons = doc.querySelectorAll('button, [role="button"], a[role="button"], a[href*="/watch/"]') || [];
      for (const btn of buttons) {
        if (!isElementUsable(btn) || isPrevEl(btn)) continue;
        const text = String(btn.textContent || '').trim().replace(/\s+/g, ' ');
        const aria = getAttr(btn, 'aria-label').trim().replace(/\s+/g, ' ');
        if ((text && text.length <= 50 && NEXT_TEXT_RE.test(text))
          || (aria && aria.length <= 50 && NEXT_TEXT_RE.test(aria))) {
          if (checkVis(btn)) return btn;
          if (!hiddenFallback) hiddenFallback = btn;
        }
      }
    } catch (_) {
      return null;
    }
    return hiddenFallback;
  }

  function resolveWatchHref(href, baseHref) {
    try {
      const u = new URL(href, baseHref || (typeof location !== 'undefined' ? location.href : 'https://www.crunchyroll.com/'));
      if (!/(^|\.)crunchyroll\.com$/i.test(u.hostname)) return '';
      if (!/\/watch\/[A-Z0-9]+/i.test(u.pathname)) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function extractUniqueWatchIds(container, baseHref, curEpId) {
    const ids = new Set();
    if (!container || typeof container.querySelectorAll !== 'function') return ids;
    try {
      const list = container.querySelectorAll('a[href*="/watch/"]') || [];
      for (const el of list) {
        const resolved = resolveWatchHref(getAttr(el, 'href'), baseHref);
        if (!resolved) continue;
        const epId = extractEpisodeIdFromUrl(resolved);
        if (epId && (!curEpId || epId !== curEpId)) ids.add(epId);
      }
    } catch (_) { /* ignore */ }
    return ids;
  }

  function matchesNextShortText(raw) {
    const txt = String(raw || '').trim().replace(/\s+/g, ' ');
    return Boolean(txt && txt.length <= 60 && TOP_NEXT_LABEL_RE.test(txt) && !PREV_LABEL_RE.test(txt));
  }

  function matchesPrevShortText(raw) {
    const txt = String(raw || '').trim().replace(/\s+/g, ' ');
    return Boolean(txt && txt.length <= 60 && PREV_LABEL_RE.test(txt) && !TOP_NEXT_LABEL_RE.test(txt));
  }

  function getNodeAttrs(node) {
    return `${getAttr(node, 'data-t')} ${getAttr(node, 'data-testid')} ${getAttr(node, 'aria-label')} ${getAttr(node, 'class')}`;
  }

  function isPrevNode(node) {
    if (!node) return false;
    const attrs = getNodeAttrs(node);
    if (PREV_ATTR_RE.test(attrs) && !NEXT_ATTR_RE.test(attrs)) return true;
    const prevSib = node.previousElementSibling;
    if (prevSib && matchesPrevShortText(prevSib.textContent)) return true;
    const children = node.children || [];
    for (const ch of children) {
      if (ch && ch.tagName && /^(H[1-5]|SPAN|P|LABEL)$/i.test(ch.tagName) && matchesPrevShortText(ch.textContent)) {
        return true;
      }
    }
    return false;
  }

  function hasNextHeadingInNode(node) {
    if (!node) return false;
    const prevSib = node.previousElementSibling;
    if (prevSib && matchesNextShortText(prevSib.textContent)) return true;
    try {
      if (typeof node.querySelectorAll === 'function') {
        const heads = node.querySelectorAll('h1, h2, h3, h4, h5, span, p, label, [role="heading"]') || [];
        for (const h of heads) {
          if (matchesNextShortText(h && h.textContent)) return true;
        }
      }
    } catch (_) { /* ignore */ }
    const children = node.children || [];
    for (const ch of children) {
      if (ch && ch.tagName && /^(H[1-5]|SPAN|P|LABEL)$/i.test(ch.tagName) && matchesNextShortText(ch.textContent)) {
        return true;
      }
    }
    return false;
  }

  function findTopNextEpisodeLink(docRef, currentHref) {
    const doc = docRef || (typeof document !== 'undefined' ? document : null);
    if (!doc) return null;
    const base = String(currentHref || (typeof location !== 'undefined' ? location.href : ''));
    const curEpId = extractEpisodeIdFromUrl(base);

    const acceptLink = (el) => {
      if (!el) return null;
      const rawHref = getAttr(el, 'href');
      const resolved = resolveWatchHref(rawHref, base);
      if (!resolved) return null;
      const targetEpId = extractEpisodeIdFromUrl(resolved);
      if (!targetEpId || (curEpId && targetEpId === curEpId)) return null;
      return { element: el, href: resolved, episodeId: targetEpId };
    };

    try {
      for (const sel of TOP_NEXT_LINK_SELECTORS) {
        const list = doc.querySelectorAll(sel) || [];
        for (const el of list) {
          if (isPrevNode(el)) continue;
          const hit = acceptLink(el);
          if (hit) return hit;
        }
      }
      const links = doc.querySelectorAll('a[href*="/watch/"]') || [];
      for (const el of links) {
        const hit = acceptLink(el);
        if (!hit) continue;
        const text = String(el.textContent || '').trim().replace(/\s+/g, ' ');
        const aria = getAttr(el, 'aria-label').trim().replace(/\s+/g, ' ');
        const title = getAttr(el, 'title').trim().replace(/\s+/g, ' ');
        const attrs = getNodeAttrs(el);
        const selfPrev = (PREV_LABEL_RE.test(text) || PREV_LABEL_RE.test(aria) || PREV_ATTR_RE.test(attrs))
          && !TOP_NEXT_LABEL_RE.test(text) && !TOP_NEXT_LABEL_RE.test(aria) && !NEXT_ATTR_RE.test(attrs);
        if (selfPrev) continue;
        if (TOP_NEXT_LABEL_RE.test(text) || TOP_NEXT_LABEL_RE.test(aria) || TOP_NEXT_LABEL_RE.test(title) || NEXT_ATTR_RE.test(attrs)) {
          return hit;
        }

        let cur = el.parentElement;
        for (let depth = 0; cur && depth < 4; depth++, cur = cur.parentElement) {
          if (isPrevNode(cur)) break;
          const watchIds = extractUniqueWatchIds(cur, base, curEpId);
          if (watchIds.size > 1) break;
          const curAttrs = getNodeAttrs(cur);
          if (NEXT_ATTR_RE.test(curAttrs) && !PREV_ATTR_RE.test(curAttrs)) {
            return hit;
          }
          if (hasNextHeadingInNode(cur)) {
            return hit;
          }
        }
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  // ---------- Top-frame SPA metadata ----------

  function readFirstText(selectors) {
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        const txt = el && el.textContent ? el.textContent.trim().replace(/\s+/g, ' ') : '';
        if (txt) return txt;
      } catch (_) {
        // Ignore invalid/unavailable selector
      }
    }
    return '';
  }

  function cleanDocTitle(raw) {
    return String(raw || '')
      .trim()
      .replace(/\s*[-–|]\s*(watch on crunchyroll|assista na crunchyroll|ver en crunchyroll|crunchyroll)\s*$/i, '')
      .trim();
  }

  function extractMeta() {
    const href = String(location.href || '');
    const path = String(location.pathname || '');
    const isWatch = /\/watch\//i.test(path) || /\/watch\//i.test(href);
    const episodeUrl = isWatch ? href : '';

    const show = readFirstText(SHOW_SELECTORS);
    const ep = readFirstText(EPISODE_SELECTORS);
    let title = '';
    if (show && ep) {
      title = ep.toLowerCase().includes(show.toLowerCase()) ? ep : `${show} — ${ep}`;
    } else {
      title = show || ep || cleanDocTitle(document.title);
    }

    const nextLink = findTopNextEpisodeLink(document, href);
    const hasNextEpisode = Boolean(nextLink);
    const nextEpisodeUrl = nextLink ? nextLink.href : '';

    return { title, episodeUrl, isWatch, hasNextEpisode, nextEpisodeUrl };
  }

  function emitMeta(force) {
    if (!IS_TOP || !enabled) return;
    const meta = extractMeta();
    const key = `${meta.episodeUrl}\n${meta.title}\n${meta.isWatch ? 1 : 0}\n${meta.hasNextEpisode ? 1 : 0}\n${meta.nextEpisodeUrl}`;
    if (!force && key === lastMetaSentKey) return;
    lastMetaUrl = location.href;
    lastMetaTitle = document.title;
    lastMetaSentKey = key;
    post({
      type: 'remote:meta',
      title: meta.title,
      episodeUrl: meta.episodeUrl,
      isWatch: meta.isWatch,
      hasNextEpisode: meta.hasNextEpisode,
      nextEpisodeUrl: meta.nextEpisodeUrl,
    });
  }

  function checkMetaDiff() {
    if (!IS_TOP || !enabled) return;
    const meta = extractMeta();
    const key = `${meta.episodeUrl}\n${meta.title}\n${meta.isWatch ? 1 : 0}\n${meta.hasNextEpisode ? 1 : 0}\n${meta.nextEpisodeUrl}`;
    if (location.href !== lastMetaUrl || document.title !== lastMetaTitle || key !== lastMetaSentKey) {
      emitMeta(false);
    }
  }

  function onHistoryNav() {
    checkMetaDiff();
    setTimeout(checkMetaDiff, 250);
  }

  function scheduleMetaDiff() {
    if (!IS_TOP || !enabled || metaDebounceTimer) return;
    metaDebounceTimer = setTimeout(() => {
      metaDebounceTimer = null;
      checkMetaDiff();
    }, META_DEBOUNCE_MS);
  }

  function setupTopMetaListeners() {
    if (!IS_TOP) return;
    window.addEventListener('popstate', onHistoryNav);
    window.addEventListener('hashchange', onHistoryNav);
    try {
      const head = document.head || document.documentElement;
      if (head && typeof MutationObserver === 'function') {
        titleObserver = new MutationObserver(() => scheduleMetaDiff());
        titleObserver.observe(head, { childList: true, subtree: true, characterData: true });
      }
    } catch (_) {
      // Fallback polling covers environments where head observer fails.
    }
    metaPollTimer = setInterval(checkMetaDiff, META_POLL_MS);
  }

  function teardownTopMetaListeners() {
    if (!IS_TOP) return;
    window.removeEventListener('popstate', onHistoryNav);
    window.removeEventListener('hashchange', onHistoryNav);
    if (titleObserver) {
      titleObserver.disconnect();
      titleObserver = null;
    }
    if (metaDebounceTimer) {
      clearTimeout(metaDebounceTimer);
      metaDebounceTimer = null;
    }
    if (metaPollTimer) {
      clearInterval(metaPollTimer);
      metaPollTimer = null;
    }
    lastMetaUrl = '';
    lastMetaTitle = '';
    lastMetaSentKey = '';
  }

  // ---------- Video discovery, listeners & state emission ----------

  function findBestVideo() {
    let list;
    try {
      list = document.querySelectorAll('video');
    } catch (_) {
      return null;
    }
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];

    let best = list[0];
    let bestScore = -1;
    for (const v of list) {
      let score = 0;
      if (v.readyState > 0) score += 1000;
      if (v.currentSrc || v.src) score += 500;
      try {
        const rect = v.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          score += Math.min(499, Math.round((rect.width * rect.height) / 10000));
        }
      } catch (_) {
        // Ignore layout errors
      }
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function clearTimeupdateTimer() {
    if (timeupdateTimer) {
      clearTimeout(timeupdateTimer);
      timeupdateTimer = null;
    }
  }

  function invalidateButtonCache() {
    lastButtonScanAt = 0;
  }

  function readPlayerButtons(force = false) {
    const now = Date.now();
    if (!force && lastButtonScanAt > 0 && (now - lastButtonScanAt) < BUTTON_SCAN_TTL_MS) {
      return { hasSkip: cachedHasSkipButton, hasNext: cachedHasNextEpisode };
    }
    cachedHasSkipButton = Boolean(findSkipButton());
    cachedHasNextEpisode = Boolean(findNextEpisodeButton());
    lastButtonScanAt = now;
    return { hasSkip: cachedHasSkipButton, hasNext: cachedHasNextEpisode };
  }

  function buildVideoPayload(eventName) {
    if (!video) return null;
    const { hasSkip, hasNext } = readPlayerButtons(false);
    lastHasSkipButton = hasSkip;
    lastHasNextEpisode = hasNext;
    return {
      type: 'remote:video',
      event: eventName,
      playing: !video.paused && !video.ended,
      currentTime: finiteNum(video.currentTime, 0),
      duration: finiteNum(video.duration, 0),
      playbackRate: finiteNum(video.playbackRate, 1),
      volume: clamp(finiteNum(video.volume, 1), 0, 1),
      muted: Boolean(video.muted),
      hasSkipButton: hasSkip,
      hasNextEpisode: hasNext,
      lastCommandSeq,
    };
  }

  function emitVideoState(eventName) {
    if (!enabled || !video) return;
    clearTimeupdateTimer();
    const payload = buildVideoPayload(eventName);
    if (!payload) return;
    const now = Date.now();
    const sig = `${payload.playing ? 1 : 0}|${Math.round(payload.currentTime * 10)}|${payload.playbackRate}|${payload.volume}|${payload.muted ? 1 : 0}|${payload.hasSkipButton ? 1 : 0}|${payload.hasNextEpisode ? 1 : 0}|${payload.lastCommandSeq}`;
    if (eventName !== 'sync' && eventName !== 'attached' && eventName !== 'ended'
      && sig === lastVideoEmitSig && (now - lastVideoEmitAt) < VIDEO_BURST_COALESCE_MS) {
      return;
    }
    lastTimeupdateSentAt = now;
    lastVideoEmitAt = now;
    lastVideoEmitSig = sig;
    post(payload);
  }

  function onTimeUpdate() {
    if (!enabled || !video) return;
    const now = Date.now();
    const elapsed = now - lastTimeupdateSentAt;
    if (elapsed >= TIMEUPDATE_THROTTLE_MS) {
      emitVideoState('timeupdate');
      return;
    }
    if (!timeupdateTimer) {
      timeupdateTimer = setTimeout(() => {
        timeupdateTimer = null;
        if (enabled && video) emitVideoState('timeupdate');
      }, TIMEUPDATE_THROTTLE_MS - elapsed);
    }
  }

  const eventHandlers = {};
  for (const ev of IMMEDIATE_EVENTS) {
    eventHandlers[ev] = () => {
      if ((ev === 'loadedmetadata' || ev === 'play' || ev === 'playing') && video) {
        const transKey = (ev === 'play' || ev === 'playing')
          ? ''
          : `${knownEpisodeId}|${video.currentSrc || video.src || ''}|${finiteNum(video.duration, 0)}`;
        prefGuard.reapplyOnLoadedMetadata(video, transKey);
        if (ev === 'loadedmetadata' || ev === 'play' || ev === 'playing') applyPendingAudioHandoff(video);
      } else if ((ev === 'volumechange' || ev === 'ratechange') && video) {
        if (!prefGuard.onManualMediaChange(video)) {
          prefGuard.reapplyIfInTransition(video);
        }
      }
      emitVideoState(ev);
    };
  }

  function detachVideo() {
    clearTimeupdateTimer();
    invalidateButtonCache();
    lastVideoEmitSig = '';
    lastVideoEmitAt = 0;
    if (!video) return;
    for (const ev of IMMEDIATE_EVENTS) {
      video.removeEventListener(ev, eventHandlers[ev]);
    }
    video.removeEventListener('timeupdate', onTimeUpdate);
    video = null;
    lastHasSkipButton = false;
    lastHasNextEpisode = false;
  }

  function attachVideo(next) {
    if (video === next) return;
    detachVideo();
    video = next;
    prefGuard.markEpisodeTransition();
    for (const ev of IMMEDIATE_EVENTS) {
      video.addEventListener(ev, eventHandlers[ev]);
    }
    video.addEventListener('timeupdate', onTimeUpdate);
    if (video.readyState >= 1) {
      const transKey = `${knownEpisodeId}|${video.currentSrc || video.src || ''}|${finiteNum(video.duration, 0)}`;
      prefGuard.reapplyOnLoadedMetadata(video, transKey);
      applyPendingAudioHandoff(video);
    }
    if (IS_TOP && rtcTabFillActive) applyRtcTabFill(true, document, video);
    emitVideoState('attached');
  }

  function scanDom() {
    if (!enabled) return;
    if (IS_TOP) checkMetaDiff();
    const next = findBestVideo();
    if (next && next !== video) {
      attachVideo(next);
    } else if (!next && video) {
      detachVideo();
      post({ type: 'remote:video_gone' });
    } else if (video) {
      const { hasSkip, hasNext } = readPlayerButtons(false);
      if (hasSkip !== lastHasSkipButton || hasNext !== lastHasNextEpisode) {
        emitVideoState('skip_change');
      }
    }
  }

  function scheduleDomScan() {
    if (mutationTimer || !enabled) return;
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      scanDom();
    }, MUTATION_DEBOUNCE_MS);
  }

  function setupDomObserver() {
    try {
      const root = document.documentElement || document.body;
      if (root && typeof MutationObserver === 'function') {
        domObserver = new MutationObserver(scheduleDomScan);
        domObserver.observe(root, { childList: true, subtree: true });
      }
    } catch (_) {
      // Ignore if DOM root cannot be observed
    }
    scanDom();
  }

  function teardownDomObserver() {
    if (mutationTimer) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
    if (domObserver) {
      domObserver.disconnect();
      domObserver = null;
    }
  }

  // ---------- Command execution ----------

  function tryPlay(targetVideo) {
    let result;
    try {
      result = targetVideo.play();
    } catch (err) {
      if (err && err.name === 'NotAllowedError') {
        post({
          type: 'remote:notice',
          code: 'autoplay_blocked',
          message: 'Reprodução bloqueada pelo navegador (autoplay). Clique no player para liberar.',
        });
      }
      emitVideoState('command');
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        () => emitVideoState('command'),
        (err) => {
          if (err && err.name === 'NotAllowedError') {
            post({
              type: 'remote:notice',
              code: 'autoplay_blocked',
              message: 'Reprodução bloqueada pelo navegador (autoplay). Clique no player para liberar.',
            });
          }
          emitVideoState('command');
        }
      );
      return;
    }
    emitVideoState('command');
  }

  function shouldAcceptCommandSeq(incomingSeq, lastSeq) {
    const inc = Number(incomingSeq);
    if (!Number.isFinite(inc) || inc <= 0) return true;
    const prev = Number.isFinite(Number(lastSeq)) ? Math.trunc(Number(lastSeq)) : 0;
    return Math.trunc(inc) > prev;
  }

  function createCommandSeqTracker(options = {}) {
    const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    const resetWindowMs = Number.isFinite(options.resetWindowMs) ? options.resetWindowMs : SEQ_RESET_WINDOW_MS;
    const byController = new Map();
    return {
      accept(incomingSeq, controllerId) {
        const inc = Number(incomingSeq);
        if (!Number.isFinite(inc) || inc <= 0) return true;
        const seqInt = Math.trunc(inc);
        const key = (typeof controllerId === 'string' && controllerId.trim()) ? controllerId.trim().slice(0, 64) : '_default';
        const now = nowFn();
        const prev = byController.get(key);
        if (!prev) {
          byController.set(key, { lastSeq: seqInt, lastAt: now });
          if (byController.size > 32) {
            const firstKey = byController.keys().next().value;
            if (firstKey !== undefined) byController.delete(firstKey);
          }
          return true;
        }
        if (seqInt > prev.lastSeq) {
          prev.lastSeq = seqInt;
          prev.lastAt = now;
          return true;
        }
        if (seqInt === prev.lastSeq && (now - prev.lastAt) < resetWindowMs) {
          return false;
        }
        if (seqInt < prev.lastSeq && (seqInt === 1 || (now - prev.lastAt) >= resetWindowMs)) {
          prev.lastSeq = seqInt;
          prev.lastAt = now;
          return true;
        }
        if (seqInt === prev.lastSeq && (now - prev.lastAt) >= resetWindowMs) {
          prev.lastAt = now;
          return true;
        }
        return false;
      },
      reset() {
        byController.clear();
      },
    };
  }

  const commandSeqTracker = createCommandSeqTracker();

  function computeSkipIntroTarget(currentTime, duration, delta = SKIP_INTRO_FALLBACK_SEC) {
    const cur = finiteNum(currentTime, 0);
    const dur = Number(duration);
    const maxSeek = Number.isFinite(dur) && dur > 1 ? dur - 1 : (Number.isFinite(dur) && dur > 0 ? dur : Infinity);
    const step = Number.isFinite(Number(delta)) ? Number(delta) : SKIP_INTRO_FALLBACK_SEC;
    return clamp(cur + step, 0, maxSeek);
  }

  function createAudioSwitchHandoff(options = {}) {
    const storage = Object.prototype.hasOwnProperty.call(options, 'storage')
      ? options.storage
      : resolveDefaultSessionStorage();
    const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : AUDIO_HANDOFF_TTL_MS;
    const storageKey = options.storageKey || AUDIO_HANDOFF_STORAGE_KEY;

    return {
      save(data) {
        if (!storage || typeof storage.setItem !== 'function' || !data || typeof data !== 'object') return false;
        const payload = {
          currentTime: Math.max(0, finiteNum(data.currentTime, 0)),
          volume: clamp(finiteNum(data.volume, 1), 0, 1),
          muted: Boolean(data.muted),
          playbackRate: clamp(finiteNum(data.playbackRate, 1), 0.25, 4),
          playing: Boolean(data.playing),
          targetGuid: String(data.targetGuid || '').trim().toUpperCase().slice(0, 32),
          at: nowFn(),
        };
        try {
          storage.setItem(storageKey, JSON.stringify(payload));
          return true;
        } catch (_) {
          return false;
        }
      },
      consume(currentEpId) {
        if (!storage || typeof storage.getItem !== 'function') return null;
        let raw = null;
        try { raw = storage.getItem(storageKey); } catch (_) { return null; }
        if (!raw) return null;
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) { parsed = null; }
        if (!parsed || typeof parsed !== 'object') {
          try { if (typeof storage.removeItem === 'function') storage.removeItem(storageKey); } catch (_) { /* ignore */ }
          return null;
        }
        const age = nowFn() - Number(parsed.at || 0);
        if (!Number.isFinite(age) || age < 0 || age > ttlMs) {
          try { if (typeof storage.removeItem === 'function') storage.removeItem(storageKey); } catch (_) { /* ignore */ }
          return null;
        }
        const cleanEp = String(currentEpId || '').trim().toUpperCase();
        const target = String(parsed.targetGuid || '').trim().toUpperCase();
        if (target && cleanEp && target !== cleanEp) {
          return null;
        }
        try { if (typeof storage.removeItem === 'function') storage.removeItem(storageKey); } catch (_) { /* ignore */ }
        return {
          currentTime: Math.max(0, finiteNum(parsed.currentTime, 0)),
          volume: clamp(finiteNum(parsed.volume, 1), 0, 1),
          muted: Boolean(parsed.muted),
          playbackRate: clamp(finiteNum(parsed.playbackRate, 1), 0.25, 4),
          playing: Boolean(parsed.playing),
          targetGuid: target,
        };
      },
    };
  }

  const audioSwitchHandoff = createAudioSwitchHandoff();

  function saveAudioSwitchSnapshot(targetGuid) {
    if (!video) return false;
    return audioSwitchHandoff.save({
      currentTime: finiteNum(video.currentTime, 0),
      volume: clamp(finiteNum(video.volume, 1), 0, 1),
      muted: Boolean(video.muted),
      playbackRate: clamp(finiteNum(video.playbackRate, 1), 0.25, 4),
      playing: !video.paused && !video.ended,
      targetGuid: String(targetGuid || ''),
    });
  }

  function applyPendingAudioHandoff(targetVideo) {
    if (!targetVideo) return;
    const epNow = knownEpisodeId || (IS_TOP ? extractEpisodeIdFromUrl(location.href) : '');
    if (!pendingAudioHandoff) {
      pendingAudioHandoff = audioSwitchHandoff.consume(epNow);
    }
    if (!pendingAudioHandoff) return;
    const h = pendingAudioHandoff;
    pendingAudioHandoff = null;
    prefGuard.recordRemoteVolume(h.volume, h.muted);
    prefGuard.recordRemoteRate(h.playbackRate);
    try {
      targetVideo.volume = h.volume;
      targetVideo.muted = h.muted;
      targetVideo.playbackRate = h.playbackRate;
    } catch (_) { /* ignore */ }
    const dur = Number.isFinite(targetVideo.duration) && targetVideo.duration > 0 ? targetVideo.duration : Infinity;
    const seekTo = clamp(h.currentTime, 0, Number.isFinite(dur) && dur > 1 ? dur - 1 : dur);
    if (seekTo > 0.5) {
      if (hasBitmovinContainer() && typeof window !== 'undefined' && typeof window.postMessage === 'function') {
        dispatchMainPlayerCommand('seek', seekTo).then((res) => {
          if (!enabled || !video) return;
          if (!res || !res.handled) {
            try { video.currentTime = seekTo; } catch (_) { /* ignore */ }
          }
          if (h.playing) {
            dispatchMainPlayerCommand('play', null).then((pr) => {
              if (!enabled || !video) return;
              if (!pr || !pr.handled) tryPlay(video);
              emitVideoState('command');
            });
          } else {
            emitVideoState('command');
          }
        });
        return;
      }
      try { targetVideo.currentTime = seekTo; } catch (_) { /* ignore */ }
    }
    if (h.playing) tryPlay(targetVideo);
    emitVideoState('command');
  }

  function hasBitmovinContainer() {
    try {
      return typeof document !== 'undefined'
        && typeof document.querySelector === 'function'
        && Boolean(document.querySelector('.bitmovinplayer-container'));
    } catch (_) {
      return false;
    }
  }

  function dispatchMainPlayerCommand(action, value) {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || typeof window.postMessage !== 'function' || typeof window.addEventListener !== 'function') {
        resolve({ handled: false, ok: false, errorName: '' });
        return;
      }
      playerCmdSeq += 1;
      const reqId = `ta-pcmd-${Date.now().toString(36)}-${playerCmdSeq}`;
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { window.removeEventListener('message', onResult); } catch (_) { /* ignore */ }
        resolve(res);
      };
      const onResult = (e) => {
        if (e.source !== window || !e.data || e.data.type !== 'TA_PLAYER_CMD_RESULT') return;
        if (String(e.data.reqId || '') !== reqId) return;
        finish({
          handled: Boolean(e.data.handled),
          ok: Boolean(e.data.ok),
          errorName: String(e.data.errorName || ''),
        });
      };
      const timer = setTimeout(() => finish({ handled: false, ok: false, errorName: '' }), PLAYER_CMD_TIMEOUT_MS);
      window.addEventListener('message', onResult);
      try {
        window.postMessage({ type: 'TA_PLAYER_CMD', reqId, action, value }, '*');
      } catch (_) {
        finish({ handled: false, ok: false, errorName: '' });
      }
    });
  }

  function executeHtml5Fallback(targetVideo, action, value, maxDuration) {
    switch (action) {
      case 'play':
        tryPlay(targetVideo);
        return;
      case 'pause':
        try { targetVideo.pause(); } catch (_) { /* ignore */ }
        break;
      case 'toggle':
        if (targetVideo.paused || targetVideo.ended) {
          tryPlay(targetVideo);
          return;
        }
        try { targetVideo.pause(); } catch (_) { /* ignore */ }
        break;
      case 'seek': {
        const t = Number(value);
        if (Number.isFinite(t)) {
          try { targetVideo.currentTime = clamp(t, 0, maxDuration); } catch (_) { /* ignore */ }
        }
        break;
      }
      case 'seek_relative': {
        const delta = Number(value);
        if (Number.isFinite(delta)) {
          const base = finiteNum(targetVideo.currentTime, 0);
          try { targetVideo.currentTime = clamp(base + delta, 0, maxDuration); } catch (_) { /* ignore */ }
        }
        break;
      }
      case 'set_rate': {
        const rate = Number(value);
        if (Number.isFinite(rate) && rate > 0) {
          try { targetVideo.playbackRate = clamp(rate, 0.25, 4); } catch (_) { /* ignore */ }
        }
        break;
      }
      case 'set_volume': {
        const vol = Number(value);
        if (Number.isFinite(vol)) {
          const clamped = clamp(vol, 0, 1);
          try {
            targetVideo.volume = clamped;
            if (clamped > 0 && targetVideo.muted) targetVideo.muted = false;
          } catch (_) { /* ignore */ }
        }
        break;
      }
      case 'toggle_mute': {
        try { targetVideo.muted = !targetVideo.muted; } catch (_) { /* ignore */ }
        break;
      }
      default:
        return;
    }
    emitVideoState('command');
  }

  function executeCommand(msg) {
    if (!video) return;
    const seqNum = Number(msg.seq);
    const controllerId = typeof msg.controllerId === 'string' ? msg.controllerId : '';
    if (!commandSeqTracker.accept(seqNum, controllerId)) return;
    if (Number.isFinite(seqNum) && seqNum > 0) {
      lastCommandSeq = Math.trunc(seqNum);
    }
    const action = String(msg.action || '');
    const value = msg.value;
    const targetVideo = video;
    const maxDuration = Number.isFinite(targetVideo.duration) && targetVideo.duration > 0 ? targetVideo.duration : Infinity;

    if (action === 'set_rate') {
      const rate = Number(value);
      if (Number.isFinite(rate) && rate > 0) prefGuard.recordRemoteRate(clamp(rate, 0.25, 4));
    } else if (action === 'set_volume') {
      const vol = Number(value);
      if (Number.isFinite(vol)) {
        const clamped = clamp(vol, 0, 1);
        prefGuard.recordRemoteVolume(clamped, clamped > 0 ? false : Boolean(targetVideo.muted));
      }
    } else if (action === 'toggle_mute') {
      prefGuard.recordRemoteMute(!targetVideo.muted);
    }

    if (action === 'skip_intro') {
      invalidateButtonCache();
      const btn = findSkipButton();
      if (btn) {
        try { btn.click(); } catch (_) { /* ignore */ }
        emitVideoState('command');
        return;
      }
      const target = computeSkipIntroTarget(targetVideo.currentTime, targetVideo.duration, SKIP_INTRO_FALLBACK_SEC);
      const maxSeek = Number.isFinite(maxDuration) && maxDuration > 1 ? maxDuration - 1 : maxDuration;
      if (hasBitmovinContainer() && typeof window !== 'undefined' && typeof window.postMessage === 'function') {
        dispatchMainPlayerCommand('seek', target).then((res) => {
          if (!enabled || !video) return;
          if (res && res.handled) {
            emitVideoState('command');
            return;
          }
          executeHtml5Fallback(video, 'seek', target, maxSeek);
        });
        return;
      }
      executeHtml5Fallback(targetVideo, 'seek', target, maxSeek);
      return;
    }
    if (action === 'next_episode') {
      invalidateButtonCache();
      const nextBtn = findNextEpisodeButton();
      if (nextBtn) {
        prefGuard.markEpisodeTransition();
        try { nextBtn.click(); } catch (_) { /* ignore */ }
        emitVideoState('command');
        return;
      }
      post({ type: 'remote:next_episode_fallback', seq: lastCommandSeq });
      emitVideoState('command');
      return;
    }

    const isPlayerAction = action === 'play' || action === 'pause' || action === 'toggle'
      || action === 'seek' || action === 'seek_relative'
      || action === 'set_rate' || action === 'set_volume' || action === 'toggle_mute';
    if (!isPlayerAction) return;

    if (hasBitmovinContainer() && typeof window !== 'undefined' && typeof window.postMessage === 'function') {
      dispatchMainPlayerCommand(action, value).then((res) => {
        if (!enabled || !video) return;
        if (res && res.handled) {
          if (res.errorName === 'NotAllowedError') {
            post({
              type: 'remote:notice',
              code: 'autoplay_blocked',
              message: 'Reprodução bloqueada pelo navegador (autoplay). Clique no player para liberar.',
            });
          }
          emitVideoState('command');
          return;
        }
        executeHtml5Fallback(video, action, value, Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity);
      });
      return;
    }

    executeHtml5Fallback(targetVideo, action, value, maxDuration);
  }

  function executeTopNextEpisode(seq) {
    if (!IS_TOP) return;
    const hit = findTopNextEpisodeLink(document, location.href);
    if (!hit) {
      post({ type: 'remote:next_episode_result', ok: false, seq });
      return;
    }
    try {
      if (hit.element && typeof hit.element.click === 'function') {
        hit.element.click();
      } else {
        location.assign(hit.href);
      }
      post({ type: 'remote:next_episode_result', ok: true, seq, href: hit.href });
    } catch (_) {
      try {
        location.assign(hit.href);
        post({ type: 'remote:next_episode_result', ok: true, seq, href: hit.href });
      } catch (_err) {
        post({ type: 'remote:next_episode_result', ok: false, seq });
      }
    }
  }

  // ---------- Port lifecycle ----------

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (!enabled || reconnectTimer || !safeRuntimeValid()) return;
    const jitter = Math.floor(Math.random() * 250);
    const delay = reconnectBackoff + jitter;
    reconnectBackoff = Math.min(RECONNECT_MAX_MS, reconnectBackoff * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectPort();
    }, delay);
  }

  function connectPort() {
    if (!enabled || port || !safeRuntimeValid()) return;
    let nextPort;
    try {
      nextPort = chrome.runtime.connect({ name: PORT_NAME });
    } catch (_) {
      scheduleReconnect();
      return;
    }
    port = nextPort;
    reconnectBackoff = RECONNECT_MIN_MS;

    port.onMessage.addListener((msg) => {
      if (!enabled || !msg || typeof msg.type !== 'string') return;
      if (msg.type === 'remote:command') {
        executeCommand(msg);
      } else if (msg.type === 'remote:next_episode_top') {
        executeTopNextEpisode(msg.seq);
      } else if (msg.type === 'remote:episode_id') {
        const nextEp = String(msg.episodeId || '').trim().toUpperCase();
        if (nextEp && nextEp !== knownEpisodeId) {
          knownEpisodeId = nextEp;
          prefGuard.markEpisodeTransition();
        }
      } else if (msg.type === 'remote:rtc_streaming') {
        rtcTabFillActive = Boolean(msg.streaming);
        if (IS_TOP) applyRtcTabFill(rtcTabFillActive, document, video);
      } else if (msg.type === 'remote:ext_action') {
        try {
          window.dispatchEvent(new CustomEvent('aiyori:remote:ext_action', {
            detail: { action: String(msg.action || ''), value: msg.value },
          }));
        } catch (_) { /* ignore */ }
      } else if (msg.type === 'remote:prepare_audio_switch') {
        saveAudioSwitchSnapshot(msg.targetGuid);
      } else if (msg.type === 'remote:request_state') {
        if (IS_TOP) emitMeta(true);
        if (video) emitVideoState('sync');
        requestContentSync();
      }
    });

    port.onDisconnect.addListener(() => {
      port = null;
      if (rtcTabFillActive) {
        rtcTabFillActive = false;
        if (IS_TOP) applyRtcTabFill(false, document, video);
      }
      if (enabled && safeRuntimeValid()) {
        scheduleReconnect();
      }
    });

    post({ type: 'remote:hello', isTop: IS_TOP });
    if (IS_TOP) emitMeta(true);
    if (video) emitVideoState('sync');
    requestContentSync();
  }

  function disconnectPort() {
    clearReconnectTimer();
    const cur = port;
    port = null;
    if (cur) {
      try { cur.disconnect(); } catch (_) { /* ignore */ }
    }
  }

  // ---------- Start / Stop ----------

  function onContentExtInfo(ev) {
    if (!enabled) return;
    const d = (ev && ev.detail && typeof ev.detail === 'object') ? ev.detail : null;
    if (!d) return;
    post({
      type: 'remote:ext_info',
      tracks: Array.isArray(d.tracks) ? d.tracks : [],
      cacheHit: Boolean(d.cacheHit),
      lastError: d.lastError || null,
    });
  }

  function start() {
    if (enabled) return;
    if (!safeRuntimeValid()) return;
    enabled = true;
    reconnectBackoff = RECONNECT_MIN_MS;
    window.__aiyoriRemoteActive = true;
    window.addEventListener('aiyori:remote:cues', onContentCues);
    window.addEventListener('aiyori:remote:subtitle_state', onContentSubtitleState);
    window.addEventListener('aiyori:remote:ext_info', onContentExtInfo);
    setupTopMetaListeners();
    setupDomObserver();
    connectPort();
  }

  function stop() {
    if (!enabled) return;
    enabled = false;
    window.__aiyoriRemoteActive = false;
    window.removeEventListener('aiyori:remote:cues', onContentCues);
    window.removeEventListener('aiyori:remote:subtitle_state', onContentSubtitleState);
    window.removeEventListener('aiyori:remote:ext_info', onContentExtInfo);
    clearPendingPatch();
    knownEpisodeId = '';
    rtcTabFillActive = false;
    if (IS_TOP) applyRtcTabFill(false, document, video);
    prefGuard.reset();
    teardownTopMetaListeners();
    teardownDomObserver();
    detachVideo();
    disconnectPort();
  }

  const exported = {
    NEXT_EPISODE_SELECTORS,
    NEXT_TEXT_RE,
    TOP_NEXT_LINK_SELECTORS,
    extractEpisodeIdFromUrl,
    findNextEpisodeButton,
    findTopNextEpisodeLink,
    createPlaybackPreferenceGuard,
    findPlayerFillTarget,
    applyRtcTabFill,
    shouldAcceptCommandSeq,
    createCommandSeqTracker,
    computeSkipIntroTarget,
    createAudioSwitchHandoff,
  };
  globalThis.AiyoriRemoteBridgeHelpers = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }

  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;

  try {
    if (chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || typeof msg.type !== 'string') return false;
        if (!msg.type.startsWith('remote:')) return false;
        if (!enabled) return false;
        if (!port) connectPort();
        if (msg.type === 'remote:sw_wakeup') {
          if (IS_TOP) emitMeta(true);
          if (video) emitVideoState('sync');
          requestContentSync();
          sendResponse({ ok: true, hasVideo: Boolean(video) });
          return false;
        }
        if (msg.type === 'remote:command') {
          if (video) {
            executeCommand(msg);
            sendResponse({ ok: true, handled: true });
          } else {
            sendResponse({ ok: false, handled: false });
          }
          return false;
        }
        if (msg.type === 'remote:ext_action') {
          try {
            window.dispatchEvent(new CustomEvent('aiyori:remote:ext_action', {
              detail: { action: String(msg.action || ''), value: msg.value },
            }));
          } catch (_) { /* ignore */ }
          sendResponse({ ok: true });
          return false;
        }
        if (msg.type === 'remote:prepare_audio_switch') {
          const saved = saveAudioSwitchSnapshot(msg.targetGuid);
          sendResponse({ ok: true, saved });
          return false;
        }
        return false;
      });
    }
  } catch (_) {
    // Stay inactive silently
  }

  try {
    chrome.storage.local.get('remoteEnabled', (r) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      if (r && r.remoteEnabled) start();
    });
  } catch (_) {
    // Stay inactive silently
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.remoteEnabled) return;
      if (changes.remoteEnabled.newValue) start();
      else stop();
    });
  } catch (_) {
    // Stay inactive silently
  }
})();
