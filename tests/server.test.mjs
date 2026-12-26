import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';

import { startServer } from '../server.mjs';

function rawRequest(port, path) {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: '127.0.0.1', port, path, method: 'GET' },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('the local server serves the tool and rejects unsafe requests', async (t) => {
  const { url, close } = await startServer({ port: 0, quiet: true });
  t.after(close);
  const port = Number(new URL(url).port);

  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await page.text(), /听段/);

  const script = await fetch(new URL('/app.js', url));
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /javascript/);

  const missing = await fetch(new URL('/not-a-real-file.txt', url));
  assert.equal(missing.status, 404);

  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const post = await fetch(url, { method: 'POST' });
  assert.equal(post.status, 405);

  // %2f keeps the slashes encoded through URL parsing, so this exercises the
  // decoded-path containment check instead of simply resolving to a 404.
  assert.equal(await rawRequest(port, '/..%2f..%2fetc%2fpasswd'), 403);
});
