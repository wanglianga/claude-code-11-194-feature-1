#!/usr/bin/env node
/**
 * 零依赖静态托管服务器：托管 Vite 构建产物 dist/。
 * 用法：node scripts/serve-dist.mjs [port] [root]
 * 默认 127.0.0.1:8765，根目录为 <项目>/dist。
 *
 * 验收脚本通过 startStaticServer() 编程式启动；也可直接 `npm run serve:dist`。
 */
import { createServer } from 'node:http';
import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const DEFAULT_DIST = resolve(PROJECT_ROOT, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const target = normalize(join(root, decoded));
  if (!target.startsWith(root)) return null;
  return target;
}

export function startStaticServer({
  port = 8765,
  host = '127.0.0.1',
  root = DEFAULT_DIST,
  quiet = false,
} = {}) {
  const server = createServer(async (req, res) => {
    try {
      const url = req.url ?? '/';
      let filePath = safeJoin(root, url);
      if (!filePath) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const info = await stat(filePath).catch(() => null);
      if (info && info.isDirectory()) {
        filePath = join(filePath, 'index.html');
      } else if (!info) {
        // 静态单页回退（本应用无前端路由，回退仅为健壮性）。
        filePath = join(root, 'index.html');
      }

      const finalInfo = await stat(filePath).catch(() => null);
      if (!finalInfo || !finalInfo.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        // .bin 为不可变的样布记录；带哈希的构建资源可长期缓存。
        'Cache-Control': ext === '.bin' ? 'public, max-age=3600' : 'no-cache',
      };
      res.writeHead(200, headers);
      createReadStream(filePath).on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end('Internal Server Error');
      }).pipe(res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end(`Server error: ${String(error)}`);
    }
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      if (!quiet) {
        console.log(`[serve-dist] 托管 ${root} -> http://${host}:${actualPort}/`);
      }
      resolvePromise({ server, port: actualPort, url: `http://${host}:${actualPort}/` });
    });
  });
}

// 直接运行时启动。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 8765);
  const root = process.argv[3] ? resolve(process.argv[3]) : DEFAULT_DIST;
  startStaticServer({ port, root }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
