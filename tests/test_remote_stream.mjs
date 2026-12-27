// Testes unitários da Fase 4 (WebRTC offscreen): sinalização, fila ICE, múltiplos peers,
// presets 720p/480p, toggle pcAudioMuted, cleanup em stop/track.onended e checagens estáticas.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const ext = path.join(root, 'extension');

const {
  RTC_PRESETS,
  AUDIO_MAX_BITRATE,
  resolveQualityPreset,
  normalizeSdpAnswer,
  buildTabCaptureConstraints,
  createRtcSessionManager,
} = require(path.join(ext, 'offscreen.js'));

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

function makeFakeTrack(kind) {
  return {
    kind,
    stopped: false,
    onended: null,
    appliedConstraints: [],
    stop() { this.stopped = true; },
    async applyConstraints(c) { this.appliedConstraints.push(c); },
  };
}

function makeFakeStream() {
  const videoTrack = makeFakeTrack('video');
  const audioTrack = makeFakeTrack('audio');
  return {
    videoTrack,
    audioTrack,
    getTracks: () => [videoTrack, audioTrack],
    getVideoTracks: () => [videoTrack],
    getAudioTracks: () => [audioTrack],
  };
}

function makeFakePC(cfg) {
  const senders = [];
  const pc = {
    cfg,
    tracks: [],
    senders,
    localDescription: null,
    remoteDescription: null,
    iceAdded: [],
    closed: false,
    connectionState: 'new',
    iceConnectionState: 'new',
    onicecandidate: null,
    onconnectionstatechange: null,
    oniceconnectionstatechange: null,
    addTrack(track) {
      this.tracks.push(track);
      const sender = {
        track,
        params: { encodings: [{}] },
        getParameters() { return this.params; },
        async setParameters(p) { this.params = structuredClone(p); this.setCount = (this.setCount || 0) + 1; },
      };
      senders.push(sender);
      return sender;
    },
    getSenders() { return senders; },
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\nfake-offer\r\n' }; },
    async setLocalDescription(desc) { this.localDescription = desc; },
    async setRemoteDescription(desc) { this.remoteDescription = desc; },
    async addIceCandidate(cand) {
      if (!this.remoteDescription) throw new Error('remote description missing');
      this.iceAdded.push(cand);
    },
    close() {
      this.closed = true;
      this.connectionState = 'closed';
    },
  };
  return pc;
}

function makeHarness() {
  const sent = [];
  const pcs = [];
  const constraintsSeen = [];
  const streams = [];
  let audioRouter = null;

  const manager = createRtcSessionManager({
    getUserMedia: async (c) => {
      constraintsSeen.push(c);
      const s = makeFakeStream();
      streams.push(s);
      return s;
    },
    createPeerConnection: (cfg) => {
      const pc = makeFakePC(cfg);
      pcs.push(pc);
      return pc;
    },
    createAudioRouter: (_stream, initialMuted) => {
      audioRouter = {
        muted: initialMuted,
        closed: false,
        setMuted(m) { this.muted = m; },
        close() { this.closed = true; },
      };
      return audioRouter;
    },
    send: (msg) => sent.push(msg),
  });

  return {
    manager,
    sent,
    pcs,
    constraintsSeen,
    streams,
    getAudioRouter: () => audioRouter,
  };
}

