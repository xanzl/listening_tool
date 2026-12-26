#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.webp': 'image/webp',
};

function sendText(response, statusCode, body, headers = {}) {
  const payload = Buffer.from(body, 'utf8');
  response.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': payload.length,
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(payload);
}

function resolveRequestPath(pathname, root) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { error: 400 };
  }

  if (decoded.includes('\0')) return { error: 400 };
  const relativePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const absolutePath = resolve(root, relativePath);
  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    return { error: 403 };
  }
  return { filePath: absolutePath };
}

async function handleRequest(request, response, root) {
  const method = request.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendText(response, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
    return;
  }

  let pathname = '/';
  try {
    pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
  } catch {
    sendText(response, 400, 'Bad Request\n');
    return;
  }

  const resolved = resolveRequestPath(pathname, root);
  if (resolved.error) {
    sendText(response, resolved.error, resolved.error === 403 ? 'Forbidden\n' : 'Bad Request\n');
    return;
  }

  let filePath = resolved.filePath;
  try {
    let fileStats = await stat(filePath);
    if (fileStats.isDirectory()) {
      filePath = resolve(filePath, 'index.html');
      fileStats = await stat(filePath);
    }
    if (!fileStats.isFile()) {
      sendText(response, 404, 'Not Found\n');
      return;
    }

    const contentType = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': fileStats.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };

    response.writeHead(200, headers);
    if (method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(filePath)
      .on('error', () => {
        if (!response.headersSent) sendText(response, 500, 'Internal Server Error\n');
        else response.destroy();
      })
      .pipe(response);
  } catch {
    sendText(response, 404, 'Not Found\n');
  }
}

export async function startServer({
  port = 4173,
  host = '127.0.0.1',
  root = PROJECT_ROOT,
  quiet = false,
} = {}) {
  const server = createServer((request, response) => {
    handleRequest(request, response, root).catch(() => {
      if (!response.headersSent) sendText(response, 500, 'Internal Server Error\n');
      else response.destroy();
    });
  });

  await new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart);
    server.listen(port, host, () => {
      server.off('error', rejectStart);
      resolveStart();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${displayHost}:${actualPort}/`;

  if (!quiet) {
    console.log(`听段 · 听力音频分段器\n本地地址：${url}\n按 Ctrl+C 结束服务`);
  }

  return {
    server,
    url,
    port: actualPort,
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
}

function parseCliArgs(argv) {
  const options = {
    port: process.env.PORT ? Number(process.env.PORT) : 4173,
    host: process.env.HOST || '127.0.0.1',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument === '--help' || argument === '-h') {
      console.log('用法：node server.mjs [--port 4173] [--host 127.0.0.1]');
      process.exit(0);
    }
    if (argument === '--port' || argument === '-p' || argument === '--host') {
      const value = argv[i + 1];
      if (!value) throw new Error(`${argument} 需要一个值`);
      if (argument === '--host') options.host = value;
      else options.port = Number(value);
      i += 1;
      continue;
    }
    throw new Error(`未知参数：${argument}`);
  }

  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('端口必须是 0–65535 之间的整数');
  }
  return options;
}

async function main() {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const { close } = await startServer(options);
    const shutdown = async () => {
      await close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      console.error('这个端口已被占用，请换一个端口再试：npm start -- --port 8080');
    } else {
      console.error(error?.message || error);
    }
    process.exit(1);
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main();
}
