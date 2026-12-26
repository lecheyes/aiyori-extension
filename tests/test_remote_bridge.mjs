// Testes unitários do pacote de otimização e próximo episódio (remote-bridge.js, content.js e background.js):
// - detecção hasNextEpisode (Vilos + link /watch/ do frame topo)
// - roteamento next_episode: SPA Vilos -> fallback topo -> notice next_episode_unavailable
// - guarda de volume/muted/playbackRate no loadedmetadata sem sobrescrever ajuste manual posterior
// - subtitle_state.status/translatedCount/totalCount e replay no background.js
// - priorização do 1º lote (~18 cues a partir de currentTime)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.join(here, '..', 'extension');

const {
  findNextEpisodeButton,
  findTopNextEpisodeLink,
  createPlaybackPreferenceGuard,
  applyRtcTabFill,
  shouldAcceptCommandSeq,
  createCommandSeqTracker,
  computeSkipIntroTarget,
  createAudioSwitchHandoff,
} = require(path.join(ext, 'remote-bridge.js'));

const contentSrc = fs.readFileSync(path.join(ext, 'content.js'), 'utf8');
const rs = contentSrc.indexOf('/*TA_REMOTE_PURE_START*/');
const re = contentSrc.indexOf('/*TA_REMOTE_PURE_END*/');
assert.ok(rs > 0 && re > rs, 'marcadores TA_REMOTE_PURE_* não encontrados em content.js');
const {
  computeRemoteSubtitleProgressPure,
  splitPriorityTranslationIndicesPure,
  shouldAutoTranslateRemotePure,
} = new Function(`${contentSrc.slice(rs, re)}\nreturn { computeRemoteSubtitleProgressPure, splitPriorityTranslationIndicesPure, shouldAutoTranslateRemotePure };`)();

const bgSrc = fs.readFileSync(path.join(ext, 'background.js'), 'utf8');
const interceptorSrc = fs.readFileSync(path.join(ext, 'interceptor.js'), 'utf8');

let ok = 0;
let bad = 0;

async function test(name, fn) {
  try {
    await fn();
    ok++;
    console.log(`✔ ${name}`);
  } catch (err) {
    bad++;
    console.error(`✖ ${name}: ${err.message}`);
  }
}

function makeFakeDoc(bySelector = {}, buttons = [], links = []) {
  return {
    querySelectorAll(sel) {
      if (bySelector[sel]) return bySelector[sel];
      if (sel === 'button, [role="button"], a[role="button"], a[href*="/watch/"]') return buttons;
      if (sel === 'button, [role="button"], a[role="button"]') return buttons;
      if (sel === 'a[href*="/watch/"]') return links;
      return [];
    },
  };
}

function makeFakeEl({ text = '', aria = '', href = '', parentDataT = '' } = {}) {
  return {
    textContent: text,
    href,
    parentElement: parentDataT ? { getAttribute: (k) => (k === 'data-t' ? parentDataT : null) } : null,
    getAttribute(k) {
      if (k === 'aria-label') return aria;
      if (k === 'href') return href;
      return null;
    },
  };
}

// ---------- 1. detecção de hasNextEpisode ----------
await test('findNextEpisodeButton detecta data-testid e textos PT/EN/ES/JA', () => {
  const byTestId = makeFakeEl({ text: '' });
  const doc1 = makeFakeDoc({ '[data-testid="vilos-next_episode_button"]': [byTestId] });
  assert.equal(findNextEpisodeButton(doc1, () => true), byTestId);

  for (const label of ['Next Episode', 'Up Next', 'Próximo episódio', 'Siguiente episodio', '次のエピソード']) {
    const btn = makeFakeEl({ text: label });
    const doc = makeFakeDoc({}, [btn]);
    assert.equal(findNextEpisodeButton(doc, () => true), btn, `falhou para "${label}"`);
  }

  const byAria = makeFakeEl({ aria: 'Próximo' });
  assert.equal(findNextEpisodeButton(makeFakeDoc({}, [byAria]), () => true), byAria);

  // Degradação segura quando não há botão ou querySelectorAll lança
  assert.equal(findNextEpisodeButton(makeFakeDoc({}, []), () => true), null);
  assert.equal(findNextEpisodeButton({ querySelectorAll() { throw new Error('boom'); } }, () => true), null);
});

await test('findTopNextEpisodeLink encontra link /watch/ diferente do ep atual e ignora domínios inválidos', () => {
  const curUrl = 'https://www.crunchyroll.com/pt-br/watch/G111AAA/ep-1';
  const sameEp = makeFakeEl({ text: 'Próximo episódio', href: '/pt-br/watch/G111AAA/ep-1' });
  const external = makeFakeEl({ text: 'Next Episode', href: 'https://evil.example/watch/G222BBB/ep-2' });
  const validNext = makeFakeEl({ text: 'Próximo episódio', href: '/pt-br/watch/G222BBB/ep-2' });

  const doc = makeFakeDoc({}, [], [sameEp, external, validNext]);
  const hit = findTopNextEpisodeLink(doc, curUrl);
  assert.ok(hit);
  assert.equal(hit.episodeId, 'G222BBB');
  assert.equal(hit.element, validNext);

  // Sem próximo episódio
  assert.equal(findTopNextEpisodeLink(makeFakeDoc({}, [], [sameEp, external]), curUrl), null);
});

await test('findTopNextEpisodeLink detecta heading irmão fora do <a>, ignora card Anterior e trata último ep', () => {
  const curUrl = 'https://www.crunchyroll.com/pt-br/watch/G111AAA/ep-1';

  const makeCard = ({ heading, href, linkText, dataT = '', className = '' }) => {
    const h = { tagName: 'H3', textContent: heading };
    const link = {
      tagName: 'A',
      textContent: linkText,
      href,
      getAttribute: (k) => (k === 'href' ? href : ''),
    };
    const card = {
      tagName: 'DIV',
      className,
      children: [h, link],
      getAttribute: (k) => (k === 'data-t' ? dataT : (k === 'class' ? className : null)),
      querySelectorAll: (sel) => {
        if (sel === 'a[href*="/watch/"]') return [link];
        if (/h1/.test(sel)) return [h];
        return [];
      },
    };
    link.parentElement = card;
    h.parentElement = card;
    return { card, link, heading: h };
  };

  const prevCard = makeCard({
    heading: 'Episódio anterior',
    href: '/pt-br/watch/G000PPP/ep-0',
    linkText: 'E0 - Prólogo',
  });
  const nextCard = makeCard({
    heading: 'Próximo episódio',
    href: '/pt-br/watch/G222BBB/ep-2',
    linkText: 'E2 - Novo Arco',
  });
  const curLink = {
    tagName: 'A',
    textContent: 'E1 - Atual',
    href: '/pt-br/watch/G111AAA/ep-1',
    getAttribute: (k) => (k === 'href' ? '/pt-br/watch/G111AAA/ep-1' : ''),
    parentElement: null,
  };
  const wrapper = {
    tagName: 'SECTION',
    children: [prevCard.card, nextCard.card],
    getAttribute: () => null,
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="/watch/"]') return [prevCard.link, nextCard.link];
      if (/h1/.test(sel)) return [prevCard.heading, nextCard.heading];
      return [];
    },
  };
  prevCard.card.parentElement = wrapper;
  nextCard.card.parentElement = wrapper;

  // Card de Próximo episódio ao lado do card de Episódio anterior -> escolhe G222BBB
  const docWithBoth = makeFakeDoc({}, [], [prevCard.link, curLink, nextCard.link]);
  const hit = findTopNextEpisodeLink(docWithBoth, curUrl);
  assert.ok(hit);
  assert.equal(hit.episodeId, 'G222BBB');
  assert.equal(hit.element, nextCard.link);

  // Heading em previousElementSibling imediatamente antes do wrapper do <a>
  const sibHeading = { tagName: 'SPAN', textContent: 'Up Next' };
  const sibLink = {
    tagName: 'A',
    textContent: 'E3 - Final',
    href: '/pt-br/watch/G333CCC/ep-3',
    getAttribute: (k) => (k === 'href' ? '/pt-br/watch/G333CCC/ep-3' : ''),
  };
  const sibWrap = {
    tagName: 'DIV',
    previousElementSibling: sibHeading,
    children: [sibLink],
    getAttribute: () => null,
    querySelectorAll: (sel) => (sel === 'a[href*="/watch/"]' ? [sibLink] : []),
  };
  sibLink.parentElement = sibWrap;
  const sibHit = findTopNextEpisodeLink(makeFakeDoc({}, [], [sibLink]), curUrl);
  assert.ok(sibHit);
  assert.equal(sibHit.episodeId, 'G333CCC');

  // Último episódio: apenas card Anterior + link do episódio atual -> null
  assert.equal(findTopNextEpisodeLink(makeFakeDoc({}, [], [prevCard.link, curLink]), curUrl), null);
});

