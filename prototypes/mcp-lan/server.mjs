import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import express from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { isIPv4 } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const actions = ['pause', 'play', 'next'];
const requiredTools = ['get_now_playing', 'control_playback'];
const page = fileURLToPath(new URL('./probe.html', import.meta.url));
const digest = (value) => createHash('sha256').update(value).digest();
const requestOptions = { timeout: 3_000 };

function decodeState(result) {
  if (result.isError) throw new Error('tool_rejected');
  const text = result.content.find((item) => item.type === 'text')?.text;
  const state = JSON.parse(text);
  if (typeof state.playing !== 'boolean') throw new Error('invalid_snapshot');
  const track = state.track;
  return {
    playing: state.playing,
    track: track ? {
      title: track.title,
      artist: track.artist,
      album: track.album,
      id: track.id,
      source: track.source,
    } : null,
    queueLength: state.queueLength,
    queueIndex: state.queueIndex,
  };
}

function createPlaybackClient({ mcpPort, mcpToken }) {
  let client;
  let connecting;
  let retry;
  let failures = 0;
  let stopped = false;
  let tail = Promise.resolve();
  let pending = 0;

  function retryLater() {
    if (stopped || retry) return;
    const delay = Math.min(500 * 2 ** Math.min(failures++, 4), 8_000);
    retry = setTimeout(() => {
      retry = undefined;
      void connect().catch(() => {});
    }, delay);
  }

  function connect() {
    if (stopped) return Promise.reject(new Error('stopped'));
    if (client) return Promise.resolve(client);
    if (connecting) return connecting;
    if (retry) return Promise.reject(new Error('retry_pending'));
    const candidate = new Client({ name: 'yesplaymusic-mcp-lan-prototype', version: '0.1.0' }, {
      versionNegotiation: { mode: 'legacy' },
      supportedProtocolVersions: ['2025-03-26'],
    });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
      requestInit: {
        redirect: 'error',
        headers: mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {},
      },
    });
    connecting = (async () => {
      try {
        await candidate.connect(transport, requestOptions);
        const { tools } = await candidate.listTools(undefined, requestOptions);
        if (!transport.sessionId || !requiredTools.every((name) => tools.some((tool) => tool.name === name))) {
          throw new Error('missing_session_or_tools');
        }
        if (stopped) throw new Error('stopped');
        client = candidate;
        failures = 0;
        return client;
      } catch (error) {
        await candidate.close().catch(() => {});
        retryLater();
        throw error;
      } finally {
        connecting = undefined;
      }
    })();
    return connecting;
  }

  function run(action) {
    if (pending >= 8) return { status: 429, body: { error: 'busy' } };
    pending++;
    const task = tail.then(async () => {
      let current;
      try {
        current = await connect();
      } catch {
        return { status: 503, body: { error: 'player_unavailable' } };
      }
      let result;
      try {
        result = await current.callTool(action
          ? { name: 'control_playback', arguments: { action } }
          : { name: 'get_now_playing', arguments: {} }, undefined, requestOptions);
      } catch {
        client = undefined;
        await current.close().catch(() => {});
        retryLater();
        return { status: 503, body: { error: action ? 'operation_unconfirmed' : 'player_unavailable' } };
      }
      try {
        return { status: 200, body: decodeState(result) };
      } catch (error) {
        const reason = error.message === 'tool_rejected' ? 'tool_rejected' : 'invalid_snapshot';
        return { status: 502, body: { error: reason } };
      }
    }).finally(() => { pending--; });
    tail = task.catch(() => {});
    return task;
  }

  return {
    run,
    async close() {
      stopped = true;
      clearTimeout(retry);
      await connecting?.catch(() => {});
      await tail;
      await client?.close();
    },
  };
}

export function createPrototype({ host = '127.0.0.1', port = 0, mcpPort = 18888, mcpToken, apiKey }) {
  if (!isIPv4(host) || !/^(?:127\.0\.0\.1$|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw new Error('Use 127.0.0.1 or one explicit private LAN IPv4 address.');
  }
  if (!Number.isInteger(mcpPort) || mcpPort < 1 || mcpPort > 65535) throw new Error('Invalid MCP_PORT.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');
  if (typeof apiKey !== 'string' || apiKey.length < 16) throw new Error('Set PROTOTYPE_KEY (at least 16 characters).');
  if (mcpToken && apiKey === mcpToken) throw new Error('Use a separate prototype key.');
  const expected = digest(apiKey);
  const playback = createPlaybackClient({ mcpPort, mcpToken });
  const app = express();
  let server;
  app.disable('x-powered-by');
  app.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const authority = `${host}:${server.address().port}`;
    const origin = request.get('Origin');
    if (request.get('Host') !== authority || (origin && origin !== `http://${authority}`)) {
      return response.status(403).json({ error: 'wrong_origin' });
    }
    next();
  });
  app.get('/', (_request, response) => response.sendFile(page));
  app.use('/api', (request, response, next) => {
    if (!timingSafeEqual(digest(request.get('X-Prototype-Key') ?? ''), expected)) {
      return response.status(401).json({ error: 'unauthorized' });
    }
    next();
  });
  app.get('/api/playback', async (_request, response) => {
    const result = await playback.run();
    response.status(result.status).json(result.body);
  });
  app.post('/api/playback/:action', async (request, response) => {
    const { action } = request.params;
    if (!actions.includes(action)) return response.status(404).json({ error: 'unknown_action' });
    const result = await playback.run(action);
    response.status(result.status).json(result.body);
  });
  app.use((_request, response) => response.status(404).json({ error: 'not_found' }));

  return {
    async listen() {
      server = app.listen(port, host);
      await once(server, 'listening');
      return server;
    },
    async close() {
      await Promise.all([
        playback.close(),
        new Promise((resolve) => server ? server.close(resolve) : resolve()),
      ]);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prototype = createPrototype({
    host: process.env.BIND_HOST,
    port: Number(process.env.PORT ?? 3888),
    mcpPort: Number(process.env.MCP_PORT ?? 18888),
    mcpToken: process.env.MCP_TOKEN,
    apiKey: process.env.PROTOTYPE_KEY,
  });
  const { address, port } = (await prototype.listen()).address();
  console.log(`Prototype: http://${address}:${port}`);
  process.once('SIGINT', () => { void prototype.close(); });
  process.once('SIGTERM', () => { void prototype.close(); });
}
