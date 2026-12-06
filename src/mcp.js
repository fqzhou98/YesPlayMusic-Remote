import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ServiceError } from './errors.js';

const timeout = { timeout: 3_000 };
const fresh = { ...timeout, cache: 'refresh' };
const required = ['get_now_playing', 'control_playback', 'manage_queue', 'play_tracks'];

function objectFromText(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // An invalid upstream payload is reported without exposing its contents.
  }
  throw new ServiceError('invalid_player_response', 502);
}

export function createMcp({ mcpPort, mcpToken, log }) {
  let active;
  let failures = 0;
  let retryAt = 0;
  let retryReason = 'player_unavailable';

  async function disconnect(connection = active) {
    if (active === connection) active = undefined;
    if (connection) await connection.client.close().catch(() => {});
  }

  async function failed(error, write = false) {
    await disconnect();
    retryAt = Date.now() + Math.min(500 * 2 ** Math.min(failures++, 5), 15_000);
    const status = error.status ?? error.code;
    const reason = status === 401 || status === 403 ? 'player_auth_failed'
      : status === 404 ? 'player_session_expired' : error instanceof ServiceError ? error.code : 'player_unavailable';
    retryReason = reason;
    log('player_connection_failed', reason);
    return new ServiceError(write ? 'operation_unconfirmed' : reason, 503);
  }

  async function connect() {
    if (active) return active;
    if (Date.now() < retryAt) throw new ServiceError(retryReason, 503);
    const client = new Client({ name: 'yesplaymusic-remote', version: '0.1.0' }, {
      versionNegotiation: { mode: 'legacy' },
      supportedProtocolVersions: ['2025-03-26'],
    });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + mcpPort + '/mcp'), {
      requestInit: {
        redirect: 'error',
        headers: mcpToken ? { Authorization: 'Bearer ' + mcpToken } : {},
      },
    });
    try {
      await client.connect(transport, timeout);
      const { tools } = await client.listTools(undefined, fresh);
      if (!transport.sessionId || !required.every((name) => tools.some((tool) => tool.name === name))) {
        throw new ServiceError('player_incompatible', 503);
      }
      active = { client, transport, tools: new Set(tools.map((tool) => tool.name)) };
      failures = 0;
      log('player_connected');
      return active;
    } catch (error) {
      await disconnect({ client });
      throw await failed(error);
    }
  }

  async function tool(name, args = {}, write = false, options = timeout) {
    const { client } = await connect();
    let result;
    try {
      result = await client.callTool({ name, arguments: args }, undefined, options);
    } catch (error) {
      if (error.code === -32601 || error.code === -32602) throw new ServiceError('player_tool_rejected', 422);
      throw await failed(error, write);
    }
    if (result.isError) {
      const text = result.content.find((item) => item.type === 'text')?.text ?? '';
      const unsupported = name === 'search_music' && /unsupported|does not support|not available|not found|unknown tool/i.test(text);
      throw new ServiceError(unsupported ? 'search_unsupported' : 'player_tool_rejected', 422);
    }
    return objectFromText(result.content.find((item) => item.type === 'text')?.text);
  }

  async function resource(uri) {
    const { client } = await connect();
    let result;
    try {
      result = await client.readResource({ uri }, fresh);
    } catch (error) {
      throw await failed(error);
    }
    return objectFromText(result.contents.find((item) => item.uri === uri)?.text);
  }

  async function playlistTool(name, args) {
    const connection = await connect();
    if (!connection.tools.has(name)) {
      if (!connection.tools.has('ypm_discover_tools')) throw new ServiceError('playlists_unsupported', 422);
      const result = await tool('ypm_discover_tools', { query: name, includeSchema: false, enable: true });
      if (!result.tools?.some((entry) => entry.name === name)) throw new ServiceError('playlists_unsupported', 422);
      connection.tools.add(name);
    }
    return tool(name, args, false, { timeout: 8_000 });
  }

  return {
    tool,
    queue: () => resource('ypm://queue'),
    sources: () => resource('ypm://sources'),
    listPlaylists: (source) => playlistTool('list_playlists', { source }),
    playlist: (source, id, limit) => playlistTool('get_playlist', { source, id, limit }),
    async close() {
      if (!active) return;
      const connection = active;
      const timer = setTimeout(() => { void disconnect(connection); }, 1_000);
      try {
        await connection.transport.terminateSession();
      } catch {
        // Local shutdown must still close the transport if the player has exited.
      } finally {
        clearTimeout(timer);
        await disconnect(connection);
      }
    },
  };
}
