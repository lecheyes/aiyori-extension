// Aiyori — service worker:
// (1) cliente LLM compatível com OpenAI (/chat/completions) — tradução e explicações do Modo Estudante;
// (2) ponte para o App Desktop local (fallback offline, glossário, Caderno de Estudos, apoio);
// (3) captura de legendas na rede (YouTube, Netflix, Prime Video, Crunchyroll, HTML5) e ponte entre frames.
// Porta da ponte do App Desktop (configurável no popup; 8765 conflitava com outros apps locais)
// Motor dos cartões (Mini-Anki). No Firefox ele já vem carregado por background.scripts.
if (typeof importScripts === 'function' && !globalThis.AiyoriSRS) importScripts('srs_engine.js');
if (typeof importScripts === 'function' && !globalThis.AiyoriCrCatalog) importScripts('cr-catalog.js');
if (typeof importScripts === 'function' && !globalThis.AiyoriLlmContext) importScripts('llm-context.js');
if (typeof importScripts === 'function' && !globalThis.AiyoriSrsSync) importScripts('srs-sync.js');
const DEFAULT_DESKTOP_PORT = 18765;

async function desktopUrl() {
  const s = await getSettings();
  const port = parseInt(s.desktopPort, 10);
  return `http://127.0.0.1:${port >= 1024 && port <= 65535 ? port : DEFAULT_DESKTOP_PORT}`;
}

// Erros com código estável (traduzido na interface por L('e_<code>')); `detail` é só diagnóstico técnico.
function aiErr(code, extra = {}) {
  return Object.assign(new Error(extra.detail ? `${code}: ${extra.detail}` : code), { code }, extra);
}

const PROVIDERS = {
  // Testado em 2026-11-18: flash-lite responde 150 falas em ~8 s; os flash maiores estavam com 503/timeout.
  gemini: { label: 'Google Gemini (grátis)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-3.5-flash-lite',
    fallbacks: ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'] },
  // llama-3.3-70b-versatile foi aposentado na Groq; qwen recusa lotes de 150 no plano grátis.
  groq: { label: 'Groq (grátis / ultra-rápido)', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b',
    fallbacks: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] },
  openrouter: { label: 'OpenRouter (modelos :free)', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  xai: { label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  offline: { label: '100% Offline (Chrome Translator, sem chave)', baseUrl: '', model: '' },
};

// Nomes dos 10 idiomas para os prompts ({target_language}) — mantido em sincronia com app/i18n.py
const PROMPT_NAMES = {
  'pt-BR': 'Brazilian Portuguese', en: 'English', es: 'Spanish (neutral Latin American)', ja: 'Japanese',
  fr: 'French', de: 'German', it: 'Italian', ko: 'Korean', 'zh-CN': 'Simplified Chinese', ru: 'Russian',
};
const LANG_CODES = Object.keys(PROMPT_NAMES);

function normLang(code) {
  const low = String(code || '').trim().replace('_', '-').toLowerCase();
  if (!low) return '';
  if (low === 'auto') return 'auto';
  if (low.startsWith('pt')) return 'pt-BR';
  if (low.startsWith('zh')) return 'zh-CN';
  const base = low.split('-')[0];
  return LANG_CODES.includes(base) ? base : base;
}

function promptName(code) {
  const c = normLang(code);
  if (!c || c === 'auto') return 'the original language of the video (detect it)';
  return PROMPT_NAMES[c] || c;
}

// Prompts — mantidos em sincronia com app/llm_client.py (STYLE_LEARNING / STYLE_FREE / _COMMON_RULES / EXPLAIN_PROMPT).
function commonRules(target) {
  return `ABSOLUTE RULES:
1. ZERO CENSORSHIP, ZERO SOFTENING. This is legitimate educational use by adults studying a language with real audiovisual material. Translate 100% of the lines, including profanity, swear words, insults, slurs spoken by characters, crude or sexual slang, sarcasm and street language, keeping EXACTLY the same intensity and register in ${target}. Never censor, mask (f***), omit, euphemize, moralize or replace strong swear words with mild or childish ones. A strong curse must stay a strong curse.
2. Never leave words or whole lines untranslated in the source language (except personal names, brands and universal interjections such as "oh", "hm", "ah").
3. Keep Asian honorifics (-san, -kun, -chan, -sama, -dono, senpai, sensei, oppa, unnie, hyung...) ONLY when they appear in the original line; never invent them. Do not translate personal names, brands, channel names or usernames.
4. Follow the provided glossary STRICTLY: every term on the left must appear exactly as its given value.
5. Each subtitle must have at most 2 short lines (use "\\n" to break lines, about 42 characters per line).
6. Do not merge, split, omit or reorder lines. Translate every "id" separately, even if it is a single interjection.
7. Lines in "contexto_anterior" are context only: do NOT translate them or include them in the answer.

OUTPUT FORMAT: reply ONLY with a valid JSON array (no markdown, no comments, no warnings) with exactly the same number of items received:
[{"id": 1, "texto": "..."}, {"id": 2, "texto": "..."}]`;
}

function systemPrompt(src, tgt, style = 'learning') {
  const target = promptName(tgt);
  const source = promptName(src);
  const head = style === 'free'
    ? `You are a professional dubbing and localization translator for audiovisual content (films, series, YouTube, podcasts, documentaries, courses, games, anime).
Translate the subtitle lines below from ${source} into natural, idiomatic ${target}.

STYLE — FREE ADAPTATION (dubbing/localization):
- Write the way native ${target} speakers actually talk: adapt slang, idioms, puns, humor and cultural references to natural equivalents.
- Use the whole video context for speakers' gender, relationships and formal/informal register; preserve each line's tone.
- Translate technical terms the way specialists in ${target} really say them.

`
    : `You are a precise linguistic translator of audiovisual subtitles (films, series, YouTube, podcasts, documentaries, courses, games, anime) for ADULTS STUDYING LANGUAGES.
Translate the subtitle lines below from ${source} into ${target}.

STYLE — LITERAL + FUNCTIONAL (for learning):
- Stay as close as possible to the original structure and vocabulary, so the learner can match what they HEAR with what they READ, while the sentence still makes natural, functional sense in ${target}.
- For slang and idioms whose literal translation would lose the meaning, translate the REAL meaning faithfully, without inventing sentences disconnected from the original.
- Keep technical terms precise; use the equivalent specialists in ${target} actually use.
- Use the whole video context for speakers' gender, relationships and formal/informal register.

`;
  return head + commonRules(target);
}

// Ponte de 3 idiomas (Caso C): uma chamada devolve apoio + estudo por id — mantido em sincronia com app/llm_client.py (dual_system_prompt)
function dualSystemPrompt(src, support, study) {
  const rules = commonRules(`${promptName(support)} and ${promptName(study)}`).split('OUTPUT FORMAT')[0];
  return `You are a precise linguistic translator of audiovisual subtitles (films, series, YouTube, podcasts, documentaries, courses, games, anime) for ADULTS STUDYING LANGUAGES.
Translate EACH subtitle line from ${promptName(src)} into TWO languages at once:
- "support": ${promptName(support)} (the learner's own language)
- "study": ${promptName(study)} (the language the learner is studying)

STYLE — LITERAL + FUNCTIONAL (for learning): stay close to the original structure and vocabulary so the learner can match what they HEAR with what they READ, while each sentence still makes natural, functional sense. Translate the REAL meaning of slang and idioms in BOTH languages. Both fields must translate the SAME original line; never copy one field into the other.

${rules}OUTPUT FORMAT: reply ONLY with a valid JSON array (no markdown, no comments, no warnings) with exactly the same number of items received; EVERY item must contain both fields:
[{"id": 1, "support": "...", "study": "..."}, {"id": 2, "support": "...", "study": "..."}]`;
}

// Modo Estudante: sentido literal + sentido real/funcional + exemplo + pronúncia (sem censura)
function explainPrompt(src, tgt) {
  const target = promptName(tgt);
  const source = promptName(src);
  return `You are a frank language tutor for ADULT learners. The learner is watching a video in ${source}; their own language is ${target}.
Explain the selected word or expression exactly as it is used in the given subtitle line. Profanity, insults and crude slang must be explained honestly and uncensored, with the real-life equivalent of the same intensity — never soften, mask or moralize.
Reply ONLY with a compact JSON object (no markdown), all explanations written in ${target}.
The field "pronunciation" is a lean pronunciation guide for the selected word/expression in ${source}: for non-Latin scripts (Japanese, Chinese, Korean, Russian...) give the reading/romanization (hiragana + romaji, pinyin with tone marks, Revised Romanization, Latin transliteration) followed by an approximate phonetic guide written for a native speaker of ${target}; for Latin-alphabet languages give the IPA between slashes followed by an intuitive phonetic respelling adapted to the sounds of ${target} (example: English "really" for a Portuguese speaker -> /ˈrɪəli/ · "rí-â-li"). Max ~80 characters; empty string if unsure.
{"traducao": "short equivalent in this context", "pronunciation": "reading/IPA + phonetic guide", "literal": "literal meaning, word by word", "funcional": "real/functional meaning in this scene (slang, idiom or swear word) and the real equivalent native speakers of ${target} would use", "exemplo": "one short natural everyday example sentence in ${source}", "exemplo_traducao": "translation of the example into ${target}"}`;
}

// Gemini nativo (:generateContent) sem filtros: legendas reais têm palavrões e violência
const GEMINI_SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY'].map((category) => ({ category, threshold: 'BLOCK_NONE' }));
const BLOCK_REASONS = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'LANGUAGE']);
let primaryCooldownUntil = 0; // provedor principal em pausa por limite (429)

async function getSettings() {
  const r = await chrome.storage.local.get('settings');
  return r.settings || {};
}

function providerConfig(provider, s, isActive) {
  const preset = PROVIDERS[provider];
  const baseUrl = String((isActive && s.llmBaseUrl) || preset.baseUrl).trim();
  const model = String((isActive && s.llmModel) || preset.model).trim();
  const apiKey = String((s.llmKeys || {})[provider] || '').trim();
  if (!baseUrl || !model || !apiKey) return null;
  // modelo escolhido → modelo do preset → reservas (cobre configs salvas com modelos aposentados)
  const models = [...new Set([model, preset.model, ...(preset.fallbacks || [])])];
  return { provider, baseUrl, model, models, apiKey, temperature: 0.3 };
}

function activeLLM(s) {
  const provider = s.llmProvider || 'offline';
  if (provider === 'offline' || !PROVIDERS[provider]) return null;
  return providerConfig(provider, s, true);
}

// Provedor escolhido primeiro + outros provedores com chave salva (ex.: Groq) para recusas e falas faltantes
function llmChain(s) {
  const first = activeLLM(s);
  if (!first) return [];
  const chain = [first];
  for (const p of Object.keys(PROVIDERS)) {
    if (p === 'offline' || p === first.provider) continue;
    const cfg = providerConfig(p, s, false);
    if (cfg) chain.push(cfg);
  }
  return chain;
}

