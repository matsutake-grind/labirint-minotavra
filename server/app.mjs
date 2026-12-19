import { createServer } from 'node:http';
import { createReadStream, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { ledger, identify, Rejected } from './ledger.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.ktx2': 'image/ktx2',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
};

export function settings(env) {
  const mode = env.VK_MODE || 'demo';
  if (!['demo', 'vk'].includes(mode)) throw new Error('Invalid VK_MODE');
  const live = mode === 'vk';
  const port = Number(env.PORT || 5184);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  if (
    live &&
    (!env.VK_SECRET ||
      !env.PUBLIC_ORIGIN ||
      !/^https:\/\//.test(env.PUBLIC_ORIGIN) ||
      new URL(env.PUBLIC_ORIGIN).origin !== env.PUBLIC_ORIGIN ||
      !/^[1-9]\d{0,5}$/.test(env.VK_PRICE_RUB || '') ||
      env.ENABLE_VK_CHECKOUT !== '51840')
  ) {
    throw new Error(
      'VK checkout disabled: configure server secret, HTTPS origin, price and explicit opt-in',
    );
  }
  return {
    mode,
    port,
    price: live ? Number(env.VK_PRICE_RUB) : 49,
    secret: live ? env.VK_SECRET : null,
    origin: live ? env.PUBLIC_ORIGIN : 'http://127.0.0.1:' + port,
  };
}
export function application(config, file) {
  const { mode, secret, origin, price } = config;
  const demo = mode === 'demo';
  const db = ledger(file, { price });
  const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    try {
      if (demo && !['127.0.0.1:' + config.port, 'localhost:' + config.port].includes(req.headers.host))
        return json({}, 403);
      if (req.url.length > 8192) return json({}, 414);
      const url = new URL(req.url, 'http://local');
      const path = url.pathname;
      if (path === '/api/vk/callback') {
        if (demo || req.method !== 'GET') return json({}, 404);
        try {
          return json(db.callback(url.searchParams, secret));
        } catch (error) {
          const denied = error instanceof Rejected;
          const code = denied ? error.message : 'retry';
          // No signatures, user IDs, IPs or merchant payloads in logs.
          console.error('VK receipt rejected:', code);
          return json({ status: 'error', errcode: denied ? 1 : 0, errmsg: code });
        }
      }
      if (path === '/api/config' && req.method === 'GET') return json({ mode });
      if (path.startsWith('/api/')) {
        const site = demo ? 'http://' + req.headers.host : origin;
        if (
          req.method !== 'POST' ||
          req.headers.origin !== site ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')
        )
          return json({}, 403);
        let raw = '';
        req.setEncoding('utf8');
        for await (const part of req) {
          raw += part;
          if (raw.length > 8192) return json({}, 413);
        }
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data)) return json({}, 400);
        const { uid, currency } = demo ? { uid: '1', currency: 'RUB' } : identify(data.launch, secret);
        const action = path.slice(5);
        if (action === 'order' && currency !== 'RUB') return json({ error: 'currency' }, 403);
        if (action === 'simulate' && !demo) return json({}, 404);
        const result = action === 'simulate' ? db.demo(uid, data.id) : db.account(uid, action, data);
        return json({ ...result, mode, canPay: currency === 'RUB' });
      }
      if (!['GET', 'HEAD'].includes(req.method)) return json({}, 405);
      const name = path === '/' ? 'index.html' : decodeURIComponent(path.slice(1));
      if (
        !/^(index\.html|vault\.html|(?:r3|assets|vendor|f2p)\/[\w./-]+)$/.test(name) ||
        name.split('/').some((s) => s.startsWith('.'))
      )
        return json({}, 404);
      const abs = resolve(root, name);
      if (!abs.startsWith(root) || !abs.includes(sep)) return json({}, 404);
      const stat = statSync(abs, { throwIfNoEntry: false });
      if (!stat?.isFile()) return json({}, 404);
      res.setHeader('Content-Type', types[extname(abs)] || 'application/octet-stream');
      res.setHeader('Content-Length', stat.size);
      if (req.method === 'HEAD') return res.end();
      createReadStream(abs)
        .on('error', () => res.destroy())
        .pipe(res);
    } catch (e) {
      if (e instanceof Rejected)
        return json({ error: e.message }, ['login', 'signature'].includes(e.message) ? 401 : 409);
      if (e instanceof SyntaxError || e instanceof URIError) return json({ error: 'input' }, 400);
      json({ error: 'temporary' }, 503);
    }
  });
  server.on('close', () => db.close());
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = settings(process.env);
  const dir = resolve(root, '.state');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const app = application(cfg, resolve(dir, cfg.mode + '.sqlite'));
  app.listen(cfg.port, '127.0.0.1', () => console.log(cfg.mode + ' · ' + cfg.origin + '/?vault=1'));
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => app.close());
}