// ---------- helpers ----------
await test('presets 1080p/720p/480p, bitrate LAN e constraints tabCapture de áudio limpo', () => {
  assert.deepEqual(RTC_PRESETS['1080p'], { key: '1080p', width: 1920, height: 1080, fps: 30, maxBitrate: 6_000_000 });
  assert.deepEqual(RTC_PRESETS['720p'], { key: '720p', width: 1280, height: 720, fps: 30, maxBitrate: 3_500_000 });
  assert.deepEqual(RTC_PRESETS['480p'], { key: '480p', width: 854, height: 480, fps: 24, maxBitrate: 1_500_000 });
  assert.equal(AUDIO_MAX_BITRATE, 128_000);
  assert.equal(resolveQualityPreset('1080p').height, 1080);
  assert.equal(resolveQualityPreset('480p').height, 480);
  assert.equal(resolveQualityPreset('unknown').height, 720);
  const c = buildTabCaptureConstraints('stream-123', RTC_PRESETS['1080p']);
  assert.equal(c.audio.mandatory.chromeMediaSource, 'tab');
  assert.equal(c.audio.mandatory.chromeMediaSourceId, 'stream-123');
  assert.deepEqual(c.audio.optional, [
    { echoCancellation: false },
    { noiseSuppression: false },
    { autoGainControl: false },
  ]);
  assert.equal(c.video.mandatory.maxWidth, 1920);
  assert.equal(c.video.mandatory.maxFrameRate, 30);
  assert.deepEqual(normalizeSdpAnswer('v=0\r\n'), { type: 'answer', sdp: 'v=0\r\n' });
  assert.deepEqual(normalizeSdpAnswer({ type: 'answer', sdp: 'abc' }), { type: 'answer', sdp: 'abc' });
  assert.equal(normalizeSdpAnswer(''), null);
});

