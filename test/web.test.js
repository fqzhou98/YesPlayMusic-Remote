import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { createWeb } from '../src/web.js';
import { createAuth, makeCredential } from '../src/auth.js';

test('Web routes authorize requests, reject cross-site writes and invalidate sessions', async (t) => {
  let credential = makeCredential('test-key');
  const auth = createAuth(() => credential);
  const calls = [];
  const playback = {
    state: () => ({ connected: true, track: { title: 'Test song' } }),
    execute: async (action) => { calls.push(action); return { connected: true }; },
    playlists: async () => ({ source: 'test', canPlay: true, playlists: [{ id: 'mix', name: '我的歌单' }] }),
    daily: async (platform) => ({ source: 'test', platform, accountName: '测试账号', name: '每日推荐歌曲', tracks: [{ id: 'one' }] }),
    qqPlaylists: async () => ({ source: 'multisource', canPlay: false, playlists: [{ id: 'qq:12', name: 'QQ 歌单' }] }),
    playlistTracks: async (source, id, offset) => ({ source, id, offset }),
    playPlaylist: async (source, id) => { calls.push([source, id]); return { connected: true }; },
  };
  const server = createServer(createWeb({ auth, playback, origin: () => origin }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const req = (path, options) => fetch(origin + '/api/' + path, options);
  const post = (body, headers = {}) => ({
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
  });
  assert.equal((await req('state')).status, 401);
  assert.equal((await req('playlists')).status, 401);
  assert.equal((await req('daily')).status, 401);
  assert.equal((await req('playlists/qq')).status, 401);
  assert.equal((await req('playlists/tracks?source=test&id=mix')).status, 401);
  assert.equal((await req('login', post({ key: 'wrong' }))).status, 401);
  const login = await req('login', post({ key: 'test-key' }));
  assert.equal(login.status, 204);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /Secure; HttpOnly; SameSite=Strict/);
  const Cookie = setCookie.split(';')[0];
  assert.equal((await req('state', { headers: { Cookie } })).status, 200);
  assert.equal((await req('control', post({ action: 'pause' }, { Cookie, Origin: 'http://other.test' }))).status, 403);
  assert.equal((await req('control', post({ action: 'arbitrary' }, { Cookie }))).status, 400);
  assert.equal((await req('control', post({ action: 'pause' }, { Cookie }))).status, 200);
  assert.equal((await (await req('playlists', { headers: { Cookie } })).json()).playlists[0].id, 'mix');
  assert.deepEqual((await (await req('daily', { headers: { Cookie } })).json()).tracks, [{ id: 'one' }]);
  assert.equal((await req('daily?platform=bad', { headers: { Cookie } })).status, 400);
  assert.equal((await (await req('daily?platform=qq', { headers: { Cookie } })).json()).platform, 'qq');
  assert.equal((await (await req('playlists/qq', { headers: { Cookie } })).json()).playlists[0].id, 'qq:12');
  assert.equal((await req('playlists/tracks?source=test&id=mix&offset=-1', { headers: { Cookie } })).status, 400);
  assert.deepEqual(await (await req('playlists/tracks?source=multisource&id=qq%3A12&offset=100', { headers: { Cookie } })).json(),
    { source: 'multisource', id: 'qq:12', offset: 100 });
  assert.equal((await req('playlists/play', post({ source: 'test' }, { Cookie }))).status, 400);
  assert.equal((await req('playlists/play', post({ source: 'test', id: 'mix' }, { Cookie }))).status, 200);
  assert.deepEqual(calls, ['pause', ['test', 'mix']]);
  assert.equal(createAuth(() => credential).authorized(Cookie), true);
  credential = { ...credential, signingKey: makeCredential('test-key').signingKey };
  assert.equal((await req('state', { headers: { Cookie } })).status, 401);
});

test('two authorized SSE connections get initial and shared state, then close on revocation', { timeout: 8_000 }, async (t) => {
  let credential = makeCredential('test-key');
  const auth = createAuth(() => credential);
  const listeners = new Set();
  let state = { connected: true, playing: false, queue: null };
  const playback = {
    state: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const app = createWeb({ auth, playback, origin: () => origin });
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { app.closeStreams(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const endpoint = origin + '/api/events';
  assert.equal((await fetch(endpoint)).status, 401);
  const readers = [];
  for (let i = 0; i < 2; i++) {
    const Cookie = (await auth.login('test-key')).split(';')[0];
    const result = await fetch(endpoint, { headers: { Cookie } });
    assert.equal(result.status, 200);
    const reader = result.body.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value, /"playing":false/);
    readers.push(reader);
  }
  state = { ...state, playing: true };
  for (const listener of listeners) listener(state);
  for (const reader of readers) assert.match((await reader.read()).value, /"playing":true/);
  credential = makeCredential('test-key');
  for (const reader of readers) {
    assert.match((await reader.read()).value, /event: authorization/);
    assert.equal((await reader.read()).done, true);
  }
  await wait(25);
  assert.equal(listeners.size, 0);
});
