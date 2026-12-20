// Testes unitários de extension/cr-catalog.js (normalização, sanitização, allowlist de URLs e cache/retry de auth)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isValidCrWatchUrl,
  normalizeThumbUrl,
  normalizeWatchHistory,
  normalizeWatchlist,
  normalizeSearch,
  normalizeSeasons,
  normalizeEpisodes,
  createCrCatalog,
} = require('../extension/cr-catalog.js');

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

await test('isValidCrWatchUrl aceita URLs Crunchyroll /watch/ válidas e rejeita maliciosas', () => {
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/watch/GE00384155JAJP/an-unwanted-repayment'), true);
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/pt-br/watch/GE00384155JAJP'), true);
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/en/watch/GY123456/ep-1'), true);

  assert.equal(isValidCrWatchUrl('http://www.crunchyroll.com/watch/GE00384155JAJP/slug'), false);
  assert.equal(isValidCrWatchUrl('javascript:alert(1)'), false);
  assert.equal(isValidCrWatchUrl('https://evil.com/watch/GE00384155JAJP/slug'), false);
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/pt-br/series/GT00383999/firefly'), false);
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/watch/GE00384155JAJP?foo=bar'), false);
  assert.equal(isValidCrWatchUrl('https://www.crunchyroll.com/watch/GE00384155JAJP#hash'), false);
  assert.equal(isValidCrWatchUrl(''), false);
});

await test('normalizeThumbUrl escolhe largura ideal e bloqueia hosts não autorizados', () => {
  const images = {
    thumbnail: [[
      { width: 320, height: 180, source: 'https://www.crunchyroll.com/imgsrv/display/thumbnail/320x180/a.png' },
      { width: 600, height: 338, source: 'https://imgsrv.crunchyroll.com/display/thumbnail/600x338/a.png' },
    ]],
  };
  assert.equal(
    normalizeThumbUrl(images),
    'https://www.crunchyroll.com/imgsrv/display/thumbnail/320x180/a.png',
  );
  assert.equal(
    normalizeThumbUrl({ thumbnail: [[{ width: 600, source: 'https://evil.example/a.png' }]] }),
    '',
  );
});

await test('normalizeWatchHistory deduplica por série, prefere versão original e não vaza credenciais', () => {
  const raw = {
    data: [
      {
        id: 'GE00384156PTBR',
        parent_id: 'GT00383999',
        playhead: 120,
        fully_watched: false,
        panel: {
          title: 'Tennyojima',
          slug_title: 'tennyo-island',
          images: { thumbnail: [[{ width: 600, source: 'https://www.crunchyroll.com/imgsrv/a.png' }]] },
          episode_metadata: {
            series_id: 'GT00383999',
            series_title: 'Firefly Wedding',
            season_number: 1,
            episode_number: 2,
            duration_ms: 1375084,
            audio_locale: 'pt-BR',
            is_dubbed: true,
            versions: [
              { guid: 'GE00384156JAJP', audio_locale: 'ja-JP', original: true },
              { guid: 'GE00384156PTBR', audio_locale: 'pt-BR', original: false },
            ],
          },
        },
      },
      {
        id: 'GE00384155JAJP',
        parent_id: 'GT00383999',
        playhead: 1300,
        fully_watched: true,
        panel: { title: 'Ep 1', slug_title: 'ep-1', episode_metadata: { series_id: 'GT00383999', duration_ms: 1370000 } },
      },
    ],
  };
  const out = normalizeWatchHistory(raw);
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].id, 'GE00384156JAJP');
  assert.equal(out.items[0].url, 'https://www.crunchyroll.com/watch/GE00384156JAJP/tennyo-island');
  assert.equal(out.items[0].durationSec, 1375);
  assert.equal(out.items[0].playheadSec, 120);
  assert.equal(out.items[0].audioLocale, 'ja-JP');
  const dump = JSON.stringify(out);
  assert.equal(/access_token|refresh_token|account_id|etp_rt/i.test(dump), false);
});

