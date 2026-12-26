import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBackendSupervisor, findProjectRoot, parseShotWeaveEnv } from '../integrations/dsh/backend.js';
import { createBridge } from '../integrations/dsh/bridge.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const python = process.env.SHOTWEAVE_TEST_PYTHON || join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(done => server.close(done));
  return port;
}

async function tempProject(t) {
  const dir = await mkdtemp(join(process.env.TEMP || '/tmp', 'shotweave-dsh-managed-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const backendSource = join(root, 'backend');
  await cp(backendSource, join(dir, 'backend'), {
    recursive: true,
    filter: path => !/tests|__pycache__|\.pyc$/i.test(relative(backendSource, path) || ''),
  });
  await writeFile(join(dir, 'requirements.txt'), '# isolated test project\n');
  return dir;
}

/** A small stand-in for DSH's ctx.subprocess with the same observable handle contract. */
function fakeSubprocess(t) {
  const spawned = [];
  const running = new Set();
  t.after(async () => {
    for (const child of running) {
      if (process.platform === 'win32') {
        await new Promise(resolve => {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('close', resolve); killer.once('error', resolve);
        });
      } else child.kill('SIGKILL');
    }
  });
  return {
    spawned,
    async resolveExecutable(command) {
      const path = isAbsolute(command) ? command : command; // test uses an absolute interpreter
      await access(path);
      return path;
    },
    spawn(spec) {
      assert.ok(Array.isArray(spec.argv) && !spec.signal, 'spawn is explicit and has no startup cancellation');
      spawned.push(spec);
      const child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd, env: { ...process.env, ...spec.env }, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.ok(child.pid, 'real process should start');
      running.add(child);
      let stdout = '', stderr = '', exited = false, termination;
      let waiter;
      let stopState = false;
      const cap = spec.stdio.stdout.maxBytes;
      const append = (text, chunk) => (text + chunk.toString()).slice(-cap);
      child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
      child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
      child.once('close', () => { exited = true; running.delete(child); });
      const done = new Promise((yes, no) => {
        child.once('error', no);
        child.once('close', (exitCode, signal) => yes({ exitCode, signal }));
      });
      const readers = { stdout: { readFrom: () => ({ text: stdout }) }, stderr: { readFrom: () => ({ text: stderr }) } };
      return {
        collected: readers,
        done,
        terminate() {
          if (exited) return;
          stopState = true;
          if (process.platform === 'win32') {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            killer.once('error', () => { try { child.kill(); } catch {} });
            termination = new Promise(resolve => killer.once('close', resolve));
          } else {
            child.kill('SIGTERM');
            termination = new Promise(resolve => {
              const timer = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, Math.max(50, spec.graceMs / 50));
              child.once('close', () => { clearTimeout(timer); resolve(); });
            });
          }
        },
        waitForExit(signal) {
          if (exited) return Promise.resolve(true);
          if (!stopState) {
            waiter ??= new Promise((yes, no) => {
              const abort = () => no(signal.reason || new Error('aborted'));
              if (signal?.aborted) return abort();
              signal?.addEventListener('abort', abort, { once: true });
              child.once('close', () => { signal?.removeEventListener('abort', abort); yes(true); });
            });
            return waiter;
          }
          return Promise.race([
            termination.then(() => true),
            new Promise((_, no) => {
              const abort = () => no(signal?.reason || new Error('aborted'));
              if (signal?.aborted) return abort();
              signal?.addEventListener('abort', abort, { once: true });
              child.once('close', () => { signal?.removeEventListener('abort', abort); });
            }),
          ]);
        },
      };
    },
  };
}

function envFor(project, port) {
  return {
    SHOTWEAVE_PROJECT_ROOT: project, SHOTWEAVE_PYTHON: python,
    VIDEO_MODE: 'demo', VIDEO_DATA_DIR: join(project, 'data'), VIDEO_API_KEY: 'never-show-this-test-secret',
  };
}

async function getConfig(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/config`, { signal: AbortSignal.timeout(1000) });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, marker: response.headers.get('x-shotweave-api') };
  } catch { return undefined; }
}

test('project environment parsing follows the standalone launcher', () => {
  assert.deepEqual(parseShotWeaveEnv('\uFEFFVIDEO_MODE="demo"\r\n VIDEO_DATA_DIR = \'./data\' \r\nCANVAS_AGENT_API_KEY="agent-test-key"\n# VIDEO_API_KEY=no\nOTHER=1\nVIDEO_EMPTY=\n'), {
    VIDEO_MODE: 'demo', VIDEO_DATA_DIR: './data', CANVAS_AGENT_API_KEY: 'agent-test-key', VIDEO_EMPTY: '',
  });
});

test('project root is resolved from the plugin layout or an explicit absolute path', async t => {
  const project = await tempProject(t);
  const pluginDir = join(project, 'integrations', 'dsh');
  await mkdir(pluginDir, { recursive: true });
  await cp(join(root, 'integrations', 'dsh', 'package.json'), join(pluginDir, 'package.json'));
  assert.equal(findProjectRoot(pluginDir, {}), project);
  assert.equal(findProjectRoot(join(project, 'unrelated'), { SHOTWEAVE_PROJECT_ROOT: project }), project);
  assert.throws(() => findProjectRoot(pluginDir, { SHOTWEAVE_PROJECT_ROOT: 'relative/path' }), /绝对路径/);
  assert.throws(() => findProjectRoot(pluginDir, { SHOTWEAVE_PROJECT_ROOT: join(project, 'missing') }), /backend\/main\.py/);
});

test('plugin starts its own backend, stops it on unload, and keeps data for the next activation', { timeout: 40000 }, async t => {
  // Copy the test project under TEST paths; the real repository .env is never read.
  const project = await tempProject(t);
  const port = await freePort();
  const processA = fakeSubprocess(t);
  const warnings = [];
  const supervisor = createBackendSupervisor({
    port, subprocess: processA, pluginDir: root, env: envFor(project, port), logger: { warn: text => warnings.push(text) },
  });
  assert.equal(await supervisor.start(), 'managed');
  assert.equal(supervisor.status.owned, true);
  assert.equal(processA.spawned.length, 1);
  const spec = processA.spawned[0];
  assert.equal(spec.cwd, project);
  assert.deepEqual(spec.argv.slice(1), ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-use-colors']);
  assert.equal(spec.env.VIDEO_API_KEY, 'never-show-this-test-secret');
  assert.equal(spec.env.VIDEO_MODE, 'demo');
  assert.deepEqual(await getConfig(port).then(value => [value.status, value.marker, value.data.mode]), [200, '1', 'demo']);

  const create = await fetch(`http://127.0.0.1:${port}/api/projects`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), graph: {
      title: 'DSH 自启项目', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, selectedVersions: {}, sequenceStart: null,
    } }),
  });
  assert.equal(create.status, 200);
  const created = await create.json();
  await supervisor.stop();
  assert.equal(supervisor.status.state, 'stopped');
  assert.equal(supervisor.status.owned, false);
  assert.equal(await getConfig(port), undefined, 'owned process should be gone after stop');

  const processB = fakeSubprocess(t);
  const next = createBackendSupervisor({
    port, subprocess: processB, pluginDir: root, env: envFor(project, port), logger: { warn: () => {} },
  });
  assert.equal(await next.start(), 'managed');
  const projects = await fetch(`http://127.0.0.1:${port}/api/projects`).then(response => response.json());
  assert.ok(projects.some(item => item.id === created.id && item.title === 'DSH 自启项目'));
  await next.stop();
  assert.equal(processA.spawned.length, 1);
  assert.equal(processB.spawned.length, 1);
});

