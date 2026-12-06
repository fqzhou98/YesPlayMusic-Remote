import { createServer } from 'node:https';
import { once } from 'node:events';
import { appendFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openConfig } from './config.js';
import { createAuth } from './auth.js';
import { createMcp } from './mcp.js';
import { createPlayback } from './playback.js';
import { createWeb } from './web.js';
import { createMultisource } from './multisource.js';

function logger(directory) {
  const path = join(directory, 'service.log');
  return (event, reason) => {
    const line = JSON.stringify({ at: new Date().toISOString(), event, reason });
    try {
      if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= 1_048_576) {
        rmSync(path + '.1', { force: true });
        renameSync(path, path + '.1');
      }
      appendFileSync(path, line + '\n', { mode: 0o600 });
    } catch {
      console.error(line);
    }
  };
}

async function start() {
  const { config, tls, readCredential, directory } = openConfig();
  readCredential();
  const log = logger(directory);
  const mcp = createMcp({ ...config, log });
  const playback = createPlayback({ mcp, multisource: createMultisource(), log });
  const app = createWeb({ auth: createAuth(readCredential), playback, origin: config.origin, log });
  const server = createServer({ ...tls, minVersion: 'TLSv1.2', requestTimeout: 15_000 }, app);
  server.maxHeadersCount = 40;
  server.listen(tls.port, config.bindHost);
  try {
    await once(server, 'listening');
  } catch (error) {
    log('service_start_failed', error.code ?? 'listen_failed');
    throw error;
  }
  log('service_started');
  console.log(config.origin);
  playback.start();

  let stopping = false;
  let parentMonitor;
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(parentMonitor);
    app.closeStreams();
    server.close();
    try {
      await playback.close();
      log('service_stopped');
    } catch {
      process.exitCode = 1;
      log('service_stop_failed');
    }
  }
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  if (process.env.YPM_REMOTE_MONITOR_PARENT === '1') {
    const launcherPid = process.ppid;
    parentMonitor = setInterval(() => {
      try { process.kill(launcherPid, 0); } catch (error) {
        if (error.code !== 'ESRCH') return;
        log('service_launcher_exited');
        void stop();
      }
    }, 500);
    parentMonitor.unref();
  }
}

start().catch(() => {
  console.error('控制服务启动失败。请检查配置、证书、监听地址和端口。');
  process.exitCode = 1;
});