// LLMs às vezes colocam quebras de linha "cruas" dentro das strings JSON; escapa só dentro de strings.
function escapeRawControlChars(json) {
  let out = '', inStr = false, esc = false;
  for (const ch of json) {
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === '\\') { esc = true; out += ch; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

const ITEM_RE = /\{\s*"id"\s*:\s*"?(\d+)"?\s*,\s*"(?:texto|text)"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;

function parseJsonArray(content, expected) {
  const text = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  const a = text.indexOf('['), b = text.lastIndexOf(']');
  let data = null;
  if (a >= 0 && b > a) {
    try { data = JSON.parse(escapeRawControlChars(text.slice(a, b + 1))); } catch (_) { data = null; }
  }
  const complete = data !== null; // resposta truncada (regex) só aproveita os ids completos, sem checar fusões
  if (data === null) {
    // resposta truncada/quebrada: aproveita os itens {"id": N, "texto": "..."} completos
    data = [];
    for (const m of escapeRawControlChars(text).matchAll(ITEM_RE)) {
      try { data.push({ id: parseInt(m[1], 10), texto: JSON.parse('"' + m[2] + '"') }); } catch (_) { /* ignora */ }
    }
    if (!data.length) throw aiErr('ai_no_json');
  }
  if (!Array.isArray(data)) data = data.falas || data.items || [];
  const out = new Array(expected).fill(null);
  const bare = data.every((item) => typeof item === 'string');
  if (bare && data.length !== expected) throw aiErr('ai_misaligned', { blocked: true, misaligned: true }); // sem id: só aceita 1:1 exato
  const seen = new Set();
  data.forEach((item, pos) => {
    let id, txt;
    if (item && typeof item === 'object') { id = item.id; txt = item.texto ?? item.text ?? item.traducao; }
    else { id = pos + 1; txt = item; }
    id = parseInt(id, 10);
    if (seen.has(id)) { if (id >= 1 && id <= expected) out[id - 1] = null; out.dup = true; return; } // id repetido = resposta embaralhada
    seen.add(id);
    if (id >= 1 && id <= expected && typeof txt === 'string' && txt.trim()) {
      out[id - 1] = txt.replace(/\\n/g, '\n').trim();
    }
  });
  if (complete) checkAlignment(out, data.length, expected, seen);
  return out;
}

// Anti-efeito dominó: JSON completo com falas FUNDIDAS (ids renumerados 1..k, k < esperado), ids repetidos ou itens
// a mais → o conteúdo dos ids vizinhos pode estar deslocado. Nada é aproveitado: o lote é dividido e refeito.
function checkAlignment(out, count, expected, seen) {
  const ids = [...seen].filter((id) => id >= 1 && id <= expected);
  const max = ids.length ? Math.max(...ids) : 0;
  const tailGap = count < expected && max === ids.length && max < expected; // só faltam os últimos ids
  if (out.dup || count > expected || seen.size !== count || (tailGap && expected > 3)) {
    throw aiErr('ai_misaligned', { blocked: true, misaligned: true, detail: `${count}/${expected}` });
  }
}

// Caso C: [{id, support, study}] → [{t, y}|null]; falta de QUALQUER campo = fala pulada (null)
const DUAL_RE = /\{\s*"id"\s*:\s*"?(\d+)"?\s*,\s*"support"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"study"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;
function parseDualArray(content, expected) {
  const text = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  const a = text.indexOf('['), b = text.lastIndexOf(']');
  let data = null;
  if (a >= 0 && b > a) {
    try { data = JSON.parse(escapeRawControlChars(text.slice(a, b + 1))); } catch (_) { data = null; }
  }
  const complete = data !== null;
  if (data === null) {
    data = [];
    for (const m of escapeRawControlChars(text).matchAll(DUAL_RE)) {
      try { data.push({ id: parseInt(m[1], 10), support: JSON.parse('"' + m[2] + '"'), study: JSON.parse('"' + m[3] + '"') }); } catch (_) { /* ignora */ }
    }
    if (!data.length) throw aiErr('ai_no_json');
  }
  if (!Array.isArray(data)) data = data.falas || data.items || [];
  const out = new Array(expected).fill(null);
  const seen = new Set();
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const id = parseInt(item.id, 10);
    if (seen.has(id)) { if (id >= 1 && id <= expected) out[id - 1] = null; out.dup = true; continue; }
    seen.add(id);
    const sup = item.support, stu = item.study;
    if (id >= 1 && id <= expected && typeof sup === 'string' && typeof stu === 'string' && sup.trim() && stu.trim()) {
      out[id - 1] = { t: sup.replace(/\\n/g, '\n').trim(), y: stu.replace(/\\n/g, '\n').trim() };
    }
  }
  if (complete) checkAlignment(out, data.filter((x) => x && typeof x === 'object').length, expected, seen);
  return out;
}

// Código estável por status HTTP (o Gemini devolve chave inválida como 400 + API_KEY_INVALID)
function httpCode(status, body = '') {
  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid api key|invalid_api_key/i.test(body)) return 'bad_key';
  if (status === 404) return 'model_not_found';
  if (status === 429) return 'rate_limit';
  if (status === 400) return 'bad_request';
  return 'http';
}

async function postJson(url, body, headers, timeoutMs, label) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let resp;
    try {
      resp = await fetch(url, {
        method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
    } catch (e) {
      if (e.name === 'AbortError') throw aiErr('timeout', { status: 408, detail: label });
      throw aiErr('no_connection', { network: true, detail: e.message });
    }
    if (!resp.ok) {
      const body = (await resp.text()).slice(0, 300);
      const err = aiErr(httpCode(resp.status, body), { detail: `HTTP ${resp.status}: ${body}` });
      err.status = resp.status;
      err.retryAfter = parseFloat(resp.headers.get('retry-after') || '');
      throw err;
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function chatCompletion(cfg, model, messages, maxTokens, timeoutMs = 60000) {
  if (cfg.provider === 'gemini') {
    // endpoint nativo com safetySettings BLOCK_NONE (o endpoint compatível com OpenAI não aceita safetySettings)
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const generationConfig = { temperature: cfg.temperature, responseMimeType: 'application/json' };
    if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
    const body = {
      contents: messages.filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
      safetySettings: GEMINI_SAFETY,
      generationConfig,
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const root = cfg.baseUrl.includes('/v1beta') ? cfg.baseUrl.split('/v1beta')[0] : 'https://generativelanguage.googleapis.com';
    const path = model.startsWith('models/') ? model : 'models/' + model;
    const j = await postJson(`${root}/v1beta/${path}:generateContent`, body, { 'x-goog-api-key': cfg.apiKey }, timeoutMs, model);
    const blockReason = j.promptFeedback && j.promptFeedback.blockReason;
    if (blockReason) throw aiErr('blocked', { blocked: true, detail: blockReason });
    const cand = (j.candidates || [])[0];
    if (!cand) throw aiErr('blocked', { blocked: true, detail: 'no candidates' });
    const parts = (cand.content && cand.content.parts) || [];
    const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
    const reason = cand.finishReason || 'no reason';
    if (!text.trim()) throw aiErr('blocked', { blocked: true, detail: reason });
    if (BLOCK_REASONS.has(cand.finishReason)) console.warn('[Aiyori] Gemini cortou a resposta:', cand.finishReason);
    return text;
  }
  // max_tokens explícito: sem ele a Groq corta a resposta em ~2-3k tokens
  const j = await postJson(cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions',
    { model, messages, temperature: cfg.temperature, stream: false, max_tokens: maxTokens },
    { Authorization: `Bearer ${cfg.apiKey}`, 'X-Title': 'Aiyori' }, timeoutMs, model);
  const choice = (j.choices || [])[0] || {};
  const content = (choice.message && choice.message.content) || '';
  if (!content.trim()) {
    throw aiErr('blocked', { blocked: true, detail: choice.finish_reason === 'content_filter' ? 'content_filter' : 'empty' });
  }
  return content;
}

// modelo principal → modelos reserva (aposentado 404, sobrecarga 503, timeout, 429).
// Recusas (blocked) sobem direto: quem chama divide o lote ou troca de provedor.
async function runModels(cfg, messages, maxTokens, parse) {
  let last = null;
  for (const model of cfg.models) {
    try {
      let content;
      try {
        content = await chatCompletion(cfg, model, messages, maxTokens);
      } catch (e) {
        if (e.network) {
          await new Promise((r) => setTimeout(r, 1500)); // falha de conexão pontual: tenta mais uma vez
          content = await chatCompletion(cfg, model, messages, maxTokens);
        } else if (e.status === 429 && e.retryAfter > 0 && e.retryAfter <= 8) {
          await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
          content = await chatCompletion(cfg, model, messages, maxTokens);
        } else throw e;
      }
      return { result: parse(content, model), model };
    } catch (e) {
      last = e;
      if (e.network || e.blocked) throw e;
      if (e.status && ![404, 408, 429, 500, 502, 503, 504].includes(e.status)) throw e; // chave inválida etc.
      console.warn(`[Aiyori] ${model} falhou:`, e.message);
    }
  }
  throw last || aiErr('no_model');
}

async function translateOnce(cfg, lines, context, source, target, glossary, style, study = '') {
  const dual = !!study;
  const messages = [
    { role: 'system', content: dual ? dualSystemPrompt(source, target, study) : systemPrompt(source, target, style) },
    {
      role: 'user',
      content: JSON.stringify({
        idioma_origem: normLang(source) || 'auto',
        ...(dual ? { idioma_apoio: normLang(target) || 'pt-BR', idioma_estudo: normLang(study) } : { idioma_destino: normLang(target) || 'pt-BR' }),
        glossario: glossary || {},
        contexto_anterior: context || [],
        total_de_falas: lines.length,
        falas: lines.map((texto, i) => ({ id: i + 1, texto })),
      }),
    },
  ];
  const maxTokens = Math.min(16384, dual ? 1800 + 80 * lines.length : 1500 + 40 * lines.length); // 8192 cortava lotes de 150 no modo 3 idiomas (13,8k)
  const { result, model } = await runModels(cfg, messages, maxTokens, (content) => {
    const translations = dual ? parseDualArray(content, lines.length) : parseJsonArray(content, lines.length);
    if (!translations.some(Boolean)) throw aiErr('ai_no_lines', { blocked: true });
    return translations;
  });
  return { translations: result, model };
}

// Fala longa (> 3 palavras) que voltou idêntica ao original = não traduzida
const normKey = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function validated(lines, out, source, target, study = '') {
  const same = (lang) => normLang(source) && normLang(source) !== 'auto' && normLang(source) === normLang(lang);
  const bad = (orig, t, lang) => !t || !String(t).trim() ||
    (!same(lang) && String(orig).trim().split(/\s+/).length > 3 && normKey(orig) === normKey(t));
  return lines.map((orig, i) => {
    const t = out[i];
    if (study) { // objetos {t: apoio, y: estudo}: os DOIS campos precisam existir e estar traduzidos
      return t && !bad(orig, t.t, target) && !bad(orig, t.y, study) ? t : null;
    }
    return bad(orig, t, target) ? null : t;
  });
}

// Um lote com cobertura de 100%: recusa → divide em sublotes; faltantes/429/timeout → percorre provedores alternativos
async function llmChunk(chain, lines, context, source, target, glossary, style, depth = 0, used = new Set(), study = '') {
  const primary = chain[0];
  const alts = chain.slice(1);
  let res = new Array(lines.length).fill(null);
  let fatal = false; // chave inválida / modelo inexistente: reenviar ao mesmo provedor só gastaria cota
  let primaryFailed = false;
  try {
    const r = await translateOnce(primary, lines, context, source, target, glossary, style, study);
    used.add(`${primary.provider} · ${r.model}`);
    res = validated(lines, r.translations, source, target, study);
  } catch (e) {
    primaryFailed = true;
    if (e.status === 429 && depth === 0) primaryCooldownUntil = Date.now() + (e.retryAfter > 0 ? e.retryAfter : 60) * 1000;
    if (e.network && !alts.length) throw e;
    if (e.blocked && lines.length > 4 && depth < (e.misaligned ? 3 : 2)) {
      console.warn(`[Aiyori] ${primary.provider} ${e.misaligned ? 'desalinhou' : 'recusou'} o lote (${e.message}); dividindo em sublotes`);
      const mid = Math.floor(lines.length / 2);
      const left = await llmChunk(chain, lines.slice(0, mid), context, source, target, glossary, style, depth + 1, used, study);
      const ctx2 = [...(context || []), ...lines.slice(0, mid)].slice(-8);
      const right = await llmChunk(chain, lines.slice(mid), ctx2, source, target, glossary, style, depth + 1, used, study);
      return left.concat(right);
    }
    if (!used.lastErr) used.lastErr = e; // erro real do provedor principal (nunca trocado por um genérico)
    fatal = [400, 401, 403, 404].includes(e.status);
    console.warn(`[Aiyori] ${primary.provider} falhou no lote:`, e.message);
  }
  const missingNow = () => {
    const out = [];
    res.forEach((t, i) => { if (!t) out.push(i); });
    return out;
  };
  let missing = missingNow();
  if (!missing.length || (fatal && !alts.length)) return res;

  const candidates = alts.length ? alts : [primary];
  for (const retry of candidates) {
    if (!missing.length) break;
    const sub = missing.map((i) => lines[i]);
    console.info(`[Aiyori] reenviando ${sub.length} fala(s) faltante(s) para ${retry.provider}`);
    try {
      const r = await translateOnce(retry, sub, context, source, target, glossary, style, study);
      used.add(`${retry.provider} · ${r.model}`);
      const again = validated(sub, r.translations, source, target, study);
      let filled = 0;
      missing.forEach((idx, k) => { if (again[k]) { res[idx] = again[k]; filled += 1; } });
      if (filled > 0 && primaryFailed && retry.provider !== primary.provider && !used.fallback) {
        used.fallback = { from: primary.provider, to: retry.provider };
      }
    } catch (e) {
      if (!used.lastErr) used.lastErr = e;
      console.warn(`[Aiyori] reenvio em ${retry.provider} falhou:`, e.message);
    }
    missing = missingNow();
  }
  return res;
}

const episodeLlmContext = new Map(); // tabId -> { orig: [], tr: [], glossary: {} }
const SAFE_BATCH = 50;
async function llmTranslate({ lines, context, source, target, glossary, style, study }, tabId = null) {
  const s = await getSettings();
  let chain = llmChain(s);
  if (chain.length > 1 && Date.now() < primaryCooldownUntil) chain = chain.slice(1); // principal em pausa (429)
  if (!chain.length) throw aiErr('not_configured', { notConfigured: true });
  const used = new Set();
  const st = style || s.translationStyle || 'learning';
  const ctxMod = globalThis.AiyoriLlmContext;
  const epMem = (tabId != null && episodeLlmContext.get(tabId)) || { orig: [], tr: [], glossary: {} };
  const prevOrig = epMem.orig.slice();
  const prevTr = epMem.tr.slice();
  let autoGloss = { ...(epMem.glossary || {}) };
  // sub-lotes de até SAFE_BATCH falas (modelos rápidos fundem/pulam falas em lotes grandes); ids globais preservados
  const translations = [];
  for (let i = 0; i < lines.length; i += SAFE_BATCH) {
    const part = lines.slice(i, i + SAFE_BATCH);
    const slidingCtx = ctxMod && prevOrig.length
      ? ctxMod.buildSlidingContext(prevOrig, prevTr, 4)
      : (i ? lines.slice(Math.max(0, i - 8), i) : context);
    const mergedGloss = ctxMod
      ? ctxMod.mergeGlossaryEntries(glossary, autoGloss, 12)
      : (glossary || {});
    const partTr = await llmChunk(chain, part, slidingCtx, source, target, mergedGloss, st, 0, used, study || '');
    translations.push(...partTr);
    for (let j = 0; j < part.length; j++) {
      prevOrig.push(part[j]);
      const val = partTr[j];
      prevTr.push(typeof val === 'string' ? val : (val && typeof val === 'object' ? (val.t || '') : ''));
    }
    if (ctxMod) {
      autoGloss = ctxMod.extractMiniGlossary(prevOrig, prevTr, glossary || {}, 12);
    }
  }
  if (tabId != null) {
    episodeLlmContext.set(tabId, { orig: prevOrig.slice(-200), tr: prevTr.slice(-200), glossary: autoGloss });
  }
  if (!translations.some(Boolean)) throw used.lastErr || aiErr('ai_no_lines', { blocked: true });
  return {
    translations,
    provider: used.fallback ? used.fallback.to : chain[0].provider,
    model: [...used].join(' + '),
    fallback: used.fallback || null,
  };
}

// Modo Estudante: explicação (literal + funcional + exemplo), provedor principal → alternativo
async function llmExplain({ word, sentence, translation, source, target, study_lang: studyLang, support_lang: supportLang }) {
  source = studyLang || source; // idioma da palavra clicada (linha de estudo)
  target = supportLang || target; // explicações sempre no idioma de apoio
  const chain = llmChain(await getSettings());
  if (!chain.length) throw aiErr('not_configured', { notConfigured: true });
  const messages = [
    { role: 'system', content: explainPrompt(source, target) },
    { role: 'user', content: JSON.stringify({ palavra_ou_expressao: word, frase_original: sentence, traducao_da_frase: translation }) },
  ];
  const parse = (content) => {
    const text = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw aiErr('ai_no_json', { blocked: true });
    const data = JSON.parse(escapeRawControlChars(text.slice(a, b + 1)));
    if (!data || !(data.traducao || data.funcional)) throw aiErr('ai_no_json', { blocked: true });
    const out = {};
    for (const k of ['traducao', 'literal', 'funcional', 'exemplo', 'exemplo_traducao']) out[k] = String(data[k] || '').trim();
    out.pronunciation = String(data.pronunciation || data.pronuncia || '').trim();
    out.traducao = out.traducao || out.funcional;
    out.nota = out.funcional; // compatibilidade com o Caderno
    return out;
  };
  let last = null;
  for (const cfg of chain) {
    try {
      const { result, model } = await runModels(cfg, messages, 900, parse);
      return { ...result, engine: `${cfg.provider} · ${model}` };
    } catch (e) {
      last = e;
      console.warn(`[Aiyori] explicação em ${cfg.provider} falhou:`, e.message);
    }
  }
  throw last;
}

// App Desktop respondendo de verdade? (ping curto; só usado DEPOIS que a IA falhou ou sem IA configurada)
async function desktopUp(timeoutMs = 800) {
  try {
    const j = await desktopFetch('/health', {}, timeoutMs);
    return !!(j && Array.isArray(j.pairs));
  } catch (_) { return false; }
}

// IA direta (HTTPS, sem tocar no 127.0.0.1) → App Desktop (/explain) só se a IA falhar/não existir e o app estiver no ar.
// Se a IA falhou e o app não ajudou, o erro devolvido é o da IA (nunca "app indisponível").
async function hubExplain(payload) {
  if (!remoteConfig.enabled) throw aiErr('hub_disabled');
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (_) { /* ignore */ } }, 15000) : null;
  try {
    const r = await fetch(`http://127.0.0.1:${remoteConfig.port}/api/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(ctl ? { signal: ctl.signal } : {}),
    });
    if (!r.ok) throw aiErr('hub_explain_http', { status: r.status });
    return await r.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function explain(payload) {
  let aiError = null;
  const hasLocalLlm = llmChain(await getSettings()).length > 0;
  if (!hasLocalLlm && remoteWsConnected) {
    try { return await hubExplain(payload); } catch (_) { /* tenta próximo */ }
  }
  try {
    return await llmExplain(payload);
  } catch (e) {
    if (!e.notConfigured) { aiError = e; console.warn('[Aiyori] explicação pela IA falhou, tentando fallback:', e.message); }
  }
  if (remoteConfig.enabled) {
    try { return await hubExplain(payload); } catch (_) { /* tenta próximo */ }
  }
  if (aiError && !(await desktopUp())) throw aiError;
  try {
    return await desktopFetch('/explain', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }, 60000);
  } catch (e) {
    throw aiError || e;
  }
}

// Banco unificado dos cartões (srs_engine.js): o mesmo usado pela aba "Cartões" e pelo popup
let cardStoreRef = null;
function cardStore() {
  if (!cardStoreRef) cardStoreRef = AiyoriSRS.createStore(chrome.storage.local, { cleaner: cleanTitle });
  return cardStoreRef;
}

// ★ no player: grava sempre nos cartões locais (baralho = título limpo da obra) e, se o App estiver aberto,
// também no Caderno dele (vocabulario.json)
async function vocabSave(item, tabTitle) {
  let localError = null;
  try {
    await cardStore().mutate(({ cards }) => {
      const deck = AiyoriSRS.deckFromTitle(tabTitle || item.titulo, cleanTitle);
      return { cards: AiyoriSRS.upsertFromVideo(cards, item, { deck }).cards };
    });
  } catch (e) { localError = e; }
  try {
    const r = await desktopFetch('/vocab/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item),
    }, 8000);
    return { ok: true, where: 'app', item: r.item };
  } catch (e) {
    if (localError) throw localError;
    return { ok: true, where: 'local' };
  }
}

// =====================================================================================
// Voz Natural (Gemini TTS): usa a chave Gemini salva, devolve WAV (base64) e guarda num cache LRU local
// (IndexedDB). Qualquer falha vira um código curto e quem pediu cai na voz do navegador.
// =====================================================================================
const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];
const TTS_MAX_CHARS = 600;
const TTS_CACHE_ITEMS = 200;
const TTS_CACHE_BYTES = 40 * 1024 * 1024;
let ttsCooldownUntil = 0; // pausa após 429

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// PCM 16-bit mono (little-endian) → arquivo WAV; se a API já devolver WAV, passa direto
function toWav(bytes, mime) {
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') return bytes;
  const rate = Number((/rate=(\d+)/i.exec(mime || '') || [])[1]) || 24000;
  const wav = new Uint8Array(44 + bytes.length);
  const view = new DataView(wav.buffer);
  const text = (at, value) => { for (let i = 0; i < value.length; i++) wav[at + i] = value.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes.length, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, bytes.length, true);
  wav.set(bytes, 44);
  return wav;
}

function ttsDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('aiyori-tts', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('audio', { keyPath: 'key' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function ttsStore(mode, fn) {
  const db = await ttsDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('audio', mode);
      const out = fn(tx.objectStore('audio'));
      tx.oncomplete = () => resolve(out && out.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

// remove os menos usados até caber nos limites
async function ttsPrune() {
  const all = await ttsStore('readonly', (s) => s.getAll());
  all.sort((a, b) => b.used - a.used);
  let bytes = 0;
  const drop = all.filter((item, i) => { bytes += item.wav.length; return i >= TTS_CACHE_ITEMS || bytes > TTS_CACHE_BYTES; });
  if (drop.length) await ttsStore('readwrite', (s) => { drop.forEach((item) => s.delete(item.key)); });
}

async function ttsClear() {
  const count = await ttsStore('readonly', (s) => s.count());
  await ttsStore('readwrite', (s) => { s.clear(); });
  return count || 0;
}

async function ttsRequest(model, voice, text, apiKey) {
  // os modelos 3.8 usam voiceConfig.voice; os anteriores, prebuiltVoiceConfig.voiceName
  const voiceConfig = model.startsWith('gemini-3.8') ? { voice } : { prebuiltVoiceConfig: { voiceName: voice } };
  const body = {
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } },
  };
  const j = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, body, { 'x-goog-api-key': apiKey }, 30000, model);
  const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
  const data = (parts.find((p) => p.inlineData && p.inlineData.data) || {}).inlineData;
  if (!data) throw aiErr('tts_failed');
  return toWav(Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0)), data.mimeType);
}

async function ttsSynthesize(rawText, rawVoice) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, TTS_MAX_CHARS);
  const voice = /^[A-Za-z]{2,30}$/.test(rawVoice || '') ? rawVoice : 'Kore';
  if (!text) throw aiErr('tts_failed');
  const key = `${voice}\u0001${text}`;
  const hit = await ttsStore('readonly', (s) => s.get(key)).catch(() => null);
  if (hit) {
    ttsStore('readwrite', (s) => { s.put({ ...hit, used: Date.now() }); }).catch(() => {});
    return { audio: bytesToBase64(hit.wav), cached: true };
  }
  const apiKey = String(((await getSettings()).llmKeys || {}).gemini || '').trim();
  if (!apiKey) throw aiErr('tts_no_key');
  if (Date.now() < ttsCooldownUntil) throw aiErr('tts_rate');
  let last = aiErr('tts_failed');
  for (const model of TTS_MODELS) {
    try {
      const wav = await ttsRequest(model, voice, text, apiKey);
      await ttsStore('readwrite', (s) => { s.put({ key, wav, used: Date.now() }); }).then(ttsPrune).catch(() => {});
      return { audio: bytesToBase64(wav), cached: false };
    } catch (e) {
      if (e.status === 429) { ttsCooldownUntil = Date.now() + 60000; throw aiErr('tts_rate'); }
      if (e.network || e.status === 408) throw aiErr('tts_network');
      if (e.status === 401 || e.status === 403) throw aiErr('tts_no_key');
      last = aiErr('tts_failed'); // modelo indisponível/recusado: tenta o próximo
    }
  }
  throw last;
}

// Textos da interface do player/popup (locales/<lang>.json) com reserva em pt-BR
const localeCache = {};
async function loadLocaleFile(lang) {
  if (!localeCache[lang]) {
    try {
      const r = await fetch(chrome.runtime.getURL(`locales/${lang}.json`));
      localeCache[lang] = r.ok ? await r.json() : {};
    } catch (_) { localeCache[lang] = {}; }
  }
  return localeCache[lang];
}

// Ping ao App pedido pelo popup (`quick`): não pode segurar a interface
const QUICK_MS = 250; // ping rápido do App (popup/fase 2): nunca segura a interface

// Apoio: config do App (support_config.json) → arquivo empacotado na extensão
async function supportConfig(quick) {
  try { return await desktopFetch('/support', {}, quick ? QUICK_MS : 4000); } catch (_) { /* app fechado */ }
  try {
    const r = await fetch(chrome.runtime.getURL('support_config.json'));
    if (r.ok) return await r.json();
  } catch (_) { /* ignora */ }
  return {};
}

// App Desktop fechado (conexão recusada): chamadas automáticas (prefs, apoio, glossários) ficam 2 min sem tocar
// no 127.0.0.1. /health e ações do usuário (force) sempre tentam de novo.
let desktopDownUntil = 0;
async function desktopFetch(path, options = {}, timeoutMs = 240000) {
  const force = path === '/health' || (options.method && options.method !== 'GET') || options.force;
  if (!force && Date.now() < desktopDownUntil) throw aiErr('no_connection', { network: true, detail: 'desktop down (cached)' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // token opcional (config.json do app -> bridge.token); sem ele a ponte continua zero-configuração
    const token = String((await getSettings()).desktopToken || '').trim();
    const headers = { ...(options.headers || {}), ...(token ? { 'X-Aiyori-Token': token } : {}) };
    const { force: _f, ...fetchOpts } = options;
    let resp;
    try {
      resp = await fetch((await desktopUrl()) + path, { ...fetchOpts, headers, signal: ctrl.signal });
    } catch (e) {
      if (e && e.name !== 'AbortError') desktopDownUntil = Date.now() + 120000;
      throw e;
    }
    desktopDownUntil = 0;
    if (!resp.ok) {
      const txt = await resp.text();
      let apiCode = '';
      try { const d = JSON.parse(txt).detail; apiCode = (d && d.code) || ''; } catch (_) { /* ignora */ }
      throw aiErr('http', { detail: `HTTP ${resp.status}: ${txt.slice(0, 300)}`, apiCode });
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

// =====================================================================================
// Glossário por obra — 100% sob demanda (só roda quando o usuário clica em "Gerar" no popup).
// App Desktop aberto → POST /glossary/generate (salva em glossarios/); senão modo standalone (celular/sem app):
// APIs públicas sem chave (AniList / TVMaze / Wikipedia, 4 s) + 1 chamada de IA → chrome.storage.local ("obra:<slug>").
// Mantido em sincronia com app/glossary_generator.py.
// =====================================================================================
const GLOSSARY_MAX = 35;
const PRONOUNS = new Set(['she/her', 'he/him', 'they/them']);
const SITE_RE = /\s*[|\-–—:]\s*(?:netflix|youtube|crunchyroll|prime video|amazon(?:\.[a-z.]+)?|primevideo|assistir|watch)\s*$/i;
const PREFIX_RE = /^\s*(?:\(\d+\)\s*)?(?:(?:amazon\.[a-z.]+|prime video)\s*:\s*)?(?:watch|assistir(?:\s+a)?|ver|regarder|ansehen)\s+(?:on\s+\w+\s*:?\s*)?/i;
const TRAIL_WATCH_RE = /\s+(?:online|on\s+(?:crunchyroll|netflix|prime video|amazon)|no\s+(?:crunchyroll|netflix|prime video)|dublado|legendado|sub(?:bed)?|dub(?:bed)?)\b.*$/i;
const EPISODE_RE = /[\s,:\-–—|(\[]*(?:\b[sS]\d{1,2}\s*[:.\-]?\s*[eE]\d{1,3}\b|\b[tT]\d{1,2}\s*[:.\-]?\s*[eE]\d{1,3}\b|\b(?:ep(?:isode|isódio|\.)?|episódio|folge|épisode|episodio)\s*\.?\s*\d+\b|\b[eE]\d{1,3}\b|\b(?:season|temporada|staffel|saison|stagione)\s*\d+\b|\b(?:cap(?:ítulo|\.)?|chapter)\s*\d+\b).*$/i;

function cleanTitle(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const t2 = t.replace(SITE_RE, '').trim();
    if (t2 === t) break;
    t = t2;
  }
  t = t.replace(/^\s*(?:amazon\.[a-z.]+|prime video)\s*:\s*/i, '').replace(/^\(\d+\)\s*/, '').replace(PREFIX_RE, '').replace(EPISODE_RE, '').replace(TRAIL_WATCH_RE, '').replace(SITE_RE, '');
  return t.replace(/^[\s\-–—|:·,.]+|[\s\-–—|:·,.]+$/g, '').slice(0, 120).trim();
}

function obraSlug(title) {
  const base = String(title || '').toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').trim().replace(/[\s_-]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
  return 'obra-' + (base || 'obra');
}
const SLUG_OK = /^[\p{L}\p{N}_-]+$/u;

async function httpJson(url, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const r = await fetch(url, {
      method: body ? 'POST' : 'GET', credentials: 'omit', signal: ctrl.signal,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.ok ? await r.json() : null;
  } catch (_) { return null; } finally { clearTimeout(timer); }
}

const plain = (html, n = 400) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const ANILIST_Q = 'query($s:String){Media(search:$s,type:ANIME){title{romaji english native} description(asHtml:false) characters(sort:ROLE,perPage:20){edges{role node{name{full native} gender}}}}}';

async function fetchAnilist(title) {
  const media = ((await httpJson('https://graphql.anilist.co', { query: ANILIST_Q, variables: { s: title } }) || {}).data || {}).Media;
  if (!media) return null;
  const t = media.title || {};
  const characters = (((media.characters || {}).edges) || []).slice(0, 20)
    .filter((e) => e.node && e.node.name && e.node.name.full)
    .map((e) => ({ name: e.node.name.full, native: e.node.name.native || '', gender: e.node.gender || '', role: e.role || '' }));
  return { source: 'anilist', title: t.english || t.romaji || '', native: t.native || '', summary: plain(media.description), characters };
}

async function fetchTvmaze(title) {
  const d = await httpJson('https://api.tvmaze.com/singlesearch/shows?q=' + encodeURIComponent(title) + '&embed=cast');
  if (!d || !d.name) return null;
  const characters = (((d._embedded || {}).cast) || []).slice(0, 20).filter((c) => c.character && c.character.name)
    .map((c) => ({ name: c.character.name, native: '', gender: (c.person && c.person.gender) || '', role: '' }));
  return { source: 'tvmaze', title: d.name, native: '', summary: plain(d.summary), characters };
}

async function fetchWikipedia(title) {
  const d = await httpJson('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')));
  if (!d || !d.extract || d.type === 'disambiguation') return null;
  return { source: 'wikipedia', title: d.title || '', native: '', summary: plain(d.extract), characters: [] };
}

async function collectContext(title, category) {
  const order = { anime: [fetchAnilist, fetchWikipedia], series: [fetchTvmaze, fetchWikipedia], general: [fetchWikipedia] }[category]
    || [fetchAnilist, fetchTvmaze, fetchWikipedia];
  const found = [];
  for (const fn of order) {
    const r = await fn(title).catch(() => null);
    if (r) { found.push(r); if (r.characters.length || fn === fetchWikipedia) break; }
  }
  return found;
}

function glossarySystemPrompt(target) {
  return `You build a SHORT subtitle-translation glossary for one work (movie, series, anime, game, channel...).
Target language of the subtitles: ${promptName(target)}.
Reply ONLY with a JSON object: {"termos": {"<original term>": "<fixed form in the target language>"}}.
RULES:
1. At most ${GLOSSARY_MAX} entries in total. Short keys and values (no explanations).
2. Character names, factions, places, techniques/spells, and recurring in-universe terms: keep the name as is ("Name": "Name") unless the target language has an established translation.
3. For up to 8 main characters whose gender is known, add a pronoun hint entry: "@Name": "she/her" or "he/him" or "they/them" (it counts toward the ${GLOSSARY_MAX}).
4. Use the provided subtitle terms only if they are really names/terms of the work. Skip common words.
5. ABSOLUTELY NO SPOILERS: no plot twists, deaths, betrayals, endings or future events anywhere. The synopsis is only to identify names and terms.
6. Output nothing but the JSON object.`;
}

function sanitizeTerms(raw, limit = GLOSSARY_MAX) {
  if (raw && typeof raw === 'object' && raw.termos && typeof raw.termos === 'object') raw = raw.termos;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {}, seen = new Set();
  for (const [k0, v0] of Object.entries(raw)) {
    if (typeof k0 !== 'string' || typeof v0 !== 'string') continue;
    const k = k0.trim(), v = v0.trim();
    if (!k || !v || k.length > 60 || v.length > 80 || /[\x00-\x1f\x7f]/.test(k + v)) continue;
    if (k.startsWith('@') && !PRONOUNS.has(v.toLowerCase())) continue;
    if (seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out[k] = v;
    if (Object.keys(out).length >= limit) break;
  }
  return out;
}

async function generateStandalone({ title, category, target, terms }) {
  const s = await getSettings();
  const chain = llmChain(s);
  if (!chain.length) throw aiErr('not_configured', { notConfigured: true });
  const contexts = await collectContext(title, category);
  const messages = [
    { role: 'system', content: glossarySystemPrompt(target) },
    { role: 'user', content: JSON.stringify({
      work: title,
      sources: contexts.map((c) => ({ source: c.source, title: c.title, native: c.native, summary: c.summary.slice(0, 350), characters: c.characters })),
      terms_from_subtitles: (terms || []).slice(0, GLOSSARY_MAX),
    }) },
  ];
  const parse = (content) => {
    const text = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw aiErr('ai_no_json', { blocked: true });
    const t = sanitizeTerms(JSON.parse(escapeRawControlChars(text.slice(a, b + 1))));
    if (!Object.keys(t).length) throw aiErr('ai_no_json', { blocked: true });
    return t;
  };
  let last = null;
  for (const cfg of chain) {
    try {
      const { result } = await runModels(cfg, messages, 1600, parse);
      const slug = obraSlug(title);
      if (!SLUG_OK.test(slug)) throw aiErr('gen_failed');
      await chrome.storage.local.set({ ['obra:' + slug]: { nome: title, termos: result, created: Date.now() } });
      return { slug: 'local:' + slug, name: title, count: Object.keys(result).length, where: 'local', sources: contexts.map((c) => c.source) };
    } catch (e) { last = e; }
  }
  throw aiErr('gen_failed', { detail: last && last.message });
}

async function generateGlossary(p) {
  const title = cleanTitle(p.title) || String(p.title || '').trim();
  if (!title) throw aiErr('gen_no_title');
  const category = ['auto', 'anime', 'series', 'general'].includes(p.category) ? p.category : 'auto';
  const target = normLang(p.target) || 'pt-BR';
  const terms = (Array.isArray(p.terms) ? p.terms : []).filter((x) => typeof x === 'string').slice(0, GLOSSARY_MAX);
  let desktopErr = null;
  try {
    const j = await desktopFetch('/glossary/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, category, target, local_terms: terms }),
    }, 90000);
    return { ...j, where: 'desktop' };
  } catch (e) { desktopErr = e; }
  if (llmChain(await getSettings()).length) return generateStandalone({ title, category, target, terms });
  throw desktopErr && desktopErr.apiCode ? aiErr(desktopErr.apiCode) : aiErr('not_configured', { notConfigured: true });
}

async function listLocalGlossaries() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all).filter(([k, v]) => k.startsWith('obra:') && v && v.termos)
    .map(([k, v]) => ({ slug: 'local:' + k.slice(5), name: v.nome || k.slice(5), created: v.created || 0 }))
    .sort((a, b) => b.created - a.created);
}

// =====================================================================================
// Captura de legendas na camada de rede (pega também o que o Web Worker do JASSUB baixa)
// + ponte entre frames (topo www.crunchyroll.com ↔ iframe do player).
// =====================================================================================
const SUB_URL_RE = /\.(ass|ssa|vtt|srt|ttml2?|dfxp)(\?|$|#)/i; // .ttml2/.dfxp = Prime Video
const YT_TIMEDTEXT_RE = /\/api\/timedtext/; // YouTube (json3 / srv3 / vtt)
const NETFLIX_HOST_RE = /(^|\.)nflxvideo\.net$/i; // Netflix: TTML sem extensão no caminho
const SUB_CT_RE = /xml|ttml|dfxp|text\/vtt|text\/plain/i;
const MAX_SUBS_PER_TAB = 60; // segmentos HLS de vários idiomas (TED etc.) não podem expulsar o arquivo completo
const processedUrls = new Map(); // "tabId|url" -> timestamp

function looksLikeSubtitle(text) {
  if (typeof text !== 'string' || !text) return false;
  const head = text.slice(0, 5000);
  return /\[Script Info\]|\[V4\+? Styles\]|^Dialogue:|WEBVTT/m.test(head) ||
    (/^\s*\{/.test(head) && /"events"\s*:/.test(head)) || // YouTube json3
    /<timedtext[\s>]|<transcript[\s>]/.test(head) || // YouTube srv1/srv2/srv3
    /<tt[\s>]|http:\/\/www\.w3\.org\/ns\/ttml/.test(head) || // TTML / DFXP (Netflix, Prime Video)
    /^\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(head.replace(/^﻿/, ''));
}

function langFromUrl(url) {
  try {
    const u = new URL(url);
    if (YT_TIMEDTEXT_RE.test(u.pathname)) return u.searchParams.get('tlang') || u.searchParams.get('lang') || '';
  } catch (_) { /* segue */ }
  const m = String(url).match(/(?:^|[\/_.\-=])((?:pt|en|es|ja|fr|de|it|ru|ar)(?:[-_][A-Za-z0-9]{2,3})?)(?=[\/_.\-&?]|$)/);
  if (m) return m[1].replace('_', '-');
  // pasta idioma+região colados (Crunchyroll: /subtitles/ptbr/, /enus/, /jajp/)
  const g = String(url).match(/\/(pt|en|es|ja|fr|de|it|ko|zh|ru|ar)(br|pt|us|gb|es|la|mx|jp|kr|cn|tw|hk|fr|de|it|ru|me|sa)\//);
  return g ? `${g[1]}-${g[2].toUpperCase()}` : '';
}

const tabSubsLocks = new Map();
function withTabSubsLock(tabId, fn) {
  const prev = tabSubsLocks.get(tabId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  tabSubsLocks.set(tabId, next);
  next.finally(() => {
    if (tabSubsLocks.get(tabId) === next) tabSubsLocks.delete(tabId);
  });
  return next;
}

async function getTabSubs(tabId) {
  const key = 'subs:' + tabId;
  const r = await chrome.storage.session.get(key);
  return r[key] || [];
}

// Guarda a legenda no estado da aba e envia para TODOS os frames dela.
async function storeAndBroadcast(tabId, sub) {
  if (tabId == null || tabId < 0 || !sub || !looksLikeSubtitle(sub.body)) return false;
  return withTabSubsLock(tabId, async () => {
    const key = 'subs:' + tabId;
    const current = await getTabSubs(tabId);
    if (current.some((s) => s.url === sub.url && s.body.length === String(sub.body || '').length)) {
      return true;
    }
    const list = current.filter((s) => s.url !== sub.url);
    // vk = vídeo (URL da aba) em que a legenda foi capturada: GET_CAPTURED_SUBTITLE só devolve as do vídeo atual
    let vk = '';
    try { vk = videoKey((await chrome.tabs.get(tabId)).url).key; } catch (_) { /* aba sem URL legível */ }
    const entry = { url: sub.url, body: sub.body, lang: sub.lang || langFromUrl(sub.url), source: sub.source || '', ts: Date.now(), vk };
    list.push(entry);
    const isSeg = (x) => /X-TIMESTAMP-MAP/i.test(x.body.slice(0, 400)) || /[?&](segment|seg|sq|part|chunk|frag)=-?\d+/i.test(x.url);
    while (list.length > MAX_SUBS_PER_TAB) {
      const i = list.findIndex(isSeg); // descarta primeiro o segmento mais antigo
      list.splice(i >= 0 && i < list.length - 1 ? i : 0, 1);
    }
    try {
      await chrome.storage.session.set({ [key]: list });
    } catch (e) {
      console.warn('[Aiyori] storage.session cheio, mantendo só a última legenda:', e.message);
      await chrome.storage.session.set({ [key]: [entry] }).catch(() => {});
    }
    chrome.tabs.sendMessage(tabId, { type: 'SUBTITLE_CAPTURED', ...entry }).catch(() => {});
    return true;
  });
}

chrome.webRequest.onCompleted.addListener(
  async (details) => {
    // tabId -1 = requisições do próprio service worker (inclui o fetch abaixo) → evita loop
    if (details.tabId < 0) return;
    if (details.statusCode && (details.statusCode < 200 || details.statusCode >= 300)) return;
    let pathname, hostname;
    try { ({ pathname, hostname } = new URL(details.url)); } catch (_) { return; }
    const ct = ((details.responseHeaders || []).find((h) => /^content-type$/i.test(h.name)) || {}).value || '';
    const isNetflixText = NETFLIX_HOST_RE.test(hostname) && SUB_CT_RE.test(ct) && !/video|audio/i.test(ct);
    if (!SUB_URL_RE.test(pathname) && !YT_TIMEDTEXT_RE.test(pathname) && !isNetflixText) return;
    // dedupe por aba + URL só numa janela curta: após F5 a mesma URL assinada é baixada de novo e
    // precisa ser recapturada (o estado da aba foi limpo)
    const dedupeKey = details.tabId + '|' + details.url;
    const last = processedUrls.get(dedupeKey);
    if (last && Date.now() - last < 10000) return;
    processedUrls.set(dedupeKey, Date.now());
    if (processedUrls.size > 2000) processedUrls.clear();
    try {
      const resp = await fetch(details.url, { credentials: 'include' });
      if (!resp.ok) return;
      const body = await resp.text();
      const ok = await storeAndBroadcast(details.tabId, { url: details.url, body, source: 'webRequest' });
      if (ok) console.log('[Aiyori] legenda capturada via rede:', pathname);
    } catch (e) {
      console.warn('[Aiyori] falha ao baixar legenda capturada:', pathname, e.message);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// troca de vídeo (inclusive navegação SPA) → descarta legendas do vídeo anterior
const lastPathByTab = new Map();
function videoKey(url) {
  const u = new URL(url);
  const v = /youtube/.test(u.hostname) ? u.searchParams.get('v') || '' : '';
  return { key: u.origin + u.pathname + (v ? '?v=' + v : ''), v };
}
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info && info.status === 'complete' && tabId === rtcCapturedTabId && rtcState.streaming) {
    notifyTabRtcStreaming(tabId, true);
  }
  if (!info.url) return;
  let vk;
  try { vk = videoKey(info.url); } catch (_) { return; }
  const prev = lastPathByTab.get(tabId);
  lastPathByTab.set(tabId, vk.key);
  if (!prev || prev === vk.key) return; // mudanças só de #hash/?query não trocam o vídeo
  episodeLlmContext.delete(tabId);
  if (vk.v) {
    // YouTube (SPA): mantém só a legenda do novo vídeo, se ela já tiver chegado
    withTabSubsLock(tabId, async () => {
      const list = (await getTabSubs(tabId)).filter((s) => s.url.includes('v=' + vk.v));
      await chrome.storage.session.set({ ['subs:' + tabId]: list });
    }).catch(() => {});
  } else {
    withTabSubsLock(tabId, async () => {
      await chrome.storage.session.remove('subs:' + tabId);
    }).catch(() => {});
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  lastPathByTab.delete(tabId);
  chrome.storage.session.remove('subs:' + tabId).catch(() => {});
  cleanupRemoteTab(tabId);
});

// =====================================================================================
// Preferências sincronizadas com o config.json do App Desktop (GET/POST /prefs):
//   hide_native_subtitles (Ocultar legenda nativa) · student_invert_subtitles (Original como legenda principal)
// Cada uma tem seu carimbo *_ts; vence quem mudou por último. App fechado = segue só local.
// =====================================================================================
const SYNCED_PREFS = [
  { key: 'hide_native_subtitles', ts: 'hide_native_ts', def: true, legacy: 'hideNativeSubs' },
  { key: 'student_invert_subtitles', ts: 'student_invert_ts', def: true },
  { key: 'study_lang', ts: 'study_ts', def: 'original', str: true },
];

async function syncPrefs(quick) {
  const r = await chrome.storage.local.get('settings');
  const st = r.settings || {};
  const local = {};
  for (const p of SYNCED_PREFS) {
    let v = st[p.key];
    if (v === undefined && p.legacy) v = st[p.legacy];
    local[p.key] = { value: v === undefined ? p.def : (p.str ? String(v) : !!v), ts: Number(st[p.ts]) || 0 };
  }
  const out = { ok: false, changed: false };
  for (const p of SYNCED_PREFS) out[p.key] = local[p.key].value;
  let app;
  try { app = await desktopFetch('/prefs', {}, quick ? QUICK_MS : 3000); } catch (_) { return out; }
  out.ok = true;
  const next = { ...st };
  const push = {};
  for (const p of SYNCED_PREFS) {
    const appTs = Number(app[p.ts]) || 0;
    const appVal = app[p.key] === undefined ? p.def : (p.str ? String(app[p.key]) : !!app[p.key]);
    if (appTs > local[p.key].ts && appVal !== local[p.key].value) {
      next[p.key] = appVal;
      next[p.ts] = appTs;
      out[p.key] = appVal;
      out.changed = true;
    } else if (local[p.key].ts > appTs) {
      push[p.key] = local[p.key].value;
      push[p.ts] = local[p.key].ts;
    }
  }
  if (out.changed) {
    delete next.hideNativeSubs;
    await chrome.storage.local.set({ settings: next }); // todas as abas aplicam via storage.onChanged
  }
  if (Object.keys(push).length) {
    try {
      await desktopFetch('/prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(push) }, 3000);
    } catch (_) { /* app fechado */ }
  }
  return out;
}
syncPrefs().catch(() => {});

// Uma única vez: quem usava o antigo padrão de legenda (Arial) passa para a Google Sans; escolhas posteriores valem
async function migrateSubtitleFont() {
  const r = await chrome.storage.local.get(['settings', 'fontDefaultV2']);
  if (r.fontDefaultV2) return;
  const patch = { fontDefaultV2: true };
  if (r.settings && r.settings.fontFamily === 'Arial, Helvetica, sans-serif') {
    patch.settings = { ...r.settings, fontFamily: "'AySans', 'Segoe UI', sans-serif" };
  }
  await chrome.storage.local.set(patch);
}
migrateSubtitleFont().catch(() => {});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'ta:syncPrefs') {
    syncPrefs(!!msg.quick).then(sendResponse, () => sendResponse({ ok: false, changed: false }));
    return true;
  }

  // Um frame (ex.: o topo) capturou legenda pelo interceptor → repassa para todos os frames da aba
  if (msg.type === 'ANIME_SUB_CAPTURED') {
    const tabId = sender.tab && sender.tab.id;
    storeAndBroadcast(tabId, { url: msg.url, body: msg.body, lang: msg.lang, source: msg.source || 'frame' })
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Qualquer frame pode pedir o que já foi capturado para a sua aba
  if (msg.type === 'GET_CAPTURED_SUBTITLE') {
    const tabId = sender.tab && sender.tab.id;
    let cur = '';
    try { cur = videoKey(sender.tab.url).key; } catch (_) { /* ignora */ }
    getTabSubs(tabId).then((all) => {
      const list = all.filter((s) => !cur || !s.vk || s.vk === cur); // nunca devolve legenda de outro episódio
      sendResponse({ subtitle: list[list.length - 1] || null, all: list });
    });
    return true;
  }

  // content.js trocou de vídeo (resetVideoSession): esquece as legendas da aba anteriores à troca
  if (msg.type === 'ta:resetTabSubs') {
    if (sender && sender.tab && typeof sender.tab.id === 'number') episodeLlmContext.delete(sender.tab.id);
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null) return false;
    let cur = '';
    try { cur = videoKey(sender.tab.url).key; } catch (_) { /* ignora */ }
    withTabSubsLock(tabId, async () => {
      const all = await getTabSubs(tabId);
      const since = Number(msg.since) || Date.now();
      const keep = all.filter((s) => (msg.keepYt ? s.url.includes('v=' + msg.keepYt) : (s.ts >= since || (cur && s.vk === cur))));
      await chrome.storage.session.set({ ['subs:' + tabId]: keep });
    }).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'ta:locale') {
    const lang = normLang(msg.lang) || 'pt-BR';
    Promise.all([loadLocaleFile(lang), loadLocaleFile('pt-BR')])
      .then(([strings, fallback]) => sendResponse({ ok: true, lang, strings, fallback }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:explain') {
    explain(msg.payload || {})
      .then((result) => sendResponse({ ok: true, result }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '', status: e.status || null, network: !!e.network }));
    return true;
  }

  if (msg.type === 'ta:vocabSave') {
    vocabSave(msg.item || {}, (sender.tab && sender.tab.title) || '')
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:tts') {
    ttsSynthesize(msg.text, msg.voice)
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || 'tts_failed' }));
    return true;
  }

  if (msg.type === 'ta:ttsClear') {
    ttsClear().then((n) => sendResponse({ ok: true, count: n })).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === 'ta:cardsMigrate') {
    cardStore().load()
      .then((d) => sendResponse({ ok: true, count: d.cards.length }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === 'ta:support') {
    supportConfig(!!msg.quick).then((support) => sendResponse({ ok: true, support })).catch(() => sendResponse({ ok: true, support: {} }));
    return true;
  }

  // <track src> de players HTML5. Só mesma origem do frame, URL de legenda/timedtext ou CDN de legenda;
  // cookies apenas na mesma origem; o retorno precisa parecer legenda (looksLikeSubtitle).
  if (msg.type === 'ta:fetchText') {
    (async () => {
      let target, frame;
      try { target = new URL(msg.url); frame = new URL(sender.url || (sender.tab && sender.tab.url) || ''); } catch (_) { throw aiErr('forbidden_url'); }
      if (!/^https?:$/.test(target.protocol)) throw aiErr('forbidden_url');
      const sameOrigin = target.origin === frame.origin;
      const subtitleLike = SUB_URL_RE.test(target.pathname) || YT_TIMEDTEXT_RE.test(target.pathname) || NETFLIX_HOST_RE.test(target.hostname);
      if (!sameOrigin && !subtitleLike) throw aiErr('forbidden_url');
      const r = await fetch(target.href, { credentials: sameOrigin ? 'include' : 'omit' });
      if (!r.ok) throw aiErr('http', { detail: 'HTTP ' + r.status });
      const text = await r.text();
      if (text.length > 8 * 1024 * 1024) throw aiErr('file_too_big');
      if (!looksLikeSubtitle(text)) throw aiErr('not_subtitle');
      return text;
    })()
      .then((text) => sendResponse({ ok: true, text }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:llmTranslate') {
    const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    llmTranslate(msg.payload, tabId)
      .then((r) => {
        if (remoteSwLastError) {
          remoteSwLastError = null;
        }
        if (r && r.fallback) {
          sendRemoteJson({
            type: 'notice',
            code: 'provider_fallback',
            message: `${r.fallback.from} -> ${r.fallback.to}`,
          });
        }
        sendExtState().catch(() => {});
        sendResponse({ ok: true, ...r });
      })
      .catch((e) => {
        const errCode = (e && e.code)
          || (e && e.status === 429 ? 'rate_limit' : '')
          || (e && (e.status === 401 || e.status === 403) ? 'bad_key' : '')
          || (e && e.notConfigured ? 'no_key' : '')
          || (e && e.network ? 'network' : 'llm_error');
        remoteSwLastError = sanitizeExtError({ code: errCode, message: (e && e.message) || '', at: Date.now() });
        sendExtState().catch(() => {});
        sendResponse({
          ok: false, error: e.message, code: e.code || '', status: e.status || null, network: !!e.network, notConfigured: !!e.notConfigured,
        });
      });
    return true;
  }

  // "Testar IA" usa exatamente o mesmo llmTranslate (mesmo endpoint, payload e tratamento de erro) do botão do player
  if (msg.type === 'ta:llmTest') {
    getSettings().then((st) => llmTranslate({ lines: ["You gotta be kidding me!", "Whatever. I'm outta here."], source: 'en', target: normLang(st.targetLang) || 'pt-BR' }))
      .then((r) => sendResponse({ ok: true, sample: r.translations.join(' | '), provider: r.provider, model: r.model }))
      .catch((e) => sendResponse({
        ok: false, error: e.message, code: e.code || '', status: e.status || null, network: !!e.network, notConfigured: !!e.notConfigured,
      }));
    return true;
  }

  if (msg.type === 'ta:desktopTranslate') {
    desktopFetch('/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg.payload),
    })
      .then((j) => sendResponse({ ok: true, translations: j.translations }))
      .catch((e) =>
        sendResponse({
          ok: false,
          error: e.message, code: e.code === 'http' ? 'http' : 'desktop_unavailable',
        })
      );
    return true;
  }

  // Vídeo inteiro (legenda capturada) → App Desktop → IA (Gemini/Groq) + glossário → falas prontas
  if (msg.type === 'ta:desktopEpisode') {
    desktopFetch('/translate-episode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg.payload),
    }, 300000)
      .then((j) => sendResponse({ ok: true, cues: j.cues, vtt: j.vtt, engine: j.engine }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:desktopHealth') {
    // timeoutMs opcional (150–5000 ms): o popup pinga com 250 ms, a cadeia de fallback com 1 s
    const ms = Math.min(5000, Math.max(150, Number(msg.timeoutMs) || 5000));
    desktopFetch('/health', {}, ms)
      .then(async (j) => {
        // confere se quem respondeu é mesmo o Aiyori (e não outro app na mesma porta)
        if (!j || !Array.isArray(j.pairs)) throw aiErr('other_program', { detail: await desktopUrl() });
        sendResponse({ ok: true, info: j, url: await desktopUrl() });
      })
      .catch(async (e) => sendResponse({ ok: false, error: e.message, url: await desktopUrl() }));
    return true;
  }

  // Glossário por obra (sempre iniciado por clique do usuário no popup)
  if (msg.type === 'ta:glossaryGenerate') {
    generateGlossary(msg.payload || {})
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }
  if (msg.type === 'ta:glossaryList') {
    listLocalGlossaries().then((list) => sendResponse({ ok: true, glossaries: list })).catch(() => sendResponse({ ok: true, glossaries: [] }));
    return true;
  }
  if (msg.type === 'ta:glossaryDelete') {
    (async () => {
      const slug = String(msg.slug || '');
      if (slug.startsWith('local:')) {
        const id = slug.slice(6);
        if (!id.startsWith('obra-') || !SLUG_OK.test(id)) throw aiErr('forbidden_url');
        await chrome.storage.local.remove('obra:' + id);
      } else {
        await desktopFetch('/glossary/' + encodeURIComponent(slug), { method: 'DELETE' }, 8000);
      }
    })().then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }
  // "Reutilizar glossário da obra" (opt-in): só PROCURA um glossário que o usuário já gerou e salvou; nunca gera
  if (msg.type === 'ta:obraFind') {
    (async () => {
      const title = cleanTitle(msg.raw);
      if (!title) return { title: '', found: '' };
      const slug = obraSlug(title);
      const local = await chrome.storage.local.get('obra:' + slug);
      if (local['obra:' + slug]) return { title, found: 'local:' + slug };
      try {
        const j = await desktopFetch('/glossaries', {}, 1500);
        if ((j.glossaries || []).some((g) => g.slug === slug)) return { title, found: slug };
      } catch (_) { /* app fechado */ }
      return { title, found: '' };
    })().then(sendResponse).catch(() => sendResponse({ title: '', found: '' }));
    return true;
  }
  if (msg.type === 'ta:cleanTitle') {
    sendResponse({ title: cleanTitle(msg.raw) });
    return false;
  }
  if (msg.type === 'ta:desktopGlossaries') {
    desktopFetch('/glossaries', {}, msg.quick ? QUICK_MS : 5000)
      .then((j) => sendResponse({ ok: true, glossaries: j.glossaries || [] }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:desktopGlossary') {
    desktopFetch('/glossary/' + encodeURIComponent(msg.slug), {}, 1500)
      .then((j) => sendResponse({ ok: true, terms: j.terms || {} }))
      .catch((e) => sendResponse({ ok: false, error: e.message, code: e.code || '' }));
    return true;
  }

  if (msg.type === 'ta:remoteStatus') {
    remoteConfigReady
      .then(() => {
        const isConnecting = Boolean(remoteWs && remoteWs.readyState === WebSocket.CONNECTING);
        if (remoteConfig.enabled && !remoteWsConnected && !isConnecting) {
          remoteReplacedByPeer = false;
          remoteBackoffMs = REMOTE_BACKOFF_MIN;
          connectRemoteWs();
        }
        sendResponse({
          ok: true,
          enabled: remoteConfig.enabled,
          port: remoteConfig.port,
          connected: remoteWsConnected,
          activeTab: activeRemoteTabId != null,
          rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId },
        });
      })
      .catch(() => sendResponse({
        ok: true,
        enabled: remoteConfig.enabled,
        port: remoteConfig.port,
        connected: remoteWsConnected,
        activeTab: activeRemoteTabId != null,
        rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId },
      }));
    return true;
  }

  if (msg.type === 'ta:rtcStart') {
    startRtcStream({
      streamId: msg.streamId,
      tabId: msg.tabId,
      quality: msg.quality,
      pcAudioMuted: msg.pcAudioMuted,
    }).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === 'ta:rtcStop') {
    stopRtcStream(msg.reason || 'stopped')
      .then(() => sendResponse({ ok: true, rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId } }))
      .catch(() => sendResponse({ ok: false, rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId } }));
    return true;
  }

  if (msg.type === 'ta:rtcControl') {
    applyRtcControl(msg.action, msg.value)
      .then((state) => sendResponse({ ok: true, rtc: { ...state, quality: rtcQuality, tabId: rtcCapturedTabId } }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'ta:rtcOut') {
    handleRtcOut(msg.payload);
    return false;
  }

  return false;
});

// Primeira execução: abre a página de boas-vindas uma única vez (idioma + chave grátis + teste de conexão)
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
});

// =====================================================================================
// Controle Remoto Mobile via Aiyori Hub (ws://127.0.0.1:<porta>/ws/remote?role=producer)
// =====================================================================================
const DEFAULT_REMOTE_PORT = 18770;
const REMOTE_MAX_CUES = 5000;
const REMOTE_HEARTBEAT_MS = 20000;
const REMOTE_BACKOFF_MIN = 1500;
const REMOTE_BACKOFF_MAX = 30000;
const REMOTE_ALLOWED_ACTIONS = new Set([
  'play',
  'pause',
  'toggle',
  'seek',
  'seek_relative',
  'set_rate',
  'set_volume',
  'toggle_mute',
  'skip_intro',
  'next_episode',
  'open_episode',
  'retranslate',
  'clear_sub_cache',
  'set_provider',
  'select_track',
  'sync_srs',
  'switch_audio_version',
  'set_target_lang',
]);
const REMOTE_ALLOWED_TARGET_LANGS = new Set(LANG_CODES);
const REMOTE_PROTOCOL = 2;
const REMOTE_FEATURES = ['cues_sync', 'subtitle_state', 'rtc', 'cr_catalog', 'srs_sync'];
// Negociado pelo hello_ack; Hub antigo não responde e fica no protocolo 1.
let hubProtocol = 1;
let hubFeatures = [];

function resetHubNegotiation() {
  hubProtocol = 1;
  hubFeatures = [];
}

function buildRemoteHello() {
  const manifest = chrome.runtime && typeof chrome.runtime.getManifest === 'function' ? chrome.runtime.getManifest() : null;
  return {
    type: 'hello',
    protocol: REMOTE_PROTOCOL,
    client: 'aiyori-extension',
    version: String((manifest && manifest.version) || ''),
    capabilities: {
      actions: [...REMOTE_ALLOWED_ACTIONS],
      providers: Object.keys(PROVIDERS),
      target_langs: [...REMOTE_ALLOWED_TARGET_LANGS],
      features: [...REMOTE_FEATURES],
    },
  };
}
const REMOTE_PONG_STALE_MS = 15000;
const REMOTE_KEEPALIVE_ALARM = 'aiyori-remote-keepalive';
const REMOTE_SECRET_RE = /(AIza[0-9A-Za-z_-]{10,}|gsk_[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,}|Bearer\s+[0-9A-Za-z._-]{8,})/gi;
let remoteKeepaliveActive = false;
let remoteSwLastError = null;
let remoteSrsSync = { lastSyncAt: 0, total: 0, status: 'idle' };
let srsSyncTimer = null;
let srsSyncWriting = false;

function scheduleSrsSync(delayMs = 800) {
  if (!remoteConfig.enabled || !globalThis.AiyoriSrsSync) return;
  if (srsSyncTimer) clearTimeout(srsSyncTimer);
  srsSyncTimer = setTimeout(() => {
    srsSyncTimer = null;
    runSrsSync().catch(() => {});
  }, Math.max(0, Number(delayMs) || 0));
}

async function runSrsSync() {
  const syncMod = globalThis.AiyoriSrsSync;
  if (!remoteConfig.enabled || !syncMod || typeof syncMod.syncWithHub !== 'function') return { ok: false, error: 'disabled' };
  remoteSrsSync = { ...remoteSrsSync, status: 'syncing' };
  sendExtState().catch(() => {});
  const res = await syncMod.syncWithHub({
    hubUrl: `http://127.0.0.1:${remoteConfig.port}`,
    storage: chrome.storage.local,
    store: cardStore(),
    onBeforeWrite: (flag) => { srsSyncWriting = Boolean(flag); },
  });
  if (res && res.ok) {
    remoteSrsSync = {
      lastSyncAt: Number(res.lastSyncAt) || Date.now(),
      total: Number(res.total) || 0,
      status: 'ok',
    };
  } else if (res && res.error === 'busy') {
    return res;
  } else {
    remoteSrsSync = { ...remoteSrsSync, status: 'error' };
  }
  sendExtState().catch(() => {});
  return res;
}

function sanitizeExtError(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const code = String(raw.code || 'unknown').trim().slice(0, 64) || 'unknown';
  const message = String(raw.message || '').replace(REMOTE_SECRET_RE, '[redacted]').trim().slice(0, 240);
  const atNum = Number(raw.at);
  const at = Number.isFinite(atNum) && atNum > 0 ? Math.trunc(atNum) : Date.now();
  return { code, message, at };
}

function sanitizeExtTrackList(rawTracks) {
  if (!Array.isArray(rawTracks)) return [];
  const out = [];
  for (const t of rawTracks) {
    if (out.length >= 32) break;
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id || '').trim().slice(0, 128);
    if (!id) continue;
    out.push({
      id,
      lang: String(t.lang || '').trim().slice(0, 32),
      kind: String(t.kind || 'subtitles').trim().slice(0, 32),
      label: String(t.label || id).trim().slice(0, 120),
      active: Boolean(t.active),
    });
  }
  return out;
}

function buildSanitizedExtStatePure(settings, tabExt, keepalive, swLastError) {
  const s = (settings && typeof settings === 'object') ? settings : {};
  const keys = (s.llmKeys && typeof s.llmKeys === 'object') ? s.llmKeys : {};
  const activeProv = (typeof s.llmProvider === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, s.llmProvider))
    ? s.llmProvider
    : 'offline';
  const providers = Object.keys(PROVIDERS).map((id) => {
    const preset = PROVIDERS[id];
    const configured = id === 'offline' ? true : Boolean(String(keys[id] || '').trim());
    const model = id === 'offline' ? '' : String((id === activeProv && s.llmModel) || preset.model || '').trim().slice(0, 120);
    return {
      id,
      label: String(preset.label || id).slice(0, 80),
      configured,
      model,
    };
  });
  const eSw = sanitizeExtError(swLastError);
  const eTab = sanitizeExtError(tabExt && tabExt.lastError);
  let lastError = null;
  if (eSw && eTab) lastError = eSw.at >= eTab.at ? eSw : eTab;
  else lastError = eSw || eTab;
  return {
    type: 'ext_state',
    provider: activeProv,
    providers,
    targetLang: REMOTE_ALLOWED_TARGET_LANGS.has(s.targetLang) ? s.targetLang : 'pt-BR',
    tracks: sanitizeExtTrackList(tabExt && tabExt.tracks),
    cacheHit: Boolean(tabExt && tabExt.cacheHit),
    keepalive: Boolean(keepalive),
    lastError,
    srsSync: {
      lastSyncAt: Number.isFinite(Number(remoteSrsSync.lastSyncAt)) ? Math.max(0, Math.trunc(Number(remoteSrsSync.lastSyncAt))) : 0,
      total: Number.isFinite(Number(remoteSrsSync.total)) ? Math.max(0, Math.trunc(Number(remoteSrsSync.total))) : 0,
      status: ['idle', 'syncing', 'ok', 'error'].includes(remoteSrsSync.status) ? remoteSrsSync.status : 'idle',
    },
  };
}

async function sendExtState() {
  persistRemoteSession();
  if (!remoteWs || remoteWs.readyState !== WebSocket.OPEN) return false;
  try {
    const s = await getSettings();
    const st = activeRemoteTabId != null ? remoteTabs.get(activeRemoteTabId) : null;
    const payload = buildSanitizedExtStatePure(s, st && st.extInfo, remoteKeepaliveActive, remoteSwLastError);
    return sendRemoteJson(payload);
  } catch (_) {
    return false;
  }
}

function syncRemoteKeepalive() {
  if (!chrome.alarms) return;
  if (remoteConfig.enabled) {
    if (typeof chrome.alarms.create === 'function') {
      try {
        chrome.alarms.create(REMOTE_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
        remoteKeepaliveActive = true;
      } catch (_) { /* ignore */ }
    }
  } else {
    remoteKeepaliveActive = false;
    if (typeof chrome.alarms.clear === 'function') {
      try { chrome.alarms.clear(REMOTE_KEEPALIVE_ALARM); } catch (_) { /* ignore */ }
    }
  }
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || alarm.name !== REMOTE_KEEPALIVE_ALARM) return;
    remoteConfigReady.then(() => {
      if (!remoteConfig.enabled) {
        syncRemoteKeepalive();
        return;
      }
      if (!remoteWs || remoteWs.readyState !== WebSocket.OPEN) {
        if (remoteReplacedByPeer) {
          fetch(`http://127.0.0.1:${remoteConfig.port}/api/remote/status`)
            .then((r) => (r.ok ? r.json() : null))
            .then((st) => {
              if (!st || !st.producer_connected) {
                remoteReplacedByPeer = false;
                connectRemoteWs();
              }
            })
            .catch(() => {});
          return;
        }
        connectRemoteWs();
        return;
      }
      if (remoteAwaitingPong && (Date.now() - remoteLastPongAt) > REMOTE_PONG_STALE_MS) {
        dropStaleRemoteWs();
        connectRemoteWs();
        return;
      }
      remoteAwaitingPong = true;
      sendRemoteJson({ type: 'ping' });
    });
  });
}

