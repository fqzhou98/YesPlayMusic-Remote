const $ = (selector) => document.querySelector(selector);
const message = $('#message');
const progress = $('#progress');
const volume = $('#volume');
const buttons = [...document.querySelectorAll('[data-action]')];
const errors = {
  invalid_key: '启用密钥不正确。', rate_limited: '尝试过于频繁，请稍后重试。',
  queue_changed: '队列已变化，请在更新后的列表中重新选择。',
  operation_unconfirmed: '操作结果未确认。请等状态同步后再决定是否重试。',
  player_unavailable: '播放器未连接。', player_auth_failed: '播放器接口认证失败，请检查播放端配置。',
  player_incompatible: '播放器接口缺少首版所需能力。',
  search_unsupported: '当前音乐源不支持歌曲搜索。', search_failed: '当前音乐源搜索失败。',
  invalid_seek: '当前位置无法跳转。', player_tool_rejected: '播放器拒绝了这项操作。',
  unauthorized: '浏览器授权已失效，请重新输入启用密钥。',
  playlists_unsupported: '当前音乐源未提供账号歌单。', playlists_login_required: '请先在播放端登录当前音乐源。',
  playlists_play_unsupported: '当前音乐源支持查看歌单，但未提供歌单播放。',
  playlists_load_failed: '未能读取歌单，请稍后刷新。',
  playlist_source_changed: '播放端已切换音乐源，请刷新歌单。',
  playlist_missing: '该歌单已从账号列表移除，请刷新。',
  qq_plugin_unavailable: '未找到支持的 QQ 音乐插件。',
  qq_login_required: '请先在播放端的插件中登录 QQ 音乐。',
  qq_unavailable: '暂时无法读取 QQ 音乐，请稍后刷新。',
  daily_unsupported: '当前音乐源未提供账号每日推荐。',
  daily_login_required: '请先在播放端登录当前音乐源。',
  daily_account_changed: '播放端账号已切换，请刷新每日推荐。',
  daily_unavailable: '暂时无法读取每日推荐，请稍后刷新。',
};
let events;
let retry;
let live = false;
let state = {};
let busy = false;
let queueVersion = null;
let lastSearch = '';
let nextOffset = 0;
let dragging;
let playlistSource;
let playlistLoading = false;
let playlistRequest = 0;
let catalog;
let qqCatalog;
let detail;
let dailySource;
let dailyPlatform;
let dailyChoice;
let dailyRequest = 0;
let dailyLoading = false;
const views = {
  playing: ['#playing-view', '#track'],
  search: ['#search-view', '#search-heading'],
  playlists: ['#playlists-view', '#playlists-heading'],
  playlist: ['#playlist-detail', '#playlist-detail-name'],
  daily: ['#daily-view', '#daily-heading'],
};
const scrollPositions = new Map();
let route = readRoute();
$('#address').textContent = location.origin;

function readRoute() {
  const saved = history.state?.remoteView;
  if (saved?.view === 'playlist' && typeof saved.source === 'string' && typeof saved.playlist?.id === 'string') return saved;
  const hash = location.hash.slice(1);
  return {
    view: ['playing', 'search', 'playlists', 'daily'].includes(hash) ? hash : hash === 'playlist' ? 'playlists' : 'playing',
    platform: saved?.platform === 'qq' ? 'qq' : 'native',
  };
}

function routeKey(value) {
  return value.view === 'playlist' ? JSON.stringify([value.view, value.source, value.playlist.id])
    : value.view === 'playlists' ? value.view + ':' + value.platform : value.view;
}

function showRoute(next, focus = true) {
  route = next;
  for (const [name, [selector]] of Object.entries(views)) $(selector).hidden = name !== route.view;
  for (const button of document.querySelectorAll('[data-view]')) {
    const active = button.dataset.view === (route.view === 'playlist' ? 'playlists' : route.view);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const button of document.querySelectorAll('[data-platform]')) {
    button.setAttribute('aria-pressed', String(button.dataset.platform === route.platform));
  }
  $('#native-catalog').hidden = route.platform === 'qq';
  $('#qq-catalog').hidden = route.platform !== 'qq';
  $('#mini-player').hidden = route.view === 'playing';
  document.body.classList.toggle('has-mini', route.view !== 'playing' && !$('#console').hidden);
  if (route.view === 'playlist') prepareDetail(route.source, route.playlist);
  if (route.view === 'daily') void loadDaily();
  requestAnimationFrame(() => {
    if (route !== next) return;
    window.scrollTo(0, scrollPositions.get(routeKey(route)) ?? 0);
    if (focus && !$('#console').hidden) $(views[route.view][1]).focus({ preventScroll: true });
  });
}

