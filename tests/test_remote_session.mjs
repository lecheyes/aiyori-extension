// Hibernação do Service Worker: o estado do controle remoto volta de chrome.storage.session.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const bgSrc = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
async function test(name, fn) {
  try { await fn(); console.log(`✔ ${name}`); }
  catch (err) { bad++; console.error(`✖ ${name}: ${err.stack}`); }
}

const sockets = [];
class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  constructor() { this.readyState = FakeWebSocket.OPEN; this.sent = []; sockets.push(this); }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeWebSocket;
globalThis.AiyoriSRS = {};
globalThis.AiyoriCrCatalog = {};

// Uma "vida" do Service Worker; `session` sobrevive entre elas como no Chrome.
function boot(session, { openTabs = [42] } = {}) {
  const env = { connect: null, woken: [] };
  const noop = { addListener() {} };
  const chrome = {
    runtime: { onMessage: noop, onInstalled: noop, onConnect: { addListener(fn) { env.connect = fn; } }, getURL: (p) => p, sendMessage: async () => ({}) },
    storage: {
      local: { get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: { llmKeys: { groq: 'gsk_SECRETGROQKEY1234567890' } } }), set: async () => {} },
      onChanged: noop,
    },
    webRequest: { onCompleted: noop },
    tabs: {
      onUpdated: noop, onRemoved: noop, onActivated: noop, query: async () => [], create: async () => ({ id: 1 }),
      get: async (id) => { if (!openTabs.includes(id)) throw new Error('No tab'); return { id }; },
      sendMessage: async (id, m) => { env.woken.push([id, m.type]); },
    },
  };
  if (session) {
    chrome.storage.session = {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in session).map((k) => [k, structuredClone(session[k])])),
      set: async (obj) => Object.assign(session, structuredClone(obj)),
      remove: async (keys) => { for (const k of [].concat(keys)) delete session[k]; },
    };
  }
  env.probe = new Function('chrome', `${bgSrc}\nreturn () => ({ hubProtocol, hubFeatures, activeRemoteTabId });`)(chrome);
  env.port = (tabId = 42) => {
    const listeners = [];
    env.connect({
      name: 'aiyori-remote',
      sender: { tab: { id: tabId, url: 'https://www.crunchyroll.com/watch/GE1234/a?token=SIGNED' }, frameId: 0 },
      onMessage: { addListener(fn) { listeners.push(fn); } },
      onDisconnect: { addListener() {} },
      postMessage() {},
    });
    return (msg) => listeners.forEach((fn) => fn(msg));
  };
  return env;
}

const session = {};

async function playEpisode() {
  const env = boot(session);
  await wait(30);
  const send = env.port();
  const ws = sockets.at(-1);
  ws.onopen();
  ws.onmessage({ data: JSON.stringify({ type: 'hello_ack', protocol: 2, features: ['srs_incremental'] }) });
  send({ type: 'remote:meta', title: 'Frieren E1', episodeUrl: 'https://www.crunchyroll.com/watch/GE1234/a?Policy=abc&Signature=xyz' });
  send({ type: 'remote:video', event: 'play', playing: true, currentTime: 30, duration: 1400 });
  send({ type: 'remote:cues', mode: 'full', cues: [{ id: 1, start: 29, end: 31, orig: 'hi', tr: 'oi' }] });
  send({ type: 'remote:subtitle_state', active: true, srcLang: 'en', targetLang: 'pt-BR' });
  send({
    type: 'remote:ext_info',
    tracks: [{ id: 'en-US:captions', label: 'en-US', active: true }],
    cacheHit: true,
    lastError: { code: 'net', message: 'fail https://cdn.example/s.ass?Signature=xyz AIzaSySECRETKEY1234567890', at: 5 },
  });
  await wait(1100);
}

await test('estado mínimo é salvo em storage.session sem chaves nem URLs assinadas', async () => {
  await playEpisode();
  assert.equal(session['remote:state'].activeTabId, 42);
  assert.equal(session['remote:state'].tab.meta.title, 'Frieren E1');
  assert.equal(session['remote:cues'].cues.length, 1);
  assert.equal(/gsk_|AIza|Signature|Policy|token=|llmKeys/.test(JSON.stringify(session)), false);
});

await test('worker reiniciado restaura o estado antes de reconectar ao Hub', async () => {
  const before = sockets.length;
  const env = boot(session);
  await wait(30);
  assert.equal(sockets.length, before + 1);
  assert.equal(env.probe().activeRemoteTabId, 42);
  assert.deepEqual(env.woken, [[42, 'remote:sw_wakeup']]);
  const ws = sockets.at(-1);
  ws.onopen();
  await wait(30);
  const last = (type) => ws.sent.filter((m) => m.type === type).pop();
  assert.equal(last('state_sync').title, 'Frieren E1');
  assert.equal(last('state_sync').currentTime, 30);
  assert.equal(last('cues_sync').episodeId, 'GE1234');
  assert.equal(last('cues_sync').cues[0].tr, 'oi');
  assert.equal(last('subtitle_state').active, true);
  assert.equal(last('ext_state').tracks[0].id, 'en-US:captions');
  assert.equal(last('ext_state').lastError.code, 'net');
});

await test('dados que chegam antes da restauração não são sobrescritos pelos antigos', async () => {
  const env = boot(session);
  const send = env.port();
  send({ type: 'remote:cues', mode: 'full', cues: [{ id: 9, start: 1, end: 2, orig: 'new', tr: 'novo' }] });
  await wait(30);
  const ws = sockets.at(-1);
  ws.onopen();
  await wait(30);
  assert.equal(ws.sent.filter((m) => m.type === 'cues_sync').pop().cues[0].id, 9);
});

await test('aba fechada durante a hibernação não é ressuscitada', async () => {
  const env = boot(session, { openTabs: [] });
  await wait(30);
  assert.equal(env.probe().activeRemoteTabId, null);
});

await test('falas respeitam o teto e mantêm a janela em torno do ponto atual', async () => {
  const store = {};
  const env = boot(store);
  await wait(30);
  const send = env.port();
  send({ type: 'remote:video', event: 'play', playing: true, currentTime: 9000, duration: 20000 });
  send({ type: 'remote:cues', mode: 'full', cues: Array.from({ length: 5000 }, (_, i) => ({ id: i, start: i * 3, end: i * 3 + 2, orig: 'x'.repeat(400), tr: 'y'.repeat(400) })) });
  await wait(1100);
  const { cues } = store['remote:cues'];
  assert.ok(cues.length > 0 && cues.length <= 2000);
  assert.ok(JSON.stringify(cues).length <= 600 * 1024);
  assert.ok(cues[0].end >= 8940 && cues[0].start <= 9000);
});

await test('sem chrome.storage.session o worker segue funcionando só em memória', async () => {
  const env = boot(null);
  await wait(30);
  const send = env.port();
  send({ type: 'remote:video', event: 'play', playing: true, currentTime: 1, duration: 10 });
  await wait(900);
  assert.equal(env.probe().activeRemoteTabId, 42);
});

console.log(bad ? `\n${bad} falha(s)` : '\nok');
process.exit(bad ? 1 : 0);
