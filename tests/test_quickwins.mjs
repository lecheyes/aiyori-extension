// Quick wins da extensão: <video> em cache, limpeza diária, debounce no popup e LLM por provedor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL(`../extension/${f}`, import.meta.url), 'utf8');
const content = read('content.js');
const popup = read('popup.js');
const bg = read('background.js');

let bad = 0;
async function test(name, fn) {
  try { await fn(); console.log(`✔ ${name}`); }
  catch (err) { bad++; console.error(`✖ ${name}: ${err.stack}`); }
}

// Recorta uma função do fonte contando chaves (a partir da assinatura exata).
function block(src, header) {
  const start = src.indexOf(header);
  assert.notEqual(start, -1, `trecho não encontrado: ${header}`);
  let depth = 0;
  for (let i = start + header.length - 1; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`bloco sem fim: ${header}`);
}

function videoEnv({ light = [], deep = [] } = {}) {
  const env = { light, deep, walks: 0, now: 100000, timers: [], probes: 0 };
  const ctx = {
    Date: { now: () => env.now },
    setTimeout: (fn, ms) => env.timers.push({ fn, ms }),
    scheduleProbe: () => { env.probes++; },
    document: { getElementsByTagName: () => env.light },
    queryAllVideos: () => { env.walks++; return [...env.light, ...env.deep]; },
    routeAllowsPlayer: () => true,
    usableVideo: (v) => v.isConnected && v.w > 0,
    visibleVideo: () => true,
    primePlayerOk: () => true,
  };
  vm.createContext(ctx);
  const decl = content.match(/(let (cachedVideo|probedVideo) = null;|const DEEP_PROBE_COOLDOWN_MS|let lastEmptyProbe)[^\n]*/g) || [];
  vm.runInContext([...decl,
    block(content, 'function pickVideo(list) {'),
    block(content, 'function findVideo() {'),
    block(content, 'function hasVideo() {')].join('\n'), ctx);
  return Object.assign(env, { find: () => ctx.findVideo(), has: () => ctx.hasVideo() });
}
const video = (w = 800) => ({ isConnected: true, w, getBoundingClientRect() { return { width: this.w, height: this.w / 2 }; } });

await test('<video> em shadow root só é procurado de novo depois de desconectar', () => {
  const v = video();
  const env = videoEnv({ deep: [v] });
  for (let i = 0; i < 5; i++) { assert.equal(env.find(), v); }
  assert.equal(env.walks, 1);
  for (let i = 0; i < 5; i++) assert.equal(env.has(), true);
  assert.equal(env.walks, 2);
  v.isConnected = false;
  const next = video();
  env.deep = [next];
  assert.equal(env.find(), next);
  assert.equal(env.has(), true);
});

await test('<video> no DOM comum nunca precisa da varredura completa e o maior continua vencendo', () => {
  const small = video(300);
  const env = videoEnv({ light: [small] });
  assert.equal(env.find(), small);
  assert.equal(env.has(), true);
  const big = video(1200);
  env.light = [small, big];
  assert.equal(env.find(), big);
  assert.equal(env.walks, 0);
});

await test('sem vídeo nenhum a varredura completa continua acontecendo', () => {
  const env = videoEnv();
  assert.equal(env.find(), null);
  assert.equal(env.has(), false);
  assert.equal(env.walks, 2);
});

await test('rajada de mutações sem <video> não repete a varredura completa dentro do cooldown', () => {
  const env = videoEnv();
  for (let i = 0; i < 20; i++) { assert.equal(env.has(), false); env.now += 25; }
  assert.equal(env.walks, 1);
  assert.equal(env.timers.length, 1, 'uma única varredura de arremate agendada');
  env.now += 1000;
  env.timers[0].fn();
  assert.equal(env.probes, 1);
  assert.equal(env.has(), false);
  assert.equal(env.walks, 2);
});

await test('<video> que surge durante o cooldown é detectado na hora', () => {
  const env = videoEnv();
  assert.equal(env.has(), false);
  env.light = [video()];
  assert.equal(env.has(), true);
  assert.equal(env.walks, 1);
});

await test('troca de um <video> em shadow root não espera o cooldown', () => {
  const v = video();
  const env = videoEnv({ deep: [v] });
  assert.equal(env.has(), true);
  v.isConnected = false;
  env.deep = [video()];
  assert.equal(env.has(), true);
});

await test('probeVideo usa a referência em cache', () => {
  assert.match(block(content, 'function probeVideo() {'), /hasVideo\(\)/);
});

