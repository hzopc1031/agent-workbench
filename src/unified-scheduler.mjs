import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { autoloopCommit, createAutoloop } from './autoloop.mjs';

export async function embedScheduler({ home, rulesFile, database, port, preview }) {
  const config = JSON.parse(readFileSync(path.join(home, 'config.json'), 'utf8'));
  const upstream = new URL(config.url);
  if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port || !config.hub)
    throw Error('Autoloop 须配置为本机回环中台');
  if (!preview && (config.hub.listen !== upstream.host || Number(upstream.port) !== port))
    throw Error('正式中台端口须与本机既有配置一致');
  if (preview && !existsSync(path.join(home, 'master.key'))) throw Error('预览需要现有 Autoloop 数据目录');
  Object.assign(process.env, { AGENT_AUTOLOOP_HOME: home, AGENT_AUTOLOOP_RULES: rulesFile,
    AGENT_AUTOLOOP_DB: database, AGENT_AUTOLOOP_PREVIEW: preview ? '1' : '0',
    AGENT_AUTOLOOP_PUBLIC_URL: preview ? '' : config.hub.publicUrl ?? upstream.origin });

  if (!preview) {
    const secrets = path.join(home, 'secrets.env');
    if (existsSync(secrets)) process.loadEnvFile(secrets);
  }
  const [{ serve }, { db }] = await Promise.all([
    import('../vendor/agent-autoloop/host/http.ts'), import('../vendor/agent-autoloop/host/runtime.ts')
  ]);
  const server = serve(port, '127.0.0.1', { commit: autoloopCommit });
  try { await once(server, 'listening'); } catch (error) { db.close(); throw error; }
  const origin = `http://127.0.0.1:${server.address().port}`;
  const autoloop = createAutoloop({ home, rulesFile, base: config.url, request(url, options) {
    const { pathname, search } = new URL(url);
    return fetch(origin + pathname + search, options);
  } });
  const stop = new AbortController();
  const jobs = [];
  async function supervise(name, start) {
    while (!stop.signal.aborted) {
      try { await start(); }
      catch (error) { if (!stop.signal.aborted) console.error(name + '：' + error.message); }
      if (!stop.signal.aborted) await delay(30000, null, { signal: stop.signal }).catch(() => {});
    }
  }
  return { autoloop, origin, async startWorker() {
    if (preview) return;
    const [{ createWorker }, { hubClient }, { loadChannel }] = await Promise.all([
      import('../vendor/agent-autoloop/worker/worker.ts'), import('../vendor/agent-autoloop/protocol/client.ts'),
      import('../vendor/agent-autoloop/host/channels.ts')
    ]);
    if (config.worker) {
      const { key, ...settings } = config.worker;
      const worker = createWorker({ ...settings, hub: hubClient(origin, key) });
      jobs.push(supervise('Autoloop Worker', () => worker.run(stop.signal)));
    }
    for (const [id, { use, key, ...options }] of Object.entries(config.channels ?? {})) {
      jobs.push(supervise(id, async () => {
        const launch = await loadChannel(use ?? id);
        await launch({ hub: hubClient(origin, key), options, log: line => console.log(id + '：' + line), signal: stop.signal });
      }));
    }
  }, async close() {
    stop.abort();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await Promise.allSettled(jobs);
    db.close();
  } };
}
