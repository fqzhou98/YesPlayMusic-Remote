import express from 'express';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const publicFiles = fileURLToPath(new URL('../public', import.meta.url));
const plainActions = new Set(['play', 'pause', 'previous', 'next']);
const queueActions = new Set(['play_at', 'remove', 'clear']);
const string = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function controlArguments(body = {}) {
  const { action, value } = body;
  if (plainActions.has(action)) return [action];
  if (action === 'mute' && typeof value === 'boolean') return [action, value];
  if (action === 'volume' && Number.isFinite(value) && value >= 0 && value <= 1) return [action, value];
  if (action === 'seek' && Number.isFinite(value) && value >= 0) return [action, value];
  return null;
}

function selection(body = {}) {
  const { source, id, action } = body;
  if (!['play', 'add_next', 'add_end'].includes(action) || !string(source, 256) || !string(id, 1024)) return null;
  const selected = { action, source, id };
  for (const field of ['title', 'artist', 'album']) {
    if (string(body[field], 512)) selected[field] = body[field];
  }
  if (Number.isSafeInteger(body.duration) && body.duration >= 0) selected.duration = body.duration;
  return selected;
}

function limit(max, windowMs) {
  const entries = new Map();
  return (key) => {
    const now = Date.now();
    let entry = entries.get(key);
    if (!entry || entry.until <= now) {
      for (const [address, current] of entries) if (current.until <= now) entries.delete(address);
      if (entries.size >= 512) return false;
      entry = { until: now + windowMs, count: 0 };
      entries.set(key, entry);
    }
    return ++entry.count <= max;
  };
}