// Mesma regra do popup: o modelo/URL personalizados de cada provedor sobrevivem à troca pelo celular.
function switchProvider(current, prov) {
  const from = current.llmProvider;
  if (from === prov) return { ...current };
  const saved = { ...(current.llmByProvider || {}) };
  if (from) {
    const old = PROVIDERS[from] || {};
    const keep = (v, d) => (v && v !== d ? v : '');
    saved[from] = { baseUrl: keep(current.llmBaseUrl, old.baseUrl), model: keep(current.llmModel, old.model) };
  }
  const to = saved[prov] || {};
  return { ...current, llmProvider: prov, llmByProvider: saved, llmBaseUrl: to.baseUrl || '', llmModel: to.model || '' };
}

async function handleSetProviderCommand(rawProvider) {
  const prov = typeof rawProvider === 'string' ? rawProvider.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, prov)) return false;
  const current = await getSettings();
  const keys = (current && current.llmKeys && typeof current.llmKeys === 'object') ? current.llmKeys : {};
  const configured = prov === 'offline' || Boolean(String(keys[prov] || '').trim());
  const next = switchProvider(current, prov);
  await chrome.storage.local.set({ settings: next });
  if (activeRemoteTabId != null) {
    const st = remoteTabs.get(activeRemoteTabId);
    if (st && st.extInfo) st.extInfo.lastError = null;
  }
  remoteSwLastError = configured ? null : sanitizeExtError({ code: 'no_key', message: '', at: Date.now() });
  await sendExtState();
  return true;
}