await test('findNextEpisodeButton detecta botão Vilos oculto mas ignora disabled/aria-disabled', () => {
  const hiddenBtn = {
    isConnected: true,
    disabled: false,
    textContent: '',
    getAttribute: (k) => (k === 'aria-label' ? 'Next Episode' : ''),
  };
  const disabledBtn = {
    isConnected: true,
    disabled: true,
    textContent: 'Next Episode',
    getAttribute: () => '',
  };
  const ariaDisabledBtn = {
    isConnected: true,
    disabled: false,
    textContent: 'Próximo episódio',
    getAttribute: (k) => (k === 'aria-disabled' ? 'true' : ''),
  };

  const docHidden = makeFakeDoc({ '[data-testid="vilos-next_episode_button"]': [hiddenBtn] });
  assert.equal(findNextEpisodeButton(docHidden, () => false), hiddenBtn);

  const docDisabled = makeFakeDoc({ '[data-testid="vilos-next_episode_button"]': [disabledBtn, ariaDisabledBtn] }, [disabledBtn, ariaDisabledBtn]);
  assert.equal(findNextEpisodeButton(docDisabled, () => true), null);
});

// ---------- 2. guarda de volume/muted/playbackRate ----------
await test('createPlaybackPreferenceGuard reaplica no loadedmetadata e respeita ajuste manual após transição', () => {
  let now = 1000;
  const guard = createPlaybackPreferenceGuard({ now: () => now, guardMs: 2500 });

  guard.recordRemoteVolume(0.1, false);
  guard.recordRemoteRate(1.25);

  // Troca de episódio: Vilos reseta volume para 1.0 e rate para 1.0
  const ep2 = { volume: 1, muted: false, playbackRate: 1 };
  guard.markEpisodeTransition();

  // Evento volumechange ruidoso durante a janela de transição é ignorado
  now = 1500;
  assert.equal(guard.onManualMediaChange(ep2), false);
  assert.equal(guard.getPreferences().desiredVolume, 0.1);

  // loadedmetadata reaplica os valores salvos
  now = 2000;
  assert.equal(guard.reapplyOnLoadedMetadata(ep2, 'EP2|src2|1440'), true);
  assert.equal(ep2.volume, 0.1);
  assert.equal(ep2.muted, false);
  assert.equal(ep2.playbackRate, 1.25);

  // Ajuste manual estável no PC fora da janela de transição vira a nova preferência
  now = 10000;
  ep2.volume = 0.65;
  ep2.muted = true;
  ep2.playbackRate = 1.5;
  assert.equal(guard.onManualMediaChange(ep2), true);
  assert.deepEqual(guard.getPreferences(), { desiredVolume: 0.65, desiredMuted: true, desiredRate: 1.5 });

  // No episódio seguinte, a nova preferência manual é preservada/reaplicada
  const ep3 = { volume: 1, muted: false, playbackRate: 1 };
  guard.markEpisodeTransition();
  assert.equal(guard.reapplyOnLoadedMetadata(ep3, 'EP3|src3|1440'), true);
  assert.equal(ep3.volume, 0.65);
  assert.equal(ep3.muted, true);
  assert.equal(ep3.playbackRate, 1.5);
});

// ---------- 3. status / contagens de subtitle_state ----------
await test('computeRemoteSubtitleProgressPure retorna waiting_track, translating e ready corretamente', () => {
  assert.deepEqual(
    computeRemoteSubtitleProgressPure({ activeCount: 0, translating: false, translatedCount: 0, totalCount: 0 }),
    { status: 'waiting_track', translatedCount: 0, totalCount: 0 }
  );
  assert.deepEqual(
    computeRemoteSubtitleProgressPure({ activeCount: 0, translating: true, translatedCount: 45, totalCount: 120 }),
    { status: 'translating', translatedCount: 45, totalCount: 120 }
  );
  assert.deepEqual(
    computeRemoteSubtitleProgressPure({ activeCount: 0, translating: true, translatedCount: 200, totalCount: 120 }),
    { status: 'translating', translatedCount: 120, totalCount: 120 }
  );
  assert.deepEqual(
    computeRemoteSubtitleProgressPure({ activeCount: 120, translating: false, translatedCount: 0, totalCount: 120 }),
    { status: 'ready', translatedCount: 120, totalCount: 120 }
  );
});

// ---------- 4. priorização do 1º lote ----------
await test('splitPriorityTranslationIndicesPure prioriza ~18 cues a partir de currentTime sem duplicar', () => {
  const baseCues = Array.from({ length: 60 }, (_, i) => ({
    id: i,
    start: i * 5,
    end: i * 5 + 4,
    orig: `Line ${i}`,
  }));
  const norm = (s) => String(s || '').trim().toLowerCase();
  const uniq = baseCues.map((c) => norm(c.orig));

  // Em currentTime = 0, prioriza 0..17
  const r0 = splitPriorityTranslationIndicesPure(baseCues, uniq, norm, 0, 18);
  assert.equal(r0.priorityIndices.length, 18);
  assert.equal(r0.priorityIndices[0], 0);
  assert.equal(r0.priorityIndices[17], 17);
  assert.equal(r0.restIndices.length, 42);
  assert.equal(new Set([...r0.priorityIndices, ...r0.restIndices]).size, 60);

  // No meio do episódio (currentTime = 152 -> cue ~30), prioriza a partir de 30..47
  const rMid = splitPriorityTranslationIndicesPure(baseCues, uniq, norm, 152, 18);
  assert.equal(rMid.priorityIndices.length, 18);
  assert.equal(rMid.priorityIndices[0], 30);
  assert.equal(rMid.priorityIndices[17], 47);
  assert.equal(rMid.restIndices.length, 42);
  assert.equal(new Set([...rMid.priorityIndices, ...rMid.restIndices]).size, 60);
});

