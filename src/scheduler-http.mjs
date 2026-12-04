import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isLoopback } from '../maitian/src/web-auth.mjs';

// Keep native hub authentication and browser origin checks on the same listener as the workbench.
export function schedulerHttp(base, runtime, preview) {
  const { origin, pathname: mount } = new URL(base);
  return async (req, res) => {
    const reject = status => res.writeHead(status, { 'cache-control':'no-store' }).end();
    const host = req.headers.host;
    if (!isLoopback(req.socket.remoteAddress) ||
        ![`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`].includes(host) ||
        Object.keys(req.headers).some(name => /^(?:forwarded$|via$|x-forwarded-|x-real-ip$|true-client-ip$|cf-)/.test(name)) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host) ||
        (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))) return reject(403);
    const suffix = req.url.slice(mount.length);
    if (!req.url.startsWith(mount + '/') || suffix.startsWith('//') || /[\\#]/.test(suffix)) return reject(400);
    if (preview && (suffix !== '/healthz' || req.method !== 'GET')) return reject(405);
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    try {
      const request = new Request(origin + suffix, { method:req.method, headers:req.headers, signal:gone.signal,
        ...(!['GET','HEAD'].includes(req.method) && { body:Readable.toWeb(req), duplex:'half' }) });
      const answer = await runtime.handle(request);
      const headers = Object.fromEntries(answer.headers);
      if (headers.location?.startsWith('/')) headers.location = mount + headers.location;
      if (!req.complete) headers.connection = 'close';
      res.writeHead(answer.status,headers);
      if (answer.body) await pipeline(Readable.fromWeb(answer.body),res); else res.end();
    } catch (error) {
      if (!res.destroyed && !res.headersSent) reject(500);
      else if (!res.destroyed) res.destroy();
    }
  };
}