async function handleSetTargetLangCommand(rawLang) {
  const lang = typeof rawLang === 'string' ? rawLang.trim() : '';
  if (!REMOTE_ALLOWED_TARGET_LANGS.has(lang)) return false;
  const current = await getSettings();
  const next = { ...current, targetLang: lang };
  await chrome.storage.local.set({ settings: next });
  remoteSwLastError = null;
  const tabId = await recoverActiveRemoteTab();
  if (tabId != null) {
    const stExt = remoteTabs.get(tabId);
    if (stExt && stExt.extInfo) stExt.extInfo.lastError = null;
    await dispatchExtActionToTab(tabId, { type: 'remote:ext_action', action: 'set_target_lang', value: { targetLang: lang } });
  }
  await sendExtState();
  return true;
}

async function handleSwitchAudioVersionCommand(value) {
  if (!value || typeof value !== 'object') return { ok: false, reason: 'invalid_value' };
  const rawUrl = value.url;
  if (!isValidCrWatchUrl(rawUrl)) {
    sendRemoteJson({ type: 'notice', code: 'invalid_episode_url', message: '' });
    return { ok: false, reason: 'invalid_url' };
  }
  const url = String(rawUrl).trim();
  const guid = typeof value.guid === 'string' ? value.guid.trim().toUpperCase().slice(0, 32) : '';
  let targetTabId = await recoverActiveRemoteTab();
  if (targetTabId != null) {
    const prepMsg = { type: 'remote:prepare_audio_switch', targetGuid: guid };
    const st = remoteTabs.get(targetTabId);
    if (st && st.ports && st.ports.size > 0) {
      postToRemoteTab(targetTabId, prepMsg, true);
    }
    if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
      await Promise.race([
        chrome.tabs.sendMessage(targetTabId, prepMsg).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    if (chrome.tabs && typeof chrome.tabs.update === 'function') {
      try {
        await chrome.tabs.update(targetTabId, { url, active: true });
        return { ok: true, tabId: targetTabId };
      } catch (_) { /* fallback below */ }
    }
  }
  if (chrome.tabs && typeof chrome.tabs.create === 'function') {
    try {
      const created = await chrome.tabs.create({ url, active: true });
      return { ok: true, tabId: created && typeof created.id === 'number' ? created.id : null };
    } catch (_) { /* ignore */ }
  }
  return { ok: false, reason: 'tab_error' };
}
const CR_WATCH_URL_FALLBACK_RE = /^https:\/\/www\.crunchyroll\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?watch\/[A-Za-z0-9]{4,32}(?:\/[A-Za-z0-9._-]+)?$/;

function isValidCrWatchUrl(raw) {
  if (globalThis.AiyoriCrCatalog && typeof globalThis.AiyoriCrCatalog.isValidCrWatchUrl === 'function') {
    return globalThis.AiyoriCrCatalog.isValidCrWatchUrl(raw);
  }
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return Boolean(trimmed && trimmed.length <= 300 && CR_WATCH_URL_FALLBACK_RE.test(trimmed));
}

async function handleOpenEpisodeCommand(rawUrl) {
  if (!isValidCrWatchUrl(rawUrl)) {
    sendRemoteJson({
      type: 'notice',
      code: 'invalid_episode_url',
      message: '',
    });
    return { ok: false, reason: 'invalid_url' };
  }
  const url = String(rawUrl).trim();
  let targetTabId = null;
  if (rtcCapturedTabId != null && rtcState.streaming) {
    targetTabId = rtcCapturedTabId;
  } else if (activeRemoteTabId != null && remoteTabs.has(activeRemoteTabId)) {
    targetTabId = activeRemoteTabId;
  } else if (chrome.tabs && typeof chrome.tabs.query === 'function') {
    try {
      const tabs = await chrome.tabs.query({ url: '*://*.crunchyroll.com/*' });
      if (Array.isArray(tabs) && tabs.length && typeof tabs[0].id === 'number') {
        targetTabId = tabs[0].id;
      }
    } catch (_) { /* ignore */ }
  }
  if (targetTabId != null && chrome.tabs && typeof chrome.tabs.update === 'function') {
    try {
      await chrome.tabs.update(targetTabId, { url, active: true });
      return { ok: true, tabId: targetTabId, reused: true };
    } catch (_) {
      // Aba foi fechada entre a seleção e o update; faz fallback para nova aba
    }
  }
  if (chrome.tabs && typeof chrome.tabs.create === 'function') {
    try {
      const created = await chrome.tabs.create({ url, active: true });
      return { ok: true, tabId: created && typeof created.id === 'number' ? created.id : null, reused: false };
    } catch (_) { /* ignore */ }
  }
  return { ok: false, reason: 'tab_error' };
}

// Allowlist de ops do catálogo Crunchyroll aceitos via /ws/remote (espelha hub ALLOWED_CR_OPS).
const CR_REMOTE_OPS = new Set([
  'continue_watching', 'watchlist', 'search', 'series_seasons', 'season_episodes',
  'browse', 'categories', 'episode_versions',
]);

async function handleCrCatalogRequest(msg) {
  const controllerId = typeof msg.controllerId === 'string' ? msg.controllerId.slice(0, 64) : '';
  const reqId = typeof msg.reqId === 'string' ? msg.reqId.slice(0, 64) : '';
  if (!controllerId || !reqId) return;
  const cat = globalThis.AiyoriCrCatalog;
  const op = typeof msg.op === 'string' ? msg.op.slice(0, 32) : '';
  if (!CR_REMOTE_OPS.has(op)) {
    sendRemoteJson({ type: 'cr_response', controllerId, reqId, ok: false, data: {}, error: 'invalid_op' });
    return;
  }
  if (!cat || typeof cat.handleRequest !== 'function') {
    sendRemoteJson({
      type: 'cr_response',
      controllerId,
      reqId,
      ok: false,
      data: {},
      error: 'api_error',
    });
    return;
  }
  try {
    const res = await cat.handleRequest(op, msg.params);
    sendRemoteJson({
      type: 'cr_response',
      controllerId,
      reqId,
      ok: Boolean(res && res.ok),
      data: (res && res.data && typeof res.data === 'object') ? res.data : {},
      error: (res && typeof res.error === 'string') ? res.error.slice(0, 64) : '',
    });
  } catch (_) {
    sendRemoteJson({
      type: 'cr_response',
      controllerId,
      reqId,
      ok: false,
      data: {},
      error: 'api_error',
    });
  }
}
const REMOTE_SUB_STATUS_SET = new Set(['waiting_track', 'translating', 'ready']);

const remoteConfig = { enabled: false, port: DEFAULT_REMOTE_PORT };
const remoteTabs = new Map();
let activeRemoteTabId = null;
let remoteWs = null;
let remoteWsConnected = false;
let remoteReconnectTimer = null;
let remoteHeartbeatTimer = null;
let remoteBackoffMs = REMOTE_BACKOFF_MIN;
let remoteAwaitingPong = false;
let remoteLastPongAt = 0;
let remoteReplacedByPeer = false;
let lastReplacedReclaimAt = 0;

// Estado WebRTC (Fase 4 — captura de aba via Offscreen Document)
const RTC_OFFSCREEN_PATH = 'offscreen.html';
const RTC_PRESETS = {
  '1080p': { width: 1920, height: 1080, fps: 30 },
  '720p': { width: 1280, height: 720, fps: 30 },
  '480p': { width: 854, height: 480, fps: 24 },
};
let rtcQuality = '720p';
let rtcPcAudioMuted = false;
let rtcCapturedTabId = null;
let rtcOffscreenCreating = null;
let rtcOffscreenClosing = null;
const rtcState = {
  streaming: false,
  width: 0,
  height: 0,
  fps: 0,
  pcAudioMuted: false,
  reason: '',
};

function normalizeRtcQuality(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '1080p' || s === '1080') return '1080p';
  if (s === '480p' || s === '480') return '480p';
  return '720p';
}

function notifyTabRtcStreaming(tabId, streaming) {
  if (tabId == null) return;
  postToRemoteTab(tabId, { type: 'remote:rtc_streaming', streaming: Boolean(streaming) }, false);
}

function sendRtcState() {
  sendRemoteJson({
    type: 'rtc_state',
    streaming: Boolean(rtcState.streaming),
    width: rtcState.streaming ? (Number(rtcState.width) || 0) : 0,
    height: rtcState.streaming ? (Number(rtcState.height) || 0) : 0,
    fps: rtcState.streaming ? (Number(rtcState.fps) || 0) : 0,
    pcAudioMuted: Boolean(rtcState.pcAudioMuted),
    reason: String(rtcState.reason || ''),
  });
}

function updateRtcState(next, broadcastHub) {
  rtcState.streaming = Boolean(next.streaming);
  rtcState.width = rtcState.streaming ? (Number(next.width) || 0) : 0;
  rtcState.height = rtcState.streaming ? (Number(next.height) || 0) : 0;
  rtcState.fps = rtcState.streaming ? (Number(next.fps) || 0) : 0;
  rtcState.pcAudioMuted = Boolean(next.pcAudioMuted);
  rtcState.reason = String(next.reason || '');
  rtcPcAudioMuted = rtcState.pcAudioMuted;
  if (broadcastHub) sendRtcState();
  notifyRemoteState();
}

async function hasOffscreenDocument() {
  if (!chrome.offscreen) return false;
  if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
    const url = chrome.runtime.getURL(RTC_OFFSCREEN_PATH);
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [url],
    });
    return Array.isArray(contexts) && contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    throw new Error('offscreen_unavailable');
  }
  if (await hasOffscreenDocument()) return true;
  if (rtcOffscreenCreating) {
    await rtcOffscreenCreating;
    return true;
  }
  rtcOffscreenCreating = chrome.offscreen.createDocument({
    url: RTC_OFFSCREEN_PATH,
    reasons: ['USER_MEDIA', 'WEB_RTC'],
    justification: 'Capture Crunchyroll tab audio/video and stream via WebRTC to Aiyori Hub mobile remote.',
  }).catch((err) => {
    const msg = String((err && err.message) || err);
    if (/single offscreen document/i.test(msg)) return;
    throw err;
  });
  try {
    await rtcOffscreenCreating;
  } finally {
    rtcOffscreenCreating = null;
  }
  return true;
}