await test('limpeza do cache roda no máximo 1 vez a cada 24 h', async () => {
  const data = {};
  let fullReads = 0;
  let now = 1_800_000_000_000;
  const ctx = {
    Date: { now: () => now },
    store: {
      get: async (k) => { if (k === null) { fullReads++; return { ...data }; } return k in data ? { [k]: data[k] } : {}; },
      set: async (o) => { Object.assign(data, o); return true; },
      remove: async () => true,
    },
  };
  vm.createContext(ctx);
  const decl = content.match(/const CACHE_MAX_VIDEOS[^\n]*/)[0];
  vm.runInContext(`${decl}\nasync ${block(content, 'function pruneCache() {')}`, ctx);
  await ctx.pruneCache();
  await ctx.pruneCache();
  assert.equal(fullReads, 1);
  now += 23 * 3600e3;
  await ctx.pruneCache();
  assert.equal(fullReads, 1);
  now += 2 * 3600e3;
  await ctx.pruneCache();
  assert.equal(fullReads, 2);
});

await test('debounce do popup grava uma vez só e o flush grava na hora', async () => {
  const timers = new Map();
  let id = 0;
  const ctx = {
    setTimeout: (fn) => { timers.set(++id, fn); return id; },
    clearTimeout: (t) => timers.delete(t),
  };
  vm.createContext(ctx);
  vm.runInContext(block(popup, 'function debouncedSaver(save, ms) {'), ctx);
  let saves = 0;
  const saver = ctx.debouncedSaver(async () => { saves++; }, 300);
  saver.schedule(); saver.schedule(); saver.schedule();
  assert.equal(saves, 0);
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  assert.equal(saves, 1);
  await saver.flush();
  assert.equal(saves, 1, 'sem pendência o flush não regrava');
  saver.schedule();
  await saver.flush();
  assert.equal(saves, 2);
  assert.equal(timers.size, 0);
});

await test('popup: chave e sliders usam o debounce, com flush ao sair', () => {
  assert.match(popup, /const lazySave = debouncedSaver\(saveSettings, 300\)/);
  const key = popup.slice(popup.indexOf("$('llmApiKey').addEventListener('input'"), popup.indexOf("$('llmApiKey').addEventListener('keydown'"));
  assert.match(key, /lazySave\.schedule\(\)/);
  assert.match(key, /addEventListener\('change', \(\) => lazySave\.flush\(\)\)/);
  const binds = block(popup, 'function bindSettings() {');
  assert.match(binds, /lazySave\.schedule\(\)/);
  assert.match(binds, /lazySave\.flush\(\)/);
  assert.match(popup, /addEventListener\('pagehide', \(\) => lazySave\.flush\(\)\)/);
});

await test('troca de provedor pelo celular preserva modelo e URL personalizados de cada um', async () => {
  let saved = { llmProvider: 'gemini', llmModel: 'meu-gemini', llmBaseUrl: 'https://proxy.exemplo/v1', llmKeys: {} };
  const ctx = {
    PROVIDERS: { gemini: {}, groq: {}, offline: {} },
    getSettings: async () => saved,
    chrome: { storage: { local: { set: async (o) => { saved = o.settings; } } } },
    activeRemoteTabId: null,
    remoteTabs: new Map(),
    remoteSwLastError: null,
    sanitizeExtError: (e) => e,
    sendExtState: async () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${block(bg, 'function switchProvider(current, prov) {')}
    async ${block(bg, 'function handleSetProviderCommand(rawProvider) {')}`, ctx);

  await ctx.handleSetProviderCommand('groq');
  assert.equal(saved.llmProvider, 'groq');
  assert.equal(saved.llmModel, '');
  assert.equal(saved.llmBaseUrl, '');
  saved.llmModel = 'meu-groq';

  await ctx.handleSetProviderCommand('gemini');
  assert.equal(saved.llmModel, 'meu-gemini');
  assert.equal(saved.llmBaseUrl, 'https://proxy.exemplo/v1');

  await ctx.handleSetProviderCommand('gemini');
  assert.equal(saved.llmModel, 'meu-gemini', 'repetir o mesmo provedor não apaga nada');

  await ctx.handleSetProviderCommand('groq');
  assert.equal(saved.llmModel, 'meu-groq');
});

await test('popup usa a mesma troca: guarda o que saiu e restaura o que volta', () => {
  const ctx = { PRESETS: { gemini: { baseUrl: 'https://g', model: 'g-padrao' }, groq: { baseUrl: 'https://q', model: 'q-padrao' }, offline: { baseUrl: '', model: '' } } };
  vm.createContext(ctx);
  vm.runInContext(block(popup, 'function switchProvider(current, prov) {'), ctx);
  const a = ctx.switchProvider({ llmProvider: 'gemini', llmModel: 'meu', llmBaseUrl: 'https://g' }, 'groq');
  assert.equal(a.llmModel, 'q-padrao');
  assert.equal(a.llmByProvider.gemini.model, 'meu');
  assert.equal(a.llmByProvider.gemini.baseUrl, '', 'valor padrão não é congelado');
  const b = ctx.switchProvider(a, 'gemini');
  assert.equal(b.llmModel, 'meu');
  assert.equal(b.llmBaseUrl, 'https://g');
});

if (bad) process.exitCode = 1;
