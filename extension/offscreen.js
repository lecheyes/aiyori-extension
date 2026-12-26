// Aiyori — Offscreen Document para captura de aba (tabCapture) e transmissão WebRTC (LAN).
// A lógica pura de sinalização/presets fica isolada em createRtcSessionManager() para testes em Node.
(() => {
  'use strict';

  const RTC_PRESETS = Object.freeze({
    '1080p': Object.freeze({ key: '1080p', width: 1920, height: 1080, fps: 30, maxBitrate: 6_000_000 }),
    '720p': Object.freeze({ key: '720p', width: 1280, height: 720, fps: 30, maxBitrate: 3_500_000 }),
    '480p': Object.freeze({ key: '480p', width: 854, height: 480, fps: 24, maxBitrate: 1_500_000 }),
  });
  const AUDIO_MAX_BITRATE = 128_000;

  function resolveQualityPreset(value) {
    const key = String(value || '').trim().toLowerCase();
    if (key === '1080p' || key === '1080') return RTC_PRESETS['1080p'];
    if (key === '480p' || key === '480') return RTC_PRESETS['480p'];
    return RTC_PRESETS['720p'];
  }

  function normalizeSdpAnswer(raw) {
    if (typeof raw === 'string') {
      return raw ? { type: 'answer', sdp: raw } : null;
    }
    if (raw && typeof raw === 'object' && typeof raw.sdp === 'string' && raw.sdp) {
      return { type: raw.type || 'answer', sdp: raw.sdp };
    }
    return null;
  }

  function buildTabCaptureConstraints(streamId, preset) {
    const p = preset || RTC_PRESETS['720p'];
    return {
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
        optional: [
          { echoCancellation: false },
          { noiseSuppression: false },
          { autoGainControl: false },
        ],
      },
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
          maxWidth: p.width,
          maxHeight: p.height,
          maxFrameRate: p.fps,
        },
      },
    };
  }

  async function applySenderParameters(pc, targetPreset) {
    if (!pc || typeof pc.getSenders !== 'function') return;
    const p = targetPreset || RTC_PRESETS['720p'];
    let senders = [];
    try {
      senders = pc.getSenders() || [];
    } catch (_) {
      return;
    }
    for (const sender of senders) {
      if (!sender || !sender.track || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') continue;
      try {
        const params = sender.getParameters() || {};
        if (!Array.isArray(params.encodings) || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        if (sender.track.kind === 'video') {
          params.degradationPreference = 'maintain-resolution';
          params.encodings[0].maxBitrate = p.maxBitrate;
        } else if (sender.track.kind === 'audio') {
          params.encodings[0].maxBitrate = AUDIO_MAX_BITRATE;
        } else {
          continue;
        }
        await sender.setParameters(params);
      } catch (_) {
        // Ignore if browser rejects dynamic sender parameters.
      }
    }
  }

  function serializeIceCandidate(candidate) {
    if (!candidate) return null;
    if (typeof candidate.toJSON === 'function') return candidate.toJSON();
    return candidate;
  }

  function createRtcSessionManager(deps) {
    const {
      getUserMedia,
      createPeerConnection,
      createAudioRouter,
      send,
    } = deps;

    let stream = null;
    let audioRouter = null;
    let streaming = false;
    let preset = RTC_PRESETS['720p'];
    let pcAudioMuted = false;
    let starting = false;
    let generation = 0; // muda a cada stop(): captura que ainda estava pendente é descartada
    const peers = new Map(); // controllerId -> { pc, pendingIce: [], remoteReady: boolean, closing: boolean }

    function safeSend(payload) {
      try {
        if (typeof send === 'function') send(payload);
      } catch (_) { /* ignore */ }
    }

    function getState(reason = '') {
      return {
        type: 'rtc_state',
        streaming,
        width: streaming ? preset.width : 0,
        height: streaming ? preset.height : 0,
        fps: streaming ? preset.fps : 0,
        pcAudioMuted,
        reason: String(reason || ''),
      };
    }

    function emitState(reason = '') {
      const state = getState(reason);
      safeSend(state);
      return state;
    }

    function closePeer(controllerId) {
      const cid = String(controllerId || '');
      const entry = peers.get(cid);
      if (!entry) return false;
      peers.delete(cid);
      entry.closing = true;
      entry.pendingIce.length = 0;
      const pc = entry.pc;
      if (pc) {
        try { pc.onicecandidate = null; } catch (_) { /* ignore */ }
        try { pc.onconnectionstatechange = null; } catch (_) { /* ignore */ }
        try { pc.oniceconnectionstatechange = null; } catch (_) { /* ignore */ }
        try { pc.close(); } catch (_) { /* ignore */ }
      }
      return true;
    }

    function teardownStream() {
      const curStream = stream;
      stream = null;
      if (curStream) {
        try {
          const tracks = typeof curStream.getTracks === 'function' ? curStream.getTracks() : [];
          for (const t of tracks) {
            try { t.onended = null; } catch (_) { /* ignore */ }
            try { t.stop(); } catch (_) { /* ignore */ }
          }
        } catch (_) { /* ignore */ }
      }
      const curRouter = audioRouter;
      audioRouter = null;
      if (curRouter && typeof curRouter.close === 'function') {
        try { curRouter.close(); } catch (_) { /* ignore */ }
      }
    }

    function stop(reason = 'stopped') {
      generation += 1;
      const wasStreaming = streaming || Boolean(stream) || peers.size > 0 || Boolean(audioRouter);
      for (const cid of Array.from(peers.keys())) {
        closePeer(cid);
      }
      teardownStream();
      streaming = false;
      starting = false;
      if (wasStreaming || reason) {
        return emitState(reason);
      }
      return getState('');
    }

    function bindTrackEnded(mediaStream) {
      try {
        const tracks = typeof mediaStream.getTracks === 'function' ? mediaStream.getTracks() : [];
        for (const t of tracks) {
          t.onended = () => {
            if (stream === mediaStream) stop('track_ended');
          };
        }
      } catch (_) { /* ignore */ }
    }

    async function start({ streamId, quality, pcAudioMuted: muted }) {
      if (starting) return { ok: false, error: 'already_starting' };
      if (!streamId) return { ok: false, error: 'missing_stream_id' };
      if (streaming || stream) {
        stop('restarting');
      }
      starting = true;
      const gen = generation;
      const cancelled = () => gen !== generation;
      preset = resolveQualityPreset(quality);
      pcAudioMuted = Boolean(muted);

      try {
        const constraints = buildTabCaptureConstraints(streamId, preset);
        const mediaStream = await getUserMedia(constraints);
        if (!mediaStream) throw new Error('empty_stream');
        if (cancelled()) {
          for (const t of mediaStream.getTracks()) { try { t.stop(); } catch (_) { /* ignore */ } }
          return { ok: false, error: 'cancelled' };
        }
        stream = mediaStream;
        streaming = true;
        bindTrackEnded(mediaStream);

        const audioTracks = typeof mediaStream.getAudioTracks === 'function' ? mediaStream.getAudioTracks() : [];
        for (const at of audioTracks) {
          if (at && typeof at.applyConstraints === 'function') {
            try {
              await at.applyConstraints({
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
              });
            } catch (_) { /* ignore if unsupported on tabCapture track */ }
          }
        }
        if (cancelled()) return { ok: false, error: 'cancelled' }; // stop() já liberou o stream
        if (audioTracks.length > 0 && typeof createAudioRouter === 'function') {
          try {
            audioRouter = createAudioRouter(mediaStream, pcAudioMuted);
          } catch (_) {
            audioRouter = null;
          }
        }

        const state = emitState('started');
        return { ok: true, state };
      } catch (err) {
        if (cancelled()) return { ok: false, error: 'cancelled' };
        teardownStream();
        streaming = false;
        const msg = String((err && (err.name || err.message)) || 'capture_failed');
        emitState('capture_failed');
        return { ok: false, error: msg };
      } finally {
        if (!cancelled()) starting = false;
      }
    }

    async function handleJoin(controllerId) {
      const cid = String(controllerId || '').trim();
      if (!cid || !streaming || !stream) return false;
      if (peers.has(cid)) closePeer(cid);

      let pc;
      try {
        pc = createPeerConnection({ iceServers: [] });
      } catch (_) {
        return false;
      }

      const entry = { pc, pendingIce: [], remoteReady: false, closing: false };
      peers.set(cid, entry);

      try {
        const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : [];
        for (const t of tracks) {
          pc.addTrack(t, stream);
        }
        await applySenderParameters(pc, preset);
      } catch (_) {
        closePeer(cid);
        return false;
      }

      pc.onicecandidate = (ev) => {
        if (entry.closing || peers.get(cid) !== entry) return;
        const cand = ev && ev.candidate ? serializeIceCandidate(ev.candidate) : null;
        if (!cand) return;
        safeSend({ type: 'rtc_ice', controllerId: cid, candidate: cand });
      };

      const checkState = () => {
        if (entry.closing || peers.get(cid) !== entry) return;
        const cs = pc.connectionState || '';
        const ics = pc.iceConnectionState || '';
        if (cs === 'failed' || cs === 'closed' || ics === 'failed' || ics === 'closed') {
          closePeer(cid);
        }
      };
      pc.onconnectionstatechange = checkState;
      pc.oniceconnectionstatechange = checkState;

      try {
        const offer = await pc.createOffer();
        if (entry.closing || peers.get(cid) !== entry) return false;
        await pc.setLocalDescription(offer);
        if (entry.closing || peers.get(cid) !== entry) return false;
        const sdp = offer && typeof offer === 'object' ? String(offer.sdp || '') : String(offer || '');
        if (!sdp) {
          closePeer(cid);
          return false;
        }
        safeSend({ type: 'rtc_offer', controllerId: cid, sdp });
        return true;
      } catch (_) {
        closePeer(cid);
        return false;
      }
    }

    async function handleAnswer(controllerId, rawSdp) {
      const cid = String(controllerId || '').trim();
      const entry = peers.get(cid);
      if (!entry || entry.closing) return false;
      const desc = normalizeSdpAnswer(rawSdp);
      if (!desc) return false;

      try {
        await entry.pc.setRemoteDescription(desc);
        if (entry.closing || peers.get(cid) !== entry) return false;
        entry.remoteReady = true;
        const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
        for (const cand of queued) {
          try {
            await entry.pc.addIceCandidate(cand);
          } catch (_) { /* ignore invalid late candidate */ }
        }
        return true;
      } catch (_) {
        closePeer(cid);
        return false;
      }
    }

    async function handleIce(controllerId, candidate) {
      const cid = String(controllerId || '').trim();
      const entry = peers.get(cid);
      if (!entry || entry.closing || !candidate) return false;

      if (!entry.remoteReady) {
        entry.pendingIce.push(candidate);
        return true;
      }
      try {
        await entry.pc.addIceCandidate(candidate);
        return true;
      } catch (_) {
        return false;
      }
    }

    function handleLeave(controllerId) {
      return closePeer(String(controllerId || '').trim());
    }

    async function applyQuality(value) {
      const next = resolveQualityPreset(value);
      preset = next;
      if (streaming && stream) {
        try {
          const vTracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
          for (const vt of vTracks) {
            if (typeof vt.applyConstraints === 'function') {
              await vt.applyConstraints({
                width: { ideal: next.width, max: next.width },
                height: { ideal: next.height, max: next.height },
                frameRate: { ideal: next.fps, max: next.fps },
              });
            }
          }
        } catch (_) {
          // Keep streaming even if browser rejects dynamic constraint update.
        }
        for (const entry of peers.values()) {
          if (entry && !entry.closing && entry.pc) {
            await applySenderParameters(entry.pc, next);
          }
        }
        return emitState('quality_changed');
      }
      return getState('quality_changed');
    }

    function applyPcAudioMuted(value) {
      pcAudioMuted = Boolean(value);
      if (audioRouter && typeof audioRouter.setMuted === 'function') {
        try { audioRouter.setMuted(pcAudioMuted); } catch (_) { /* ignore */ }
      }
      if (streaming) return emitState('pc_audio_changed');
      return getState('pc_audio_changed');
    }

    async function handleControl(action, value) {
      const act = String(action || '');
      if (act === 'set_quality') return applyQuality(value);
      if (act === 'set_pc_audio') return applyPcAudioMuted(value);
      return getState('');
    }

    return {
      start,
      stop,
      handleJoin,
      handleLeave,
      handleAnswer,
      handleIce,
      handleControl,
      getState,
      getPeerCount: () => peers.size,
      hasPeer: (cid) => peers.has(String(cid || '').trim()),
    };
  }

  const exported = {
    RTC_PRESETS,
    AUDIO_MAX_BITRATE,
    resolveQualityPreset,
    normalizeSdpAnswer,
    buildTabCaptureConstraints,
    applySenderParameters,
    createRtcSessionManager,
  };
  globalThis.AiyoriRtc = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }

  // Bootstrap do navegador (apenas dentro do offscreen.html)
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;

  function createBrowserAudioRouter(mediaStream, initialMuted) {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return null;
    const audioTracks = typeof mediaStream.getAudioTracks === 'function' ? mediaStream.getAudioTracks() : [];
    if (!audioTracks.length) return null;
    const ctx = new AudioCtx();
    const audioOnly = new MediaStream(audioTracks);
    const source = ctx.createMediaStreamSource(audioOnly);
    const gain = ctx.createGain();
    gain.gain.value = initialMuted ? 0 : 1;
    source.connect(gain);
    gain.connect(ctx.destination);
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    return {
      setMuted(muted) {
        gain.gain.value = muted ? 0 : 1;
        if (!muted && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(() => {});
        }
      },
      close() {
        try { source.disconnect(); } catch (_) { /* ignore */ }
        try { gain.disconnect(); } catch (_) { /* ignore */ }
        if (typeof ctx.close === 'function') {
          ctx.close().catch(() => {});
        }
      },
    };
  }

  const manager = createRtcSessionManager({
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    createPeerConnection: (cfg) => new RTCPeerConnection(cfg),
    createAudioRouter: createBrowserAudioRouter,
    send: (payload) => {
      chrome.runtime.sendMessage({ type: 'ta:rtcOut', payload }).catch(() => {});
    },
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen' || typeof msg.type !== 'string') return false;

    if (msg.type === 'rtc:start') {
      manager.start({
        streamId: msg.streamId,
        quality: msg.quality,
        pcAudioMuted: msg.pcAudioMuted,
      }).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }

    if (msg.type === 'rtc:stop') {
      const state = manager.stop(msg.reason || 'stopped');
      sendResponse({ ok: true, state });
      return false;
    }

    if (msg.type === 'rtc:join') {
      manager.handleJoin(msg.controllerId).then((ok) => sendResponse({ ok }));
      return true;
    }

    if (msg.type === 'rtc:leave') {
      const ok = manager.handleLeave(msg.controllerId);
      sendResponse({ ok });
      return false;
    }

    if (msg.type === 'rtc:answer') {
      manager.handleAnswer(msg.controllerId, msg.sdp).then((ok) => sendResponse({ ok }));
      return true;
    }

    if (msg.type === 'rtc:ice') {
      manager.handleIce(msg.controllerId, msg.candidate).then((ok) => sendResponse({ ok }));
      return true;
    }

    if (msg.type === 'rtc:control') {
      manager.handleControl(msg.action, msg.value).then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    if (msg.type === 'rtc:getState') {
      sendResponse({ ok: true, state: manager.getState('') });
      return false;
    }

    return false;
  });
})();
