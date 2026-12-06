import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createPrototype } from './server.mjs';

const tools = ['get_now_playing', 'control_playback'];
const apiKey = 'synthetic-test-access-key';
const mcpToken = 'synthetic-upstream-token';

test('Express API authorizes fixed actions and rebuilds a lost MCP session without replaying writes', async (t) => {
  let sessionCount = 0;
  let activeSession;
  let track = 1;
  let playing = true;
  let expireOnNext = false;
  const actions = [];
  const upstream = createServer(async (request, response) => {
    assert.equal(request.url, '/mcp');
    assert.equal(request.headers.authorization, `Bearer ${mcpToken}`);
    if (request.method === 'GET') return response.writeHead(405).end();
    if (request.method === 'DELETE') return response.writeHead(200).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    const rpc = JSON.parse(body);
    const reply = (result) => response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
    if (rpc.method === 'initialize') {
      assert.equal(rpc.params.protocolVersion, '2025-03-26');
      activeSession = `session-${++sessionCount}`;
      response.setHeader('Mcp-Session-Id', activeSession);
      return reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' } });
    }
    assert.equal(request.headers['mcp-protocol-version'], '2025-03-26');
    if (request.headers['mcp-session-id'] !== activeSession) return response.writeHead(404).end();
    if (rpc.method === 'notifications/initialized') return response.writeHead(202).end();
    if (rpc.method === 'tools/list') {
      return reply({ tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) });
    }
    assert.equal(rpc.method, 'tools/call');
    assert.ok(tools.includes(rpc.params.name));
    const action = rpc.params.arguments?.action;
    if (rpc.params.name === 'control_playback') {
      actions.push(action);
      if (action === 'pause') playing = false;
      if (action === 'play') playing = true;
      if (action === 'next') track++;
      if (expireOnNext) {
        expireOnNext = false;
        activeSession = undefined;
        return response.writeHead(404).end();
      }
    }
    return reply({ content: [{ type: 'text', text: JSON.stringify({ playing, track: { title: `Track ${track}` } }) }] });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const mcpPort = upstream.address().port;
  const prototype = createPrototype({ mcpPort, mcpToken, apiKey });
  const server = await prototype.listen();
  t.after(() => prototype.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(origin + path, {
    ...options, headers: { 'X-Prototype-Key': apiKey, ...options.headers },
  });
  const state = async () => {
    const response = await request('/api/playback');
    assert.equal(response.status, 200);
    return response.json();
  };
  const recover = async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const response = await request('/api/playback');
      if (response.ok) return response.json();
      assert.equal(response.status, 503);
      await delay(100);
    }
    assert.fail('MCP session did not recover');
  };

  assert.equal((await fetch(origin + '/api/playback')).status, 401);
  assert.equal((await request('/api/playback', { headers: { 'X-Prototype-Key': mcpToken } })).status, 401);
  assert.equal((await request('/api/playback/pause', { method: 'POST', headers: { Origin: 'http://example.test' } })).status, 403);
  assert.equal((await request('/api/playback/clear', { method: 'POST' })).status, 404);
  assert.equal((await state()).track.title, 'Track 1');
  for (const [action, expected] of [['pause', false], ['play', true]]) {
    const response = await request(`/api/playback/${action}`, { method: 'POST' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).playing, expected);
  }
  const next = await request('/api/playback/next', { method: 'POST' });
  assert.equal((await next.json()).track.title, 'Track 2');
  assert.equal(sessionCount, 1);
  expireOnNext = true;
  const uncertain = await request('/api/playback/next', { method: 'POST' });
  assert.equal(uncertain.status, 503);
  assert.equal((await uncertain.json()).error, 'operation_unconfirmed');
  assert.equal((await recover()).track.title, 'Track 3');
  assert.equal(sessionCount, 2);

  await new Promise((resolve) => upstream.close(resolve));
  assert.equal((await request('/api/playback')).status, 503);
  const offline = await request('/api/playback/next', { method: 'POST' });
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error, 'player_unavailable');
  await new Promise((resolve) => upstream.listen(mcpPort, '127.0.0.1', resolve));
  assert.equal((await recover()).track.title, 'Track 3');
  assert.equal(sessionCount, 3);
  assert.deepEqual(actions, ['pause', 'play', 'next', 'next']);
});
