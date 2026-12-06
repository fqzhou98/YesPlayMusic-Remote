import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { createMcp } from '../src/mcp.js';
import { createPlayback } from '../src/playback.js';

test('production playback contract uses real MCP HTTP, validates queue versions and recovers without replay', { timeout: 12_000 }, async (t) => {
  const song = (id) => ({ id, title: '曲目 ' + id, source: 'test-source' });
  let tracks = ['a', 'b', 'c'].map(song);
  let index = 0;
  let playing = true;
  let volume = .5;
  let muted = false;
  let position = 3;
  let session = '';
  let sessions = 0;
  let expireOnNext = false;
  const writes = [];
  const errors = [];
  let searchArgs;
  let loggedIn = true;
  let queueFrom = '';
  let discoveries = 0;
  let playlistPlays = 0;
  let activeSource = 'test-source';
  let accountId = 'test-user';
  const tools = ['get_now_playing', 'control_playback', 'search_music', 'manage_queue', 'play_tracks', 'ypm_discover_tools'];
  const server = createServer((request, response) => {
    void route(request, response).catch((error) => {
      errors.push(error);
      response.writeHead(500).end();
    });
  });
  async function route(request, response) {
    assert.equal(request.url, '/mcp');
    assert.equal(request.headers.authorization, 'Bearer test-token');
    if (request.method === 'GET') return response.writeHead(405).end();
    if (request.method === 'DELETE') return response.writeHead(200).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    const rpc = JSON.parse(body);
    const reply = (result) => response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
    if (rpc.method === 'initialize') {
      assert.equal(rpc.params.protocolVersion, '2025-03-26');
      session = 'test-session-' + ++sessions;
      response.setHeader('Mcp-Session-Id', session);
      return reply({ protocolVersion: '2025-03-26', capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'fixture', version: '1' } });
    }
    assert.equal(request.headers['mcp-protocol-version'], '2025-03-26');
    if (request.headers['mcp-session-id'] !== session) return response.writeHead(404).end();
    if (rpc.method === 'notifications/initialized') return response.writeHead(202).end();
    if (rpc.method === 'tools/list') {
      return reply({ tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) });
    }
    if (rpc.method === 'resources/read') {
      if (rpc.params.uri === 'ypm://sources') {
        return reply({ contents: [{ uri: 'ypm://sources', mimeType: 'application/json', text: JSON.stringify({
          activeSource, sources: [{ id: activeSource, loggedIn, ops: ['playlist', 'playlists'], account: { id: accountId, name: '测试账号' } }],
        }) }] });
      }
      assert.equal(rpc.params.uri, 'ypm://queue');
      return reply({ contents: [{ uri: 'ypm://queue', mimeType: 'application/json',
        text: JSON.stringify({ tracks, name: 'test', index, total: tracks.length, from: queueFrom }) }] });
    }
    assert.equal(rpc.method, 'tools/call');
    const { name, arguments: args } = rpc.params;
    let result = {};
    switch (name) {
      case 'get_now_playing':
        result = { track: tracks[index], hasQueue: !!tracks.length, playing, volume, muted, position, duration: 180,
          activeSource: 'test-source', queueLength: tracks.length, queueIndex: index };
        break;
      case 'control_playback':
        writes.push(args.action);
        if (args.action === 'pause') playing = false;
        if (args.action === 'play') playing = true;
        if (args.action === 'prev') index--;
        if (args.action === 'next') index++;
        if (args.action === 'volume') volume = args.value;
        if (args.action === 'mute') muted = args.value;
        if (args.action === 'seek') position = args.value;
        if (args.action === 'next' && expireOnNext) {
          session = '';
          return response.writeHead(404).end();
        }
        break;
      case 'search_music':
        searchArgs = args;
        result = { tracks: [song('x')], more: true };
        break;
      case 'play_tracks':
        assert.equal(args.source, 'test-source');
        if (args.kind === 'playlist') {
          assert.equal(args.id, 'mix');
          playlistPlays++;
          tracks = ['d', 'e'].map(song);
          index = 0;
          queueFrom = 'playlist:test-source/mix';
        } else {
          assert.equal(args.kind, 'track');
          tracks.splice(++index, 0, song(args.id));
        }
        break;
      case 'ypm_discover_tools':
        assert.ok(['list_playlists', 'get_playlist'].includes(args.query));
        assert.equal(args.enable, true);
        discoveries++;
        result = { tools: [{ name: args.query }] };
        break;
      case 'list_playlists':
        assert.equal(args.source, 'test-source');
        result = { source: 'test-source', playlists: [{ id: 'mix', name: '我的歌单', trackCount: 2 }] };
        break;
      case 'get_playlist':
        assert.deepEqual(args, { source: 'test-source', id: 'mix', limit: 50 });
        result = { source: 'test-source', trackCount: 2, tracks: ['d', 'e'].map(song) };
        break;
      case 'manage_queue':
        if (args.action === 'add_next') tracks.splice(index + 1, 0, song(args.id));
        if (args.action === 'add_end') tracks.push(song(args.id));
        if (args.action === 'remove') tracks.splice(args.index, 1);
        if (args.action === 'play_at') index = args.index;
        if (args.action === 'clear') { tracks = []; index = 0; playing = false; }
        break;
      default: assert.fail('unexpected tool');
    }
    return reply({ content: [{ type: 'text', text: JSON.stringify(result) }] });
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const mcpPort = server.address().port;
  const playback = createPlayback({ mcp: createMcp({ mcpPort, mcpToken: 'test-token', log: () => {} }), interval: 25,
    multisource: { daily: async (provider, id) => {
      if (id) assert.equal(id, provider + ':daily-user');
      return { accountName: '测试账号', name: '每日推荐歌曲', tracks: [{ id: provider + ':one' }] };
    } } });
  t.after(async () => {
    await playback.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(errors, []);
  });
  const until = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      if (predicate(playback.state())) return;
      await wait(20);
    }
    assert.fail('playback state did not reach expected value');
  };
  const snapshots = [];
  playback.subscribe((state) => snapshots.push(state));
  playback.start();
  await until((state) => state.connected);
  assert.equal(playback.state().track.id, 'a');
  await Promise.all([playback.execute('pause'), playback.execute('play')]);
  assert.deepEqual(writes, ['pause', 'play']);
  assert.equal((await playback.execute('volume', .7)).volume, .7);
  assert.equal((await playback.execute('mute', true)).muted, true);
  assert.equal((await playback.execute('seek', 62)).position, 62);
  await assert.rejects(playback.execute('seek', 181), { code: 'invalid_seek' });
  assert.equal((await playback.search('find', 0)).tracks[0].id, 'x');
  assert.deepEqual(searchArgs, { query: 'find', kind: 'tracks', source: 'test-source', offset: 0, limit: 15 });
  assert.deepEqual((await playback.select({ action: 'play', source: 'test-source', id: 'x' })).queue.tracks.map((item) => item.id), ['a', 'x', 'b', 'c']);
  await playback.select({ action: 'add_next', source: 'test-source', id: 'y' });
  await playback.select({ action: 'add_end', source: 'test-source', id: 'z' });
  const old = playback.state().queue;
  tracks.splice(2, 1);
  await assert.rejects(playback.changeQueue({ action: 'remove', version: old.version, index: 3 }), { code: 'queue_changed' });
  assert.deepEqual(playback.state().queue.tracks.map((item) => item.id), ['a', 'x', 'b', 'c', 'z']);
  const at = await playback.changeQueue({ action: 'play_at', version: playback.state().queue.version, index: 2 });
  assert.equal(at.track.id, 'b');
  assert.equal((await playback.execute('previous')).track.id, 'x');
  expireOnNext = true;
  await assert.rejects(playback.execute('next'), { code: 'operation_unconfirmed' });
  await until((state) => state.connected && state.track.id === 'b');
  assert.equal(sessions, 2);
  assert.equal(writes.filter((action) => action === 'next').length, 1);
  await new Promise((resolve) => server.close(resolve));
  await until((state) => !state.connected);
  server.listen(mcpPort, '127.0.0.1');
  await once(server, 'listening');
  await until((state) => state.connected);
  assert.equal(sessions, 3);
  const removed = await playback.changeQueue({ action: 'remove', version: playback.state().queue.version, index: 4 });
  assert.equal(removed.queue.tracks.length, 4);
  const cleared = await playback.changeQueue({ action: 'clear', version: removed.queue.version });
  assert.equal(cleared.track, null);
  loggedIn = false;
  await assert.rejects(playback.playlists(), { code: 'playlists_login_required' });
  loggedIn = true;
  assert.deepEqual(await playback.playlists(), { source: 'test-source', accountName: '测试账号', canPlay: true,
    playlists: [{ id: 'mix', name: '我的歌单', trackCount: 2 }] });
  assert.deepEqual((await playback.playlistTracks('test-source', 'mix', 0)).tracks.map(({ id }) => id), ['d', 'e']);
  assert.equal(playback.state().track, null);
  await assert.rejects(playback.playPlaylist('old-source', 'mix'), { code: 'playlist_source_changed' });
  await assert.rejects(playback.playPlaylist('test-source', 'deleted'), { code: 'playlist_missing' });
  const switched = await playback.playPlaylist('test-source', 'mix');
  assert.equal(switched.track.id, 'd');
  assert.deepEqual(switched.queue.playlist, { source: 'test-source', id: 'mix' });
  assert.equal(discoveries, 2);
  assert.equal(playlistPlays, 1);
  await assert.rejects(playback.daily(), { code: 'daily_unsupported' });
  activeSource = 'multisource';
  loggedIn = false;
  await assert.rejects(playback.daily(), { code: 'daily_login_required' });
  loggedIn = true;
  accountId = 'qq:daily-user';
  assert.deepEqual(await playback.daily(), { source: 'multisource', platform: 'qq', accountName: '测试账号',
    name: '每日推荐歌曲', tracks: [{ id: 'qq:one' }] });
  accountId = 'netease:daily-user';
  const daily = await playback.daily();
  assert.deepEqual(daily, { source: 'multisource', platform: 'netease', accountName: '测试账号', name: '每日推荐歌曲', tracks: [{ id: 'netease:one' }] });
  assert.equal((await playback.daily('qq')).tracks[0].id, 'qq:one');
  assert.ok(snapshots.some((state) => !state.connected));
});
