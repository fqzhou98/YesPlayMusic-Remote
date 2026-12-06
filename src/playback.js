import { createHash } from 'node:crypto';
import { ServiceError } from './errors.js';
import { isQqPlaylist, qqSource } from './multisource.js';

const text = (value) => typeof value === 'string' ? value : '';
const number = (value) => Number.isFinite(value) ? value : 0;
const supportedTitle = (value) => text(value).slice(0, 512);

function track(value = {}) {
  return {
    title: supportedTitle(value?.title), artist: supportedTitle(value?.artist), album: supportedTitle(value?.album),
    source: text(value?.source), id: text(value?.id), duration: number(value?.duration),
  };
}

function snapshot(raw, queue) {
  if (typeof raw.playing !== 'boolean') throw new ServiceError('invalid_player_response', 502);
  return {
    connected: true, playing: raw.playing, track: raw.hasQueue === false ? null : track(raw.track),
    position: number(raw.position), duration: number(raw.duration), volume: number(raw.volume), muted: raw.muted === true,
    activeSource: text(raw.activeSource), queue,
  };
}

function decodeQueue(raw) {
  if (!Array.isArray(raw.tracks) || raw.total !== raw.tracks.length || !Number.isInteger(raw.index)) {
    throw new ServiceError('invalid_player_response', 502);
  }
  const tracks = raw.tracks.map(track);
  const name = supportedTitle(raw.name);
  const from = /^playlist:([^/]+)\/(.+)$/.exec(text(raw.from));
  const playlist = from ? { source: from[1], id: from[2] } : null;
  const version = createHash('sha256').update(JSON.stringify([name, raw.index, tracks, playlist])).digest('hex');
  return { version, name, index: raw.index, tracks, playlist };
}