// ---------- 5. roteamento next_episode e replay no background.js ----------
await test('background.js roteia next_episode (Vilos -> fallback topo -> notice) e faz replay de status/hasNextEpisode', async () => {
  let connectHandler = null;
  let storageChangedHandler = null;
  const wsInstances = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      wsInstances.push(this);
    }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() {
      this.readyState = 3;
      if (this.onclose) this.onclose();
    }
  }

  const fakeChrome = {
    runtime: {
      onMessage: { addListener() {} },
      onInstalled: { addListener() {} },
      onConnect: { addListener(fn) { connectHandler = fn; } },
      getURL: (p) => p,
      sendMessage: async () => ({}),
    },
    storage: {
      local: {
        get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: {} }),
        set: async () => {},
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener(fn) { storageChangedHandler = fn; } },
    },
    webRequest: { onCompleted: { addListener() {} } },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      onActivated: { addListener() {} },
      sendMessage: async () => {},
      create: async () => {},
    },
  };

  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  try {
    new Function('chrome', bgSrc)(fakeChrome);
    await new Promise((r) => setTimeout(r, 20));

    // Simula frame 0 (topo) e frame 1 (iframe Vilos)
    const makePort = (tabId, frameId, url) => {
      const listeners = [];
      const posted = [];
      return {
        name: 'aiyori-remote',
        sender: { tab: { id: tabId, url }, frameId },
        posted,
        onMessage: { addListener(fn) { listeners.push(fn); } },
        onDisconnect: { addListener() {} },
        postMessage(m) { posted.push(m); },
        emit(m) { for (const fn of listeners) fn(m); },
      };
    };

    const topPort = makePort(7, 0, 'https://www.crunchyroll.com/watch/G111AAA/ep-1');
    const vidPort = makePort(7, 1, 'https://static.crunchyroll.com/vilos-v2/web/vilos/player.html');
    connectHandler(topPort);
    connectHandler(vidPort);
    await new Promise((r) => setTimeout(r, 20));

    const ws1 = wsInstances[wsInstances.length - 1];
    assert.ok(ws1);
    ws1.onopen();

    // Frame topo informa hasNextEpisode: true, iframe informa false -> state_sync agrega true
    topPort.emit({
      type: 'remote:meta',
      title: 'Show — Ep 1',
      episodeUrl: 'https://www.crunchyroll.com/watch/G111AAA/ep-1',
      isWatch: true,
      hasNextEpisode: true,
      nextEpisodeUrl: 'https://www.crunchyroll.com/watch/G222BBB/ep-2',
    });
    vidPort.emit({
      type: 'remote:video',
      event: 'play',
      playing: true,
      currentTime: 10,
      duration: 1400,
      playbackRate: 1,
      volume: 0.2,
      muted: false,
      hasSkipButton: false,
      hasNextEpisode: false,
      lastCommandSeq: 1,
    });
    const lastState = ws1.sent.filter((m) => m.type === 'state_sync').pop();
    assert.equal(lastState.hasNextEpisode, true);

    // Emite subtitle_state com status/translatedCount/totalCount
    vidPort.emit({
      type: 'remote:subtitle_state',
      episodeId: 'G111AAA',
      active: false,
      studentMode: false,
      swapEmphasis: false,
      srcLang: 'en',
      targetLang: 'pt-BR',
      offset: 0,
      status: 'translating',
      translatedCount: 18,
      totalCount: 120,
    });
    const lastSub = ws1.sent.filter((m) => m.type === 'subtitle_state').pop();
    assert.equal(lastSub.status, 'translating');
    assert.equal(lastSub.translatedCount, 18);
    assert.equal(lastSub.totalCount, 120);

    // Comando next_episode vai primeiro ao iframe Vilos
    ws1.onmessage({ data: JSON.stringify({ type: 'command', seq: 9, action: 'next_episode' }) });
    assert.deepEqual(vidPort.posted.pop(), { type: 'remote:command', seq: 9, action: 'next_episode', value: undefined });

    // Se iframe não tiver botão, pede fallback ao frame topo
    vidPort.emit({ type: 'remote:next_episode_fallback', seq: 9 });
    assert.deepEqual(topPort.posted.pop(), { type: 'remote:next_episode_top', seq: 9 });

    // Se frame topo também falhar, emite notice next_episode_unavailable
    topPort.emit({ type: 'remote:next_episode_result', ok: false, seq: 9 });
    const notice = ws1.sent.filter((m) => m.type === 'notice').pop();
    assert.equal(notice.code, 'next_episode_unavailable');

    // Reconexão ao Hub faz replay de state_sync.hasNextEpisode e subtitle_state.status/contagens
    storageChangedHandler({ remotePort: { newValue: 18771 } }, 'local');
    const ws2 = wsInstances[wsInstances.length - 1];
    assert.notEqual(ws2, ws1);
    ws2.onopen();
    const reState = ws2.sent.find((m) => m.type === 'state_sync');
    const reSub = ws2.sent.find((m) => m.type === 'subtitle_state');
    assert.equal(reState.hasNextEpisode, true);
    assert.equal(reSub.status, 'translating');
    assert.equal(reSub.translatedCount, 18);
    assert.equal(reSub.totalCount, 120);

    // Hidratação tardia com vídeo pausado: troca de ep zera hasNextEpisode; meta posterior reenvia true imediatamente
    topPort.emit({
      type: 'remote:meta',
      title: 'Show — Ep 2',
      episodeUrl: 'https://www.crunchyroll.com/watch/G222BBB/ep-2',
      isWatch: true,
      hasNextEpisode: false,
      nextEpisodeUrl: '',
    });
    vidPort.emit({
      type: 'remote:video',
      event: 'pause',
      playing: false,
      currentTime: 0,
      duration: 1400,
      playbackRate: 1,
      volume: 0.2,
      muted: false,
      hasSkipButton: false,
      hasNextEpisode: false,
      lastCommandSeq: 9,
    });
    const beforeHydration = ws2.sent.filter((m) => m.type === 'state_sync').pop();
    assert.equal(beforeHydration.playing, false);
    assert.equal(beforeHydration.hasNextEpisode, false);

    topPort.emit({
      type: 'remote:meta',
      title: 'Show — Ep 2',
      episodeUrl: 'https://www.crunchyroll.com/watch/G222BBB/ep-2',
      isWatch: true,
      hasNextEpisode: true,
      nextEpisodeUrl: 'https://www.crunchyroll.com/watch/G333CCC/ep-3',
    });
    const afterHydration = ws2.sent.filter((m) => m.type === 'state_sync').pop();
    assert.equal(afterHydration.playing, false);
    assert.equal(afterHydration.hasNextEpisode, true);
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
  }
});

// ---------- 6. auto-tradução remota inicial e após reload limpo ----------
await test('shouldAutoTranslateRemotePure ativa no remoteActive/crAutoPending e respeita guardas', () => {
  const base = {
    overlayEnabled: true,
    overlayHidden: false,
    suppressed: false,
    busy: false,
    hasActiveCues: false,
    mediaWait: false,
    hasTrack: true,
    attemptedThisSession: false,
    remoteActive: true,
    crAutoPending: false,
  };
  assert.equal(shouldAutoTranslateRemotePure(base), true);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, remoteActive: false, crAutoPending: true }), true);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, remoteActive: false, crAutoPending: false }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, overlayEnabled: false }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, overlayHidden: true }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, suppressed: true }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, busy: true }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, hasActiveCues: true }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, mediaWait: true }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, hasTrack: false }), false);
  assert.equal(shouldAutoTranslateRemotePure({ ...base, attemptedThisSession: true }), false);
});