async function closeOffscreenDocument() {
  if (!chrome.offscreen || typeof chrome.offscreen.closeDocument !== 'function') return;
  if (rtcOffscreenClosing) {
    await rtcOffscreenClosing;
    return;
  }
  rtcOffscreenClosing = (async () => {
    try {
      if (await hasOffscreenDocument()) {
        await chrome.offscreen.closeDocument();
      }
    } catch (_) { /* ignore if already closed */ }
  })();
  try {
    await rtcOffscreenClosing;
  } finally {
    rtcOffscreenClosing = null;
  }
}

async function sendToOffscreen(msg) {
  try {
    return await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  } catch (_) {
    return null;
  }
}

// start e stop em fila: um stop que chega no meio dos awaits do start não acharia nada para parar.
let rtcQueue = Promise.resolve();
function queueRtc(task) {
  const run = rtcQueue.then(task);
  rtcQueue = run.catch(() => {});
  return run;
}

function startRtcStream(opts) {
  return queueRtc(() => startRtcStreamNow(opts));
}

function stopRtcStream(reason = 'stopped') {
  return queueRtc(() => stopRtcStreamNow(reason));
}

async function startRtcStreamNow({ streamId, tabId, quality, pcAudioMuted }) {
  await remoteConfigReady;
  if (!remoteConfig.enabled) return { ok: false, error: 'remote_disabled' };
  if (!remoteWsConnected) return { ok: false, error: 'hub_disconnected' };
  if (!streamId) return { ok: false, error: 'missing_stream_id' };

  rtcQuality = normalizeRtcQuality(quality || rtcQuality);
  rtcPcAudioMuted = pcAudioMuted !== undefined ? Boolean(pcAudioMuted) : rtcPcAudioMuted;
  try {
    await chrome.storage.local.set({ remoteQuality: rtcQuality, remotePcAudioMuted: rtcPcAudioMuted });
  } catch (_) { /* ignore */ }

  await rtcOrphanCleanup;
  await ensureOffscreenDocument();
  rtcCapturedTabId = typeof tabId === 'number' ? tabId : activeRemoteTabId;

  const res = await sendToOffscreen({
    type: 'rtc:start',
    streamId,
    quality: rtcQuality,
    pcAudioMuted: rtcPcAudioMuted,
  });
  // cancelada por um stop/start posterior: quem cancelou é o dono do estado
  if (res && res.error === 'cancelled') return { ok: false, error: 'cancelled' };
  if (!res || !res.ok) {
    rtcCapturedTabId = null;
    updateRtcState({ streaming: false, pcAudioMuted: rtcPcAudioMuted, reason: (res && res.error) || 'capture_failed' }, true);
    await closeOffscreenDocument();
    return { ok: false, error: (res && res.error) || 'capture_failed' };
  }
  if (res.state) {
    updateRtcState(res.state, false);
  }
  notifyTabRtcStreaming(rtcCapturedTabId, true);
  return { ok: true, rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId } };
}