export function createWeb({ auth, playback, origin, log = () => {} }) {
  const app = express();
  const mayLogin = limit(10, 60_000);
  const mayRequest = limit(120, 60_000);
  const streams = new Set();
  app.disable('x-powered-by');
  app.use((request, response, next) => {
    const address = typeof origin === 'function' ? origin() : origin;
    const source = request.get('Origin');
    response.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (request.get('Host') !== new URL(address).host
      || (source && source !== address)
      || (request.method === 'POST' && source !== address)
      || request.get('Sec-Fetch-Site') === 'cross-site') {
      return response.status(403).json({ error: 'request_forbidden' });
    }
    next();
  });

  app.get('/connection.png', async (_request, response) => {
    const address = typeof origin === 'function' ? origin() : origin;
    response.type('png').send(await QRCode.toBuffer(address, { width: 224, margin: 2 }));
  });
  app.use(express.static(publicFiles, { dotfiles: 'deny', etag: false }));
  app.use('/api', (request, response, next) => {
    if (!mayRequest(request.ip)) return response.status(429).json({ error: 'rate_limited' });
    if (request.method === 'POST' && !request.is('application/json')) {
      return response.status(415).json({ error: 'json_required' });
    }
    next();
  }, express.json({ limit: '4kb', strict: true }));

  app.post('/api/login', async (request, response) => {
    if (!mayLogin(request.ip)) return response.status(429).json({ error: 'rate_limited' });
    const cookie = await auth.login(request.body?.key);
    if (!cookie) {
      log('authorization_failed');
      return response.status(401).json({ error: 'invalid_key' });
    }
    response.set('Set-Cookie', cookie).status(204).end();
  });

  app.use('/api', (request, response, next) => {
    if (!auth.authorized(request.get('Cookie'))) return response.status(401).json({ error: 'unauthorized' });
    next();
  });
  app.get('/api/state', (_request, response) => response.json(playback.state()));
  app.get('/api/queue', (_request, response) => response.json(playback.state().queue ?? null));
  app.get('/api/events', (request, response) => {
    if (streams.size >= 64) return response.status(429).json({ error: 'rate_limited' });
    streams.add(response);
    response.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    const cookie = request.get('Cookie');
    let blockedAt = 0;
    let latest;
    function send(snapshot) {
      if (response.writableEnded || response.destroyed) return;
      if (!auth.authorized(cookie)) {
        response.end('event: authorization\ndata: revoked\n\n');
        return;
      }
      if (blockedAt) {
        if (snapshot) latest = snapshot;
        return;
      }
      const data = snapshot ? 'data: ' + JSON.stringify(snapshot) + '\n\n' : ': keepalive\n\n';
      if (!response.write(data)) {
        blockedAt = Date.now();
        response.once('drain', () => {
          blockedAt = 0;
          const queued = latest;
          latest = undefined;
          if (queued && !response.writableEnded) send(queued);
        });
      }
    }
    const unsubscribe = playback.subscribe(send);
    let lastHeartbeat = Date.now();
    const timer = setInterval(() => {
      if (blockedAt && Date.now() - blockedAt >= 15_000) {
        response.destroy();
      } else if (!auth.authorized(cookie) || Date.now() - lastHeartbeat >= 15_000) {
        send();
        lastHeartbeat = Date.now();
      }
    }, 1_000);
    response.once('close', () => {
      clearInterval(timer);
      unsubscribe();
      streams.delete(response);
    });
    send(playback.state());
  });
  app.get('/api/search', async (request, response) => {
    if (!string(request.query.q, 200)) return response.status(400).json({ error: 'invalid_query' });
    const offset = Number(request.query.offset ?? 0);
    if (typeof request.query.offset === 'object' || !Number.isInteger(offset) || offset < 0 || offset > 10_000) {
      return response.status(400).json({ error: 'invalid_query' });
    }
    response.json(await playback.search(request.query.q.trim(), offset));
  });
  app.post('/api/control', async (request, response) => {
    const args = controlArguments(request.body);
    if (!args) return response.status(400).json({ error: 'invalid_action' });
    response.json(await playback.execute(...args));
  });
  app.post('/api/selection', async (request, response) => {
    const selected = selection(request.body);
    if (!selected) return response.status(400).json({ error: 'invalid_selection' });
    response.json(await playback.select(selected));
  });
  app.get('/api/playlists', async (_request, response) => response.json(await playback.playlists()));
  app.get('/api/daily', async (request, response) => {
    const { platform } = request.query;
    if (platform !== undefined && platform !== 'netease' && platform !== 'qq') {
      return response.status(400).json({ error: 'invalid_selection' });
    }
    response.json(await playback.daily(platform));
  });
  app.get('/api/playlists/qq', async (_request, response) => response.json(await playback.qqPlaylists()));
  app.get('/api/playlists/tracks', async (request, response) => {
    const { source, id, offset: rawOffset = '0' } = request.query;
    const offset = Number(rawOffset);
    if (!string(source, 256) || !string(id, 1024) || typeof rawOffset !== 'string'
      || !/^\d{1,6}$/.test(rawOffset) || offset > 20_000) {
      return response.status(400).json({ error: 'invalid_selection' });
    }
    response.json(await playback.playlistTracks(source, id, offset));
  });
  app.post('/api/playlists/play', async (request, response) => {
    const { source, id } = request.body ?? {};
    if (!string(source, 256) || !string(id, 1024)) return response.status(400).json({ error: 'invalid_selection' });
    response.json(await playback.playPlaylist(source, id));
  });
  app.post('/api/queue', async (request, response) => {
    const { action, index, version, confirmed } = request.body ?? {};
    if (!queueActions.has(action) || !string(version, 64)
      || (action === 'clear' ? confirmed !== true : !Number.isSafeInteger(index) || index < 0)) {
      return response.status(400).json({ error: 'invalid_queue_action' });
    }
    response.json(await playback.changeQueue({ action, index, version }));
  });
  app.use((_request, response) => response.status(404).json({ error: 'not_found' }));
  app.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error.code && Number.isInteger(error.httpStatus)) {
      log('operation_failed', error.code);
      return response.status(error.httpStatus).json({ error: error.code });
    }
    if (error.type === 'entity.too.large') return response.status(413).json({ error: 'body_too_large' });
    if (error.type === 'entity.parse.failed') return response.status(400).json({ error: 'invalid_json' });
    log('operation_failed', 'internal_error');
    response.status(500).json({ error: 'internal_error' });
  });
  app.closeStreams = () => { for (const response of streams) response.end(); };
  return app;
}
