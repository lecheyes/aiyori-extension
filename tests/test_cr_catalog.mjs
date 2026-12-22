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
  normalizeBrowse,
  normalizeCategories,
  normalizeBrowseSort,
  normalizeCategoryId,
  currentSeasonTag,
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

await test('normalizeBrowse usa o formato real de /discover/browse, deduplica e calcula paginação', () => {
  const raw = {
    total: 1662,
    data: [
      {
        id: 'GR751KNZY', type: 'series', title: 'Attack on Titan', slug_title: 'attack-on-titan',
        linked_resource_key: 'cms:/series/GR751KNZY', external_id: 'SRZ.254209',
        images: {
          poster_wide: [[{ width: 320, height: 180, type: 'poster_wide', source: 'https://www.crunchyroll.com/imgsrv/display/thumbnail/320x180/catalog/crunchyroll/a.png' }]],
          poster_tall: [[{ width: 60, height: 90, source: 'https://evil.example/x.png' }]],
        },
        series_metadata: { season_count: 6, episode_count: 100, is_dubbed: true, is_subbed: true, is_simulcast: false, audio_locales: ['ja-JP'] },
      },
      { id: 'GR751KNZY', type: 'series', title: 'dup' },
      { id: '../evil', type: 'series', title: 'bad id' },
      { id: 'GEXYZ1234', type: 'episode', title: 'not a series' },
      { id: 'GT00383997', type: 'series', title: '<img src=x onerror=1>', series_metadata: { is_simulcast: true } },
    ],
  };
  const out = normalizeBrowse(raw, 24);
  assert.equal(out.items.length, 2);
  assert.deepEqual(out.items[0], {
    id: 'GR751KNZY', seriesId: 'GR751KNZY', title: 'Attack on Titan', seasonCount: 6, episodeCount: 100,
    thumb: 'https://www.crunchyroll.com/imgsrv/display/thumbnail/320x180/catalog/crunchyroll/a.png',
    isDub: true, isSub: true, isSimulcast: false,
  });
  assert.equal(out.items[1].isSimulcast, true);
  assert.equal(out.items[1].title, '<img src=x onerror=1>'); // texto puro; a UI renderiza via textContent
  assert.equal(out.total, 1662);
  assert.equal(out.start, 24);
  assert.equal(out.nextStart, 29);
  assert.equal(out.hasMore, true);
  const s = JSON.stringify(out);
  for (const leak of ['linked_resource_key', 'external_id', 'evil.example', 'audio_locales']) assert.equal(s.includes(leak), false);

  const last = normalizeBrowse({ total: 30, data: Array.from({ length: 6 }, (_, i) => ({ id: `GRAAAA${i}`, type: 'series' })) }, 24);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextStart, 0);
  assert.equal(normalizeBrowse({ total: 50, data: [] }, 2000).hasMore, false);
  assert.deepEqual(normalizeBrowse(null).items, []);
});

await test('normalizeCategories, sort allowlist, categoria e seasonal_tag', () => {
  const cats = normalizeCategories({
    data: [
      { id: 'action', localization: { title: 'Ação' }, images: { background: [] } },
      { id: 'slice of life', localization: { title: 'Slice-of-Life' } },
      { id: 'bad/../id', localization: { title: 'x' } },
      { id: 'sci-fi' },
    ],
  });
  assert.deepEqual(cats.items, [
    { id: 'action', title: 'Ação' },
    { id: 'slice of life', title: 'Slice-of-Life' },
    { id: 'sci-fi', title: 'sci-fi' },
  ]);
  assert.equal(normalizeBrowseSort('popular'), 'popular');
  assert.equal(normalizeBrowseSort('new'), 'new');
  assert.equal(normalizeBrowseSort('simulcast'), 'simulcast');
  assert.equal(normalizeBrowseSort('popularity'), '');
  assert.equal(normalizeBrowseSort('__proto__'), '');
  assert.equal(normalizeCategoryId('Action'), 'action');
  assert.equal(normalizeCategoryId('a&b=c'), '');
  assert.equal(currentSeasonTag(Date.UTC(2026, 11, 22)), 'fall-2026');
  assert.equal(currentSeasonTag(Date.UTC(2027, 0, 5)), 'winter-2027');
  assert.equal(currentSeasonTag(Date.UTC(2026, 6, 1)), 'summer-2026');
});