// ---------- ciclo completo + fila ICE ----------
await test('ciclo completo rtc_join -> rtc_offer -> rtc_ice pendente -> rtc_answer -> ICE flush', async () => {
  const h = makeHarness();
  const res = await h.manager.start({ streamId: 'sid-1', quality: '720p', pcAudioMuted: false });
  assert.equal(res.ok, true);
  assert.equal(h.manager.getState().streaming, true);
  assert.equal(h.manager.getState().width, 1280);
  assert.equal(h.manager.getState().fps, 30);
  assert.equal(h.getAudioRouter().muted, false);
  assert.equal(h.sent[0].type, 'rtc_state');
  assert.equal(h.sent[0].streaming, true);

  assert.equal(await h.manager.handleJoin('ctrl-1'), true);
  assert.equal(h.pcs.length, 1);
  assert.deepEqual(h.pcs[0].cfg, { iceServers: [] });
  assert.equal(h.pcs[0].tracks.length, 2);
  const offer = h.sent.find((m) => m.type === 'rtc_offer');
  assert.ok(offer);
  assert.equal(offer.controllerId, 'ctrl-1');
  assert.match(offer.sdp, /fake-offer/);

  // ICE chegando antes de setRemoteDescription fica em fila
  const cand1 = { candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host' };
  const cand2 = { candidate: 'candidate:2 1 udp 1 127.0.0.1 5001 typ host' };
  assert.equal(await h.manager.handleIce('ctrl-1', cand1), true);
  assert.equal(h.pcs[0].iceAdded.length, 0);

  // Answer libera a fila na ordem
  assert.equal(await h.manager.handleAnswer('ctrl-1', 'v=0\r\nfake-answer\r\n'), true);
  assert.equal(h.pcs[0].iceAdded.length, 1);
  assert.deepEqual(h.pcs[0].iceAdded[0], cand1);

  // ICE posterior é aplicado imediatamente
  assert.equal(await h.manager.handleIce('ctrl-1', cand2), true);
  assert.equal(h.pcs[0].iceAdded.length, 2);

  // ICE local emitido pelo peer vai para o Hub
  h.pcs[0].onicecandidate({ candidate: { candidate: 'local-1', toJSON: () => ({ candidate: 'local-1' }) } });
  const iceOut = h.sent.find((m) => m.type === 'rtc_ice');
  assert.deepEqual(iceOut, { type: 'rtc_ice', controllerId: 'ctrl-1', candidate: { candidate: 'local-1' } });
});

// ---------- múltiplos controladores isolados + rtc_leave ----------
await test('múltiplos controllerId isolados e rtc_leave fecha apenas o peer correto', async () => {
  const h = makeHarness();
  await h.manager.start({ streamId: 'sid-2', quality: '720p', pcAudioMuted: false });
  await h.manager.handleJoin('c-a');
  await h.manager.handleJoin('c-b');
  assert.equal(h.manager.getPeerCount(), 2);

  assert.equal(h.manager.handleLeave('c-a'), true);
  assert.equal(h.manager.getPeerCount(), 1);
  assert.equal(h.pcs[0].closed, true);
  assert.equal(h.pcs[1].closed, false);
  assert.equal(h.manager.hasPeer('c-a'), false);
  assert.equal(h.manager.hasPeer('c-b'), true);

  // falha no peer restante remove somente ele sem parar o stream
  h.pcs[1].connectionState = 'failed';
  h.pcs[1].onconnectionstatechange();
  assert.equal(h.manager.getPeerCount(), 0);
  assert.equal(h.manager.getState().streaming, true);
});

// ---------- qualidade e pcAudioMuted ----------
await test('troca dinâmica de qualidade 720p/1080p/480p com setParameters e toggle pcAudioMuted', async () => {
  const h = makeHarness();
  await h.manager.start({ streamId: 'sid-3', quality: '720p', pcAudioMuted: false });
  await h.manager.handleJoin('ctrl-q');
  const vSender = h.pcs[0].senders.find((s) => s.track.kind === 'video');
  const aSender = h.pcs[0].senders.find((s) => s.track.kind === 'audio');
  assert.equal(vSender.params.degradationPreference, 'maintain-resolution');
  assert.equal(vSender.params.encodings[0].maxBitrate, 3_500_000);
  assert.equal(aSender.params.encodings[0].maxBitrate, 128_000);

  await h.manager.handleControl('set_quality', '1080p');
  assert.equal(h.manager.getState().width, 1920);
  assert.equal(h.manager.getState().height, 1080);
  assert.equal(vSender.params.encodings[0].maxBitrate, 6_000_000);

  await h.manager.handleControl('set_quality', '480p');
  assert.equal(h.manager.getState().width, 854);
  assert.equal(h.manager.getState().height, 480);
  assert.equal(h.manager.getState().fps, 24);
  assert.equal(h.streams[0].videoTrack.appliedConstraints.length, 2);
  assert.equal(h.streams[0].videoTrack.appliedConstraints[1].height.max, 480);
  assert.equal(vSender.params.encodings[0].maxBitrate, 1_500_000);

  await h.manager.handleControl('set_pc_audio', true);
  assert.equal(h.manager.getState().pcAudioMuted, true);
  assert.equal(h.getAudioRouter().muted, true);

  await h.manager.handleControl('set_pc_audio', false);
  assert.equal(h.manager.getState().pcAudioMuted, false);
  assert.equal(h.getAudioRouter().muted, false);
});

// ---------- cleanup em stop e track.onended ----------
await test('cleanup completo em stop() e em track.onended', async () => {
  const h1 = makeHarness();
  await h1.manager.start({ streamId: 'sid-4', quality: '720p', pcAudioMuted: true });
  await h1.manager.handleJoin('c-1');
  h1.manager.stop('user_stop');
  assert.equal(h1.manager.getState().streaming, false);
  assert.equal(h1.manager.getPeerCount(), 0);
  assert.equal(h1.pcs[0].closed, true);
  assert.equal(h1.streams[0].videoTrack.stopped, true);
  assert.equal(h1.streams[0].audioTrack.stopped, true);
  assert.equal(h1.getAudioRouter().closed, true);
  const last1 = h1.sent[h1.sent.length - 1];
  assert.equal(last1.type, 'rtc_state');
  assert.equal(last1.streaming, false);
  assert.equal(last1.reason, 'user_stop');

  const h2 = makeHarness();
  await h2.manager.start({ streamId: 'sid-5', quality: '480p', pcAudioMuted: false });
  await h2.manager.handleJoin('c-2');
  h2.streams[0].videoTrack.onended();
  assert.equal(h2.manager.getState().streaming, false);
  assert.equal(h2.pcs[0].closed, true);
  assert.equal(h2.getAudioRouter().closed, true);
  assert.equal(h2.sent[h2.sent.length - 1].reason, 'track_ended');
});

// ---------- checagens estáticas: manifest, popup, locales ----------
await test('manifest possui tabCapture e offscreen', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  assert.ok(manifest.permissions.includes('tabCapture'));
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(fs.existsSync(path.join(ext, 'offscreen.html')));
  assert.ok(fs.existsSync(path.join(ext, 'offscreen.js')));
});