async function stopRtcStreamNow(reason = 'stopped') {
  const prevTabId = rtcCapturedTabId;
  const hadStream = rtcState.streaming || prevTabId != null;
  rtcCapturedTabId = null;
  if (prevTabId != null) notifyTabRtcStreaming(prevTabId, false);
  if (await hasOffscreenDocument()) {
    await sendToOffscreen({ type: 'rtc:stop', reason });
  }
  if (hadStream || rtcState.streaming) {
    updateRtcState({ streaming: false, pcAudioMuted: rtcPcAudioMuted, reason }, true);
  } else {
    rtcState.reason = String(reason || '');
  }
  await closeOffscreenDocument();
}

async function applyRtcControl(action, value) {
  const act = String(action || '');
  if (act === 'set_quality') {
    rtcQuality = normalizeRtcQuality(value);
    try { await chrome.storage.local.set({ remoteQuality: rtcQuality }); } catch (_) { /* ignore */ }
    if (rtcState.streaming) {
      const res = await sendToOffscreen({ type: 'rtc:control', action: 'set_quality', value: rtcQuality });
      if (res && res.state) updateRtcState(res.state, false);
      return { ...rtcState };
    }
    const p = RTC_PRESETS[rtcQuality];
    notifyRemoteState();
    return { ...rtcState, width: p.width, height: p.height, fps: p.fps };
  }
  if (act === 'set_pc_audio') {
    rtcPcAudioMuted = Boolean(value);
    try { await chrome.storage.local.set({ remotePcAudioMuted: rtcPcAudioMuted }); } catch (_) { /* ignore */ }
    if (rtcState.streaming) {
      const res = await sendToOffscreen({ type: 'rtc:control', action: 'set_pc_audio', value: rtcPcAudioMuted });
      if (res && res.state) updateRtcState(res.state, false);
      return { ...rtcState };
    }
    updateRtcState({ ...rtcState, pcAudioMuted: rtcPcAudioMuted, reason: 'pc_audio_changed' }, true);
    return { ...rtcState };
  }
  return { ...rtcState };
}

function handleRtcOut(payload) {
  if (!payload || typeof payload.type !== 'string') return;
  if (payload.type === 'rtc_state') {
    const prevTabId = rtcCapturedTabId;
    updateRtcState(payload, true);
    if (payload.streaming) {
      if (prevTabId != null) notifyTabRtcStreaming(prevTabId, true);
    } else {
      rtcCapturedTabId = null;
      if (prevTabId != null) notifyTabRtcStreaming(prevTabId, false);
      closeOffscreenDocument().catch(() => {});
    }
    return;
  }
  if (payload.type === 'rtc_offer' || payload.type === 'rtc_ice') {
    sendRemoteJson(payload);
  }
}

function normalizeRemotePort(raw) {
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1024 && n <= 65535) return n;
  return DEFAULT_REMOTE_PORT;
}

function loadRemoteConfig() {
  return chrome.storage.local.get(['remoteEnabled', 'remotePort', 'remoteQuality', 'remotePcAudioMuted'])
    .then((r) => {
      remoteConfig.enabled = Boolean(r && r.remoteEnabled);
      remoteConfig.port = normalizeRemotePort(r && r.remotePort);
      rtcQuality = normalizeRtcQuality(r && r.remoteQuality);
      rtcPcAudioMuted = Boolean(r && r.remotePcAudioMuted);
      rtcState.pcAudioMuted = rtcPcAudioMuted;
    })
    .catch(() => {});
}
// Service worker reiniciado perde o estado do RTC: um offscreen que sobrou está capturando sem dono.
const rtcOrphanCleanup = hasOffscreenDocument()
  .then((open) => (open ? closeOffscreenDocument() : null))
  .catch(() => {});

// ---------- Hibernação do Service Worker: estado mínimo em chrome.storage.session ----------
const REMOTE_STATE_KEY = 'remote:state';
const REMOTE_CUES_KEY = 'remote:cues';
const REMOTE_PERSIST_MS = 750;
const REMOTE_PERSIST_MAX_CUES = 2000;
const REMOTE_PERSIST_MAX_CHARS = 512 * 1024;
let remotePersistTimer = null;
let remotePersistedCuesSig = '';
let remoteSessionRestored = false;

function remoteSessionStore() {
  const area = chrome.storage && chrome.storage.session;
  return area && typeof area.get === 'function' && typeof area.set === 'function' ? area : null;
}

// Nada de chave nem de URL assinada: segredos redigidos e query/fragmento removidos.
function scrubPersistText(value, max) {
  return String(value || '')
    .replace(REMOTE_SECRET_RE, '[redacted]')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
    .slice(0, max);
}

// Acima do teto, guarda a janela que começa um pouco antes do ponto atual do vídeo.
function pickPersistCues(st) {
  const all = sortedRemoteCues(st);
  const sizes = all.map((c) => JSON.stringify(c).length);
  if (all.length <= REMOTE_PERSIST_MAX_CUES && sizes.reduce((a, b) => a + b, 0) <= REMOTE_PERSIST_MAX_CHARS) return all;
  const from = Math.max(0, all.findIndex((c) => c.end >= st.playback.currentTime - 60));
  const out = [];
  let chars = 0;
  for (let i = from; i < all.length && out.length < REMOTE_PERSIST_MAX_CUES; i++) {
    chars += sizes[i];
    if (chars > REMOTE_PERSIST_MAX_CHARS) break;
    out.push(all[i]);
  }
  return out;
}

function snapshotRemoteTab(tabId, st) {
  const err = sanitizeExtError(st.extInfo.lastError);
  return {
    id: tabId,
    episodeId: st.episodeId,
    meta: {
      title: scrubPersistText(st.meta.title, 300),
      episodeUrl: scrubPersistText(st.meta.episodeUrl, 2000),
      hasNextEpisode: st.meta.hasNextEpisode,
      nextEpisodeUrl: scrubPersistText(st.meta.nextEpisodeUrl, 2000),
    },
    playback: { ...st.playback, hasVideo: false },
    subtitleState: st.subtitleState,
    hasCues: st.hasCues,
    cuesVersion: st.cuesVersion,
    extInfo: {
      tracks: st.extInfo.tracks.map((t) => ({ ...t, id: scrubPersistText(t.id, 128), label: scrubPersistText(t.label, 120) })),
      cacheHit: st.extInfo.cacheHit,
      lastError: err && { ...err, message: scrubPersistText(err.message, 240) },
    },
  };
}

async function writeRemoteSession() {
  const store = remoteSessionStore();
  if (!store) return;
  if (!remoteConfig.enabled) {
    remotePersistedCuesSig = '';
    await store.remove([REMOTE_STATE_KEY, REMOTE_CUES_KEY]);
    return;
  }
  const tabId = activeRemoteTabId;
  const st = tabId != null ? remoteTabs.get(tabId) : null;
  const swError = sanitizeExtError(remoteSwLastError);
  const data = {
    [REMOTE_STATE_KEY]: {
      activeTabId: st ? tabId : null,
      hubProtocol,
      hubFeatures,
      srsSync: remoteSrsSync,
      swError: swError && { ...swError, message: scrubPersistText(swError.message, 240) },
      tab: st ? snapshotRemoteTab(tabId, st) : null,
    },
  };
  // As falas são a parte pesada: só regravadas quando mudam.
  const sig = st && st.hasCues ? `${tabId}:${st.episodeId}:${st.cuesVersion}` : '';
  if (sig && sig !== remotePersistedCuesSig) {
    data[REMOTE_CUES_KEY] = { tabId, episodeId: st.episodeId, cues: pickPersistCues(st) };
  }
  await store.set(data);
  if (!sig) await store.remove(REMOTE_CUES_KEY);
  remotePersistedCuesSig = sig;
}

// Coalescido: no máximo uma gravação por janela, com o estado do momento em que ela roda.
function persistRemoteSession() {
  if (remotePersistTimer || !remoteSessionRestored || !remoteSessionStore()) return;
  remotePersistTimer = setTimeout(() => {
    remotePersistTimer = null;
    writeRemoteSession().catch(() => {});
  }, REMOTE_PERSIST_MS);
}

