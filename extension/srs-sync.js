// Aiyori — Sincronização bidirecional de cartões SRS (Extensão ↔ AiyoriHub SQLite).
// Sem segredos: envia apenas campos de estudo/SRS e tombstones (deletedAt).
(function (root) {
  'use strict';

  const TOMBSTONES_KEY = 'srsTombstones';
  const MAX_TOMBSTONES = 1000;
  const TOMBSTONE_TTL_MS = 90 * 86400 * 1000;
  const SYNC_TIMEOUT_MS = 10000;
  const STATES = new Set(['new', 'learning', 'review', 'relearning']);

  function normSyncLang(raw) {
    const low = String(raw || '').trim().replace('_', '-').toLowerCase();
    if (!low) return '';
    if (low.startsWith('pt')) return 'pt-BR';
    if (low.startsWith('zh')) return 'zh-CN';
    return low.split('-')[0].slice(0, 12);
  }

  function squashWord(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function syncKeyOf(word, lang) {
    return `${squashWord(word)}\x1f${normSyncLang(lang).toLowerCase()}`;
  }

  function num(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function str(val, maxLen = 2000) {
    return String(val == null ? '' : val).trim().slice(0, maxLen);
  }

  function cardToSyncItem(card) {
    const c = (card && typeof card === 'object') ? card : {};
    const src = (c.source && typeof c.source === 'object') ? c.source : {};
    const word = str(src.termo || c.front, 500);
    const lang = normSyncLang(c.studyLang || src.idioma_origem);
    const updatedAt = Math.max(0, Math.trunc(num(c.updatedAt || c.createdAt, 0)));
    const lastRev = Math.max(0, Math.trunc(num(c.lastReviewedAt, 0)));
    const dueAt = Math.max(0, Math.trunc(num(c.dueAt, 0)));
    return {
      syncKey: syncKeyOf(word, lang),
      word,
      lang,
      supportLang: normSyncLang(c.supportLang || src.idioma_destino),
      sentence: str(src.frase || '', 2000),
      translation: str(src.traducao || c.back, 2000),
      sentenceTranslation: str(src.traducao_frase || '', 2000),
      pronunciation: str(c.pronunciation || src.pronunciacao, 600),
      literal: str(src.literal || '', 2000),
      notes: str(src.nota || c.notes, 2000),
      example: str(src.exemplo || '', 2000),
      exampleTranslation: str(src.exemplo_traducao || '', 2000),
      title: str(src.titulo || c.deck, 300),
      timestamp: str(src.tempo || '', 64),
      source: str(src.fonte || 'Aiyori Extension', 120),
      state: STATES.has(c.state) ? c.state : 'new',
      reps: Math.max(0, Math.trunc(num(c.reps, 0))),
      lapses: Math.max(0, Math.trunc(num(c.lapses, 0))),
      intervalDays: Math.max(0, num(c.interval, 0)),
      ease: Math.max(1.3, Math.min(5, num(c.ease, 2.5))),
      dueAt,
      lastReviewedAt: lastRev,
      createdAt: Math.max(0, Math.trunc(num(c.createdAt, updatedAt))),
      updatedAt,
      deletedAt: 0,
    };
  }

  function syncItemToCard(item, existingCard = null, now = Date.now()) {
    const it = (item && typeof item === 'object') ? item : {};
    const prev = (existingCard && typeof existingCard === 'object') ? existingCard : null;
    const prevSrc = (prev && prev.source && typeof prev.source === 'object') ? prev.source : {};
    const word = str(it.word, 500);
    const sentence = str(it.sentence, 2000);
    const lang = normSyncLang(it.lang);
    const supportLang = normSyncLang(it.supportLang);
    const updatedAt = Math.max(0, Math.trunc(num(it.updatedAt, now)));
    const createdAt = Math.max(0, Math.trunc(num(it.createdAt || (prev && prev.createdAt), updatedAt)));
    const sourceObj = {
      ...prevSrc,
      termo: word,
      frase: sentence,
      traducao: str(it.translation, 2000),
      traducao_frase: str(it.sentenceTranslation, 2000),
      pronunciacao: str(it.pronunciation, 600),
      literal: str(it.literal, 2000),
      nota: str(it.notes, 2000),
      exemplo: str(it.example, 2000),
      exemplo_traducao: str(it.exampleTranslation, 2000),
      idioma_origem: lang,
      idioma_destino: supportLang,
      titulo: str(it.title || (prev && prev.deck), 300),
      tempo: str(it.timestamp, 64),
      fonte: str(it.source || prevSrc.fonte || 'Aiyori Hub', 120),
    };
    const interval = Math.max(0, Math.min(36500, Math.round(num(it.intervalDays, 0))));
    const reps = Math.max(0, Math.trunc(num(it.reps, 0)));
    const rawState = STATES.has(it.state) ? it.state : (reps > 0 ? (interval >= 1 ? 'review' : 'learning') : 'new');
    const card = {
      id: (prev && prev.id) || str(it.id, 64) || (now.toString(36) + Math.random().toString(36).slice(2, 9)),
      deck: (prev && prev.deck) || str(it.title, 120) || 'Geral',
      front: word || sentence,
      back: str(it.translation || it.sentenceTranslation, 2000),
      pronunciation: str(it.pronunciation, 600),
      notes: str(it.notes || (prev && prev.notes), 4000),
      studyLang: lang,
      supportLang,
      createdAt,
      updatedAt,
      lastReviewedAt: Math.max(0, Math.trunc(num(it.lastReviewedAt, 0))),
      state: rawState,
      stepIndex: (prev && Number.isFinite(Number(prev.stepIndex))) ? Math.max(0, Math.trunc(Number(prev.stepIndex))) : 0,
      dueAt: Math.max(0, Math.trunc(num(it.dueAt, 0))),
      interval,
      ease: Math.max(1.3, Math.min(5, num(it.ease, 2.5))),
      reps,
      lapses: Math.max(0, Math.trunc(num(it.lapses, 0))),
      sourceKey: `${squashWord(word)}|${squashWord(sentence)}`,
      source: sourceObj,
    };
    return card;
  }

  function pruneTombstones(raw, now = Date.now()) {
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const cutoff = now - TOMBSTONE_TTL_MS;
    const entries = Object.entries(obj)
      .filter(([k, ts]) => k && Number.isFinite(Number(ts)) && Number(ts) >= cutoff)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, MAX_TOMBSTONES);
    const out = {};
    for (const [k, ts] of entries) out[k] = Math.trunc(Number(ts));
    return out;
  }

  function diffDeletedCards(oldCards, newCards, now = Date.now()) {
    const nextKeys = new Set();
    for (const c of Array.isArray(newCards) ? newCards : []) {
      const item = cardToSyncItem(c);
      if (item.word) nextKeys.add(item.syncKey);
    }
    const deleted = {};
    for (const c of Array.isArray(oldCards) ? oldCards : []) {
      const item = cardToSyncItem(c);
      if (item.word && !nextKeys.has(item.syncKey)) {
        deleted[item.syncKey] = { ...item, deletedAt: Math.trunc(now), updatedAt: Math.trunc(now) };
      }
    }
    return deleted;
  }

  function buildOutgoingItems(localCards, localTombstones, now = Date.now()) {
    const tombs = pruneTombstones(localTombstones, now);
    const out = [];
    const seen = new Set();
    for (const c of Array.isArray(localCards) ? localCards : []) {
      const item = cardToSyncItem(c);
      if (!item.word) continue;
      if (tombs[item.syncKey] && tombs[item.syncKey] >= item.updatedAt) continue;
      seen.add(item.syncKey);
      out.push(item);
    }
    for (const [k, ts] of Object.entries(tombs)) {
      if (seen.has(k)) continue;
      const parts = k.split('\x1f');
      const word = parts[0] || '';
      const lang = parts[1] || '';
      if (!word) continue;
      out.push({
        syncKey: k,
        word,
        lang,
        updatedAt: Math.trunc(ts),
        deletedAt: Math.trunc(ts),
      });
    }
    return out;
  }

  // O Hub recusa acima de 512 KB ou 2000 itens por requisição. Lista vazia → 1 lote vazio (só baixa).
  function splitBatches(items, maxItems = 500, maxBytes = 450 * 1024) {
    const enc = new TextEncoder();
    const batches = [[]];
    let bytes = 12; // {"items":[]}
    for (const item of Array.isArray(items) ? items : []) {
      const size = enc.encode(JSON.stringify(item)).length + 1;
      let cur = batches[batches.length - 1];
      if (cur.length && (cur.length >= maxItems || bytes + size > maxBytes)) {
        cur = [];
        batches.push(cur);
        bytes = 12;
      }
      cur.push(item);
      bytes += size;
    }
    return batches;
  }

  function mergeLocalWithServer(localCards, localTombstones, serverItems, now = Date.now()) {
    const tombs = pruneTombstones(localTombstones, now);
    const byKey = new Map();
    for (const c of Array.isArray(localCards) ? localCards : []) {
      const item = cardToSyncItem(c);
      if (!item.word) continue;
      byKey.set(item.syncKey, c);
    }

    for (const sItem of Array.isArray(serverItems) ? serverItems : []) {
      if (!sItem || typeof sItem !== 'object') continue;
      const word = str(sItem.word, 500);
      const lang = normSyncLang(sItem.lang);
      const key = sItem.syncKey || syncKeyOf(word, lang);
      if (!word) continue;
      const sUpdated = Math.trunc(num(sItem.updatedAt, 0));
      const sDeleted = Math.trunc(num(sItem.deletedAt, 0));
      const existing = byKey.get(key) || null;
      const lUpdated = existing ? Math.trunc(num(existing.updatedAt || existing.createdAt, 0)) : 0;

      if (sDeleted > 0) {
        if (!existing || sDeleted >= lUpdated) {
          byKey.delete(key);
          tombs[key] = Math.max(tombs[key] || 0, sDeleted);
        }
        continue;
      }

      const tombTs = tombs[key] || 0;
      if (tombTs > sUpdated) {
        byKey.delete(key);
        continue;
      }
      if (tombTs && sUpdated >= tombTs) {
        delete tombs[key];
      }

      if (!existing) {
        byKey.set(key, syncItemToCard(sItem, null, now));
        continue;
      }

      const sReps = Math.trunc(num(sItem.reps, 0));
      const lReps = Math.trunc(num(existing.reps, 0));
      const sInt = num(sItem.intervalDays, 0);
      const lInt = num(existing.interval, 0);
      const serverWins = sUpdated > lUpdated || (sUpdated === lUpdated && (sReps > lReps || (sReps === lReps && sInt > lInt)));
      if (serverWins) {
        byKey.set(key, syncItemToCard(sItem, existing, now));
      }
    }

    return {
      cards: [...byKey.values()],
      tombstones: pruneTombstones(tombs, now),
    };
  }

  let inFlight = false;
  async function syncWithHub({ hubUrl, storage, fetchFn, store, now = () => Date.now(), onBeforeWrite = null, onAfterWrite = null }) {
    if (inFlight) return { ok: false, error: 'busy' };
    inFlight = true;
    const f = fetchFn || ((...args) => fetch(...args));
    try {
      const loaded = await store.load();
      const rawTombs = (await storage.get(TOMBSTONES_KEY))[TOMBSTONES_KEY];
      const tsNow = now();
      const outgoing = buildOutgoingItems(loaded.cards, rawTombs, tsNow);

      // Cada resposta traz o baralho completo do Hub: a última vale por todas.
      let data = null;
      for (const items of splitBatches(outgoing)) {
        const ctl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (_) { /* ignore */ } }, SYNC_TIMEOUT_MS) : null;
        let resp;
        try {
          resp = await f(`${hubUrl}/api/srs/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items }),
            ...(ctl ? { signal: ctl.signal } : {}),
          });
        } finally {
          if (timer) clearTimeout(timer);
        }

        if (!resp || !resp.ok) {
          return { ok: false, error: `http_${resp ? resp.status : 0}` };
        }
        data = await resp.json();
        if (!data || !data.ok || !Array.isArray(data.items)) {
          return { ok: false, error: 'invalid_response' };
        }
      }

      if (typeof onBeforeWrite === 'function') onBeforeWrite(true);
      let finalTotal = 0;
      try {
        await store.mutate(async ({ cards }) => {
          const curTombs = (await storage.get(TOMBSTONES_KEY))[TOMBSTONES_KEY];
          const merged = mergeLocalWithServer(cards, curTombs, data.items, now());
          await storage.set({ [TOMBSTONES_KEY]: merged.tombstones });
          finalTotal = merged.cards.length;
          return { cards: merged.cards };
        });
      } finally {
        if (typeof onBeforeWrite === 'function') onBeforeWrite(false);
        if (typeof onAfterWrite === 'function') onAfterWrite();
      }

      return {
        ok: true,
        lastSyncAt: Math.trunc(num(data.serverTime, now())),
        total: finalTotal,
        stats: data.stats || null,
        error: '',
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || 'network') };
    } finally {
      inFlight = false;
    }
  }

  const api = {
    TOMBSTONES_KEY,
    normSyncLang,
    syncKeyOf,
    cardToSyncItem,
    syncItemToCard,
    pruneTombstones,
    diffDeletedCards,
    buildOutgoingItems,
    splitBatches,
    mergeLocalWithServer,
    syncWithHub,
  };
  if (root) root.AiyoriSrsSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
