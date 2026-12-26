// Testes unitários de extension/llm-context.js, extension/srs-sync.js, fallback 429/timeout e classificação no_key
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const llmCtx = require('../extension/llm-context.js');
const srsSync = require('../extension/srs-sync.js');
const contentSrc = fs.readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
const bgSrc = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');

let ok = 0;
let bad = 0;
async function test(name, fn) {
  try {
    await fn();
    ok++;
    console.log(`✔ ${name}`);
  } catch (err) {
    bad++;
    console.error(`✖ ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

await test('buildSlidingContext mantém últimas N falas formatadas e trunca', () => {
  const orig = ['a', 'b', 'c', 'd', 'e', 'f'];
  const tr = ['A', 'B', 'C', 'D', 'E', 'F'];
  const out = llmCtx.buildSlidingContext(orig, tr, 4);
  assert.deepEqual(out, ['c => C', 'd => D', 'e => E', 'f => F']);
  const long = llmCtx.buildSlidingContext(['x'.repeat(250)], ['y'.repeat(250)], 2);
  assert.ok(long[0].length < 400);
});

await test('extractMiniGlossary e mergeGlossaryEntries priorizam honoríficos e termos recorrentes até 12', () => {
  const orig = [
    'Hey Satoko-san, run!',
    'Listen Satoko-san, Shinpei is here.',
    'Wait Shinpei, stop!',
    'Tell Shinpei right now.',
    'Go Satoko-san!',
  ];
  const tr = [
    'Ei Satoko-san, corra!',
    'Ouça Satoko-san, Shinpei está aqui.',
    'Espere Shinpei, pare!',
    'Diga ao Shinpei agora.',
    'Vá Satoko-san!',
  ];
  const mini = llmCtx.extractMiniGlossary(orig, tr, { Known: 'Conhecido' }, 12);
  assert.equal(mini['Satoko-san'], 'Satoko-san');
  assert.equal(mini['Shinpei'], 'Shinpei');
  const merged = llmCtx.mergeGlossaryEntries({ Known: 'Conhecido' }, mini, 12);
  assert.equal(merged.Known, 'Conhecido');
  assert.equal(merged['Satoko-san'], 'Satoko-san');
  assert.equal(merged['Shinpei'], 'Shinpei');
});

await test('background.js llmChunk faz fallback automático em 429 e timeout para próximo provedor', async () => {
  const fakeChrome = {
    runtime: {
      onMessage: { addListener() {} },
      onInstalled: { addListener() {} },
      onConnect: { addListener() {} },
      getURL: (p) => p,
      sendMessage: async () => ({}),
    },
    storage: {
      local: {
        get: async () => ({
          settings: {
            llmProvider: 'gemini',
            llmKeys: { gemini: 'AIzaTest1234567890', groq: 'gsk_Test1234567890' },
          },
        }),
        set: async () => {},
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} },
    },
    webRequest: { onCompleted: { addListener() {} } },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      onActivated: { addListener() {} },
      sendMessage: async () => {},
      query: async () => [],
    },
  };
  const prevSrs = globalThis.AiyoriSRS;
  const prevCtx = globalThis.AiyoriLlmContext;
  const prevFetch = globalThis.fetch;
  globalThis.AiyoriSRS = {};
  globalThis.AiyoriLlmContext = llmCtx;
  const calledUrls = [];
  globalThis.fetch = async (url) => {
    calledUrls.push(String(url));
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return {
        ok: false,
        status: 429,
        headers: { get: () => '1' },
        text: async () => '{"error":{"message":"rate limit"}}',
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => '' },
      json: async () => ({
        choices: [{ message: { content: '[{"id":1,"texto":"Olá!"}]' }, finish_reason: 'stop' }],
      }),
    };
  };
  try {
    const api = new Function('chrome', `${bgSrc}\n;return { llmTranslate, resetCooldown: () => { primaryCooldownUntil = 0; } };`)(fakeChrome);
    api.resetCooldown();
    const res = await api.llmTranslate({ lines: ['Hello!'], source: 'en', target: 'pt-BR' }, 1);
    assert.deepEqual(res.translations, ['Olá!']);
    assert.equal(res.provider, 'groq');
    assert.deepEqual(res.fallback, { from: 'gemini', to: 'groq' });
    assert.ok(calledUrls.some((u) => u.includes('generativelanguage.googleapis.com')));
    assert.ok(calledUrls.some((u) => u.includes('api.groq.com')));
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.AiyoriSRS = prevSrs;
    globalThis.AiyoriLlmContext = prevCtx;
  }
});

await test('classifyRemoteError mapeia "Nenhum tradutor disponível" para no_key', () => {
  const m = contentSrc.match(/function classifyRemoteError\(err\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'classifyRemoteError deve existir em content.js');
  const fn = new Function(`const REMOTE_ERR_SECRET_RE = /(AIza[0-9A-Za-z_-]{10,})/gi;\n${m[0]}\nreturn classifyRemoteError;`)();
  const r = fn(new Error('Nenhum tradutor disponível: cole uma chave grátis (Gemini ou Groq) no popup do Aiyori ou abra o App Aiyori.'));
  assert.equal(r.code, 'no_key');
  assert.equal(fn({ code: 'rate_limit', message: 'HTTP 429' }).code, 'rate_limit');
});

await test('srs-sync merge bidirecional, conflito por updatedAt, tombstone deletedAt e idempotência', () => {
  const local = [
    { id: 'c1', front: 'neko', back: 'gato', studyLang: 'ja', supportLang: 'pt-BR', updatedAt: 1000, createdAt: 900, reps: 1, interval: 1, source: { termo: 'neko', traducao: 'gato' } },
    { id: 'c2', front: 'inu', back: 'cachorro velho', studyLang: 'ja', supportLang: 'pt-BR', updatedAt: 1000, createdAt: 900, reps: 1, interval: 1, source: { termo: 'inu', traducao: 'cachorro velho' } },
  ];
  const server = [
    // conflito: server mais recente vence
    { id: 's2', word: 'inu', lang: 'ja', supportLang: 'pt-BR', translation: 'cachorro novo', updatedAt: 2000, createdAt: 900, reps: 3, intervalDays: 6, deletedAt: 0 },
    // novo no server entra no local
    { id: 's3', word: 'tori', lang: 'ja', supportLang: 'pt-BR', translation: 'pássaro', updatedAt: 1500, createdAt: 1500, reps: 0, intervalDays: 0, deletedAt: 0 },
    // tombstone mais recente remove c1 do local
    { id: 's1', word: 'neko', lang: 'ja', supportLang: 'pt-BR', updatedAt: 3000, deletedAt: 3000 },
  ];
  const m1 = srsSync.mergeLocalWithServer(local, {}, server, 4000);
  const words = m1.cards.map((c) => c.front).sort();
  assert.deepEqual(words, ['inu', 'tori']);
  assert.equal(m1.cards.find((c) => c.front === 'inu').back, 'cachorro novo');
  assert.ok(m1.tombstones[srsSync.syncKeyOf('neko', 'ja')] === 3000);

  // Idempotência: aplicar de novo não ressuscita neko nem duplica inu/tori
  const m2 = srsSync.mergeLocalWithServer(m1.cards, m1.tombstones, [
    { id: 's1-old', word: 'neko', lang: 'ja', translation: 'gato', updatedAt: 1200, deletedAt: 0 },
    ...server,
  ], 5000);
  assert.deepEqual(m2.cards.map((c) => c.front).sort(), ['inu', 'tori']);

  // diffDeletedCards captura cartão removido localmente
  const del = srsSync.diffDeletedCards(m2.cards, [m2.cards[0]], 6000);
  assert.equal(Object.keys(del).length, 1);
});

await test('content.js e styles.css possuem Spoiler no PC (só ao pausar) e botão Explicar frase inteira', () => {
  const stylesSrc = fs.readFileSync(new URL('../extension/styles.css', import.meta.url), 'utf8');
  assert.match(contentSrc, /spoilerMode:\s*false/);
  assert.match(contentSrc, /toggleSpoiler/);
  assert.match(contentSrc, /explainCurrentLine/);
  assert.match(contentSrc, /ta-spoiler-on/);
  assert.match(contentSrc, /ta-paused/);
  assert.match(stylesSrc, /\.ta-sub\.ta-dual\.ta-spoiler-on \.ta-tr/);
  assert.match(stylesSrc, /\.ta-sub\.ta-dual\.ta-spoiler-on\.ta-paused \.ta-tr/);
});

await test('splitBatches respeita os limites de itens e bytes do Hub', () => {
  assert.deepEqual(srsSync.splitBatches([]), [[]]);
  const items = Array.from({ length: 1200 }, (_, i) => ({ word: 'w' + i, sentence: 'é'.repeat(600) }));
  const batches = srsSync.splitBatches(items);
  for (const b of batches) {
    assert.ok(b.length <= 500);
    assert.ok(Buffer.byteLength(JSON.stringify({ items: b }), 'utf8') <= 450 * 1024);
  }
  assert.deepEqual(batches.flat(), items);
  assert.equal(srsSync.splitBatches(Array.from({ length: 1001 }, () => ({}))).length, 3);
});

await test('syncWithHub envia em lotes e não altera o baralho se um lote falhar', async () => {
  const cards = Array.from({ length: 700 }, (_, i) => ({ id: 'c' + i, front: 'w' + i, back: 'x', studyLang: 'ja', updatedAt: 1000, createdAt: 900, source: { termo: 'w' + i } }));
  let calls = 0;
  let mutations = 0;
  const res = await srsSync.syncWithHub({
    hubUrl: 'http://127.0.0.1:1',
    storage: { get: async () => ({}), set: async () => {} },
    store: { load: async () => ({ cards }), mutate: async () => { mutations++; } },
    fetchFn: async () => {
      calls++;
      return calls === 1 ? { ok: true, json: async () => ({ ok: true, items: [] }) } : { ok: false, status: 413 };
    },
  });
  assert.equal(calls, 2);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'http_413');
  assert.equal(mutations, 0);
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