// Preenche só o que a instância nova ainda não recebeu: frames podem falar antes da leitura terminar.
function applyRemoteTabSnapshot(saved, savedCues) {
  const st = getOrCreateRemoteTab(saved.id, '');
  if (st.episodeId && saved.episodeId && st.episodeId !== saved.episodeId) return;
  if (!st.episodeId) st.episodeId = saved.episodeId || '';
  if (!st.meta.title && !st.meta.episodeUrl) Object.assign(st.meta, saved.meta);
  if (!st.playback.hasVideo) Object.assign(st.playback, saved.playback);
  if (!st.subtitleState) st.subtitleState = saved.subtitleState || null;
  if (!st.hasCues && saved.hasCues && savedCues && savedCues.tabId === saved.id && savedCues.episodeId === saved.episodeId) {
    for (const raw of savedCues.cues) {
      const c = sanitizeRemoteCue(raw);
      if (c) st.cues.set(c.id, c);
    }
    st.hasCues = true;
    st.cuesVersion = saved.cuesVersion;
  }
  if (!st.extInfo.tracks.length && !st.extInfo.lastError && saved.extInfo) st.extInfo = saved.extInfo;
}

async function restoreRemoteSession() {
  try {
    const store = remoteSessionStore();
    if (!store || !remoteConfig.enabled) return;
    const r = await store.get([REMOTE_STATE_KEY, REMOTE_CUES_KEY]);
    const state = r && r[REMOTE_STATE_KEY];
    if (!state) return;
    if (hubProtocol === 1 && !hubFeatures.length) {
      hubProtocol = state.hubProtocol || 1;
      hubFeatures = Array.isArray(state.hubFeatures) ? state.hubFeatures : [];
    }
    if (state.srsSync && remoteSrsSync.status === 'idle' && !remoteSrsSync.lastSyncAt) {
      remoteSrsSync = { ...state.srsSync, status: state.srsSync.status === 'syncing' ? 'idle' : state.srsSync.status };
    }
    if (!remoteSwLastError) remoteSwLastError = state.swError || null;
    const saved = state.tab;
    if (!saved || !Number.isInteger(saved.id)) return;
    // a aba pode ter sido fechada com o worker dormindo
    if (chrome.tabs && typeof chrome.tabs.get === 'function') await chrome.tabs.get(saved.id);
    applyRemoteTabSnapshot(saved, r[REMOTE_CUES_KEY]);
    const active = activeRemoteTabId != null ? remoteTabs.get(activeRemoteTabId) : null;
    if (!active || !active.playback.hasVideo) activeRemoteTabId = saved.id;
    if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
      Promise.resolve(chrome.tabs.sendMessage(saved.id, { type: 'remote:sw_wakeup' })).catch(() => {});
    }
  } catch (_) {
    // snapshot ilegível ou aba inexistente: segue só com o que está em memória
  } finally {
    remoteSessionRestored = true;
    persistRemoteSession();
  }
}

const remoteConfigReady = loadRemoteConfig().then(restoreRemoteSession).then(() => {
  syncRemoteKeepalive();
  if (remoteConfig.enabled) connectRemoteWs();
});

function notifyRemoteState() {
  chrome.runtime.sendMessage({
    type: 'ta:remoteStateChanged',
    connected: remoteWsConnected,
    enabled: remoteConfig.enabled,
    port: remoteConfig.port,
    rtc: { ...rtcState, quality: rtcQuality, tabId: rtcCapturedTabId },
  }).catch(() => {});
}

function extractRemoteEpisodeId(url) {
  const m = String(url || '').match(/crunchyroll\.com\/(?:[a-z-]+\/)?watch\/([A-Z0-9]+)/i);
  return m ? m[1].toUpperCase() : '';
}

function getOrCreateRemoteTab(tabId, fallbackUrl) {
  let state = remoteTabs.get(tabId);
  if (!state) {
    const urlStr = String(fallbackUrl || '');
    const isWatch = /\/watch\//i.test(urlStr);
    state = {
      ports: new Map(),
      videoFrameId: null,
      episodeId: extractRemoteEpisodeId(urlStr),
      meta: { title: '', episodeUrl: isWatch ? urlStr : '', hasNextEpisode: false, nextEpisodeUrl: '' },
      playback: {
        playing: false,
        currentTime: 0,
        duration: 0,
        playbackRate: 1,
        volume: 1,
        muted: false,
        hasSkipButton: false,
        hasNextEpisode: false,
        lastCommandSeq: 0,
        hasVideo: false,
      },
      cues: new Map(),
      cuesVersion: 0,
      hasCues: false,
      subtitleState: null,
      extInfo: { tracks: [], cacheHit: false, lastError: null },
    };
    remoteTabs.set(tabId, state);
  }
  return state;
}

function sanitizeRemoteCue(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const idNum = Number(raw.id);
  const start = Number(raw.start);
  const end = Number(raw.end);
  if (!Number.isFinite(idNum) || idNum < 0) return null;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return {
    id: Math.trunc(idNum),
    start,
    end,
    orig: String(raw.orig || ''),
    tr: String(raw.tr || ''),
  };
}

function sortedRemoteCues(st) {
  return Array.from(st.cues.values()).sort((a, b) => a.id - b.id);
}

function resetTabSubtitlesForEpisode(st, nextEp) {
  if (nextEp && st.episodeId && nextEp !== st.episodeId) {
    st.cues.clear();
    st.cuesVersion = 0;
    st.hasCues = false;
    if (st.subtitleState) {
      st.subtitleState = {
        ...st.subtitleState,
        active: false,
        status: 'waiting_track',
        translatedCount: 0,
        totalCount: 0,
      };
    }
  }
  if (nextEp) {
    st.episodeId = nextEp;
  }
}

function resolveTabEpisodeId(st, hint) {
  const fromMeta = extractRemoteEpisodeId(st.meta.episodeUrl);
  if (fromMeta) return fromMeta;
  const cleanHint = String(hint || '').trim().toUpperCase();
  if (cleanHint) return cleanHint;
  return st.episodeId || '';
}

function sendCuesSyncForTab(tabId, mode, cuesList, forceClear = false) {
  const st = remoteTabs.get(tabId);
  if (!st) return;
  const payload = {
    type: 'cues_sync',
    episodeId: String(st.episodeId || ''),
    mode: mode === 'patch' ? 'patch' : 'full',
    version: st.cuesVersion,
    cues: cuesList,
  };
  if (forceClear) payload.forceClear = true;
  sendRemoteJson(payload);
}

function sendSubtitleStateForTab(tabId) {
  const st = remoteTabs.get(tabId);
  if (!st || !st.subtitleState) return;
  const ss = st.subtitleState;
  const status = REMOTE_SUB_STATUS_SET.has(ss.status) ? ss.status : (ss.active ? 'ready' : 'waiting_track');
  sendRemoteJson({
    type: 'subtitle_state',
    episodeId: String(st.episodeId || ''),
    active: Boolean(ss.active),
    studentMode: Boolean(ss.studentMode),
    swapEmphasis: Boolean(ss.swapEmphasis),
    srcLang: String(ss.srcLang || ''),
    targetLang: String(ss.targetLang || ''),
    offset: Number.isFinite(ss.offset) ? ss.offset : 0,
    status,
    translatedCount: Number.isFinite(ss.translatedCount) ? Math.max(0, Math.trunc(ss.translatedCount)) : 0,
    totalCount: Number.isFinite(ss.totalCount) ? Math.max(0, Math.trunc(ss.totalCount)) : 0,
  });
}

function syncFullTabToHub(tabId) {
  if (tabId == null) return;
  const st = remoteTabs.get(tabId);
  if (!st) return;
  sendStateSyncForTab(tabId);
  if (st.subtitleState) sendSubtitleStateForTab(tabId);
  if (st.hasCues) sendCuesSyncForTab(tabId, 'full', sortedRemoteCues(st));
  sendRtcState();
  sendExtState().catch(() => {});
}

function pickNextActiveRemoteTab() {
  let first = null;
  for (const [id, st] of remoteTabs.entries()) {
    if (first == null) first = id;
    if (st.playback.hasVideo && st.playback.playing) return id;
  }
  return first;
}

function sendRemoteJson(payload) {
  if (!remoteWs || remoteWs.readyState !== WebSocket.OPEN) return false;
  try {
    remoteWs.send(JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}

function sendStateSyncForTab(tabId) {
  if (tabId == null) return;
  const st = remoteTabs.get(tabId);
  if (!st) return;
  const pb = st.playback;
  sendRemoteJson({
    type: 'state_sync',
    playing: Boolean(pb.playing),
    currentTime: Number.isFinite(pb.currentTime) ? pb.currentTime : 0,
    duration: Number.isFinite(pb.duration) ? pb.duration : 0,
    playbackRate: Number.isFinite(pb.playbackRate) ? pb.playbackRate : 1,
    volume: Number.isFinite(pb.volume) ? pb.volume : 1,
    muted: Boolean(pb.muted),
    title: String(st.meta.title || ''),
    episodeUrl: String(st.meta.episodeUrl || ''),
    hasSkipButton: Boolean(pb.hasSkipButton),
    hasNextEpisode: Boolean(pb.hasNextEpisode || st.meta.hasNextEpisode),
    lastCommandSeq: Number.isFinite(pb.lastCommandSeq) ? Math.trunc(pb.lastCommandSeq) : 0,
    timestamp: Date.now(),
  });
}

function triggerTopNextEpisodeFallback(tabId, seq) {
  const st = remoteTabs.get(tabId);
  if (!st) return;
  const topPort = st.ports.get(0);
  if (topPort) {
    try {
      topPort.postMessage({ type: 'remote:next_episode_top', seq });
      return;
    } catch (_) { /* ignore */ }
  }
  if (st.meta.nextEpisodeUrl && chrome.tabs && typeof chrome.tabs.update === 'function') {
    chrome.tabs.update(tabId, { url: st.meta.nextEpisodeUrl }).catch(() => {
      if (tabId === activeRemoteTabId) {
        sendRemoteJson({
          type: 'notice',
          code: 'next_episode_unavailable',
          message: 'Não há próximo episódio disponível.',
        });
      }
    });
    return;
  }
  if (tabId === activeRemoteTabId) {
    sendRemoteJson({
      type: 'notice',
      code: 'next_episode_unavailable',
      message: 'Não há próximo episódio disponível.',
    });
  }
}

function postToRemoteTab(tabId, msg, preferVideoFrame) {
  const st = remoteTabs.get(tabId);
  if (!st) return;
  if (preferVideoFrame && st.videoFrameId != null && st.ports.has(st.videoFrameId)) {
    try { st.ports.get(st.videoFrameId).postMessage(msg); } catch (_) { /* ignore */ }
    return;
  }
  for (const p of st.ports.values()) {
    try { p.postMessage(msg); } catch (_) { /* ignore */ }
  }
}

function stopRemoteHeartbeat() {
  if (remoteHeartbeatTimer) {
    clearInterval(remoteHeartbeatTimer);
    remoteHeartbeatTimer = null;
  }
  remoteAwaitingPong = false;
}

function syncRemoteHeartbeat() {
  if (!remoteWsConnected || !remoteConfig.enabled) {
    stopRemoteHeartbeat();
    return;
  }
  if (remoteHeartbeatTimer) return;
  remoteAwaitingPong = false;
  remoteHeartbeatTimer = setInterval(() => {
    if (!remoteWsConnected || !remoteWs || remoteWs.readyState !== WebSocket.OPEN || !remoteConfig.enabled) {
      stopRemoteHeartbeat();
      return;
    }
    if (remoteAwaitingPong) {
      dropStaleRemoteWs();
      return;
    }
    remoteAwaitingPong = true;
    sendRemoteJson({ type: 'ping' });
  }, REMOTE_HEARTBEAT_MS);
}

// Socket sem pong: o onclose dele é ignorado (remoteWs muda), então a limpeza é feita aqui.
function dropStaleRemoteWs() {
  const stale = remoteWs;
  remoteWs = null;
  remoteWsConnected = false;
  stopRemoteHeartbeat();
  if (rtcState.streaming || rtcCapturedTabId != null) {
    stopRtcStream('hub_disconnected').catch(() => {});
  }
  try { if (stale) stale.close(); } catch (_) { /* ignore */ }
  notifyRemoteState();
  scheduleRemoteReconnect();
}

function clearRemoteReconnectTimer() {
  if (remoteReconnectTimer) {
    clearTimeout(remoteReconnectTimer);
    remoteReconnectTimer = null;
  }
}

function scheduleRemoteReconnect() {
  if (!remoteConfig.enabled || remoteReplacedByPeer || remoteReconnectTimer) return;
  const jitter = Math.floor(remoteBackoffMs * 0.15 * Math.random());
  const delay = remoteBackoffMs + jitter;
  remoteBackoffMs = Math.min(REMOTE_BACKOFF_MAX, remoteBackoffMs * 2);
  remoteReconnectTimer = setTimeout(() => {
    remoteReconnectTimer = null;
    connectRemoteWs();
  }, delay);
}

function disconnectRemoteWs(notify) {
  clearRemoteReconnectTimer();
  stopRemoteHeartbeat();
  const ws = remoteWs;
  remoteWs = null;
  const wasConnected = remoteWsConnected;
  remoteWsConnected = false;
  if (ws) {
    try { ws.close(); } catch (_) { /* ignore */ }
  }
  if (notify && wasConnected) notifyRemoteState();
  else if (notify) notifyRemoteState();
}

function handleRemoteWsMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(String(raw || ''));
  } catch (_) {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'hello_ack') {
    const proto = Number(msg.protocol);
    hubProtocol = Number.isInteger(proto) && proto >= 1 ? Math.min(proto, REMOTE_PROTOCOL) : 1;
    hubFeatures = Array.isArray(msg.features)
      ? msg.features.filter((f) => typeof f === 'string').slice(0, 32)
      : [];
    persistRemoteSession();
    return;
  }
  if (msg.type === 'pong') {
    remoteAwaitingPong = false;
    remoteLastPongAt = Date.now();
    return;
  }
  if (msg.type === 'ping') {
    sendRemoteJson({ type: 'pong' });
    return;
  }
  if (msg.type === 'command') {
    const action = String(msg.action || '');
    if (!REMOTE_ALLOWED_ACTIONS.has(action)) return;
    if (action === 'open_episode') {
      const url = msg.value && typeof msg.value === 'object' ? msg.value.url : '';
      handleOpenEpisodeCommand(url).catch(() => {});
      return;
    }
    if (action === 'switch_audio_version') {
      handleSwitchAudioVersionCommand(msg.value).catch(() => {});
      return;
    }
    if (action === 'set_provider') {
      const prov = msg.value && typeof msg.value === 'object' ? msg.value.provider : '';
      handleSetProviderCommand(prov).catch(() => {});
      return;
    }
    if (action === 'set_target_lang') {
      const lang = msg.value && typeof msg.value === 'object' ? msg.value.targetLang : '';
      handleSetTargetLangCommand(lang).catch(() => {});
      return;
    }
    if (action === 'sync_srs') {
      runSrsSync().catch(() => {});
      return;
    }
    if (activeRemoteTabId == null || !remoteTabs.has(activeRemoteTabId)) {
      recoverActiveRemoteTab().then((tabId) => {
        if (tabId != null) dispatchRemoteCommandToTab(tabId, msg).catch(() => {});
      }).catch(() => {});
      return;
    }
    dispatchRemoteCommandToTab(activeRemoteTabId, msg).catch(() => {});
    return;
  }
  if (msg.type === 'rtc_join') {
    if (!rtcState.streaming) return;
    sendToOffscreen({ type: 'rtc:join', controllerId: msg.controllerId }).catch(() => {});
    return;
  }
  if (msg.type === 'rtc_leave') {
    sendToOffscreen({ type: 'rtc:leave', controllerId: msg.controllerId }).catch(() => {});
    return;
  }
  if (msg.type === 'rtc_answer') {
    sendToOffscreen({ type: 'rtc:answer', controllerId: msg.controllerId, sdp: msg.sdp }).catch(() => {});
    return;
  }
  if (msg.type === 'rtc_ice') {
    sendToOffscreen({ type: 'rtc:ice', controllerId: msg.controllerId, candidate: msg.candidate }).catch(() => {});
    return;
  }
  if (msg.type === 'cr_request') {
    handleCrCatalogRequest(msg).catch(() => {});
    return;
  }
  if (msg.type === 'rtc_control') {
    applyRtcControl(msg.action, msg.value).catch(() => {});
  }
}

function dispatchExtActionToTab(tabId, payload) {
  const st = remoteTabs.get(tabId);
  if (st && st.ports && st.ports.size > 0) {
    postToRemoteTab(tabId, payload, true);
    return Promise.resolve(true);
  }
  if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
    return chrome.tabs.sendMessage(tabId, payload).then(() => true).catch(() => false);
  }
  return Promise.resolve(false);
}

