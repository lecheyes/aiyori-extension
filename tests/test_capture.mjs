// Higiene da captura de legendas: log sem query assinada e postMessage restrito à origem da página.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bgSrc = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const itSrc = fs.readFileSync(new URL('../extension/interceptor.js', import.meta.url), 'utf8');

let ok = 0;
let bad = 0;
async function test(name, fn) {
  try { await fn(); ok++; console.log(`✔ ${name}`); }
  catch (err) { bad++; console.error(`✖ ${name}: ${err.message}`); }
}

await test('falha ao baixar legenda não registra a query assinada', async () => {
  let onCompleted;
  const noop = { addListener() {} };
  const chrome = {
    runtime: { onMessage: noop, onInstalled: noop, onConnect: noop, getURL: (p) => p, sendMessage: async () => ({}) },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: noop,
    },
    webRequest: { onCompleted: { addListener(fn) { onCompleted = fn; } } },
    tabs: { onUpdated: noop, onRemoved: noop, onActivated: noop, sendMessage: async () => {}, query: async () => [] },
  };
  const logs = [];
  const prevFetch = globalThis.fetch;
  const prevWarn = console.warn;
  globalThis.fetch = async () => { throw new Error('offline'); };
  console.warn = (...a) => logs.push(a.join(' '));
  try {
    new Function('chrome', bgSrc)(chrome);
    await onCompleted({ tabId: 1, statusCode: 200, url: 'https://cdn.exemplo/a.vtt?sig=SEGREDO', responseHeaders: [] });
  } finally {
    globalThis.fetch = prevFetch;
    console.warn = prevWarn;
  }
  assert.ok(logs.some((l) => l.includes('/a.vtt')), 'deve registrar o caminho');
  assert.equal(logs.join('\n').includes('SEGREDO'), false);
});

await test('interceptor.js não usa targetOrigin "*" direto no postMessage', () => {
  assert.equal(/postMessage\([^;]*'\*'\)/.test(itSrc), false);
  assert.equal(/\},\s*'\*'\);/.test(itSrc), false);
});

await test('PAGE_ORIGIN usa a origem efetiva do frame (sandbox → "*")', () => {
  const m = itSrc.match(/const PAGE_ORIGIN = ([^;]+);/);
  assert.ok(m);
  const pick = new Function('window', 'location', `return ${m[1]};`);
  const location = { origin: 'https://static.crunchyroll.com' };
  assert.equal(pick({ origin: 'null' }, location), '*');
  assert.equal(pick({ origin: 'https://static.crunchyroll.com' }, location), 'https://static.crunchyroll.com');
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