// ---------- 7. serialização de storeAndBroadcast contra race condition ----------
await test('background.js preserva capturas concorrentes en-US e pt-BR via lock por aba', async () => {
  let messageHandler = null;
  const sessionData = {};
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const fakeChrome = {
    runtime: {
      onMessage: { addListener(fn) { messageHandler = fn; } },
      onInstalled: { addListener() {} },
      onConnect: { addListener() {} },
      getURL: (p) => p,
      sendMessage: async () => ({}),
    },
    storage: {
      local: { get: async () => ({ remoteEnabled: false, settings: {} }), set: async () => {} },
      session: {
        async get(key) {
          await delay(key === 'subs:99' ? 15 : 1);
          return key in sessionData ? { [key]: structuredClone(sessionData[key]) } : {};
        },
        async set(obj) {
          await delay(10);
          for (const [k, v] of Object.entries(obj)) sessionData[k] = structuredClone(v);
        },
        async remove(key) { delete sessionData[key]; },
      },
      onChanged: { addListener() {} },
    },
    webRequest: { onCompleted: { addListener() {} } },
    tabs: {
      get: async () => ({ url: 'https://www.crunchyroll.com/pt-br/watch/GE999JAJP/ep' }),
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      onActivated: { addListener() {} },
      sendMessage: async () => {},
      create: async () => {},
    },
  };
  const prevSrs = globalThis.AiyoriSRS;
  globalThis.AiyoriSRS = {};
  try {
    new Function('chrome', bgSrc)(fakeChrome);
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello world\n';
    const sendCap = (url, lang) => new Promise((resolve) => {
      messageHandler(
        { type: 'ANIME_SUB_CAPTURED', url, body: vtt, lang, source: 'play-api' },
        { tab: { id: 99, url: 'https://www.crunchyroll.com/pt-br/watch/GE999JAJP/ep' } },
        resolve,
      );
    });
    const [r1, r2] = await Promise.all([
      sendCap('https://cdn.example/subtitles/enus/subtitle.vtt', 'en-US'),
      sendCap('https://cdn.example/subtitles/ptbr/subtitle.vtt', 'pt-BR'),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    const saved = sessionData['subs:99'] || [];
    assert.equal(saved.length, 2, `esperava 2 faixas, obteve ${saved.length}`);
    assert.deepEqual(saved.map((x) => x.lang).sort(), ['en-US', 'pt-BR']);
  } finally {
    globalThis.AiyoriSRS = prevSrs;
  }
});

// ---------- 8. interceptor.js coleta subtitles + captions e ignora none/"://" ----------
await test('interceptor.js coleta subtitles e captions do mesmo idioma e ignora entrada none ("://")', async () => {
  const cStart = interceptorSrc.indexOf('function collectSubs(');
  const cEnd = interceptorSrc.indexOf('function maybePlayApi(');
  assert.ok(cStart > 0 && cEnd > cStart, 'collectSubs/handlePlayJson não encontrados em interceptor.js');
  const fetched = [];
  const fn = new Function(
    'LANG_PRIORITY',
    'fetchSub',
    `${interceptorSrc.slice(cStart, cEnd)}\nreturn { collectSubs, handlePlayJson };`
  );
  const { collectSubs, handlePlayJson } = fn(
    ['pt-BR', 'en-US', 'en', 'es-419', 'es'],
    (url, lang, source) => fetched.push({ url, lang, source }),
  );
  const playPayload = {
    subtitles: {
      'en-US': { locale: 'en-US', format: 'ass', url: 'https://cdn.example/subtitles/enus/subtitle.ass' },
      none: { locale: 'none', format: null, url: '://' },
    },
    captions: {
      'en-US': { locale: 'en-US', format: 'vtt', url: 'https://cdn.example/captions/enus/caption.vtt' },
    },
  };
  const collected = [];
  collectSubs(playPayload, collected);
  assert.equal(collected.length, 2);
  assert.ok(collected.every((x) => x.lang === 'en-US'));
  handlePlayJson(playPayload);
  assert.deepEqual(
    fetched.map((x) => x.url),
    [
      'https://cdn.example/subtitles/enus/subtitle.ass',
      'https://cdn.example/captions/enus/caption.vtt',
    ],
  );
});

// ---------- 9. persistência sessionStorage em createPlaybackPreferenceGuard e tab-fill ----------
await test('createPlaybackPreferenceGuard persiste playbackRate/volume/muted em sessionStorage após reload de next_episode', () => {
  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  let now = 1000;
  const g1 = createPlaybackPreferenceGuard({ storage: fakeStorage, now: () => now, guardMs: 2500 });
  g1.recordRemoteVolume(0.4, false);
  g1.recordRemoteRate(1.25);

  // Simula reload completo causado pelo next_episode da Crunchyroll (nova instância lendo o mesmo sessionStorage)
  now = 5000;
  const g2 = createPlaybackPreferenceGuard({ storage: fakeStorage, now: () => now, guardMs: 2500 });
  const ep2Video = { volume: 1, muted: true, playbackRate: 1 };
  assert.equal(g2.reapplyOnLoadedMetadata(ep2Video, 'EP2|src2|1375'), true);
  assert.equal(ep2Video.volume, 0.4);
  assert.equal(ep2Video.muted, false);
  assert.equal(ep2Video.playbackRate, 1.25);

  g2.reset();
  assert.equal(fakeStorage.getItem('aiyori-remote-playback-prefs'), null);
});

await test('reapplyIfInTransition restaura playbackRate quando player reseta para 1 após playing', () => {
  let now = 2000;
  const g = createPlaybackPreferenceGuard({ storage: null, now: () => now, guardMs: 2500 });
  g.recordRemoteVolume(0.4, false);
  g.recordRemoteRate(1.25);
  const v = { volume: 1, muted: false, playbackRate: 1 };
  g.markEpisodeTransition();
  now = 2200;
  assert.equal(g.reapplyOnLoadedMetadata(v, 'EP2|src|1375'), true);
  assert.equal(v.playbackRate, 1.25);

  // Bitmovin reseta playbackRate para 1 logo após playing (ainda dentro de transitionUntil)
  now = 2994;
  v.playbackRate = 1;
  assert.equal(g.onManualMediaChange(v), false);
  assert.equal(g.reapplyIfInTransition(v), true);
  assert.equal(v.playbackRate, 1.25);

  // Após expirar a janela de transição, mudança manual vence e não é revertida
  now = 9000;
  v.playbackRate = 1.5;
  assert.equal(g.onManualMediaChange(v), true);
  assert.equal(g.reapplyIfInTransition(v), false);
  assert.equal(v.playbackRate, 1.5);
});

await test('applyRtcTabFill aplica e remove classes no player Bitmovin e no html', () => {
  const makeClassList = () => {
    const s = new Set();
    return {
      add: (c) => s.add(c),
      remove: (c) => s.delete(c),
      contains: (c) => s.has(c),
    };
  };
  const htmlEl = { classList: makeClassList() };
  const bmEl = { classList: makeClassList() };
  const videoEl = {
    parentElement: bmEl,
    closest: (sel) => (sel === '.bitmovinplayer-container' ? bmEl : null),
  };
  const doc = {
    documentElement: htmlEl,
    body: {},
    querySelectorAll: (sel) => (sel === '.aiyori-rtc-player-fill' && bmEl.classList.contains('aiyori-rtc-player-fill') ? [bmEl] : []),
  };
  assert.equal(applyRtcTabFill(true, doc, videoEl), true);
  assert.equal(htmlEl.classList.contains('aiyori-rtc-tabfill'), true);
  assert.equal(bmEl.classList.contains('aiyori-rtc-player-fill'), true);

  assert.equal(applyRtcTabFill(false, doc, videoEl), false);
  assert.equal(htmlEl.classList.contains('aiyori-rtc-tabfill'), false);
  assert.equal(bmEl.classList.contains('aiyori-rtc-player-fill'), false);
});

// ---------- 10. cr_request / cr_response e open_episode no background.js ----------
await test('background.js roteia cr_request/cr_response e valida open_episode (reuso tabId / create / allowlist)', async () => {
  let connectHandler = null;
  const wsInstances = [];
  const updatedCalls = [];
  const createdCalls = [];
  let queriedTabs = [];
  const catCalls = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      wsInstances.push(this);
    }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() {
      this.readyState = 3;
      if (this.onclose) this.onclose();
    }
  }

  const fakeChrome = {
    runtime: {
      onMessage: { addListener() {} },
      onInstalled: { addListener() {} },
      onConnect: { addListener(fn) { connectHandler = fn; } },
      getURL: (p) => p,
      sendMessage: async () => ({}),
    },
    storage: {
      local: {
        get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: {} }),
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
      query: async () => queriedTabs,
      update: async (tabId, opts) => { updatedCalls.push({ tabId, opts }); },
      create: async (opts) => { createdCalls.push(opts); return { id: 99 }; },
    },
  };

  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  const prevCat = globalThis.AiyoriCrCatalog;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  globalThis.AiyoriCrCatalog = {
    isValidCrWatchUrl: (u) => /^https:\/\/www\.crunchyroll\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?watch\/[A-Za-z0-9]{4,32}(?:\/[A-Za-z0-9._-]+)?$/.test(String(u || '')),
    handleRequest: async (op, params) => {
      catCalls.push({ op, params });
      return { ok: true, data: { items: [{ id: 'GE1111' }] }, error: '' };
    },
  };
  try {
    const bgWithExpose = `${bgSrc}\n;return { setRtcCaptured: (tid, streaming) => { rtcCapturedTabId = tid; rtcState.streaming = streaming; }, connectWs: () => connectRemoteWs(), getWs: () => remoteWs };`;
    const api = new Function('chrome', bgWithExpose)(fakeChrome);
    await new Promise((r) => setTimeout(r, 20));
    api.connectWs();
    const ws = wsInstances[wsInstances.length - 1];
    assert.ok(ws);
    ws.onopen();

    // 1. cr_request sem aba aberta funciona e preserva controllerId / reqId
    ws.onmessage({ data: JSON.stringify({ type: 'cr_request', controllerId: 'ctl-1', reqId: 'req-42', op: 'continue_watching', params: {} }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(catCalls.length, 1);
    const crResp = ws.sent.find((m) => m.type === 'cr_response');
    assert.deepEqual(crResp, {
      type: 'cr_response',
      controllerId: 'ctl-1',
      reqId: 'req-42',
      ok: true,
      data: { items: [{ id: 'GE1111' }] },
      error: '',
    });

    // 2. open_episode com URL inválida é rejeitado e emite notice
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 1, action: 'open_episode', value: { url: 'javascript:alert(1)' } }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(updatedCalls.length, 0);
    assert.equal(createdCalls.length, 0);
    assert.ok(ws.sent.some((m) => m.type === 'notice' && m.code === 'invalid_episode_url'));

    // 3. open_episode sem nenhuma aba Crunchyroll cria uma nova aba
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 2, action: 'open_episode', value: { url: 'https://www.crunchyroll.com/watch/GE00384155JAJP/ep-1' } }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(createdCalls.length, 1);
    assert.equal(createdCalls[0].url, 'https://www.crunchyroll.com/watch/GE00384155JAJP/ep-1');

    // 4. open_episode com aba remota ativa reutiliza a mesma tabId
    const topPort = {
      name: 'aiyori-remote',
      sender: { tab: { id: 12, url: 'https://www.crunchyroll.com/watch/GE0001/a' }, frameId: 0 },
      onMessage: { addListener() {} },
      onDisconnect: { addListener() {} },
      postMessage() {},
    };
    connectHandler(topPort);
    await new Promise((r) => setTimeout(r, 20));
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 3, action: 'open_episode', value: { url: 'https://www.crunchyroll.com/watch/GE00384156JAJP/ep-2' } }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(updatedCalls.length, 1);
    assert.equal(updatedCalls[0].tabId, 12);

    // 5. open_episode durante stream ativo prioriza rtcCapturedTabId sem encerrar stream
    api.setRtcCaptured(77, true);
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 4, action: 'open_episode', value: { url: 'https://www.crunchyroll.com/pt-br/watch/GE00384157JAJP/ep-3' } }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(updatedCalls.length, 2);
    assert.equal(updatedCalls[1].tabId, 77);
    assert.equal(updatedCalls[1].opts.url, 'https://www.crunchyroll.com/pt-br/watch/GE00384157JAJP/ep-3');
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
    globalThis.AiyoriCrCatalog = prevCat;
  }
});

