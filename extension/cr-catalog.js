// Aiyori — Cliente de catálogo autenticado da Crunchyroll (roda 100% no Service Worker).
// Nunca expõe tokens (access_token, refresh_token, cookies) nem account_id fora deste módulo.
(function (root) {
  'use strict';

  const CR_ORIGIN = 'https://www.crunchyroll.com';
  const CR_CLIENT_BASIC = 'bm9haWhkZXZtXzZpeWcwYThsMHE6';
  const AUTH_REFRESH_MARGIN_MS = 30_000;
  const REQUEST_TIMEOUT_MS = 10_000;
  const MAX_LIST_ITEMS = 24;
  const MAX_EPISODES = 100;
  const MAX_QUERY_LEN = 100;
  const MAX_URL_LEN = 300;
  const DEFAULT_LOCALE = 'pt-BR';

  const ALLOWED_OPS = new Set([
    'continue_watching',
    'watchlist',
    'search',
    'series_seasons',
    'season_episodes',
    'browse',
    'categories',
    'episode_versions',
  ]);
  const MAX_VERSIONS = 16;
  const EP_VERSIONS_CACHE_TTL_MS = 5 * 60_000;
  // Catálogo navegável (validado ao vivo: /content/v2/discover/browse e /content/v2/discover/categories).
  const BROWSE_SORTS = Object.freeze({ popular: 'popularity', new: 'newly_added', simulcast: 'popularity' });
  const MAX_BROWSE_START = 2000;
  const MAX_CATEGORIES = 32;
  const BROWSE_CACHE_TTL_MS = 60_000;
  const CATEGORIES_CACHE_TTL_MS = 10 * 60_000;
  const MAX_CACHE_ENTRIES = 32;
  const CR_CATEGORY_RE = /^[a-z0-9][a-z0-9 -]{0,31}$/;
  const CR_SEASON_TAG_RE = /^(winter|spring|summer|fall)-\d{4}$/;
  const ALLOWED_LOCALES = new Set(['pt-BR', 'en-US', 'es-419', 'ja-JP']);
  const CR_ID_RE = /^[A-Za-z0-9]{4,32}$/;
  const CR_SLUG_RE = /^[A-Za-z0-9._-]+$/;
  const CR_WATCH_URL_RE = /^https:\/\/www\.crunchyroll\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?watch\/[A-Za-z0-9]{4,32}(?:\/[A-Za-z0-9._-]+)?$/;
  const CR_IMG_HOST_RE = /^https:\/\/(www|imgsrv|static|img1\.ak)\.crunchyroll\.com\//i;

  function safeStr(val, maxLen = 240) {
    if (typeof val !== 'string') return '';
    return val.trim().slice(0, maxLen);
  }

  function safeNum(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function safeInt(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
  }

  function normalizeLocale(raw) {
    const loc = safeStr(raw, 16);
    return ALLOWED_LOCALES.has(loc) ? loc : DEFAULT_LOCALE;
  }

  function isValidCrWatchUrl(raw) {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_URL_LEN) return false;
    return CR_WATCH_URL_RE.test(trimmed);
  }

  function buildWatchUrl(epId, slugTitle) {
    const id = safeStr(epId, 32);
    if (!CR_ID_RE.test(id)) return '';
    const slug = safeStr(slugTitle, 120);
    const url = slug && CR_SLUG_RE.test(slug)
      ? `${CR_ORIGIN}/watch/${id}/${slug}`
      : `${CR_ORIGIN}/watch/${id}`;
    return isValidCrWatchUrl(url) ? url : '';
  }

  function pickOriginalVersionGuid(versions, fallbackId) {
    if (Array.isArray(versions)) {
      const orig = versions.find((v) => v && v.original === true && CR_ID_RE.test(safeStr(v.guid, 32)));
      if (orig) return safeStr(orig.guid, 32);
    }
    return safeStr(fallbackId, 32);
  }

  function pickOriginalAudioLocale(versions, fallbackLocale) {
    if (Array.isArray(versions)) {
      const orig = versions.find((v) => v && v.original === true && typeof v.audio_locale === 'string' && v.audio_locale.trim());
      if (orig) return safeStr(orig.audio_locale, 16);
    }
    return safeStr(fallbackLocale, 16);
  }

  function normalizeVersions(rawVersions, fallbackId, fallbackLocale, slugTitle = '') {
    const out = [];
    const seenGuids = new Set();
    if (Array.isArray(rawVersions)) {
      for (const v of rawVersions) {
        if (out.length >= MAX_VERSIONS) break;
        if (!v || typeof v !== 'object') continue;
        const guid = safeStr(v.guid, 32);
        if (!CR_ID_RE.test(guid) || seenGuids.has(guid)) continue;
        seenGuids.add(guid);
        const audioLocale = safeStr(v.audio_locale, 16);
        const url = slugTitle === null ? '' : buildWatchUrl(guid, slugTitle);
        out.push({
          audioLocale,
          guid,
          original: Boolean(v.original),
          url,
        });
      }
    }
    if (!out.length) {
      const fbId = safeStr(fallbackId, 32);
      const fbLocale = safeStr(fallbackLocale, 16);
      if (CR_ID_RE.test(fbId) && fbLocale) {
        out.push({
          audioLocale: fbLocale,
          guid: fbId,
          original: true,
          url: slugTitle === null ? '' : buildWatchUrl(fbId, slugTitle),
        });
      }
    }
    return out;
  }

  function normalizeThumbUrl(images) {
    if (!images || typeof images !== 'object') return '';
    const groups = [images.thumbnail, images.poster_wide, images.poster_tall];
    for (const group of groups) {
      if (!Array.isArray(group) || !group.length) continue;
      const list = Array.isArray(group[0]) ? group[0] : group;
      const valid = list.filter((it) => it && typeof it.source === 'string' && CR_IMG_HOST_RE.test(it.source.trim()));
      if (!valid.length) continue;
      const preferred = valid.find((it) => {
        const w = Number(it.width) || 0;
        return w >= 320 && w <= 640;
      });
      const chosen = preferred || valid[0];
      const src = chosen.source.trim();
      if (src.length <= 500 && CR_IMG_HOST_RE.test(src)) return src;
    }
    return '';
  }

  function normalizeWatchHistory(raw) {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const seenSeries = new Set();
    const items = [];
    for (const entry of data) {
      if (items.length >= MAX_LIST_ITEMS) break;
      if (!entry || typeof entry !== 'object') continue;
      const panel = (entry.panel && typeof entry.panel === 'object') ? entry.panel : {};
      const epMeta = (panel.episode_metadata && typeof panel.episode_metadata === 'object') ? panel.episode_metadata : {};
      const rawEpId = safeStr(entry.id || panel.id, 32);
      const epId = pickOriginalVersionGuid(epMeta.versions, rawEpId);
      const seriesId = safeStr(entry.parent_id || epMeta.series_id || rawEpId, 32);
      if (!CR_ID_RE.test(epId) || !CR_ID_RE.test(seriesId)) continue;
      if (seenSeries.has(seriesId)) continue;
      seenSeries.add(seriesId);
      const url = buildWatchUrl(epId, panel.slug_title || epMeta.slug_title);
      if (!url) continue;
      const durationSec = Math.round(safeNum(epMeta.duration_ms, 0) / 1000);
      const playheadSec = Math.round(safeNum(entry.playhead, 0));
      const audioLocale = pickOriginalAudioLocale(epMeta.versions, epMeta.audio_locale);
      items.push({
        id: epId,
        seriesId,
        title: safeStr(panel.title, 200),
        seriesTitle: safeStr(epMeta.series_title || panel.title, 200),
        seasonNumber: safeInt(epMeta.season_number, 0),
        episodeNumber: safeInt(epMeta.episode_number, 0),
        durationSec,
        playheadSec,
        fullyWatched: Boolean(entry.fully_watched),
        thumb: normalizeThumbUrl(panel.images),
        url,
        audioLocale,
        isDub: Boolean(epMeta.is_dubbed),
        versions: normalizeVersions(epMeta.versions, epId, audioLocale, panel.slug_title || epMeta.slug_title),
      });
    }
    return { items };
  }

  function normalizeWatchlist(raw) {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    for (const entry of data) {
      if (items.length >= MAX_LIST_ITEMS) break;
      if (!entry || typeof entry !== 'object') continue;
      const panel = (entry.panel && typeof entry.panel === 'object') ? entry.panel : {};
      const pType = safeStr(panel.type, 16) === 'episode' ? 'episode' : 'series';
      const epMeta = (panel.episode_metadata && typeof panel.episode_metadata === 'object') ? panel.episode_metadata : {};
      const rawId = safeStr(panel.id, 32);
      const seriesId = pType === 'episode'
        ? safeStr(epMeta.series_id || rawId, 32)
        : rawId;
      if (!CR_ID_RE.test(seriesId)) continue;
      const epId = pType === 'episode'
        ? pickOriginalVersionGuid(epMeta.versions, rawId)
        : seriesId;
      const url = pType === 'episode'
        ? buildWatchUrl(epId, panel.slug_title || epMeta.slug_title)
        : '';
      const durationSec = pType === 'episode' ? Math.round(safeNum(epMeta.duration_ms, 0) / 1000) : 0;
      const playheadSec = Math.round(safeNum(entry.playhead, 0));
      const audioLocale = pType === 'episode'
        ? pickOriginalAudioLocale(epMeta.versions, epMeta.audio_locale)
        : '';
      items.push({
        id: epId,
        seriesId,
        title: safeStr(panel.title, 200),
        seriesTitle: safeStr(pType === 'episode' ? (epMeta.series_title || panel.title) : panel.title, 200),
        seasonNumber: pType === 'episode' ? safeInt(epMeta.season_number, 0) : 0,
        episodeNumber: pType === 'episode' ? safeInt(epMeta.episode_number, 0) : 0,
        durationSec,
        playheadSec,
        neverWatched: Boolean(entry.never_watched),
        thumb: normalizeThumbUrl(panel.images),
        url,
        kind: pType,
        audioLocale,
        isDub: Boolean(epMeta.is_dubbed),
        versions: pType === 'episode'
          ? normalizeVersions(epMeta.versions, epId, audioLocale, panel.slug_title || epMeta.slug_title)
          : [],
      });
    }
    return { items };
  }

  function normalizeSearch(raw) {
    const buckets = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    for (const bucket of buckets) {
      if (!bucket || typeof bucket !== 'object') continue;
      if (bucket.type && bucket.type !== 'series') continue;
      const list = Array.isArray(bucket.items) ? bucket.items : [];
      for (const entry of list) {
        if (items.length >= MAX_LIST_ITEMS) break;
        if (!entry || typeof entry !== 'object') continue;
        const id = safeStr(entry.id, 32);
        if (!CR_ID_RE.test(id)) continue;
        const meta = (entry.series_metadata && typeof entry.series_metadata === 'object') ? entry.series_metadata : {};
        items.push({
          id,
          seriesId: id,
          title: safeStr(entry.title, 200),
          seasonCount: safeInt(meta.season_count, 0),
          episodeCount: safeInt(meta.episode_count, 0),
          thumb: normalizeThumbUrl(entry.images),
          isDub: Boolean(meta.is_dubbed),
          isSub: Boolean(meta.is_subbed),
        });
      }
    }
    return { items };
  }

  function normalizeBrowseSort(raw) {
    const s = safeStr(raw, 16);
    return Object.prototype.hasOwnProperty.call(BROWSE_SORTS, s) ? s : '';
  }

  function normalizeCategoryId(raw) {
    const c = safeStr(raw, 32).toLowerCase();
    return CR_CATEGORY_RE.test(c) ? c : '';
  }

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(n)));
  }

  // Temporada vigente no formato do seasonal_tag da Crunchyroll (ex.: fall-2026).
  function currentSeasonTag(nowMs) {
    const d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const m = d.getUTCMonth();
    const season = m < 3 ? 'winter' : m < 6 ? 'spring' : m < 9 ? 'summer' : 'fall';
    const tag = `${season}-${d.getUTCFullYear()}`;
    return CR_SEASON_TAG_RE.test(tag) ? tag : '';
  }

  function normalizeBrowse(raw, start = 0) {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    const seen = new Set();
    for (const entry of data) {
      if (items.length >= MAX_LIST_ITEMS) break;
      if (!entry || typeof entry !== 'object') continue;
      if (entry.type && entry.type !== 'series') continue;
      const id = safeStr(entry.id, 32);
      if (!CR_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      const meta = (entry.series_metadata && typeof entry.series_metadata === 'object') ? entry.series_metadata : {};
      items.push({
        id,
        seriesId: id,
        title: safeStr(entry.title, 200),
        seasonCount: safeInt(meta.season_count, 0),
        episodeCount: safeInt(meta.episode_count, 0),
        thumb: normalizeThumbUrl(entry.images),
        isDub: Boolean(meta.is_dubbed),
        isSub: Boolean(meta.is_subbed),
        isSimulcast: Boolean(meta.is_simulcast),
      });
    }
    const cleanStart = clampInt(start, 0, MAX_BROWSE_START, 0);
    const total = Math.min(safeInt(raw && raw.total, 0), 100_000);
    const nextStart = cleanStart + data.length;
    const hasMore = data.length > 0 && nextStart < total && nextStart <= MAX_BROWSE_START;
    return { items, total, start: cleanStart, nextStart: hasMore ? nextStart : 0, hasMore };
  }

  function normalizeCategories(raw) {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    for (const entry of data) {
      if (items.length >= MAX_CATEGORIES) break;
      if (!entry || typeof entry !== 'object') continue;
      const id = normalizeCategoryId(entry.id);
      if (!id) continue;
      const loc = (entry.localization && typeof entry.localization === 'object') ? entry.localization : {};
      items.push({ id, title: safeStr(loc.title, 60) || id });
    }
    return { items };
  }

  function normalizeSeasons(raw, fallbackSeriesId = '') {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    let resolvedSeriesId = safeStr(fallbackSeriesId, 32);
    for (const s of data) {
      if (!s || typeof s !== 'object') continue;
      const sid = safeStr(s.series_id || resolvedSeriesId, 32);
      if (!resolvedSeriesId && CR_ID_RE.test(sid)) resolvedSeriesId = sid;
      const id = pickOriginalVersionGuid(s.versions, s.id);
      if (!CR_ID_RE.test(id)) continue;
      items.push({
        id,
        seriesId: CR_ID_RE.test(sid) ? sid : '',
        title: safeStr(s.title, 200),
        seasonNumber: safeInt(s.season_number || s.season_sequence_number, 0),
        episodeCount: safeInt(s.number_of_episodes, 0),
        audioLocale: pickOriginalAudioLocale(s.versions, s.audio_locale),
        isDub: Boolean(s.is_dubbed),
        versions: normalizeVersions(s.versions, id, pickOriginalAudioLocale(s.versions, s.audio_locale), null),
      });
    }
    return { seriesId: resolvedSeriesId, items };
  }

  function normalizeEpisodes(raw, fallbackSeasonId = '') {
    const data = raw && Array.isArray(raw.data) ? raw.data : [];
    const items = [];
    const seasonId = safeStr(fallbackSeasonId, 32);
    for (const ep of data) {
      if (items.length >= MAX_EPISODES) break;
      if (!ep || typeof ep !== 'object') continue;
      const chosenId = pickOriginalVersionGuid(ep.versions, ep.id);
      if (!CR_ID_RE.test(chosenId)) continue;
      const url = buildWatchUrl(chosenId, ep.slug_title);
      if (!url) continue;
      const seriesId = safeStr(ep.series_id, 32);
      items.push({
        id: chosenId,
        seriesId: CR_ID_RE.test(seriesId) ? seriesId : '',
        title: safeStr(ep.title, 200),
        seriesTitle: safeStr(ep.series_title, 200),
        seasonNumber: safeInt(ep.season_number, 0),
        episodeNumber: safeInt(ep.episode_number || ep.sequence_number, 0),
        durationSec: Math.round(safeNum(ep.duration_ms, 0) / 1000),
        thumb: normalizeThumbUrl(ep.images),
        url,
        audioLocale: pickOriginalAudioLocale(ep.versions, ep.audio_locale),
        isDub: Boolean(ep.is_dubbed),
        versions: normalizeVersions(ep.versions, chosenId, pickOriginalAudioLocale(ep.versions, ep.audio_locale), ep.slug_title),
      });
    }
    return { seasonId, items };
  }

  function makeDeviceId(randomUUID) {
    try {
      if (typeof randomUUID === 'function') {
        const v = randomUUID();
        if (typeof v === 'string' && v) return v;
      }
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (_) { /* ignore */ }
    return '00000000-0000-4000-8000-000000000000';
  }

  function createCrCatalog(deps = {}) {
    const fetchFn = deps.fetch || ((...args) => fetch(...args));
    const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const timeoutMs = Number.isFinite(deps.timeoutMs) ? deps.timeoutMs : REQUEST_TIMEOUT_MS;
    const deviceId = deps.deviceId || makeDeviceId(deps.randomUUID);

    let authCache = null; // { token, accountId, expiresAt } — apenas em memória
    const respCache = new Map(); // chave = path público (sem token/account_id) -> { exp, data }

    function cacheGet(key) {
      const hit = respCache.get(key);
      if (!hit) return null;
      if (nowFn() >= hit.exp) { respCache.delete(key); return null; }
      return hit.data;
    }

    function cacheSet(key, data, ttlMs) {
      if (respCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = respCache.keys().next().value;
        respCache.delete(oldest);
      }
      respCache.set(key, { exp: nowFn() + ttlMs, data });
    }

    async function fetchWithTimeout(url, options) {
      const hasAbort = typeof AbortController === 'function';
      const ctl = hasAbort ? new AbortController() : null;
      let timer = null;
      try {
        if (ctl) {
          timer = setTimeout(() => {
            try { ctl.abort(); } catch (_) { /* ignore */ }
          }, timeoutMs);
        }
        return await fetchFn(url, ctl ? { ...options, signal: ctl.signal } : options);
      } catch (err) {
        if (err && (err.name === 'AbortError' || /abort|timeout/i.test(String(err.message || '')))) {
          const e = new Error('timeout');
          e.code = 'timeout';
          throw e;
        }
        const e = new Error('api_error');
        e.code = 'api_error';
        throw e;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function getAuth(forceRefresh = false) {
      if (!forceRefresh && authCache && nowFn() < authCache.expiresAt - AUTH_REFRESH_MARGIN_MS) {
        return authCache;
      }
      const body = new URLSearchParams({
        device_id: deviceId,
        device_type: 'Chrome on Windows',
        grant_type: 'etp_rt_cookie',
      });
      const res = await fetchWithTimeout(`${CR_ORIGIN}/auth/v1/token`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${CR_CLIENT_BASIC}`,
        },
        body: body.toString(),
      });
      if (!res || !res.ok) {
        authCache = null;
        const status = res ? Number(res.status) : 0;
        const err = new Error(status === 400 || status === 401 || status === 403 ? 'not_authenticated' : 'api_error');
        err.code = err.message;
        throw err;
      }
      let payload = null;
      try { payload = await res.json(); } catch (_) { payload = null; }
      const token = payload && typeof payload.access_token === 'string' ? payload.access_token : '';
      const accountId = payload && typeof payload.account_id === 'string' ? payload.account_id : '';
      if (!token || !accountId) {
        authCache = null;
        const err = new Error('not_authenticated');
        err.code = 'not_authenticated';
        throw err;
      }
      const ttlSec = Number.isFinite(Number(payload.expires_in)) && Number(payload.expires_in) > 0
        ? Number(payload.expires_in)
        : 300;
      authCache = {
        token,
        accountId,
        expiresAt: nowFn() + ttlSec * 1000,
      };
      return authCache;
    }

    async function crGet(pathBuilder, retried = false) {
      const auth = await getAuth(retried);
      const path = pathBuilder(auth.accountId);
      const res = await fetchWithTimeout(`${CR_ORIGIN}${path}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json',
        },
      });
      if (res && res.status === 401 && !retried) {
        authCache = null;
        return crGet(pathBuilder, true);
      }
      if (!res || !res.ok) {
        const status = res ? Number(res.status) : 0;
        const err = new Error(status === 401 || status === 403 ? 'not_authenticated' : 'api_error');
        err.code = err.message;
        throw err;
      }
      try {
        return await res.json();
      } catch (_) {
        const err = new Error('api_error');
        err.code = 'api_error';
        throw err;
      }
    }

    async function handleRequest(op, params = {}) {
      const cleanOp = safeStr(op, 32);
      if (!ALLOWED_OPS.has(cleanOp)) {
        return { ok: false, data: {}, error: 'invalid_op' };
      }
      const p = (params && typeof params === 'object') ? params : {};
      const locale = normalizeLocale(p.locale);

      try {
        if (cleanOp === 'continue_watching') {
          const raw = await crGet((acc) => `/content/v2/${encodeURIComponent(acc)}/watch-history?page_size=${MAX_LIST_ITEMS}&locale=${encodeURIComponent(locale)}`);
          return { ok: true, data: normalizeWatchHistory(raw), error: '' };
        }
        if (cleanOp === 'watchlist') {
          const raw = await crGet((acc) => `/content/v2/discover/${encodeURIComponent(acc)}/watchlist?n=${MAX_LIST_ITEMS}&locale=${encodeURIComponent(locale)}&preferred_audio_language=ja-JP`);
          return { ok: true, data: normalizeWatchlist(raw), error: '' };
        }
        if (cleanOp === 'search') {
          const q = safeStr(p.q, MAX_QUERY_LEN);
          if (!q) return { ok: true, data: { items: [] }, error: '' };
          const raw = await crGet(() => `/content/v2/discover/search?q=${encodeURIComponent(q)}&n=${MAX_LIST_ITEMS}&type=series&locale=${encodeURIComponent(locale)}`);
          return { ok: true, data: normalizeSearch(raw), error: '' };
        }
        if (cleanOp === 'series_seasons') {
          const seriesId = safeStr(p.seriesId, 32);
          if (!CR_ID_RE.test(seriesId)) {
            return { ok: false, data: {}, error: 'invalid_params' };
          }
          const raw = await crGet(() => `/content/v2/cms/series/${encodeURIComponent(seriesId)}/seasons?locale=${encodeURIComponent(locale)}&preferred_audio_language=ja-JP`);
          return { ok: true, data: normalizeSeasons(raw, seriesId), error: '' };
        }
        if (cleanOp === 'season_episodes') {
          const seasonId = safeStr(p.seasonId, 32);
          if (!CR_ID_RE.test(seasonId)) {
            return { ok: false, data: {}, error: 'invalid_params' };
          }
          const raw = await crGet(() => `/content/v2/cms/seasons/${encodeURIComponent(seasonId)}/episodes?locale=${encodeURIComponent(locale)}`);
          return { ok: true, data: normalizeEpisodes(raw, seasonId), error: '' };
        }
        if (cleanOp === 'browse') {
          const sort = normalizeBrowseSort(p.sort || 'popular');
          const rawCat = p.category == null ? '' : p.category;
          const category = rawCat === '' ? '' : normalizeCategoryId(rawCat);
          if (!sort || (rawCat !== '' && !category)) {
            return { ok: false, data: {}, error: 'invalid_params' };
          }
          const start = clampInt(p.start, 0, MAX_BROWSE_START, 0);
          const n = clampInt(p.n, 1, MAX_LIST_ITEMS, MAX_LIST_ITEMS);
          const qs = new URLSearchParams({
            sort_by: BROWSE_SORTS[sort],
            type: 'series',
            n: String(n),
            start: String(start),
            locale,
          });
          if (category) qs.set('categories', category);
          if (sort === 'simulcast') {
            const tag = currentSeasonTag(nowFn());
            if (tag) qs.set('seasonal_tag', tag);
          }
          const path = `/content/v2/discover/browse?${qs.toString()}`;
          const cached = cacheGet(path);
          if (cached) return { ok: true, data: cached, error: '' };
          const raw = await crGet(() => path);
          const data = normalizeBrowse(raw, start);
          cacheSet(path, data, BROWSE_CACHE_TTL_MS);
          return { ok: true, data, error: '' };
        }
        if (cleanOp === 'categories') {
          const path = `/content/v2/discover/categories?locale=${encodeURIComponent(locale)}`;
          const cached = cacheGet(path);
          if (cached) return { ok: true, data: cached, error: '' };
          const raw = await crGet(() => path);
          const data = normalizeCategories(raw);
          cacheSet(path, data, CATEGORIES_CACHE_TTL_MS);
          return { ok: true, data, error: '' };
        }
        if (cleanOp === 'episode_versions') {
          const episodeId = safeStr(p.episodeId, 32);
          if (!CR_ID_RE.test(episodeId)) {
            return { ok: false, data: {}, error: 'invalid_params' };
          }
          const cacheKey = `epver:${episodeId}:${locale}`;
          const cached = cacheGet(cacheKey);
          if (cached) return { ok: true, data: cached, error: '' };
          const raw = await crGet(() => `/content/v2/cms/objects/${encodeURIComponent(episodeId)}?locale=${encodeURIComponent(locale)}`);
          const item = raw && Array.isArray(raw.data) && raw.data[0] && typeof raw.data[0] === 'object' ? raw.data[0] : {};
          const epMeta = (item.episode_metadata && typeof item.episode_metadata === 'object') ? item.episode_metadata : item;
          const rawVersions = Array.isArray(epMeta.versions) ? epMeta.versions : (Array.isArray(item.versions) ? item.versions : []);
          const audioLocale = pickOriginalAudioLocale(rawVersions, epMeta.audio_locale || item.audio_locale);
          const subtitleLocales = Array.isArray(epMeta.subtitle_locales)
            ? epMeta.subtitle_locales.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 16)).slice(0, 24)
            : [];
          const data = {
            episodeId,
            audioLocale,
            versions: normalizeVersions(rawVersions, episodeId, audioLocale, item.slug_title || epMeta.slug_title || ''),
            subtitleLocales,
          };
          cacheSet(cacheKey, data, EP_VERSIONS_CACHE_TTL_MS);
          return { ok: true, data, error: '' };
        }
      } catch (err) {
        const code = err && typeof err.code === 'string' ? err.code : 'api_error';
        const safeCode = (code === 'not_authenticated' || code === 'timeout' || code === 'invalid_params' || code === 'invalid_op')
          ? code
          : 'api_error';
        return { ok: false, data: {}, error: safeCode };
      }
      return { ok: false, data: {}, error: 'invalid_op' };
    }

    return {
      handleRequest,
      clearAuthCache() { authCache = null; respCache.clear(); },
    };
  }

  const defaultCatalog = createCrCatalog();
  const api = {
    ALLOWED_OPS,
    CR_WATCH_URL_RE,
    isValidCrWatchUrl,
    normalizeThumbUrl,
    normalizeWatchHistory,
    normalizeWatchlist,
    normalizeSearch,
    normalizeSeasons,
    normalizeEpisodes,
    normalizeVersions,
    normalizeBrowse,
    normalizeCategories,
    normalizeBrowseSort,
    normalizeCategoryId,
    currentSeasonTag,
    BROWSE_SORTS,
    MAX_BROWSE_START,
    createCrCatalog,
    handleRequest: (op, params) => defaultCatalog.handleRequest(op, params),
    clearAuthCache: () => defaultCatalog.clearAuthCache(),
  };

  if (root) root.AiyoriCrCatalog = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
