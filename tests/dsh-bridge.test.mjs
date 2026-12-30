import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBridge, resolvePort, ROUTE_PREFIX } from '../integrations/dsh/bridge.js';
import { apply } from '../integrations/dsh/index.js';

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  return { port, origin: `http://127.0.0.1:${port}` };
}

async function fixture(t, upstreamHandler) {
  const upstream = await listen(t, upstreamHandler);
  const handler = createBridge(upstream.port);
  const bridge = await listen(t, (req, res) => handler(req, res, {
    principal: { kind: req.headers['x-test-non-owner'] ? 'guest' : 'owner' }, signal: new AbortController().signal,
  }));
  return (path, options) => fetch(bridge.origin + '/shotweave' + path, options);
}

test('bundle registers its required route, reuses a running backend, and disposes without stopping it', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'shotweave-apply-test-'));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  await mkdir(join(temp, 'backend'), { recursive: true });
  await writeFile(join(temp, 'backend', 'main.py'), '# fixture\n');
  await writeFile(join(temp, 'requirements.txt'), '# fixture\n');
  const existing = await listen(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'x-shotweave-api': '1' });
    res.end('{"mode":"demo"}');
  });
  const saved = process.env.SHOTWEAVE_DSH_PORT;
  process.env.SHOTWEAVE_DSH_PORT = String(existing.port);
  t.after(() => { if (saved === undefined) delete process.env.SHOTWEAVE_DSH_PORT; else process.env.SHOTWEAVE_DSH_PORT = saved; });
  let route;
  const cleanups = [];
  const ctx = {
    subprocess: { resolveExecutable: async () => { throw new Error('must not spawn while a compatible service exists'); }, spawn: () => { throw new Error('must not spawn while a compatible service exists'); } },
    effect: register => { const cleanup = register(); if (typeof cleanup === 'function') cleanups.push(cleanup); },
    webServer: { register: value => { route = value; return () => { route = undefined; }; } },
  };
  await apply(ctx);
  assert.equal(route.path, ROUTE_PREFIX);
  assert.equal(route.auth, 'required');
  assert.equal(route.handler.length, 3);
  for (const cleanup of cleanups.reverse()) await cleanup();
  assert.equal(route, undefined);
  assert.equal((await fetch(existing.origin + '/api/config')).status, 200, 'plugin unload must not stop a service it did not start');
  assert.equal(resolvePort(), 8000);
  for (const value of ['', '0', '65536', 'example.com', '8e3']) assert.throws(() => resolvePort(value));
});

test('bridge preserves request IDs, server statuses, and media Range without forwarding DSH cookies', { timeout: 8000 }, async t => {
  const writes = [];
  const call = await fixture(t, async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    res.setHeader('X-ShotWeave-API', '1');
    res.setHeader('Set-Cookie', 'upstream=ignored');
    if (req.url === '/api/assets/run?download=true') {
      assert.equal(req.headers.range, 'bytes=0-3');
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/8', 'content-length': '4', 'content-disposition': 'attachment; filename="shot.mp4"' });
      res.end('ABCD');
      return;
    }
    let input = '';
    for await (const chunk of req) input += chunk;
    if (req.method === 'POST' && req.url === '/api/assistant/chat') {
      assert.equal(JSON.parse(input).message, '把镜头改短一点');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"delta","text":"好的"}\n\n');
      res.end('data: {"type":"done","text":"好的"}\n\n');
      return;
    }
    if (req.method === 'PUT' || req.method === 'DELETE') writes.push(JSON.parse(input));
    res.writeHead(req.method === 'PUT' ? 409 : 200, { 'content-type': 'application/json' });
    res.end('{"detail":"test"}');
  });
  const data = { requestId: 'keep-my-request-id', revision: 1 };
  const write = await call('/api/projects/id', { method: 'PUT', headers: { 'content-type': 'application/json', cookie: 'dsh=private' }, body: JSON.stringify(data) });
  assert.equal(write.status, 409);
  assert.equal(write.headers.has('set-cookie'), false);
  assert.deepEqual(writes, [data]);
  const deletion = await call('/api/projects/id', { method: 'DELETE', headers: { 'content-type': 'application/json', cookie: 'dsh=private' }, body: JSON.stringify(data) });
  assert.equal(deletion.status, 200);
  assert.equal(deletion.headers.has('set-cookie'), false);
  assert.deepEqual(writes, [data, data]);
  const movie = await call('/api/assets/run?download=true', { headers: { range: 'bytes=0-3' } });
  assert.equal(movie.status, 206);
  assert.equal(movie.headers.get('content-range'), 'bytes 0-3/8');
  assert.match(movie.headers.get('content-disposition'), /shot\.mp4/);
  assert.equal(await movie.text(), 'ABCD');
  const assistant = await call('/api/assistant/chat', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: 'dsh=private' },
    body: JSON.stringify({ requestId: 'assistant-request', projectId: 'project', threadId: 'assistant-thread-001', message: '把镜头改短一点' }),
  });
  assert.equal(assistant.status, 200);
  assert.match(assistant.headers.get('content-type'), /text\/event-stream/);
  assert.equal(assistant.headers.has('set-cookie'), false);
  assert.match(await assistant.text(), /"type":"done"/);
});

test('bridge rejects non-owner, unrelated paths, oversized uploads, and writes to a non-ShotWeave server', { timeout: 8000 }, async t => {
  const seen = [];
  const call = await fixture(t, (req, res) => { seen.push([req.method, req.url]); res.end('unrelated service'); });
  assert.equal((await call('/api/config', { headers: { 'x-test-non-owner': '1' } })).status, 403);
  assert.equal((await call('/api/config', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('/api/docs')).status, 404);
  assert.equal((await call('/api/projects/%2fconfig')).status, 404);
  assert.equal((await call('/api/config', { method: 'PATCH' })).status, 405);
  assert.equal((await call('/api/config', { method: 'DELETE' })).status, 404);
  assert.equal((await call('/api/projects', { method: 'POST', body: '{}' })).status, 415);
  const headers = { 'content-type': 'application/json' };
  assert.equal((await call('/api/projects/id', { method: 'DELETE', body: '{}' })).status, 415);
  assert.equal((await call('/api/projects', { method: 'DELETE', headers, body: '{}' })).status, 404);
  assert.equal((await call('/api/projects/id/extra', { method: 'DELETE', headers, body: '{}' })).status, 404);
  assert.equal((await call('/api/images', { method: 'POST', headers, body: 'a'.repeat(3 * 1024 * 1024 + 1) })).status, 413);
  assert.equal((await call('/api/projects', { method: 'POST', headers, body: '{}' })).status, 502);
  assert.deepEqual(seen, [['GET', '/api/config']]);
});