// ---------- Protocolo v2: hello / hello_ack ----------
await test('background.js envia hello v2 ao abrir e negocia o hello_ack (fallback protocolo 1)', async () => {
  const wsInstances = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() { this.readyState = FakeWebSocket.OPEN; this.sent = []; wsInstances.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() { this.readyState = 3; }
  }
  const noop = { addListener() {} };
  let alarmHandler = null;
  const fakeChrome = {
    runtime: {
      onMessage: noop, onInstalled: noop, onConnect: noop,
      getURL: (p) => p, getManifest: () => ({ version: '9.8.7' }), sendMessage: async () => ({}),
    },
    alarms: { create() {}, clear() {}, onAlarm: { addListener(fn) { alarmHandler = fn; } } },
    storage: {
      local: {
        get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: { llmKeys: { groq: 'gsk_SECRETGROQKEY1234567890' } } }),
        set: async () => {},
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: noop,
    },
    webRequest: { onCompleted: noop },
    tabs: { onUpdated: noop, onRemoved: noop, onActivated: noop, sendMessage: async () => {}, query: async () => [], create: async () => ({ id: 1 }) },
  };
  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  const prevCat = globalThis.AiyoriCrCatalog;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  globalThis.AiyoriCrCatalog = {};
  try {
    const probe = new Function('chrome', `${bgSrc}\nreturn () => ({ hubProtocol, hubFeatures });`)(fakeChrome);
    await new Promise((r) => setTimeout(r, 25));
    alarmHandler({ name: 'aiyori-remote-keepalive' });
    await new Promise((r) => setTimeout(r, 25));
    const ws = wsInstances[wsInstances.length - 1];
    ws.sent.length = 0; // antes do open real nada teria sido enviado
    ws.onopen();
    await new Promise((r) => setTimeout(r, 25));

    const hello = ws.sent[0];
    assert.equal(hello.type, 'hello');
    assert.equal(hello.protocol, 2);
    assert.equal(hello.client, 'aiyori-extension');
    assert.equal(hello.version, '9.8.7');
    assert.ok(hello.capabilities.actions.includes('set_target_lang'));
    assert.deepEqual(hello.capabilities.providers, ['gemini', 'groq', 'openrouter', 'xai', 'offline']);
    assert.equal(hello.capabilities.target_langs.length, 10);
    assert.deepEqual(hello.capabilities.features, ['cues_sync', 'subtitle_state', 'rtc', 'cr_catalog', 'srs_sync']);
    assert.equal(/gsk_|llmKeys|apiKey/.test(JSON.stringify(hello)), false);

    // Hub antigo (sem hello_ack) = protocolo 1
    assert.deepEqual(probe(), { hubProtocol: 1, hubFeatures: [] });

    ws.onmessage({ data: JSON.stringify({ type: 'hello_ack', protocol: 2, hub_version: '3.1.0', features: ['srs_incremental', 7] }) });
    assert.deepEqual(probe(), { hubProtocol: 2, hubFeatures: ['srs_incremental'] });

    // Reconexão volta ao padrão até novo ack
    ws.onclose({ code: 1000, reason: 'replaced' }); // sem timer de reconexão sobrando
    assert.deepEqual(probe(), { hubProtocol: 1, hubFeatures: [] });
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
    globalThis.AiyoriCrCatalog = prevCat;
  }
});

