// Aiyori — Helpers puros de contexto deslizante e mini-glossário entre lotes de tradução LLM.
(function (root) {
  'use strict';

  const DEFAULT_MAX_PAIRS = 4;
  const DEFAULT_MAX_GLOSSARY = 12;
  const MAX_LINE_CHARS = 180;
  const HONORIFIC_RE = /\b([\p{Lu}][\p{L}'’]{1,24})-(san|kun|chan|sama|sensei|senpai|dono)\b/gu;
  const MID_PROPER_RE = /(?:^|[.!?…]\s+|[\s,;:"'(\[])([\p{Lu}][\p{L}]{2,24})\b/gu;
  const STOPWORDS = new Set([
    'The', 'And', 'But', 'For', 'Not', 'You', 'All', 'Are', 'Was', 'Were', 'Have', 'Has', 'Had',
    'This', 'That', 'With', 'From', 'They', 'Will', 'Would', 'Could', 'Should', 'What', 'When',
    'Where', 'Which', 'Who', 'Why', 'How', 'Your', 'Our', 'Their', 'His', 'Her', 'Its', 'She',
    'Him', 'Let', 'Yes', 'Hey', 'Now', 'Then', 'Here', 'There', 'Just', 'Like', 'Well', 'Don',
    'Did', 'Can', 'May', 'Too', 'Out', 'One', 'Two', 'Wait', 'Stop', 'Look', 'Come', 'Right',
    'Okay', 'Yeah', 'Sorry', 'Thanks', 'Please', 'Really', 'Never', 'Always', 'Maybe', 'Even',
    'Não', 'Sim', 'Mas', 'Por', 'Que', 'Com', 'Para', 'Uma', 'Ele', 'Ela', 'Você', 'Isso', 'Aqui',
    'Este', 'Esta', 'Como', 'Tudo', 'Mais', 'Muito', 'Agora', 'Então', 'Quando', 'Onde',
  ]);

  function cleanOneLine(text, maxLen = MAX_LINE_CHARS) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  function buildSlidingContext(prevOrig, prevTr, maxPairs = DEFAULT_MAX_PAIRS) {
    const origList = Array.isArray(prevOrig) ? prevOrig : [];
    const trList = Array.isArray(prevTr) ? prevTr : [];
    const limit = Math.max(1, Math.min(8, Number(maxPairs) || DEFAULT_MAX_PAIRS));
    const pairs = [];
    for (let i = 0; i < origList.length; i++) {
      const o = cleanOneLine(origList[i]);
      if (!o) continue;
      const t = cleanOneLine(trList[i]);
      pairs.push(t && t !== o ? `${o} => ${t}` : o);
    }
    return pairs.slice(-limit);
  }

  function extractMiniGlossary(origLines, trLines, existingGlossary = {}, maxEntries = DEFAULT_MAX_GLOSSARY) {
    const origList = Array.isArray(origLines) ? origLines : [];
    const trList = Array.isArray(trLines) ? trLines : [];
    const base = (existingGlossary && typeof existingGlossary === 'object') ? existingGlossary : {};
    const limit = Math.max(0, Math.min(24, Number(maxEntries) || DEFAULT_MAX_GLOSSARY));
    if (limit === 0) return {};

    const existingLow = new Set(Object.keys(base).map((k) => k.toLowerCase()));
    const counts = new Map(); // term -> { orig, count, trCount }

    const bump = (term, trLine) => {
      const clean = term.trim();
      if (!clean || clean.length < 3) return;
      const low = clean.toLowerCase();
      if (existingLow.has(low) || STOPWORDS.has(clean)) return;
      let rec = counts.get(low);
      if (!rec) { rec = { orig: clean, count: 0, trCount: 0, isHonorific: false }; counts.set(low, rec); }
      rec.count += 1;
      if (clean.includes('-')) rec.isHonorific = true;
      const trStr = String(trLine || '');
      if (trStr && trStr.toLowerCase().includes(clean.toLowerCase())) {
        rec.trCount += 1;
      }
    };

    for (let i = 0; i < origList.length; i++) {
      const line = String(origList[i] || '');
      const trLine = trList[i] || '';
      if (!line.trim()) continue;
      const seenInLine = new Set();

      HONORIFIC_RE.lastIndex = 0;
      let m;
      while ((m = HONORIFIC_RE.exec(line)) !== null) {
        const term = m[0];
        if (!seenInLine.has(term.toLowerCase())) {
          seenInLine.add(term.toLowerCase());
          bump(term, trLine);
        }
      }

      // Nomes próprios capitalizados fora do início absoluto da fala (ou após pontuação)
      const tokens = line.split(/\s+/);
      for (let j = 1; j < tokens.length; j++) {
        const prev = tokens[j - 1];
        if (/[.!?…]$/.test(prev)) continue;
        const tok = tokens[j].replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
        if (!/^[\p{Lu}][\p{Ll}]{2,24}$/u.test(tok)) continue;
        if (STOPWORDS.has(tok) || tok === 'I') continue;
        const low = tok.toLowerCase();
        if (!seenInLine.has(low)) {
          seenInLine.add(low);
          bump(tok, trLine);
        }
      }
      MID_PROPER_RE.lastIndex = 0;
    }

    const chosen = [...counts.values()]
      .filter((r) => r.count >= 2 && (r.trCount >= 1 || r.isHonorific))
      .sort((a, b) => (b.isHonorific - a.isHonorific) || (b.count - a.count) || a.orig.localeCompare(b.orig))
      .slice(0, limit);

    const out = {};
    for (const r of chosen) {
      out[r.orig] = r.orig;
    }
    return out;
  }

  function mergeGlossaryEntries(baseGlossary, miniGlossary, maxEntries = DEFAULT_MAX_GLOSSARY) {
    const out = {};
    if (baseGlossary && typeof baseGlossary === 'object') {
      for (const [k, v] of Object.entries(baseGlossary)) {
        if (k && typeof v === 'string') out[k] = v;
      }
    }
    const existingLow = new Set(Object.keys(out).map((k) => k.toLowerCase()));
    let added = 0;
    const limit = Math.max(0, Math.min(24, Number(maxEntries) || DEFAULT_MAX_GLOSSARY));
    if (miniGlossary && typeof miniGlossary === 'object') {
      for (const [k, v] of Object.entries(miniGlossary)) {
        if (added >= limit) break;
        if (!k || existingLow.has(k.toLowerCase()) || typeof v !== 'string') continue;
        out[k] = v;
        existingLow.add(k.toLowerCase());
        added += 1;
      }
    }
    return out;
  }

  const api = {
    buildSlidingContext,
    extractMiniGlossary,
    mergeGlossaryEntries,
  };
  if (root) root.AiyoriLlmContext = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
