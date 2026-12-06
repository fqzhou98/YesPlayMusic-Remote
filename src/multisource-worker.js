import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const text = (value) => typeof value === 'string' ? value.slice(0, 512) : '';
const asNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const { root, id, offset = 0, dailyAccount, dailyProvider } = workerData;
const pluginDir = join(root, 'plugins', 'multisource');
const dataDir = join(root, 'plugin-data', 'multisource');
const fromPlugin = (file) => import(pathToFileURL(join(pluginDir, file)).href);
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

async function catalog(cgi, model, account, credential) {
  const created = await cgi('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin: account.id });
  const saved = [];
  if (credential.encryptUin) {
    for (let offset = 0; offset <= 20_000;) {
      const page = await cgi('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo',
        { uin: credential.encryptUin, offset, size: 100 });
      const rows = model.list(page.v_list);
      saved.push(...rows);
      offset += rows.length;
      if (!rows.length || (page.total != null ? offset >= Number(page.total) : rows.length < 100)) break;
    }
  }
  const items = new Map();
  for (const item of [...model.list(created.v_playlist), ...saved]) {
    const id = String(item.tid || item.dissid || item.disstid || item.id || '');
    if (item.invalid === true || !/^[1-9][0-9]{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) continue;
    const name = text(model.clean(item.dirName || item.title || item.dissname || item.name || item.diss_name)).trim();
    const trackCount = Math.max(0, asNumber(item.songNum ?? item.songnum ?? item.song_cnt ?? item.total_song_num));
    const prior = items.get(id);
    if ((!name && !trackCount) || (prior && (prior.name || !name))) continue;
    items.set(id, { id, name, trackCount });
  }
  return [...items.values()];
}

async function configurePlugin() {
  let manifest;
  try { manifest = json(join(pluginDir, 'plugin.json')); } catch {
    throw Object.assign(new Error(), { code: 'qq_plugin_unavailable' });
  }
  if (manifest.id !== 'multisource' || manifest.repository !== 'https://github.com/Linmord/ypm-plugin-lingaiyuelx') {
    throw Object.assign(new Error(), { code: 'qq_plugin_unavailable' });
  }

  const { installHost } = await fromPlugin('console/host-shim.mjs');
  installHost({ dataDir, pluginDir, getSettings: () => {
    try { return json(join(dataDir, 'settings.json')); } catch { return {}; }
  } });
  const host = globalThis.host;
  const changes = new Map();
  const originalGet = host.storage.get;
  host.storage.get = (key) => changes.has(key) ? changes.get(key) : originalGet(key);
  host.storage.set = (key, value) => changes.set(key, value);
  host.storage.remove = (key) => changes.set(key, undefined);
  host.spawn = () => { throw new Error('This request may only read music data'); };
  return host;
}

function serializeTrack(song, provider) {
  return {
    id: song.id ? provider + ':' + song.id : '', source: 'multisource', title: text(song.name),
    artist: Array.isArray(song.artists) ? song.artists.map((artist) => text(artist.name)).filter(Boolean).join('、') : '',
    album: text(song.album?.name), duration: Math.round(asNumber(song.duration) / 1000), unavailable: song.unavailable === true,
  };
}

function verifyDailyAccount(provider, account) {
  if (dailyAccount && provider + ':' + account.id !== dailyAccount) {
    throw Object.assign(new Error(), { code: 'daily_account_changed' });
  }
}

async function readNeteaseDaily() {
  const { requireAccount } = await fromPlugin('providers/netease/client.js');
  const account = requireAccount();
  verifyDailyAccount('netease', account);
  const { browse } = await fromPlugin('providers/netease/api.js');
  const page = await browse({ page: 'daily' });
  return {
    accountName: text(account.name).trim(),
    name: text(page.title) || '每日推荐歌曲',
    tracks: page.sections.flatMap((section) => (section.tracks ?? []).map((song) => serializeTrack(song, 'netease'))),
  };
}

const qqDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });

async function readQqDaily(host) {
  if ((host.storage.get('hiddenProviders') ?? []).includes('qq')) {
    throw Object.assign(new Error(), { code: 'signIn' });
  }
  const { cgi, requireAccount } = await fromPlugin('providers/qq/client.js');
  const account = requireAccount();
  verifyDailyAccount('qq', account);
  const today = qqDate.format(new Date());
  const feed = await cgi('music.recommend.RecommendFeed', 'get_recommend_feed',
    { direction: 0, page: 1, v_cache: [], v_uniq: [], s_num: 0 });
  const cards = (feed.v_shelf ?? []).flatMap((shelf) => (shelf.v_niche ?? []).flatMap((niche) => niche.v_card ?? []));
  // The QQ daily playlist is a dated account card, distinct from the public recommendation feed.
  const daily = cards.filter((card) => Number(card.subtype) === 510 && Number.isSafeInteger(Number(card.id))
    && Number(card.id) > 0 && Number(card.time) > 0 && Number(card.time) < 4_102_444_800
    && qqDate.format(new Date(Number(card.time) * 1_000)) === today);
  if (daily.length !== 1) throw new Error('No unique QQ daily playlist for today');
  const result = await cgi('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
    disstid: Number(daily[0].id), dirid: 0, tag: 1, userinfo: 1, orderlist: 1, song_begin: 0, song_num: 50,
  });
  if (qqDate.format(new Date()) !== today) throw new Error('QQ daily request crossed midnight');
  const model = await fromPlugin('providers/qq/models.js');
  const page = result.cdlist?.[0] ?? result;
  const tracks = model.list(page.songlist).map(model.track).map((song) => serializeTrack(song, 'qq')).filter((song) => song.id);
  if (!tracks.length) throw new Error('QQ daily playlist returned no tracks');
  return { accountName: text(account.name).trim(), name: '每日 30 首', tracks };
}

async function readPlaylists(host) {
  if ((host.storage.get('hiddenProviders') ?? []).includes('qq')) {
    throw Object.assign(new Error(), { code: 'signIn' });
  }

  const { cgi, requireAccount, session } = await fromPlugin('providers/qq/client.js');
  const model = await fromPlugin('providers/qq/models.js');
  const account = requireAccount();
  const items = await catalog(cgi, model, account, session());
  if (!id) {
    return {
      accountName: text(account.name).trim(),
      playlists: items.map((item) => ({ ...item, id: 'qq:' + item.id })),
    };
  }
  const item = items.find((playlist) => String(playlist.id) === id);
  if (!item) throw Object.assign(new Error(), { code: 'playlist_missing' });
  // 0.3.6 omits the method argument in its playlist detail call. The provider's liked-songs call uses this RPC.
  const result = await cgi('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
    disstid: Number(id), dirid: 0, tag: 1, userinfo: 1, orderlist: 1,
    song_begin: offset, song_num: 100, onlysonglist: offset ? 1 : 0,
  });
  const page = result.cdlist?.[0] ?? result;
  const songs = model.list(page.songlist);
  const total = asNumber(page.total_song_num ?? page.songnum ?? item.trackCount) || offset + songs.length;
  const tracks = songs.map(model.track).map((song) => serializeTrack(song, 'qq'));
  return { name: text(item.name), trackCount: total, tracks, more: songs.length > 0 && offset + songs.length < total };
}

try {
  const host = await configurePlugin();
  const value = dailyProvider === 'qq' ? await readQqDaily(host)
    : dailyProvider === 'netease' ? await readNeteaseDaily() : await readPlaylists(host);
  parentPort.postMessage({ value });
} catch (error) {
  const code = error.code === 'signIn' ? dailyProvider ? 'daily_login_required' : 'qq_login_required'
    : ['qq_plugin_unavailable', 'playlist_missing', 'daily_account_changed'].includes(error.code)
      ? error.code : dailyProvider ? 'daily_unavailable' : 'qq_unavailable';
  parentPort.postMessage({ error: code });
}