// ---------- 11. Etapa 2: chrome.alarms keepalive, ext_state sanitizado e 4 novos comandos ----------
await test('background.js keepalive chrome.alarms, ext_state sanitizado e comandos retranslate/clear_sub_cache/set_provider/select_track', async () => {
  let connectHandler = null;
  let storageChangedHandler = null;
  let alarmHandler = null;
  const alarmsCreated = [];
  const alarmsCleared = [];
  const wsInstances = [];
  let savedSettings = {
    llmProvider: 'gemini',
    llmModel: 'gemini-3.5-flash-lite',
    llmKeys: {
      gemini: 'AIzaSySECRETKEY1234567890',
      groq: 'gsk_SECRETGROQKEY1234567890',
      openrouter: 'sk-SECRETORKEY1234567890',
    },
  };

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      wsInstances.push(this);
    }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() {
      this.readyState = 3;
      if (this.onclose) this.onclose();
    }
  }

  const fakeChrome = {
    runtime: {
      onMessage: { addListener() {} },
      onInstalled: { addListener() {} },
      onConnect: { addListener(fn) { connectHandler = fn; } },
      getURL: (p) => p,
      sendMessage: async () => ({}),
    },
    alarms: {
      create: (name, opts) => alarmsCreated.push({ name, opts }),
      clear: (name) => alarmsCleared.push(name),
      onAlarm: { addListener(fn) { alarmHandler = fn; } },
    },
    storage: {
      local: {
        get: async (k) => {
          if (k === 'settings') return { settings: savedSettings };
          return { remoteEnabled: true, remotePort: 18770, settings: savedSettings };
        },
        set: async (obj) => {
          if (obj && obj.settings) savedSettings = obj.settings;
        },
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener(fn) { storageChangedHandler = fn; } },
    },
    webRequest: { onCompleted: { addListener() {} } },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      onActivated: { addListener() {} },
      sendMessage: async () => {},
      query: async () => [],
      create: async () => ({ id: 1 }),
    },
  };

  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  const prevCat = globalThis.AiyoriCrCatalog;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  globalThis.AiyoriCrCatalog = {};
  try {
    new Function('chrome', bgSrc)(fakeChrome);
    await new Promise((r) => setTimeout(r, 25));

    // 1. Keepalive criado com remoteEnabled === true
    assert.ok(alarmsCreated.some((a) => a.name === 'aiyori-remote-keepalive' && a.opts.periodInMinutes === 0.5));

    // 2. Disparo do alarme abre WS se fechado e envia ping quando aberto
    alarmHandler({ name: 'aiyori-remote-keepalive' });
    await new Promise((r) => setTimeout(r, 25));
    const ws = wsInstances[wsInstances.length - 1];
    assert.ok(ws);
    ws.onopen();
    await new Promise((r) => setTimeout(r, 25));

    alarmHandler({ name: 'aiyori-remote-keepalive' });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(ws.sent.some((m) => m.type === 'ping'));

    // 3. ext_state inicial sanitizado (zero chaves vazadas)
    const ext0 = ws.sent.filter((m) => m.type === 'ext_state').pop();
    assert.ok(ext0);
    assert.equal(ext0.provider, 'gemini');
    assert.equal(ext0.keepalive, true);
    assert.ok(ext0.providers.some((p) => p.id === 'gemini' && p.configured === true));
    assert.ok(ext0.providers.some((p) => p.id === 'xai' && p.configured === false));
    assert.equal(/AIza|gsk_|sk-|llmKeys|apiKey/i.test(JSON.stringify(ext0)), false);

    // 4. Conecta aba e envia remote:ext_info com segredo no lastError -> sanitizado
    const posted = [];
    const listeners = [];
    const topPort = {
      name: 'aiyori-remote',
      sender: { tab: { id: 42, url: 'https://www.crunchyroll.com/watch/GE1234/a' }, frameId: 0 },
      onMessage: { addListener(fn) { listeners.push(fn); } },
      onDisconnect: { addListener() {} },
      postMessage(m) { posted.push(m); },
    };
    connectHandler(topPort);
    for (const fn of listeners) {
      fn({
        type: 'remote:ext_info',
        tracks: [{ id: 'en-US:captions', lang: 'en-US', kind: 'captions', label: 'en-US (captions)', active: true }],
        cacheHit: true,
        lastError: { code: 'bad_key', message: 'Invalid key AIzaSySECRETKEY1234567890', at: 12345 },
      });
    }
    await new Promise((r) => setTimeout(r, 25));
    const ext1 = ws.sent.filter((m) => m.type === 'ext_state').pop();
    assert.equal(ext1.cacheHit, true);
    assert.equal(ext1.tracks.length, 1);
    assert.equal(ext1.tracks[0].id, 'en-US:captions');
    assert.equal(ext1.lastError.code, 'bad_key');
    assert.equal(ext1.lastError.message.includes('AIza'), false);
    assert.equal(ext1.lastError.message.includes('[redacted]'), true);

    // 5. Comandos set_provider (válido e inválido), retranslate, clear_sub_cache e select_track
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 10, action: 'set_provider', value: { provider: 'evil' } }) });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedSettings.llmProvider, 'gemini');

    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 11, action: 'set_provider', value: { provider: 'groq' } }) });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(savedSettings.llmProvider, 'groq');
    const ext2 = ws.sent.filter((m) => m.type === 'ext_state').pop();
    assert.equal(ext2.provider, 'groq');
    // groq é configurado no fixture: deve limpar o bad_key anterior da aba
    assert.equal(ext2.lastError, null);

    // Provedor sem chave configurada (xai) deve emitir no_key imediatamente
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 110, action: 'set_provider', value: { provider: 'xai' } }) });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(savedSettings.llmProvider, 'xai');
    const ext2b = ws.sent.filter((m) => m.type === 'ext_state').pop();
    assert.equal(ext2b.provider, 'xai');
    assert.ok(ext2b.lastError && ext2b.lastError.code === 'no_key');

    // Voltar para provedor configurado limpa remoteSwLastError (no_key)
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 111, action: 'set_provider', value: { provider: 'gemini' } }) });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(savedSettings.llmProvider, 'gemini');
    const ext3 = ws.sent.filter((m) => m.type === 'ext_state').pop();
    assert.equal(ext3.provider, 'gemini');
    assert.equal(ext3.lastError, null);

    for (const cmd of [
      { type: 'command', seq: 12, action: 'retranslate', value: null },
      { type: 'command', seq: 13, action: 'clear_sub_cache', value: null },
      { type: 'command', seq: 14, action: 'select_track', value: { trackId: 'en-US:captions' } },
    ]) {
      ws.onmessage({ data: JSON.stringify(cmd) });
    }
    await new Promise((r) => setTimeout(r, 20));
    const extActions = posted.filter((m) => m.type === 'remote:ext_action').map((m) => m.action);
    assert.deepEqual(extActions, ['retranslate', 'clear_sub_cache', 'select_track']);

    // 6. Desativar remoteEnabled limpa o alarme de keepalive
    storageChangedHandler({ remoteEnabled: { newValue: false } }, 'local');
    assert.ok(alarmsCleared.includes('aiyori-remote-keepalive'));
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
    globalThis.AiyoriCrCatalog = prevCat;
  }
});

// ---------- 12. Regressão v2.0.1: anti-eco seq, prefGuard key vazia, Bitmovin bridge e peer replaced ----------
await test('shouldAcceptCommandSeq rejeita duplicado/atrasado e prefGuard ignora transKey vazia sem needsReapply', () => {
  assert.equal(shouldAcceptCommandSeq(1, 0), true);
  assert.equal(shouldAcceptCommandSeq(5, 4), true);
  assert.equal(shouldAcceptCommandSeq(4, 4), false);
  assert.equal(shouldAcceptCommandSeq(3, 4), false);
  assert.equal(shouldAcceptCommandSeq(0, 4), true);

  let now = 1000;
  const guard = createPlaybackPreferenceGuard({ now: () => now, guardMs: 2500, storage: null });
  guard.recordRemoteRate(1.5);
  const media = { volume: 1, muted: false, playbackRate: 1 };
  assert.equal(guard.reapplyOnLoadedMetadata(media, 'ep1|src|100'), true);
  assert.equal(media.playbackRate, 1.5);
  // Simula usuário alterando rate manualmente depois e disparando play/playing com transKey ''
  media.playbackRate = 1;
  now += 5000;
  assert.equal(guard.reapplyOnLoadedMetadata(media, ''), false);
  assert.equal(media.playbackRate, 1);
});