await test('handleRequest browse/categories monta URL validada, limita paginação, usa cache TTL e não vaza credenciais', async () => {
  let now = Date.UTC(2026, 11, 22);
  const urls = [];
  const cat = createCrCatalog({
    now: () => now,
    deviceId: 'test-device',
    fetch: async (url, opts) => {
      if (url.includes('/auth/v1/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok-secret', account_id: 'acc-secret', expires_in: 3600 }) };
      }
      urls.push(url);
      assert.equal(opts.headers.Authorization, 'Bearer tok-secret');
      if (url.includes('/discover/categories')) {
        return { ok: true, status: 200, json: async () => ({ total: 1, data: [{ id: 'action', localization: { title: 'Ação' } }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ total: 100, data: [{ id: 'GR751KNZY', type: 'series', title: 'AoT' }] }) };
    },
  });

  const r1 = await cat.handleRequest('browse', { sort: 'simulcast', category: 'action', start: 99999, n: 500 });
  assert.equal(r1.ok, true);
  const u = new URL(urls[0]);
  assert.equal(u.origin + u.pathname, 'https://www.crunchyroll.com/content/v2/discover/browse');
  assert.equal(u.searchParams.get('sort_by'), 'popularity');
  assert.equal(u.searchParams.get('seasonal_tag'), 'fall-2026');
  assert.equal(u.searchParams.get('categories'), 'action');
  assert.equal(u.searchParams.get('start'), '2000');
  assert.equal(u.searchParams.get('n'), '24');
  assert.equal(u.searchParams.get('type'), 'series');
  assert.equal(urls[0].includes('acc-secret'), false);

  // Cache TTL: mesma consulta não bate na API; após expirar, bate de novo
  await cat.handleRequest('browse', { sort: 'simulcast', category: 'action', start: 99999, n: 500 });
  assert.equal(urls.length, 1);
  now += 61_000;
  await cat.handleRequest('browse', { sort: 'simulcast', category: 'action', start: 99999, n: 500 });
  assert.equal(urls.length, 2);

  const r2 = await cat.handleRequest('browse', { sort: 'new', start: -5 });
  const u2 = new URL(urls[2]);
  assert.equal(u2.searchParams.get('sort_by'), 'newly_added');
  assert.equal(u2.searchParams.get('start'), '0');
  assert.equal(u2.searchParams.has('seasonal_tag'), false);
  assert.equal(u2.searchParams.has('categories'), false);
  assert.equal(r2.data.hasMore, true);
  assert.equal(r2.data.nextStart, 1);

  const r3 = await cat.handleRequest('categories', {});
  assert.deepEqual(r3, { ok: true, data: { items: [{ id: 'action', title: 'Ação' }] }, error: '' });
  await cat.handleRequest('categories', {});
  assert.equal(urls.filter((x) => x.includes('/discover/categories')).length, 1);

  for (const res of [r1, r2, r3]) {
    const s = JSON.stringify(res);
    assert.equal(s.includes('tok-secret'), false);
    assert.equal(s.includes('acc-secret'), false);
  }

  assert.deepEqual(await cat.handleRequest('browse', { sort: 'popularity' }), { ok: false, data: {}, error: 'invalid_params' });
  assert.deepEqual(await cat.handleRequest('browse', { sort: 'popular', category: 'a&b=c' }), { ok: false, data: {}, error: 'invalid_params' });
});

await test('normalizeVersions e episode_versions retornam versões sanitizadas sem vazar tokens', async () => {
  const { normalizeVersions, normalizeEpisodes } = require('../extension/cr-catalog.js');
  const vers = normalizeVersions([
    { audio_locale: 'ja-JP', guid: 'GE111JAJP', original: true },
    { audio_locale: 'pt-BR', guid: 'GE111PTBR', original: false },
    { audio_locale: 'ja-JP', guid: 'GE111JAJP', original: true },
    { audio_locale: 'en-US', guid: 'bad id!', original: false },
  ], 'GE111JAJP', 'ja-JP', 'my-ep');
  assert.equal(vers.length, 2);
  assert.equal(vers[0].guid, 'GE111JAJP');
  assert.equal(vers[1].guid, 'GE111PTBR');
  assert.equal(vers[1].url, 'https://www.crunchyroll.com/watch/GE111PTBR/my-ep');

  const eps = normalizeEpisodes({
    data: [{
      id: 'GE111PTBR',
      series_id: 'GS999',
      title: 'Ep 1',
      slug_title: 'my-ep',
      audio_locale: 'pt-BR',
      versions: [
        { audio_locale: 'ja-JP', guid: 'GE111JAJP', original: true },
        { audio_locale: 'pt-BR', guid: 'GE111PTBR', original: false },
      ],
    }],
  }, 'S1');
  assert.equal(eps.items[0].versions.length, 2);
  assert.equal(eps.items[0].id, 'GE111JAJP');

  let objCalls = 0;
  const cat = createCrCatalog({
    fetch: async (url) => {
      if (url.includes('/auth/v1/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok-secret', account_id: 'acc-secret', expires_in: 300 }) };
      }
      if (url.includes('/content/v2/cms/objects/GE111JAJP')) {
        objCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{
              slug_title: 'my-ep',
              episode_metadata: {
                audio_locale: 'ja-JP',
                versions: [
                  { audio_locale: 'ja-JP', guid: 'GE111JAJP', original: true },
                  { audio_locale: 'en-US', guid: 'GE111ENUS', original: false },
                ],
                subtitle_locales: ['pt-BR', 'en-US'],
              },
            }],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  const res1 = await cat.handleRequest('episode_versions', { episodeId: 'GE111JAJP', locale: 'pt-BR' });
  const res2 = await cat.handleRequest('episode_versions', { episodeId: 'GE111JAJP', locale: 'pt-BR' });
  assert.equal(res1.ok, true);
  assert.equal(res1.data.versions.length, 2);
  assert.deepEqual(res1.data.subtitleLocales, ['pt-BR', 'en-US']);
  assert.equal(objCalls, 1, 'cache curto deve evitar segunda chamada');
  assert.equal(JSON.stringify(res1).includes('tok-secret'), false);
  assert.deepEqual(await cat.handleRequest('episode_versions', { episodeId: 'bad!' }), { ok: false, data: {}, error: 'invalid_params' });
  assert.equal(res2.ok, true);
});

console.log(`\nTotal: ${ok} ok, ${bad} falha(s)`);
process.exit(bad ? 1 : 0);
