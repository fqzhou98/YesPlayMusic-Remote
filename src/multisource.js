import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { ServiceError } from './errors.js';

export const qqSource = 'multisource';
export const isQqPlaylist = (source, id) => source === qqSource && /^qq:[1-9][0-9]{0,15}$/.test(id);

export function createMultisource(appData = process.env.APPDATA) {
  let listing;
  const dailyRequests = new Map();
  let active = 0;
  function load(input, unavailable = 'qq_unavailable', missingPlugin = 'qq_plugin_unavailable') {
    if (!appData) throw new ServiceError(missingPlugin, 422);
    if (active >= 4) throw new ServiceError('busy', 429);
    const worker = new Worker(new URL('./multisource-worker.js', import.meta.url), {
      workerData: { root: join(appData, 'YesPlayMusic'), ...input },
      execArgv: [],
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    active++;
    return new Promise((resolve, reject) => {
      const fail = (code = unavailable) => reject(new ServiceError(
        code === 'qq_plugin_unavailable' ? missingPlugin : code, code === 'playlist_missing' ? 409 : 422));
      const timer = setTimeout(() => {
        void worker.terminate();
        fail();
      }, 19_000);
      worker.once('message', (message) => message.error ? fail(message.error) : resolve(message.value));
      worker.once('error', () => fail());
      worker.once('exit', () => { clearTimeout(timer); active--; fail(); });
    });
  }
  return {
    list() {
      if (!listing) listing = load({}).finally(() => { listing = undefined; });
      return listing;
    },
    detail(id, offset) {
      if (!isQqPlaylist(qqSource, id)) throw new ServiceError('invalid_selection', 400);
      return load({ id: id.slice(3), offset });
    },
    daily(provider, accountId) {
      const key = JSON.stringify([provider, accountId]);
      if (!dailyRequests.has(key)) {
        dailyRequests.set(key, load({ dailyProvider: provider, dailyAccount: accountId }, 'daily_unavailable', 'daily_unsupported')
          .finally(() => dailyRequests.delete(key)));
      }
      return dailyRequests.get(key);
    },
  };
}