await test('interceptor.js roteia TA_PLAYER_CMD para player Bitmovin e retorna handled:false sem Bitmovin', async () => {
  const intSrc = interceptorSrc;
  const listeners = new Map();
  const posted = [];
  let hasBitmovin = false;
  const calls = [];
  const fakePlayer = {
    seek: (t) => calls.push(['seek', t]),
    play: () => { calls.push(['play']); return Promise.resolve(); },
    pause: () => calls.push(['pause']),
    isPaused: () => false,
    getCurrentTime: () => 100,
    getDuration: () => 600,
    setPlaybackSpeed: (r) => calls.push(['speed', r]),
    setVolume: (v) => calls.push(['vol', v]),
    isMuted: () => true,
    unmute: () => calls.push(['unmute']),
    mute: () => calls.push(['mute']),
  };
  const fakeWin = {
    location: { hostname: 'www.crunchyroll.com', pathname: '/watch/GE1234', href: 'https://www.crunchyroll.com/watch/GE1234' },
    navigator: { language: 'pt-BR' },
    history: { pushState() {}, replaceState() {} },
    localStorage: { getItem: () => null },
    fetch: () => Promise.resolve({ ok: true, headers: { get: () => '' }, clone: () => ({ text: async () => '', json: async () => ({}) }) }),
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    postMessage(msg) { posted.push(msg); },
    document: {
      querySelectorAll: (sel) => (sel === '.bitmovinplayer-container' && hasBitmovin ? [{ player: fakePlayer, querySelector: () => null }] : []),
      getElementsByTagName: () => [],
    },
    performance: { getEntriesByType: () => [] },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
  };
  new Function('window', 'location', 'navigator', 'history', 'localStorage', 'document', 'performance', 'MutationObserver', 'setTimeout', intSrc)(
    fakeWin, fakeWin.location, fakeWin.navigator, fakeWin.history, fakeWin.localStorage, fakeWin.document, fakeWin.performance, fakeWin.MutationObserver, setTimeout
  );
  const dispatch = (data) => {
    for (const fn of (listeners.get('message') || [])) fn({ source: fakeWin, data });
  };

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r0', action: 'seek', value: 250 });
  assert.deepEqual(posted.pop(), { type: 'TA_PLAYER_CMD_RESULT', reqId: 'r0', handled: false, ok: false, errorName: '' });

  hasBitmovin = true;
  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r1', action: 'seek', value: 750 });
  assert.deepEqual(calls.pop(), ['seek', 600]);
  assert.equal(posted.pop().handled, true);

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r2', action: 'seek_relative', value: -15 });
  assert.deepEqual(calls.pop(), ['seek', 85]);

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r3', action: 'set_volume', value: 0.45 });
  assert.deepEqual(calls.slice(-2), [['vol', 45], ['unmute']]);

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r4', action: 'set_rate', value: 1.75 });
  assert.deepEqual(calls.pop(), ['speed', 1.75]);

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r5', action: 'pause' });
  assert.deepEqual(calls.pop(), ['pause']);

  dispatch({ type: 'TA_PLAYER_CMD', reqId: 'r6', action: 'play' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.some((c) => c[0] === 'play'));
  assert.equal(posted.some((m) => m.reqId === 'r6' && m.handled === true && m.ok === true), true);
});

await test('background.js conecta sem remoteTabs, mantém heartbeat e não faz ping-pong em close(1000,"replaced")', async () => {
  const wsInstances = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      wsInstances.push(this);
    }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close(code = 1000, reason = '') {
      this.readyState = 3;
      if (this.onclose) this.onclose({ code, reason });
    }
  }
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
        get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: {} }),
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
      create: async () => ({ id: 1 }),
    },
  };
  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  try {
    new Function('chrome', bgSrc)(fakeChrome);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(wsInstances.length, 1, 'deve conectar no cold start mesmo sem remoteTabs');
    const first = wsInstances[0];
    first.onopen();
    // close(1000, 'replaced') não deve agendar reconexão em loop
    first.close(1000, 'replaced');
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(wsInstances.length, 1, 'não deve reconectar em ping-pong após replaced');
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
  }
});

await test('createCommandSeqTracker escopa por controllerId e aceita reset seq=1 após reconexão', () => {
  let now = 1000;
  const tracker = createCommandSeqTracker({ now: () => now, resetWindowMs: 5000 });
  assert.equal(tracker.accept(1, 'ctl-a'), true);
  assert.equal(tracker.accept(5, 'ctl-a'), true);
  assert.equal(tracker.accept(5, 'ctl-a'), false, 'duplicata imediata rejeitada');
  assert.equal(tracker.accept(4, 'ctl-a'), false, 'atrasado dentro da janela rejeitado');
  assert.equal(tracker.accept(1, 'ctl-a'), true, 'reset seq=1 após reload aceito');
  assert.equal(tracker.accept(1, 'ctl-b'), true, 'novo controllerId isolado aceito');
  now += 6000;
  assert.equal(tracker.accept(1, 'ctl-b'), true, 'após janela temporal aceita reenvio');
});

await test('computeSkipIntroTarget avança +90s com clamp seguro em duration - 1', () => {
  assert.equal(computeSkipIntroTarget(10, 1400, 90), 100);
  assert.equal(computeSkipIntroTarget(1350, 1400, 90), 1399);
  assert.equal(computeSkipIntroTarget(0, 0, 90), 90);
});

await test('createAudioSwitchHandoff salva, consome uma vez e respeita TTL', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  let now = 10000;
  const handoff = createAudioSwitchHandoff({ storage, now: () => now, ttlMs: 30000 });
  assert.equal(handoff.save({ currentTime: 245.5, volume: 0.6, muted: false, playbackRate: 1.25, playing: true, targetGuid: 'GE001PTBR' }), true);
  assert.equal(handoff.consume('GE001OTHER'), null, 'não consome para episódio diferente');
  const got = handoff.consume('GE001PTBR');
  assert.ok(got);
  assert.equal(got.currentTime, 245.5);
  assert.equal(got.volume, 0.6);
  assert.equal(got.playbackRate, 1.25);
  assert.equal(got.playing, true);
  assert.equal(handoff.consume('GE001PTBR'), null, 'consumido apenas uma vez');

  handoff.save({ currentTime: 50, targetGuid: 'GE002ENUS' });
  now += 31000;
  assert.equal(handoff.consume('GE002ENUS'), null, 'expira após TTL');
});