await test('normalizeWatchlist, normalizeSearch, normalizeSeasons e normalizeEpisodes', () => {
  const wl = normalizeWatchlist({
    data: [
      {
        playhead: 84,
        never_watched: false,
        panel: {
          type: 'episode',
          id: 'GEVUZE07W',
          title: 'Ep 1',
          slug_title: 'meet-the-angel',
          images: { thumbnail: [[{ width: 320, source: 'https://www.crunchyroll.com/imgsrv/w.png' }]] },
          episode_metadata: {
            series_id: 'G9VHN91DJ',
            series_title: 'Angel Next Door',
            season_number: 1,
            episode_number: 1,
            duration_ms: 1420000,
            audio_locale: 'ja-JP',
          },
        },
      },
      {
        playhead: 0,
        never_watched: true,
        panel: { type: 'series', id: 'GYQ4MW246', title: 'Naruto Shippuden' },
      },
    ],
  });
  assert.equal(wl.items.length, 2);
  assert.equal(wl.items[0].seriesId, 'G9VHN91DJ');
  assert.equal(wl.items[0].kind, 'episode');
  assert.equal(wl.items[1].kind, 'series');
  assert.equal(wl.items[1].url, '');

  const sr = normalizeSearch({
    data: [
      { type: 'top_results', items: [{ id: 'IGNORE1', title: 'ignored' }] },
      {
        type: 'series',
        items: [{
          id: 'GYQ4MW246',
          title: 'Naruto Shippuden',
          series_metadata: { season_count: 17, episode_count: 500, is_dubbed: true, is_subbed: true },
          images: { poster_tall: [[{ width: 240, source: 'https://www.crunchyroll.com/imgsrv/n.png' }]] },
        }],
      },
    ],
  });
  assert.equal(sr.items.length, 1);
  assert.equal(sr.items[0].episodeCount, 500);

  const se = normalizeSeasons({
    data: [{
      id: 'GS00384024PTBR',
      series_id: 'GT00383999',
      title: 'Season 1',
      season_number: 1,
      number_of_episodes: 11,
      audio_locale: 'pt-BR',
      versions: [
        { guid: 'GS00384024JAJP', audio_locale: 'ja-JP', original: true },
        { guid: 'GS00384024PTBR', audio_locale: 'pt-BR', original: false },
      ],
    }],
  }, 'GT00383999');
  assert.equal(se.items[0].id, 'GS00384024JAJP');

  const ep = normalizeEpisodes({
    data: [{
      id: 'GE00384155PTBR',
      series_id: 'GT00383999',
      series_title: 'Firefly Wedding',
      title: 'Ep 1',
      slug_title: 'an-unwanted-repayment',
      season_number: 1,
      episode_number: 1,
      duration_ms: 1374959,
      versions: [
        { guid: 'GE00384155JAJP', audio_locale: 'ja-JP', original: true },
        { guid: 'GE00384155PTBR', audio_locale: 'pt-BR', original: false },
      ],
    }],
  }, 'GS00384024JAJP');
  assert.equal(ep.items[0].id, 'GE00384155JAJP');
  assert.equal(ep.items[0].url, 'https://www.crunchyroll.com/watch/GE00384155JAJP/an-unwanted-repayment');
});

await test('createCrCatalog faz cache do token, retry único em 401 e retorna not_authenticated sem credenciais', async () => {
  let now = 1_000_000;
  let authCalls = 0;
  let apiCalls = 0;
  const cat = createCrCatalog({
    now: () => now,
    deviceId: 'test-device',
    fetch: async (url) => {
      if (url.includes('/auth/v1/token')) {
        authCalls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: `tok-${authCalls}`, account_id: 'acc-secret', expires_in: 300 }),
        };
      }
      apiCalls++;
      if (apiCalls === 2) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    },
  });

  const r1 = await cat.handleRequest('continue_watching', {});
  assert.equal(r1.ok, true);
  assert.equal(authCalls, 1);

  // Segunda chamada dentro do TTL usa cache, toma 401 e faz 1 retry renovando o token
  const r2 = await cat.handleRequest('watchlist', {});
  assert.equal(r2.ok, true);
  assert.equal(authCalls, 2);
  assert.equal(apiCalls, 3);
  assert.equal(JSON.stringify(r2).includes('acc-secret'), false);
  assert.equal(JSON.stringify(r2).includes('tok-'), false);

  // Falha de auth retorna not_authenticated
  const unauthCat = createCrCatalog({
    fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  const r3 = await unauthCat.handleRequest('continue_watching', {});
  assert.deepEqual(r3, { ok: false, data: {}, error: 'not_authenticated' });

  // op / params inválidos
  assert.deepEqual(await cat.handleRequest('hack_op', {}), { ok: false, data: {}, error: 'invalid_op' });
  assert.deepEqual(await cat.handleRequest('series_seasons', { seriesId: '../bad' }), { ok: false, data: {}, error: 'invalid_params' });
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
