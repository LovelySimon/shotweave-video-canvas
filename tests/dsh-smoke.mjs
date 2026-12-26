// Run after npm run build. Uses a real ShotWeave backend, no DSH profile or user data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createBridge } from '../integrations/dsh/bridge.js';

test('built client registers and materializes with only the DSH shared React modules', async () => {
  let module;
  const require = createRequire(import.meta.url);
  const expected = new Set(['react', 'react/jsx-runtime', 'react-dom']);
  const source = await readFile(new URL('../integrations/dsh/dist/client.js', import.meta.url), 'utf8');
  runInNewContext(source, { window: { __ModuleLoader__: { load: value => { module = value; } } } });
  assert.equal(module.id, '@shotweave/dsh-canvas');
  const entry = module.factory(id => {
    assert.ok(expected.has(id), `unexpected external module: ${id}`);
    return require(id);
  });
  assert.equal(typeof entry.apply, 'function');
  assert.ok(entry.inject.includes('slots'));
});

test('standalone and the DSH bridge share one real backend and media archive', { timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shotweave-dsh-test-'));
  const python = process.env.SHOTWEAVE_TEST_PYTHON || (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const child = spawn(python, ['-u', '-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '0', '--no-use-colors'], {
    env: { ...process.env, VIDEO_MODE: 'demo', VIDEO_API_KEY: '', VIDEO_DATA_DIR: dir },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let output = '', bridge;
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-5000); });
  const childClosed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    if (bridge?.listening) await new Promise(resolve => { bridge.close(resolve); bridge.closeAllConnections(); });
    child.kill();
    await childClosed;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = await new Promise((resolve, reject) => {
    const startup = setTimeout(() => finish(new Error(`Startup timed out: ${output}`)), 10000);
    const onClose = () => finish(new Error(`Backend exited: ${output}`));
    const onData = () => {
      const match = /Uvicorn running on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (match) finish(null, Number(match[1]));
    };
    function finish(error, value) {
      clearTimeout(startup); child.off('error', finish); child.off('close', onClose); child.stderr.off('data', onData);
      if (error) reject(error); else resolve(value);
    }
    child.once('error', finish); child.once('close', onClose); child.stderr.on('data', onData);
  });
  const direct = `http://127.0.0.1:${port}`;
  const proxy = createBridge(port);
  bridge = createServer((req, res) => proxy(req, res, { principal: { kind: 'owner' }, signal: t.signal }));
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  const embedded = `http://127.0.0.1:${bridge.address().port}/shotweave`;
  const get = (url, headers) => fetch(url, { headers, signal: t.signal });
  async function write(path, body, method = 'POST') {
    const response = await fetch(embedded + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: t.signal });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }

  const html = await (await get(direct + '/')).text();
  assert.match(html, /镜织 ShotWeave/);
  const clientPath = html.match(/<script[^>]+src="(\/assets\/[^\"]+\.js)"/)?.[1];
  assert.ok(clientPath);
  const script = await get(direct + clientPath);
  assert.equal(script.status, 200);
  await script.arrayBuffer();
  assert.equal((await (await get(embedded + '/api/config')).json()).mode, 'demo');

  const graph = {
    title: '隔离集成验证', nodes: [{ id: 'shot1', kind: 'scene', title: '本地示意', prompt: '日落', x: 0, y: 0 }],
    edges: [], viewport: { x: 0, y: 0, zoom: 1 }, selectedVersions: {}, sequenceStart: 'shot1',
  };
  const project = await write('/api/projects', { requestId: crypto.randomUUID(), graph });
  assert.equal((await (await get(direct + '/api/projects')).json())[0].id, project.id);
  const saved = await write(`/api/projects/${project.id}`, { requestId: crypto.randomUUID(), revision: 1, graph: { ...graph, title: '从插件保存' } }, 'PUT');
  assert.equal((await (await get(direct + `/api/projects/${project.id}`)).json()).graph.title, '从插件保存');

  const request = { requestId: crypto.randomUUID(), projectId: project.id, revision: saved.revision, sceneIds: ['shot1'] };
  const [run] = await write('/api/runs', request);
  assert.equal((await write('/api/runs', request))[0].id, run.id);
  const deadline = Date.now() + 25000;
  let archived;
  while (Date.now() < deadline && !archived) {
    const [item, ...others] = await (await get(embedded + `/api/runs?projectId=${project.id}`)).json();
    assert.equal(others.length, 0);
    if (item?.status === 'saved') archived = item;
    else await new Promise(resolve => setTimeout(resolve, 400));
  }
  assert.ok(archived?.assetUrl, 'local demo should have archived');
  const preview = await get(embedded + archived.assetUrl, { Range: 'bytes=0-15' });
  assert.equal(preview.status, 206);
  assert.match(preview.headers.get('content-range'), /^bytes 0-15\/\d+$/);
  assert.match(Buffer.from(await preview.arrayBuffer()).toString('ascii'), /ftyp/);
  const poster = await get(embedded + archived.posterUrl);
  assert.equal(poster.headers.get('content-type'), 'image/png');
  await poster.arrayBuffer();
});