function navigate(next, replace = false) {
  if (routeKey(route) === routeKey(next)) return;
  scrollPositions.set(routeKey(route), window.scrollY);
  history[replace ? 'replaceState' : 'pushState']({ remoteView: next }, '', '#' + next.view);
  showRoute(next, !replace);
}

function backToPlaylists() {
  if (route.fromPlaylists) history.back();
  else navigate({ view: 'playlists', platform: route.platform });
}

async function api(path, body) {
  const response = await fetch('/api/' + path, {
    signal: AbortSignal.timeout(path.startsWith('playlists') || path.startsWith('daily') ? 25_000 : 12_000),
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function authorizationRequired() {
  disconnect();
  clearTimeout(retry);
  $('#console').hidden = true;
  document.body.classList.remove('has-mini');
  $('#login-panel').hidden = false;
}

function disconnect() {
  events?.close();
  events = undefined;
  live = false;
  dailySource = undefined;
  dailyRequest++;
  dailyLoading = false;
  $('#daily-account').hidden = true;
  $('#daily-tracks').replaceChildren();
  $('#daily-status').textContent = '等待播放器连接';
  syncPlaylists();
  render();
}

function reconnect() {
  disconnect();
  message.textContent = '控制服务连接已断开，正在重连。';
  clearTimeout(retry);
  retry = setTimeout(connect, 1_500);
}

async function connect() {
  clearTimeout(retry);
  try {
    await api('state');
    $('#login-panel').hidden = true;
    $('#console').hidden = false;
    document.body.classList.toggle('has-mini', route.view !== 'playing');
    message.textContent = '';
    events?.close();
    const stream = new EventSource('/api/events');
    events = stream;
    stream.onmessage = (event) => {
      if (events !== stream) return;
      state = JSON.parse(event.data);
      if (!live) message.textContent = '';
      live = true;
      syncPlaylists();
      if (route.view === 'playlist' && detail?.needsLoad && !detail.loading && state.connected) void loadTracks();
      if (route.view === 'daily' && state.connected && dailySource !== state.activeSource && !dailyLoading) void loadDaily();
      render();
    };
    stream.addEventListener('authorization', () => {
      authorizationRequired();
      message.textContent = errors.unauthorized;
    });
    stream.onerror = () => { if (events === stream) reconnect(); };
  } catch (error) {
    if (error.message === 'unauthorized') {
      authorizationRequired();
      message.textContent = '';
    } else reconnect();
  }
}

function time(seconds = 0) {
  seconds = Math.max(0, Math.floor(seconds));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function render() {
  const enabled = live && state.connected && !busy;
  $('#web-status').textContent = live ? '控制服务已连接' : '等待控制服务';
  $('#player-status').textContent = state.connected && live ? '播放器已连接'
    : (live && errors[state.reason]) || '播放器未连接';
  $('#track').textContent = (live && state.track?.title) || '没有播放曲目';
  $('#artist').textContent = live ? [state.track?.artist, state.track?.album].filter(Boolean).join(' · ') : '';
  $('#source').textContent = live && state.activeSource ? '当前音乐源 · ' + state.activeSource : '';
  $('#toggle').textContent = state.playing ? '暂停' : '播放';
  $('#toggle').dataset.action = state.playing ? 'pause' : 'play';
  $('#mini-toggle').textContent = $('#toggle').textContent;
  $('#mini-toggle').dataset.action = $('#toggle').dataset.action;
  $('#mini-status').textContent = live && state.connected ? (state.playing ? '正在播放' : '已暂停') : '播放器未连接';
  $('#mini-track').textContent = (live && state.track?.title) || '没有播放曲目';
  $('#mute').textContent = state.muted ? '取消静音' : '静音';
  if (dragging !== progress) {
    progress.max = Math.max(1, state.duration ?? 0);
    progress.value = Math.floor(state.position ?? 0);
  }
  if (dragging !== volume) volume.value = Math.round((state.volume ?? 0) * 100);
  $('#time').textContent = time(Number(progress.value)) + ' / ' + time(state.duration);
  $('#volume-value').textContent = volume.value + '%';
  for (const button of [...buttons, $('#mute'), volume, ...document.querySelectorAll('#search button, #results button, #queue button, #playlists button, #qq-playlists button, #playlist-tracks button, #daily-tracks button, #more')]) {
    button.disabled = !enabled || button.dataset.unavailable === 'true';
  }
  progress.disabled = !enabled || !(state.duration > 0);
  $('#clear').disabled = !enabled || !state.queue?.tracks.length;
  if (queueVersion !== state.queue?.version) {
    queueVersion = state.queue?.version;
    const tracks = state.queue?.tracks ?? [];
    $('#queue').replaceChildren(...tracks.map((track, index) => {
      const row = song(track);
      if (index === state.queue.index) {
        row.classList.add('current');
        row.setAttribute('aria-current', 'true');
      }
      const version = queueVersion;
      addActions(row, [
        ['播放', () => action('queue', { action: 'play_at', index, version })],
        ['移除', () => action('queue', { action: 'remove', index, version })],
      ], !enabled);
      return row;
    }));
    $('#queue-empty').hidden = tracks.length > 0;
  }
  $('#refresh-playlists').disabled = !live || !state.connected || playlistLoading;
  $('#more-playlist-tracks').disabled = !enabled || detail?.loading;
  $('#refresh-daily').disabled = !live || !state.connected || dailyLoading;
  for (const button of document.querySelectorAll('[data-daily-platform]')) {
    button.disabled = !live || !state.connected;
    button.setAttribute('aria-pressed', String(button.dataset.dailyPlatform === dailyPlatform));
  }
  for (const row of document.querySelectorAll('#playlists > li, #qq-playlists > li')) {
    const current = row.dataset.id === state.queue?.playlist?.id && row.dataset.source === state.queue?.playlist?.source;
    row.classList.toggle('current', current);
    const badge = row.querySelector('.playlist-current');
    badge.hidden = !current;
  }
  for (const row of document.querySelectorAll('#playlist-tracks > li, #daily-tracks > li')) {
    row.classList.toggle('current', Boolean(row.dataset.id) && row.dataset.id === state.track?.id
      && row.dataset.source === state.track?.source);
  }
}

function song(track) {
  const row = document.createElement('li');
  const title = document.createElement('strong');
  title.textContent = track.title || '未命名曲目';
  const info = document.createElement('small');
  info.className = 'muted';
  info.textContent = [track.artist, track.album].filter(Boolean).join(' · ');
  row.append(title, info);
  return row;
}

function addActions(row, actions, disabled = false, unavailable = false) {
  const group = document.createElement('div');
  group.className = 'item-actions';
  for (const [label, run] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.disabled = disabled || unavailable;
    if (unavailable) button.dataset.unavailable = 'true';
    button.onclick = run;
    group.append(button);
  }
  row.append(group);
}

function playableTrack(track) {
  const row = song(track);
  row.dataset.id = track.id;
  row.dataset.source = track.source;
  const unavailable = track.unavailable || !track.id;
  const select = (mode) => action('selection', { ...track, action: mode });
  addActions(row, [['播放这首', () => select('play')], ['下一首播放', () => select('add_next')]], true, unavailable);
  if (!unavailable) {
    row.classList.add('track-pressable');
    row.onclick = (event) => {
      if (event.target.closest('button') || window.getSelection()?.toString()) return;
      void select('play');
    };
  }
  return row;
}

async function loadDaily(force = false) {
  if (!live || !state.connected || (dailyLoading && !force)) return;
  const request = ++dailyRequest;
  dailySource = state.activeSource;
  const source = dailySource;
  const platform = dailyChoice;
  dailyPlatform = platform;
  dailyLoading = true;
  const status = $('#daily-status');
  const account = $('#daily-account');
  const list = $('#daily-tracks');
  status.textContent = '正在读取当前账号的每日推荐…';
  account.hidden = true;
  list.replaceChildren();
  render();
  try {
    const result = await api(platform ? 'daily?platform=' + platform : 'daily');
    if (request !== dailyRequest) return;
    if (!platform && source !== state.activeSource) {
      status.textContent = errors.daily_account_changed;
      return;
    }
    dailyPlatform = result.platform;
    account.hidden = !result.accountName;
    account.textContent = result.accountName ? '账号：' + result.accountName : '';
    status.textContent = result.tracks.length ? result.name + ' · ' + result.tracks.length + ' 首' : '今日暂无推荐曲目。';
    list.replaceChildren(...result.tracks.map(playableTrack));
  } catch (error) {
    if (request !== dailyRequest) return;
    if (error.message === 'unauthorized') authorizationRequired();
    else status.textContent = errors[error.message] ?? errors.daily_unavailable;
  } finally {
    if (request === dailyRequest) {
      dailyLoading = false;
      render();
    }
  }
}

function syncPlaylists() {
  const source = live && state.connected ? state.activeSource || '' : undefined;
  if (source === playlistSource) return;
  playlistSource = source;
  if (source === undefined) {
    playlistRequest++;
    playlistLoading = false;
    $('#playlists').replaceChildren();
    $('#qq-playlists').replaceChildren();
    $('#playlist-account').hidden = true;
    $('#qq-playlist-account').hidden = true;
    $('#playlist-status').textContent = '等待播放器连接';
    $('#qq-playlist-status').textContent = '等待播放器连接';
    return;
  }
  void loadPlaylists();
}

async function loadPlaylists() {
  if (!live || !state.connected) return;
  const request = ++playlistRequest;
  const source = playlistSource;
  const status = $('#playlist-status');
  const qqStatus = $('#qq-playlist-status');
  playlistLoading = true;
  catalog = qqCatalog = undefined;
  $('#playlists').replaceChildren();
  $('#qq-playlists').replaceChildren();
  $('#playlist-account').hidden = true;
  $('#qq-playlist-account').hidden = true;
  status.textContent = '正在读取歌单…';
  qqStatus.textContent = '正在读取 QQ 音乐歌单…';
  render();
  const getCatalog = async (endpoint, target, save) => {
    try {
      const result = await api(endpoint);
      if (request !== playlistRequest) return;
      if (endpoint === 'playlists' && result.source !== source) {
        target.textContent = errors.playlist_source_changed;
        return;
      }
      save(result);
      drawPlaylists();
    } catch (error) {
      if (request !== playlistRequest) return;
      if (error.message === 'unauthorized') authorizationRequired();
      else target.textContent = errors[error.message] ?? errors.playlists_load_failed;
    }
  };
  await Promise.all([
    getCatalog('playlists', status, (result) => { catalog = result; }),
    getCatalog('playlists/qq', qqStatus, (result) => { qqCatalog = result; }),
  ]);
  if (request === playlistRequest) {
    playlistLoading = false;
    render();
  }
}

function drawPlaylists() {
  function draw(result, selector, status, account, empty, isNative) {
    if (!result) return;
    $(account).hidden = !result.accountName;
    $(account).textContent = result.accountName ? '账号：' + result.accountName : '';
    const duplicate = new Set(qqCatalog?.playlists.map(({ id }) => id));
    const playlists = isNative && result.source === qqCatalog?.source
      ? result.playlists.filter(({ id }) => !duplicate.has(id)) : result.playlists;
    $(status).textContent = playlists.length ? playlists.length + ' 个歌单'
      : isNative && result.playlists.length ? '当前账号的歌单见下方 QQ 音乐列表。' : empty;
    $(selector).replaceChildren(...playlists.map((playlist) => {
      const row = song({ title: playlist.name || '未命名歌单', artist: playlist.trackCount != null ? playlist.trackCount + ' 首' : '' });
      const source = result.source;
      row.dataset.id = playlist.id;
      row.dataset.source = source;
      const badge = document.createElement('small');
      badge.className = 'playlist-current muted';
      badge.textContent = '正在使用此歌单';
      badge.hidden = true;
      row.append(badge);
      const actions = [['打开歌单', () => openDetail(source, playlist)]];
      if (result.canPlay) actions.push(['播放此歌单', () => action('playlists/play', { source, id: playlist.id })]);
      addActions(row, actions, true);
      return row;
    }));
  }
  draw(catalog, '#playlists', '#playlist-status', '#playlist-account', '当前账号没有歌单。', true);
  draw(qqCatalog, '#qq-playlists', '#qq-playlist-status', '#qq-playlist-account', '当前 QQ 音乐账号没有歌单。', false);
  render();
}

function openDetail(source, playlist) {
  navigate({
    view: 'playlist', platform: route.platform, source, playlist: { id: playlist.id, name: playlist.name },
    fromPlaylists: route.view === 'playlists',
  });
}

function prepareDetail(source, playlist) {
  if (detail?.source === source && detail?.id === playlist.id) return;
  detail = { source, id: playlist.id, offset: 0, loading: false, needsLoad: true };
  $('#playlist-detail-name').textContent = playlist.name || '未命名歌单';
  $('#playlist-detail-status').textContent = live && state.connected ? '' : '等待播放器连接';
  $('#playlist-tracks').replaceChildren();
  $('#more-playlist-tracks').hidden = true;
  void loadTracks();
}

async function loadTracks() {
  const selected = detail;
  if (!selected || selected.loading || !live || !state.connected) return;
  selected.loading = true;
  selected.needsLoad = false;
  const status = $('#playlist-detail-status');
  const more = $('#more-playlist-tracks');
  status.textContent = '正在读取曲目…';
  render();
  try {
    const params = new URLSearchParams({ source: selected.source, id: selected.id, offset: selected.offset });
    const result = await api('playlists/tracks?' + params);
    if (detail !== selected) return;
    for (const track of result.tracks) {
      $('#playlist-tracks').append(playableTrack(track));
    }
    selected.offset += result.tracks.length;
    more.textContent = '加载更多曲目';
    more.hidden = !result.more;
    status.textContent = selected.offset
      ? '已显示 ' + selected.offset + ' / ' + result.trackCount + ' 首'
        + (!result.more && selected.offset < result.trackCount ? '，已到当前音乐源的读取上限。' : '')
      : '这个歌单没有曲目。';
  } catch (error) {
    if (detail !== selected) return;
    if (error.message === 'unauthorized') authorizationRequired();
    else {
      status.textContent = errors[error.message] ?? '暂时无法读取曲目。';
      more.textContent = '重试读取曲目';
      more.hidden = false;
    }
  } finally {
    if (detail === selected) {
      selected.loading = false;
      render();
    }
  }
}

async function action(path, body) {
  if (!live || !state.connected || busy) return;
  busy = true;
  render();
  message.textContent = '';
  try {
    await api(path, body);
  } catch (error) {
    if (error.message === 'unauthorized') authorizationRequired();
    message.textContent = errors[error.message] ?? '操作未完成，请查看当前状态后再试。';
  } finally {
    busy = false;
    render();
  }
}

async function search(append) {
  if (!live || busy || !state.connected) return;
  if (!append) {
    lastSearch = $('#query').value.trim();
    nextOffset = 0;
    $('#results').replaceChildren();
    $('#more').hidden = true;
  }
  if (!lastSearch) return;
  busy = true;
  render();
  try {
    const result = await api('search?q=' + encodeURIComponent(lastSearch) + '&offset=' + nextOffset);
    for (const track of result.tracks) {
      const row = song(track);
      const select = (mode) => action('selection', { ...track, action: mode });
      addActions(row, [['立即播放', () => select('play')], ['下一首播放', () => select('add_next')],
        ['加入队尾', () => select('add_end')]], true, track.unavailable || !track.id);
      $('#results').append(row);
    }
    nextOffset += result.tracks.length;
    $('#more').hidden = !result.more || result.tracks.length === 0;
    message.textContent = nextOffset ? '' : '没有搜索结果。';
  } catch (error) {
    if (error.message === 'unauthorized') authorizationRequired();
    message.textContent = errors[error.message] ?? '搜索未完成。';
  } finally {
    busy = false;
    render();
  }
}

$('#login').onsubmit = async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await api('login', { key: $('#key').value });
    $('#key').value = '';
    await connect();
  } catch (error) {
    message.textContent = errors[error.message] ?? '暂时无法授权。';
  } finally {
    button.disabled = false;
  }
};
buttons.forEach((button) => { button.onclick = () => action('control', { action: button.dataset.action }); });
$('#mute').onclick = () => action('control', { action: 'mute', value: !state.muted });
for (const [input, name, factor] of [[progress, 'seek', 1], [volume, 'volume', 100]]) {
  input.oninput = () => { dragging = input; render(); };
  input.onblur = () => { dragging = undefined; };
  input.onchange = () => {
    dragging = undefined;
    void action('control', { action: name, value: Number(input.value) / factor });
  };
}
$('#search').onsubmit = (event) => { event.preventDefault(); void search(false); };
$('#more').onclick = () => search(true);
$('#refresh-playlists').onclick = () => loadPlaylists();
$('#refresh-daily').onclick = () => loadDaily();
for (const button of document.querySelectorAll('[data-daily-platform]')) {
  button.onclick = () => {
    const platform = button.dataset.dailyPlatform;
    if (dailyLoading && platform === dailyChoice) return;
    dailyChoice = platform;
    void loadDaily(true);
  };
}
$('#close-playlist').onclick = backToPlaylists;
$('#more-playlist-tracks').onclick = () => loadTracks();
for (const button of document.querySelectorAll('[data-view]')) {
  button.onclick = () => navigate({ view: button.dataset.view, platform: route.platform });
}
for (const button of document.querySelectorAll('[data-platform]')) {
  button.onclick = () => navigate({ view: 'playlists', platform: button.dataset.platform }, true);
}
$('#home-link').onclick = (event) => {
  event.preventDefault();
  navigate({ view: 'playing', platform: route.platform });
};
history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => {
  scrollPositions.set(routeKey(route), window.scrollY);
  showRoute(readRoute());
});
$('#clear').onclick = () => {
  const version = state.queue.version;
  if (confirm('清空播放队列会停止播放。确认清空？')) {
    void action('queue', { action: 'clear', version, confirmed: true });
  }
};
showRoute(route, false);
void connect();