export function createPlayback({ mcp, multisource, interval = 1_000, log = () => {} }) {
  const listeners = new Set();
  let state = { connected: false, track: null, queue: null };
  let tail = Promise.resolve();
  let pending = 0;
  let timer;
  let running = false;
  let lastQueueAt = 0;

  function update(next) {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    const wasConnected = state.connected;
    state = next;
    if (wasConnected && !next.connected) log('player_disconnected');
    for (const notify of listeners) notify(state);
  }

  function unavailable(error) {
    if (error.httpStatus === 503 || error.httpStatus === 502) {
      update({ connected: false, track: null, queue: null, reason: error.code });
    }
  }

  function enqueue(work) {
    if (pending >= 16) throw new ServiceError('busy', 429);
    pending++;
    const task = tail.then(work).catch((error) => {
      unavailable(error);
      throw error;
    }).finally(() => { pending--; });
    tail = task.catch(() => {});
    return task;
  }

  async function refresh(forceQueue = false) {
    const raw = await mcp.tool('get_now_playing');
    let queue = state.queue;
    if (forceQueue || !queue || raw.queueLength !== queue.tracks.length || raw.queueIndex !== queue.index
      || Date.now() - lastQueueAt >= 2_000) {
      queue = decodeQueue(await mcp.queue());
      lastQueueAt = Date.now();
    }
    update(snapshot(raw, queue));
    return state;
  }

  async function mutate(name, args, options) {
    await mcp.tool(name, args, true, options);
    try {
      return await refresh(true);
    } catch (error) {
      unavailable(error);
      throw new ServiceError('operation_unconfirmed', 503);
    }
  }

  async function userPlaylists(expectedSource) {
    const available = await mcp.sources();
    const source = available.sources?.find(({ id }) => id === available.activeSource);
    if (expectedSource && expectedSource !== source?.id) throw new ServiceError('playlist_source_changed', 409);
    if (!source?.ops?.includes('playlists')) throw new ServiceError('playlists_unsupported', 422);
    if (!source.loggedIn) throw new ServiceError('playlists_login_required', 422);
    const result = await mcp.listPlaylists(source.id);
    if (!Array.isArray(result.playlists) || result.source !== source.id) {
      throw new ServiceError('playlists_load_failed', 422);
    }
    return {
      source: source.id,
      accountName: supportedTitle(source.account?.name).trim(),
      canPlay: source.ops.includes('playlist'),
      playlists: result.playlists.flatMap((item) => {
        const id = text(item?.id);
        return id ? [{
          id,
          name: supportedTitle(item.name),
          trackCount: Number.isInteger(item.trackCount) && item.trackCount > 0 ? item.trackCount : null,
        }] : [];
      }),
    };
  }

  async function tick() {
    if (!running) return;
    if (pending === 0) await enqueue(refresh).catch(() => {});
    if (running) timer = setTimeout(tick, interval);
  }

  return {
    start() {
      if (running) return;
      running = true;
      void tick();
    },
    async close() {
      running = false;
      clearTimeout(timer);
      await tail;
      await mcp.close();
    },
    state: () => state,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    execute(action, value) {
      return enqueue(async () => {
        if (!state.connected) await refresh(true);
        if (action === 'seek') {
          const current = await mcp.tool('get_now_playing');
          if (!(current.duration > 0) || value > current.duration) throw new ServiceError('invalid_seek', 422);
        }
        return mutate('control_playback', { action: action === 'previous' ? 'prev' : action, value });
      });
    },
    search(query, offset) {
      return enqueue(async () => {
        const current = await mcp.tool('get_now_playing');
        const source = text(current.activeSource);
        if (!source || source === 'all') throw new ServiceError('search_unsupported', 422);
        const result = await mcp.tool('search_music', { query, kind: 'tracks', source, offset, limit: 15 });
        if (result.errors && Object.keys(result.errors).length) throw new ServiceError('search_failed', 422);
        const tracks = (result.tracks ?? []).map((item) => ({
          ...track(item), source: text(item.source) || source, unavailable: item.unavailable === true,
        }));
        return { tracks, more: result.more === true };
      });
    },
    select({ action, ...selected }) {
      return enqueue(() => mutate(action === 'play' ? 'play_tracks' : 'manage_queue',
        action === 'play' ? { ...selected, kind: 'track' } : { ...selected, action }));
    },
    playlists() {
      return enqueue(() => userPlaylists());
    },
    async qqPlaylists() {
      if (!multisource) throw new ServiceError('qq_plugin_unavailable', 422);
      const available = await enqueue(() => mcp.sources());
      if (!available.sources?.some(({ id }) => id === qqSource)) throw new ServiceError('qq_plugin_unavailable', 422);
      return { source: qqSource, canPlay: false, ...await multisource.list() };
    },
    async daily(platform) {
      const available = await enqueue(() => mcp.sources());
      const source = available.sources?.find(({ id }) => id === available.activeSource);
      if (!multisource || !available.sources?.some(({ id }) => id === qqSource) || (!platform && source?.id !== qqSource)) {
        throw new ServiceError('daily_unsupported', 422);
      }
      const accountId = source?.id === qqSource && source.loggedIn ? text(source.account?.id) : '';
      if (!platform && !accountId) throw new ServiceError('daily_login_required', 422);
      const accountProvider = accountId.split(':', 1)[0];
      const provider = platform ?? accountProvider;
      if (provider !== 'netease' && provider !== 'qq') throw new ServiceError('daily_unsupported', 422);
      return { source: qqSource, platform: provider,
        ...await multisource.daily(provider, accountProvider === provider ? accountId : undefined) };
    },
    playlistTracks(source, id, offset) {
      if (isQqPlaylist(source, id) && multisource) return multisource.detail(id, offset);
      return enqueue(async () => {
        const list = await userPlaylists(source);
        if (!list.canPlay) throw new ServiceError('playlists_unsupported', 422);
        const item = list.playlists.find((entry) => entry.id === id);
        if (!item) throw new ServiceError('playlist_missing', 409);
        if (offset >= 200) throw new ServiceError('playlist_detail_limit', 422);
        const result = await mcp.playlist(source, id, Math.min(200, offset + 50));
        if (!Array.isArray(result.tracks) || result.source !== source) throw new ServiceError('playlists_load_failed', 422);
        const tracks = result.tracks.slice(offset).map((value) => ({
          ...track(value), source: text(value.source) || source, unavailable: value.unavailable === true,
        }));
        const trackCount = Math.max(number(result.trackCount), item.trackCount ?? 0, result.tracks.length);
        return { name: item.name, trackCount, tracks, more: tracks.length > 0 && result.tracks.length < Math.min(200, trackCount) };
      });
    },
    playPlaylist(source, id) {
      return enqueue(async () => {
        const list = await userPlaylists(source);
        if (!list.canPlay) throw new ServiceError('playlists_play_unsupported', 422);
        if (!list.playlists.some((item) => item.id === id)) throw new ServiceError('playlist_missing', 409);
        return mutate('play_tracks', { source, id, kind: 'playlist' }, { timeout: 8_000 });
      });
    },
    changeQueue({ action, index, version }) {
      return enqueue(async () => {
        const latest = await refresh(true);
        if (latest.queue.version !== version) throw new ServiceError('queue_changed', 409);
        if (action !== 'clear' && index >= latest.queue.tracks.length) throw new ServiceError('invalid_queue_action', 400);
        return mutate('manage_queue', { action, index });
      });
    },
  };
}