await test('popup preserva 5 abas, switches em todos os checkboxes e zero innerHTML', () => {
  const html = fs.readFileSync(path.join(ext, 'popup.html'), 'utf8');
  const js = fs.readFileSync(path.join(ext, 'popup.js'), 'utf8');
  const off = fs.readFileSync(path.join(ext, 'offscreen.js'), 'utf8');
  const tabs = (html.match(/role="tab"/g) || []).length;
  assert.equal(tabs, 5);
  const cbs = html.match(/<input[^>]*type="checkbox"[^>]*>/g) || [];
  assert.equal(cbs.length, 11);
  const nonSwitch = cbs.filter((c) => !/\bclass="[^"]*\bswitch\b[^"]*"/.test(c));
  assert.equal(nonSwitch.length, 0);
  assert.ok(html.includes('<option value="1080p">'));
  assert.equal(js.includes('innerHTML'), false);
  assert.equal(off.includes('innerHTML'), false);
});

await test('paridade exata dos 10 locales incluindo novas chaves RTC', () => {
  const dir = path.join(ext, 'locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.equal(files.length, 10);
  const base = JSON.parse(fs.readFileSync(path.join(dir, 'pt-BR.json'), 'utf8'));
  const required = [
    'remote_rtc_start',
    'remote_rtc_stop',
    'l_remote_quality',
    'l_remote_mute_pc',
    'remote_rtc_not_cr',
    'remote_rtc_hub_off',
    'remote_rtc_failed',
  ];
  for (const k of required) assert.ok(base[k], `missing ${k} in pt-BR.json`);
  const baseKeys = Object.keys(base).sort().join('|');
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(Object.keys(d).sort().join('|'), baseKeys, `key mismatch in ${f}`);
  }
});

// ---------- stop/start durante a captura ----------
function makeDeferredManager() {
  const pending = [];
  const routers = [];
  const manager = createRtcSessionManager({
    getUserMedia: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    createPeerConnection: makeFakePC,
    createAudioRouter: () => { routers.push(1); return { setMuted() {}, close() {} }; },
    send: () => {},
  });
  return { manager, pending, routers };
}

await test('stop durante start libera as tracks da captura cancelada', async () => {
  const h = makeDeferredManager();
  const started = h.manager.start({ streamId: 'sid-1', quality: '720p' });
  h.manager.stop('hub');
  const s = makeFakeStream();
  h.pending[0].resolve(s);
  const res = await started;
  assert.equal(res.ok, false);
  assert.equal(res.error, 'cancelled');
  assert.equal(s.videoTrack.stopped, true);
  assert.equal(s.audioTrack.stopped, true);
  assert.equal(h.manager.getState('').streaming, false);
  assert.equal(h.routers.length, 0);
});

await test('só a captura mais nova sobrevive a stop + start', async () => {
  const h = makeDeferredManager();
  const first = h.manager.start({ streamId: 'sid-1', quality: '720p' });
  h.manager.stop('hub');
  const second = h.manager.start({ streamId: 'sid-2', quality: '720p' });
  const s2 = makeFakeStream();
  h.pending[1].resolve(s2);
  assert.equal((await second).ok, true);
  h.pending[0].reject(new Error('AbortError'));
  assert.equal((await first).error, 'cancelled');
  assert.equal(s2.videoTrack.stopped, false);
  assert.equal(h.manager.getState('').streaming, true);
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