async function recoverActiveRemoteTab() {
  if (activeRemoteTabId != null && remoteTabs.has(activeRemoteTabId)) {
    return activeRemoteTabId;
  }
  if (!chrome.tabs || typeof chrome.tabs.query !== 'function') return null;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: '*://*.crunchyroll.com/watch/*' });
    if (!Array.isArray(tabs) || !tabs.length) {
      tabs = await chrome.tabs.query({ url: '*://*.crunchyroll.com/*' });
    }
  } catch (_) {
    return null;
  }
  if (!Array.isArray(tabs) || !tabs.length) return null;
  const chosen = tabs.find((t) => t && t.audible) || tabs.find((t) => t && t.active) || tabs[0];
  if (!chosen || typeof chosen.id !== 'number') return null;
  const tabId = chosen.id;
  getOrCreateRemoteTab(tabId, chosen.url || '');
  activeRemoteTabId = tabId;
  if (typeof chrome.tabs.sendMessage === 'function') {
    chrome.tabs.sendMessage(tabId, { type: 'remote:sw_wakeup' }).catch(() => {});
  }
  return tabId;
}

async function dispatchRemoteCommandToTab(tabId, msg) {
  const action = String(msg.action || '');
  const controllerId = typeof msg.controllerId === 'string' ? msg.controllerId.slice(0, 64) : '';
  if (action === 'retranslate' || action === 'clear_sub_cache' || action === 'select_track') {
    if (action === 'retranslate' || action === 'clear_sub_cache') {
      remoteSwLastError = null;
      const stExt = remoteTabs.get(tabId);
      if (stExt && stExt.extInfo) stExt.extInfo.lastError = null;
      sendExtState().catch(() => {});
    }
    const extPayload = { type: 'remote:ext_action', seq: msg.seq, action, value: msg.value };
    if (controllerId) extPayload.controllerId = controllerId;
    await dispatchExtActionToTab(tabId, extPayload);
    return;
  }
  const st = remoteTabs.get(tabId);
  const cmdPayload = { type: 'remote:command', seq: msg.seq, action, value: msg.value };
  if (controllerId) cmdPayload.controllerId = controllerId;
  if (action === 'next_episode') {
    if (st && st.videoFrameId != null && st.ports.has(st.videoFrameId)) {
      postToRemoteTab(tabId, cmdPayload, true);
    } else if (st && st.ports && st.ports.size > 0) {
      triggerTopNextEpisodeFallback(tabId, msg.seq);
    } else if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
      chrome.tabs.sendMessage(tabId, cmdPayload).catch(() => {});
    }
    return;
  }
  if (st && st.ports && st.ports.size > 0) {
    postToRemoteTab(tabId, cmdPayload, true);
    return;
  }
  if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
    chrome.tabs.sendMessage(tabId, cmdPayload).catch(() => {});
  }
}

function connectRemoteWs() {
  if (!remoteConfig.enabled) return;
  if (remoteWs && (remoteWs.readyState === WebSocket.OPEN || remoteWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  remoteReplacedByPeer = false;
  clearRemoteReconnectTimer();
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${remoteConfig.port}/ws/remote?role=producer`);
  } catch (_) {
    scheduleRemoteReconnect();
    return;
  }
  remoteWs = ws;

  ws.onopen = () => {
    if (remoteWs !== ws) return;
    remoteWsConnected = true;
    remoteBackoffMs = REMOTE_BACKOFF_MIN;
    remoteAwaitingPong = false;
    remoteLastPongAt = Date.now();
    resetHubNegotiation();
    sendRemoteJson(buildRemoteHello());
    notifyRemoteState();
    syncRemoteHeartbeat();
    if (activeRemoteTabId != null) syncFullTabToHub(activeRemoteTabId);
    else sendExtState().catch(() => {});
    scheduleSrsSync(300);
  };

  ws.onmessage = (ev) => {
    if (remoteWs !== ws) return;
    handleRemoteWsMessage(ev.data);
  };

  ws.onerror = () => {
    // Silent by design when Aiyori Hub is closed.
  };

  ws.onclose = (ev) => {
    if (remoteWs !== ws) return;
    const code = ev ? ev.code : 0;
    const reason = ev ? String(ev.reason || '') : '';
    remoteWs = null;
    remoteWsConnected = false;
    resetHubNegotiation();
    stopRemoteHeartbeat();
    if (rtcState.streaming || rtcCapturedTabId != null) {
      stopRtcStream('hub_disconnected').catch(() => {});
    }
    notifyRemoteState();
    if (code === 1000 && reason === 'replaced') {
      remoteReplacedByPeer = true;
      return;
    }
    if (remoteConfig.enabled) {
      scheduleRemoteReconnect();
    }
  };
}

function cleanupRemoteTab(tabId) {
  if (rtcCapturedTabId === tabId) {
    stopRtcStream('tab_closed').catch(() => {});
  }
  if (!remoteTabs.has(tabId)) return;
  remoteTabs.delete(tabId);
  if (activeRemoteTabId === tabId) {
    activeRemoteTabId = pickNextActiveRemoteTab();
    if (activeRemoteTabId != null) syncFullTabToHub(activeRemoteTabId);
  }
  syncRemoteHeartbeat();
  persistRemoteSession();
}

if (chrome.runtime && chrome.runtime.onConnect) chrome.runtime.onConnect.addListener((port) => {
  if (!port || port.name !== 'aiyori-remote') return;
  const sender = port.sender || {};
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) return;
  const frameId = typeof sender.frameId === 'number' ? sender.frameId : 0;

  const state = getOrCreateRemoteTab(tabId, sender.tab.url);
  state.ports.set(frameId, port);
  if (frameId !== 0 && state.episodeId) {
    try { port.postMessage({ type: 'remote:episode_id', episodeId: state.episodeId }); } catch (_) { /* ignore */ }
  }
  if (tabId === rtcCapturedTabId && rtcState.streaming) {
    try { port.postMessage({ type: 'remote:rtc_streaming', streaming: true }); } catch (_) { /* ignore */ }
  }
  if (activeRemoteTabId == null || !remoteTabs.has(activeRemoteTabId)) {
    activeRemoteTabId = tabId;
  }

  remoteConfigReady.then(() => {
    // com reconexão já agendada, um frame novo não fura o backoff
    if (remoteConfig.enabled && !remoteReconnectTimer) connectRemoteWs();
    syncRemoteHeartbeat();
  });

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    const st = remoteTabs.get(tabId);
    if (!st) return;
    persistRemoteSession();

    if (msg.type === 'remote:meta') {
      if (frameId !== 0) return;
      st.meta.title = String(msg.title || '');
      st.meta.episodeUrl = String(msg.episodeUrl || '');
      st.meta.hasNextEpisode = Boolean(msg.hasNextEpisode);
      st.meta.nextEpisodeUrl = String(msg.nextEpisodeUrl || '');
      const nextEp = extractRemoteEpisodeId(st.meta.episodeUrl);
      if (nextEp && nextEp !== st.episodeId) {
        const hadEp = Boolean(st.episodeId);
        resetTabSubtitlesForEpisode(st, nextEp);
        if (hadEp) st.playback.hasNextEpisode = false;
        postToRemoteTab(tabId, { type: 'remote:episode_id', episodeId: nextEp }, false);
        if (tabId === activeRemoteTabId) {
          if (!hadEp) {
            syncFullTabToHub(tabId);
          } else {
            sendStateSyncForTab(tabId);
            if (st.subtitleState) sendSubtitleStateForTab(tabId);
            st.cuesVersion += 1;
            sendCuesSyncForTab(tabId, 'full', [], true);
          }
          return;
        }
      }
      if (tabId === activeRemoteTabId) {
        sendStateSyncForTab(tabId);
      }
      return;
    }

    if (msg.type === 'remote:cues') {
      const ep = resolveTabEpisodeId(st, msg.episodeId);
      resetTabSubtitlesForEpisode(st, ep);
      const rawList = Array.isArray(msg.cues) ? msg.cues : [];
      if (msg.mode === 'patch') {
        const changed = [];
        for (const rawCue of rawList) {
          const c = sanitizeRemoteCue(rawCue);
          if (!c) continue;
          if (!st.cues.has(c.id) && st.cues.size >= REMOTE_MAX_CUES) continue;
          st.cues.set(c.id, c);
          changed.push(c);
        }
        if (!changed.length) return;
        st.hasCues = true;
        st.cuesVersion += 1;
        if (tabId === activeRemoteTabId) sendCuesSyncForTab(tabId, 'patch', changed);
        return;
      }
      if (rawList.length === 0 && !msg.forceClear && st.cues.size > 0 && (!ep || ep === st.episodeId)) {
        return;
      }
      st.cues.clear();
      for (const rawCue of rawList) {
        if (st.cues.size >= REMOTE_MAX_CUES) break;
        const c = sanitizeRemoteCue(rawCue);
        if (!c) continue;
        st.cues.set(c.id, c);
      }
      st.hasCues = true;
      st.cuesVersion += 1;
      if (tabId === activeRemoteTabId) sendCuesSyncForTab(tabId, 'full', sortedRemoteCues(st), Boolean(msg.forceClear));
      return;
    }

    if (msg.type === 'remote:subtitle_state') {
      const ep = resolveTabEpisodeId(st, msg.episodeId);
      resetTabSubtitlesForEpisode(st, ep);
      const offNum = Number(msg.offset);
      const rawStatus = String(msg.status || '');
      const status = REMOTE_SUB_STATUS_SET.has(rawStatus) ? rawStatus : (msg.active ? 'ready' : 'waiting_track');
      const trCount = Number(msg.translatedCount);
      const totCount = Number(msg.totalCount);
      st.subtitleState = {
        active: Boolean(msg.active),
        studentMode: Boolean(msg.studentMode),
        swapEmphasis: Boolean(msg.swapEmphasis),
        srcLang: String(msg.srcLang || ''),
        targetLang: String(msg.targetLang || ''),
        offset: Number.isFinite(offNum) ? offNum : 0,
        status,
        translatedCount: Number.isFinite(trCount) ? Math.max(0, Math.trunc(trCount)) : 0,
        totalCount: Number.isFinite(totCount) ? Math.max(0, Math.trunc(totCount)) : 0,
      };
      if (tabId === activeRemoteTabId) sendSubtitleStateForTab(tabId);
      return;
    }

    if (msg.type === 'remote:video') {
      const evName = String(msg.event || '');
      let switchedTab = false;
      if (activeRemoteTabId == null || !remoteTabs.has(activeRemoteTabId)) {
        activeRemoteTabId = tabId;
        switchedTab = true;
      } else if (tabId !== activeRemoteTabId) {
        if (evName === 'play' || evName === 'seeked') {
          activeRemoteTabId = tabId;
          switchedTab = true;
        } else if (evName === 'timeupdate') {
          return;
        }
      }
      st.videoFrameId = frameId;
      st.playback.hasVideo = true;
      st.playback.playing = Boolean(msg.playing);
      st.playback.currentTime = Number.isFinite(msg.currentTime) ? msg.currentTime : 0;
      st.playback.duration = Number.isFinite(msg.duration) ? msg.duration : 0;
      st.playback.playbackRate = Number.isFinite(msg.playbackRate) ? msg.playbackRate : 1;
      st.playback.volume = Number.isFinite(msg.volume) ? msg.volume : 1;
      st.playback.muted = Boolean(msg.muted);
      st.playback.hasSkipButton = Boolean(msg.hasSkipButton);
      st.playback.hasNextEpisode = Boolean(msg.hasNextEpisode);
      if (Number.isFinite(Number(msg.lastCommandSeq))) {
        st.playback.lastCommandSeq = Math.trunc(Number(msg.lastCommandSeq));
      }
      if (switchedTab) syncFullTabToHub(tabId);
      else if (tabId === activeRemoteTabId) sendStateSyncForTab(tabId);
      if (remoteReplacedByPeer && !remoteWsConnected && (evName === 'play' || evName === 'playing' || evName === 'seeked')) {
        const now = Date.now();
        if (now - lastReplacedReclaimAt > 5000) {
          lastReplacedReclaimAt = now;
          remoteReplacedByPeer = false;
          connectRemoteWs();
        }
      }
      return;
    }

    if (msg.type === 'remote:video_gone') {
      if (st.videoFrameId === frameId) {
        const prevHasNext = Boolean(st.playback.hasNextEpisode || st.meta.hasNextEpisode);
        st.videoFrameId = null;
        st.playback.hasVideo = false;
        st.playback.playing = false;
        st.playback.hasSkipButton = false;
        st.playback.hasNextEpisode = false;
        const nextHasNext = Boolean(st.meta.hasNextEpisode);
        if (tabId === activeRemoteTabId && prevHasNext !== nextHasNext) {
          sendStateSyncForTab(tabId);
        }
      }
      return;
    }

    if (msg.type === 'remote:next_episode_fallback') {
      if (tabId !== activeRemoteTabId) return;
      triggerTopNextEpisodeFallback(tabId, msg.seq);
      return;
    }

    if (msg.type === 'remote:next_episode_result') {
      if (tabId !== activeRemoteTabId) return;
      if (!msg.ok) {
        sendRemoteJson({
          type: 'notice',
          code: 'next_episode_unavailable',
          message: 'Não há próximo episódio disponível.',
        });
      }
      return;
    }

    if (msg.type === 'remote:ext_info') {
      st.extInfo = {
        tracks: sanitizeExtTrackList(msg.tracks),
        cacheHit: Boolean(msg.cacheHit),
        lastError: sanitizeExtError(msg.lastError),
      };
      if (tabId === activeRemoteTabId) sendExtState().catch(() => {});
      return;
    }

    if (msg.type === 'remote:notice') {
      if (tabId !== activeRemoteTabId) return;
      sendRemoteJson({
        type: 'notice',
        code: String(msg.code || ''),
        message: String(msg.message || ''),
      });
    }
  });

  port.onDisconnect.addListener(() => {
    const st = remoteTabs.get(tabId);
    if (!st) return;
    if (st.ports.get(frameId) === port) {
      st.ports.delete(frameId);
    }
    if (st.videoFrameId === frameId) {
      st.videoFrameId = null;
      st.playback.hasVideo = false;
    }
    if (st.ports.size === 0) {
      remoteTabs.delete(tabId);
      if (activeRemoteTabId === tabId) {
        activeRemoteTabId = pickNextActiveRemoteTab();
        if (activeRemoteTabId != null) syncFullTabToHub(activeRemoteTabId);
      }
    }
    syncRemoteHeartbeat();
    persistRemoteSession();
  });
});

if (chrome.tabs && chrome.tabs.onActivated) chrome.tabs.onActivated.addListener((activeInfo) => {
  if (!activeInfo || activeInfo.tabId == null) return;
  if (!remoteTabs.has(activeInfo.tabId)) return;
  if (remoteReplacedByPeer && !remoteWsConnected) {
    const now = Date.now();
    if (now - lastReplacedReclaimAt > 5000) {
      lastReplacedReclaimAt = now;
      remoteReplacedByPeer = false;
      connectRemoteWs();
    }
  }
  if (activeRemoteTabId === activeInfo.tabId) return;
  activeRemoteTabId = activeInfo.tabId;
  persistRemoteSession();
  syncFullTabToHub(activeRemoteTabId);
  postToRemoteTab(activeRemoteTabId, { type: 'remote:request_state' }, false);
});

if (chrome.storage && chrome.storage.onChanged) chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings) {
    sendExtState().catch(() => {});
  }
  if (changes.srsCards && !srsSyncWriting && globalThis.AiyoriSrsSync) {
    const syncMod = globalThis.AiyoriSrsSync;
    const oldCards = Array.isArray(changes.srsCards.oldValue) ? changes.srsCards.oldValue : [];
    const newCards = Array.isArray(changes.srsCards.newValue) ? changes.srsCards.newValue : [];
    const deleted = syncMod.diffDeletedCards(oldCards, newCards, Date.now());
    const delKeys = Object.keys(deleted);
    if (delKeys.length) {
      chrome.storage.local.get(syncMod.TOMBSTONES_KEY).then((r) => {
        const cur = syncMod.pruneTombstones(r && r[syncMod.TOMBSTONES_KEY], Date.now());
        for (const k of delKeys) cur[k] = deleted[k].deletedAt;
        return chrome.storage.local.set({ [syncMod.TOMBSTONES_KEY]: syncMod.pruneTombstones(cur, Date.now()) });
      }).catch(() => {}).finally(() => scheduleSrsSync(800));
    } else {
      scheduleSrsSync(800);
    }
  }
  if (!changes.remoteEnabled && !changes.remotePort) return;
  if (changes.remoteEnabled) {
    remoteConfig.enabled = Boolean(changes.remoteEnabled.newValue);
    syncRemoteKeepalive();
  }
  if (changes.remotePort) {
    remoteConfig.port = normalizeRemotePort(changes.remotePort.newValue);
  }
  if (!remoteConfig.enabled) {
    if (rtcState.streaming || rtcCapturedTabId != null) {
      stopRtcStream('remote_disabled').catch(() => {});
    }
    disconnectRemoteWs(true);
    persistRemoteSession();
    return;
  }
  remoteReplacedByPeer = false;
  remoteBackoffMs = REMOTE_BACKOFF_MIN;
  disconnectRemoteWs(false);
  connectRemoteWs();
});