test('a separately started ShotWeave backend is reused and left running when the plugin stops', { timeout: 40000 }, async t => {
  const project = await tempProject(t);
  const port = await freePort();
  const external = fakeSubprocess(t);
  const backend = external.spawn({
    argv: [python, '-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-use-colors'],
    cwd: project, env: envFor(project, port), graceMs: 1000,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 32768 }, stderr: { maxBytes: 32768 } },
  });
  try {
    for (let n = 0; n < 100; n++) {
      const config = await getConfig(port);
      if (config?.status === 200) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal((await getConfig(port))?.marker, '1');
    const processForPlugin = fakeSubprocess(t);
    const supervisor = createBackendSupervisor({
      port, subprocess: processForPlugin, pluginDir: root, env: envFor(project, port), logger: { warn: () => {} },
    });
    assert.equal(await supervisor.start(), 'external');
    assert.equal(supervisor.status.owned, false);
    assert.equal(processForPlugin.spawned.length, 0);
    await supervisor.stop();
    assert.equal((await getConfig(port))?.status, 200, 'manual standalone server must remain alive');
  } finally {
    backend.terminate();
    await backend.waitForExit();
  }
});

test('occupied port and failed backend launches leave a clear status without killing unrelated processes', { timeout: 40000 }, async t => {
  const project = await tempProject(t);
  const port = await freePort();
  const unrelated = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('other app'); });
  unrelated.listen(port, '127.0.0.1');
  await once(unrelated, 'listening');
  t.after(() => new Promise(resolve => unrelated.close(resolve)));
  const fake = fakeSubprocess(t);
  const supervised = createBackendSupervisor({
    port, subprocess: fake, pluginDir: root, env: envFor(project, port), logger: { warn: () => {} },
  });
  assert.equal(await supervised.start(), 'failed');
  assert.match(supervised.unavailableDetail(), /已被其他服务占用/);
  assert.equal(fake.spawned.length, 0);
  assert.equal((await getConfig(port))?.status, 200);
  const bridge = createBridge(port, { unavailableDetail: () => supervised.unavailableDetail() });
  const bridgeServer = createServer((req, res) => bridge(req, res, { principal: { kind: 'owner' }, signal: new AbortController().signal }));
  bridgeServer.listen(0, '127.0.0.1');
  await once(bridgeServer, 'listening');
  t.after(() => new Promise(resolve => { bridgeServer.close(resolve); bridgeServer.closeAllConnections(); }));
  const failed = await fetch(`http://127.0.0.1:${bridgeServer.address().port}/shotweave/api/config`);
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).detail, /镜织后端启动失败.*已被其他服务占用/);
  await supervised.stop();
  assert.equal((await getConfig(port))?.status, 200);

  const brokenPort = await freePort();
  const brokenProject = await tempProject(t);
  const broken = createBackendSupervisor({
    port: brokenPort, subprocess: fakeSubprocess(t), pluginDir: root,
    env: { ...envFor(brokenProject, brokenPort), VIDEO_MODE: 'not-a-mode' }, logger: { warn: () => {} },
  });
  assert.equal(await broken.start(), 'failed');
  assert.match(broken.unavailableDetail(), /启动失败/);
  assert.match(broken.status.detail, /VIDEO_MODE|exited|退出/);
  assert.equal(broken.status.detail.includes('never-show-this-test-secret'), false);
  await broken.stop();
  assert.equal(await getConfig(brokenPort), undefined);
});

test('unloading during startup cancels the spawned backend', { timeout: 20000 }, async t => {
  const project = await tempProject(t);
  const port = await freePort();
  const supervisor = createBackendSupervisor({
    port, subprocess: fakeSubprocess(t), pluginDir: root, env: envFor(project, port), pollMs: 5, logger: { warn: () => {} },
  });
  const starting = supervisor.start();
  await new Promise(resolve => setTimeout(resolve, 30));
  await supervisor.stop();
  assert.equal(await starting, 'stopped');
  assert.equal(supervisor.status.owned, false);
  assert.equal(await getConfig(port), undefined);
});