await test('background.js redescobre aba /watch/ quando remoteTabs está vazio e ignora cues_sync full vazio no mesmo episódio', async () => {
  const bgSrc = fs.readFileSync(path.join(ext, 'background.js'), 'utf8');
  const wsInstances = [];
  const sentTabMessages = [];
  const portHandlers = { connect: null };

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      wsInstances.push(this);
    }
    send(d) { this.sent.push(JSON.parse(d)); }
    close() { this.readyState = FakeWebSocket.CLOSED; if (this.onclose) this.onclose({ code: 1000, reason: '' }); }
  }

  const fakeChrome = {
    runtime: {
      id: 'test-ext',
      getURL: (p) => `chrome-extension://test-ext/${p}`,
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: () => {} },
      onConnect: { addListener: (fn) => { portHandlers.connect = fn; } },
      sendMessage: () => Promise.resolve(),
    },
    alarms: { create: () => {}, clear: () => {}, onAlarm: { addListener: () => {} } },
    storage: {
      local: {
        get: (keys, cb) => {
          const data = { remoteEnabled: true, remotePort: 18791, settings: { llmProvider: 'offline', targetLang: 'pt-BR' } };
          if (typeof cb === 'function') { cb(data); return; }
          return Promise.resolve(data);
        },
        set: () => Promise.resolve(),
      },
      onChanged: { addListener: () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      onActivated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
      query: async (q) => (q && String(q.url || '').includes('/watch/')
        ? [{ id: 77, url: 'https://www.crunchyroll.com/watch/GE00999JAJP/test', active: true, audible: true }]
        : []),
      sendMessage: async (tabId, msg) => { sentTabMessages.push({ tabId, msg }); return { ok: true }; },
      update: async () => ({}),
      create: async () => ({ id: 88 }),
    },
    webRequest: {
      onCompleted: { addListener: () => {} },
    },
  };

  const prevWs = globalThis.WebSocket;
  const prevSrs = globalThis.AiyoriSRS;
  globalThis.WebSocket = FakeWebSocket;
  globalThis.AiyoriSRS = {};
  try {
    new Function('chrome', bgSrc)(fakeChrome);
    await new Promise((r) => setTimeout(r, 40));
    const ws = wsInstances[0];
    ws.onopen();
    // 1. SW acordou com remoteTabs vazio -> comando pause deve redescobrir aba 77 e enviar via tabs.sendMessage
    ws.onmessage({ data: JSON.stringify({ type: 'command', seq: 1, controllerId: 'c1', action: 'pause', value: null }) });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(sentTabMessages.some((x) => x.tabId === 77 && x.msg.type === 'remote:sw_wakeup'), 'deve enviar sw_wakeup');
    assert.ok(sentTabMessages.some((x) => x.tabId === 77 && x.msg.type === 'remote:command' && x.msg.action === 'pause' && x.msg.controllerId === 'c1'), 'deve entregar pause com controllerId');

    // 2. cues_sync full vazio no mesmo episódio SEM forceClear não pode apagar cues já carregadas
    let onPortMsg = null;
    portHandlers.connect({
      name: 'aiyori-remote',
      sender: { tab: { id: 77, url: 'https://www.crunchyroll.com/watch/GE00999JAJP/test' }, frameId: 0 },
      postMessage: () => {},
      onMessage: { addListener: (fn) => { onPortMsg = fn; } },
      onDisconnect: { addListener: () => {} },
    });
    onPortMsg({ type: 'remote:cues', mode: 'full', episodeId: 'GE00999JAJP', cues: [{ id: 1, start: 1, end: 3, orig: 'a', tr: 'b' }] });
    const countBefore = ws.sent.filter((m) => m.type === 'cues_sync').length;
    onPortMsg({ type: 'remote:cues', mode: 'full', episodeId: 'GE00999JAJP', cues: [] });
    const countAfter = ws.sent.filter((m) => m.type === 'cues_sync').length;
    assert.equal(countAfter, countBefore, 'cues_sync full vazio transitório no mesmo episódio deve ser ignorado');
    onPortMsg({ type: 'remote:cues', mode: 'full', episodeId: 'GE00999JAJP', cues: [], forceClear: true });
    const countForced = ws.sent.filter((m) => m.type === 'cues_sync').length;
    assert.equal(countForced, countBefore + 1, 'forceClear=true deve limpar explicitamente');
  } finally {
    globalThis.WebSocket = prevWs;
    globalThis.AiyoriSRS = prevSrs;
  }
});

async function bootRemoteBackground({ offscreenOpen = false } = {}) {
  const env = { ws: [], sent: [], closed: 0, open: offscreenOpen };
  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() { this.readyState = 1; this.sent = []; env.ws.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close() { this.readyState = 3; }
  }
  const noop = { addListener() {} };
  const chrome = {
    runtime: {
      onMessage: { addListener(fn) { env.onMessage = fn; } },
      onInstalled: noop,
      onConnect: { addListener(fn) { env.connect = fn; } },
      getURL: (p) => p,
      getContexts: async () => (env.open ? [{}] : []),
      sendMessage: async (m) => { env.sent.push(m); return (m.type === 'rtc:start' && env.startReply) || { ok: true, state: { streaming: m.type === 'rtc:start' } }; },
    },
    offscreen: {
      createDocument: async () => { await new Promise((r) => setTimeout(r, env.createDelay || 0)); env.open = true; },
      closeDocument: async () => { env.open = false; env.closed++; },
    },
    alarms: { create() {}, clear() {}, onAlarm: { addListener(fn) { env.alarm = fn; } } },
    storage: {
      local: { get: async () => ({ remoteEnabled: true, remotePort: 18770, settings: {} }), set: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: noop,
    },
    webRequest: { onCompleted: noop },
    tabs: { onUpdated: noop, onRemoved: noop, onActivated: noop, sendMessage: async () => {}, query: async () => [] },
  };
  env.WebSocket = FakeWebSocket;
  globalThis.WebSocket = FakeWebSocket;
  new Function('chrome', bgSrc)(chrome);
  await new Promise((r) => setTimeout(r, 30));
  return env;
}

await test('background.js para o RTC quando o alarm descarta um socket sem pong', async () => {
  const prevWs = globalThis.WebSocket;
  const realNow = Date.now;
  try {
    const env = await bootRemoteBackground();
    env.ws[0].onopen();
    env.onMessage({ type: 'ta:rtcStart', streamId: 's', tabId: 7 }, {}, () => {});
    await new Promise((r) => setTimeout(r, 30));
    env.alarm({ name: 'aiyori-remote-keepalive' }); // envia ping
    await new Promise((r) => setTimeout(r, 10));
    Date.now = () => realNow() + 60000;
    env.alarm({ name: 'aiyori-remote-keepalive' }); // pong atrasado
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(env.sent.some((m) => m.type === 'rtc:stop'), 'deve enviar rtc:stop');
    assert.equal(env.ws.length, 2, 'reconecta em seguida');
  } finally {
    Date.now = realNow;
    globalThis.WebSocket = prevWs;
  }
});

await test('background.js respeita o backoff quando um frame conecta com o Hub fora do ar', async () => {
  const prevWs = globalThis.WebSocket;
  try {
    const env = await bootRemoteBackground();
    env.ws[0].readyState = 3;
    env.ws[0].onclose({ code: 1006, reason: '' });
    env.connect({
      name: 'aiyori-remote',
      sender: { tab: { id: 1, url: 'https://www.crunchyroll.com/watch/GE1234/a' }, frameId: 0 },
      onMessage: { addListener() {} },
      onDisconnect: { addListener() {} },
      postMessage() {},
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(env.ws.length, 1);
  } finally {
    globalThis.WebSocket = prevWs;
  }
});

await test('background.js não fecha o offscreen quando a captura volta cancelada', async () => {
  const prevWs = globalThis.WebSocket;
  try {
    const env = await bootRemoteBackground();
    env.ws[0].onopen();
    env.startReply = { ok: false, error: 'cancelled' };
    let reply;
    env.onMessage({ type: 'ta:rtcStart', streamId: 's', tabId: 7 }, {}, (r) => { reply = r; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(reply.error, 'cancelled');
    assert.equal(env.closed, 0);
  } finally {
    globalThis.WebSocket = prevWs;
  }
});

await test('background.js aplica o stop que chega enquanto o start ainda está em andamento', async () => {
  const prevWs = globalThis.WebSocket;
  try {
    const env = await bootRemoteBackground();
    env.ws[0].onopen();
    env.createDelay = 40;
    env.onMessage({ type: 'ta:rtcStart', streamId: 's', tabId: 7 }, {}, () => {});
    env.onMessage({ type: 'ta:rtcStop' }, {}, () => {});
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(env.open, false, 'offscreen deve terminar fechado');
    const types = env.sent.map((x) => x.type).filter((t) => t === 'rtc:start' || t === 'rtc:stop');
    assert.deepEqual(types, ['rtc:start', 'rtc:stop']);
  } finally {
    globalThis.WebSocket = prevWs;
  }
});

await test('background.js fecha o offscreen órfão ao iniciar', async () => {
  const prevWs = globalThis.WebSocket;
  try {
    const env = await bootRemoteBackground({ offscreenOpen: true });
    assert.equal(env.closed, 1);
  } finally {
    globalThis.WebSocket = prevWs;
  }
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
