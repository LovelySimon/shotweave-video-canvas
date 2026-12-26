import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const API_MARKER = 'x-shotweave-api';

/** Read the same overrides start.ps1 loads, without executing the PowerShell file. */
export function parseShotWeaveEnv(text) {
  const result = {};
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*((?:VIDEO|CANVAS_AGENT)_[A-Z_]+)\s*=(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

/** Locate this checkout without walking arbitrary parent directories. */
export function findProjectRoot(pluginDir, env = process.env) {
  const usable = directory => existsSync(join(directory, 'backend', 'main.py')) && existsSync(join(directory, 'requirements.txt'));
  const realPluginDir = (() => { try { return realpathSync(pluginDir); } catch { return pluginDir; } })();
  const configured = env.SHOTWEAVE_PROJECT_ROOT?.trim();
  if (configured) {
    if (!isAbsolute(configured)) throw new Error('SHOTWEAVE_PROJECT_ROOT 必须是绝对路径');
    if (!usable(configured)) throw new Error('SHOTWEAVE_PROJECT_ROOT 指向的目录没有 backend/main.py 和 requirements.txt');
    return configured;
  }
  for (const candidate of [resolve(realPluginDir, '..', '..'), resolve(pluginDir, '..', '..'), pluginDir, realPluginDir]) {
    if (usable(candidate)) return candidate;
  }
  return undefined;
}

function connectionRefused(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.code === 'ECONNREFUSED') return true;
  if (connectionRefused(error.cause)) return true;
  return Array.isArray(error.errors) && error.errors.some(connectionRefused);
}

function sanitize(text, secrets) {
  let result = String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  for (const secret of secrets) {
    if (secret.length >= 4) result = result.replaceAll(secret, '***');
  }
  return result.replace(/\s+/g, ' ').trim();
}

function outputText(handle) {
  const read = reader => {
    try { return reader?.readFrom(0).text ?? ''; } catch { return ''; }
  };
  return [read(handle?.collected?.stderr), read(handle?.collected?.stdout)].filter(Boolean).join('\n');
}

function spawnFailure(error) {
  if (error instanceof Error) return error.message;
  return String(error ?? '未知错误');
}

/**
 * Own one ShotWeave backend at most.
 *
 * A compatible service already listening is reused and is never adopted. Only
 * the child handle created here is stopped by stop().
 */
export function createBackendSupervisor({
  port,
  subprocess,
  pluginDir,
  env = process.env,
  platform = process.platform,
  fetchImpl = fetch,
  logger = console,
  startTimeoutMs = 25000,
  probeTimeoutMs = 1200,
  stopTimeoutMs = 12000,
  pollMs = 150,
}) {
  const origin = `http://127.0.0.1:${port}`;
  let state = 'idle';
  let detail = '';
  let handle;
  let startPromise;
  let stopPromise;
  let cancelStart;
  let secrets = [];

  async function probe(signal) {
    let response;
    try {
      response = await fetchImpl(origin + '/api/config', {
        headers: { accept: 'application/json' }, redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(probeTimeoutMs)]),
      });
    } catch (error) {
      if (connectionRefused(error)) return { kind: 'free' };
      return { kind: 'unknown', detail: `无法确认端口 ${port} 的状态（${spawnFailure(error)}）` };
    }
    const marker = response.headers.get(API_MARKER) === '1';
    const ok = response.ok;
    try { await response.body?.cancel(); } catch { /* body may already be closed */ }
    if (ok && marker) return { kind: 'running' };
    return { kind: 'occupied', detail: `端口 ${port} 已被其他服务占用（HTTP ${response.status}），不是兼容的镜织后端` };
  }

  async function resolvePython(projectRoot, childEnv) {
    const configured = env.SHOTWEAVE_PYTHON?.trim();
    if (configured) {
      try { return await subprocess.resolveExecutable(configured, childEnv); }
      catch { throw new Error(`找不到 SHOTWEAVE_PYTHON 指定的 Python 解释器：${configured}`); }
    }
    const candidates = platform === 'win32'
      ? [join(projectRoot, '.venv', 'Scripts', 'python.exe')]
      : [join(projectRoot, '.venv', 'bin', 'python'), join(projectRoot, '.venv', 'bin', 'python3')];
    for (const path of candidates) {
      if (!existsSync(path)) continue;
      try { return await subprocess.resolveExecutable(path, childEnv); } catch { /* try the next interpreter */ }
    }
    for (const name of ['python', 'python3']) {
      try { return await subprocess.resolveExecutable(name, childEnv); } catch { /* try the next name */ }
    }
    throw new Error('找不到 Python 解释器。请按 README 在项目目录运行 uv venv 并安装 requirements.txt，或设置 SHOTWEAVE_PYTHON');
  }

  function tail(handle, limit = 500) {
    const text = sanitize(outputText(handle), secrets);
    return text.length > limit ? '…' + text.slice(-limit) : text;
  }

  async function terminate(ownedHandle) {
    if (!ownedHandle) return;
    try {
      ownedHandle.terminate();
      await ownedHandle.waitForExit(AbortSignal.timeout(stopTimeoutMs));
    } catch (error) {
      logger.warn?.(`[shotweave] 停止后端失败：${spawnFailure(error)}`);
    }
  }

  function unavailableDetail() {
    if (state === 'failed') return detail.startsWith('停止失败') ? detail : `镜织后端启动失败：${detail}`;
    if (state === 'starting' || state === 'idle') return '镜织后端正在启动，请稍后重试。';
    if (state === 'stopping') return '镜织后端正在停止。';
    return undefined;
  }

  async function start() {
    if (state === 'managed' || state === 'external') return state;
    if (startPromise) return startPromise;
    if (stopPromise) await stopPromise;
    state = 'starting';
    detail = '';
    cancelStart = new AbortController();
    const signal = cancelStart.signal;
    const task = (async () => {
      let spawned;
      try {
        const existing = await probe(signal);
        if (existing.kind === 'running') {
          if (!signal.aborted) { handle = undefined; state = 'external'; }
          return state;
        }
        if (existing.kind !== 'free') throw new Error(existing.detail);
        signal.throwIfAborted();

        const projectRoot = findProjectRoot(pluginDir, env);
        if (!projectRoot) {
          throw new Error('找不到镜织项目目录。请从项目目录安装插件，或设置 SHOTWEAVE_PROJECT_ROOT 指向镜织项目根目录');
        }
        const envPath = join(projectRoot, '.env');
        const fileEnv = existsSync(envPath) ? parseShotWeaveEnv(readFileSync(envPath, 'utf8')) : {};
        const forwarded = Object.fromEntries(Object.entries(env).filter(([key, value]) =>
          /^(?:VIDEO|CANVAS_AGENT)_[A-Z_]+$/.test(key) && value !== undefined));
        const videoEnv = { ...forwarded, ...fileEnv };
        secrets = [videoEnv.VIDEO_API_KEY, env.VIDEO_API_KEY, videoEnv.CANVAS_AGENT_API_KEY, env.CANVAS_AGENT_API_KEY]
          .filter(value => typeof value === 'string' && value.length > 0);
        const childEnv = { ...videoEnv, PYTHONUNBUFFERED: '1' };
        const python = await resolvePython(projectRoot, childEnv);
        signal.throwIfAborted();

        spawned = subprocess.spawn({
          argv: [python, '-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(port), '--no-use-colors'],
          cwd: projectRoot,
          env: childEnv,
          graceMs: 6000,
          stdio: { stdin: 'ignore', stdout: { maxBytes: 32768 }, stderr: { maxBytes: 32768 } },
        });
        handle = spawned;
        let exited = null;
        void spawned.done.then(outcome => {
          exited = outcome;
          if (state === 'managed' && handle === spawned) {
            state = 'failed';
            detail = `后端意外退出（exit ${outcome.exitCode ?? outcome.signal ?? 'unknown'}）${tail(spawned) ? '：' + tail(spawned) : ''}`;
          }
        }, error => {
          exited = { error };
          if (state === 'managed' && handle === spawned) {
            state = 'failed';
            detail = `后端意外退出：${sanitize(spawnFailure(error), secrets)}`;
          }
        });

        const deadline = Date.now() + startTimeoutMs;
        let lastObservation = '';
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          if (exited) {
            const outcome = exited.error ? spawnFailure(exited.error) : `exit ${exited.exitCode ?? exited.signal ?? 'unknown'}`;
            throw new Error(`后端进程在就绪前退出（${outcome}）${tail(spawned) ? '：' + tail(spawned) : ''}`);
          }
          const ready = await probe(signal);
          if (ready.kind === 'running') {
            signal.throwIfAborted();
            state = 'managed';
            return state;
          }
          if (ready.kind === 'occupied') throw new Error(ready.detail);
          lastObservation = ready.detail ?? '';
          try { await delay(pollMs, undefined, { signal }); }
          catch (error) { signal.throwIfAborted(); throw error; }
        }
        throw new Error(`后端启动超时${lastObservation ? '（' + lastObservation + '）' : ''}${tail(spawned) ? '：' + tail(spawned) : ''}`);
      } catch (error) {
        if (handle === spawned && spawned) await terminate(spawned);
        if (handle === spawned) handle = undefined;
        if (signal.aborted) {
          state = 'stopped';
          detail = '';
        } else {
          state = 'failed';
          detail = sanitize(spawnFailure(error), secrets) || '未知错误';
        }
        logger.warn?.(`[shotweave] 自动启动失败：${detail}`);
        return state;
      }
    })().finally(() => {
      if (startPromise === task) startPromise = undefined;
    });
    startPromise = task;
    return task;
  }

  async function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (startPromise) {
        cancelStart?.abort();
        await startPromise.catch(() => {});
      }
      const owned = handle;
      if (!owned) {
        if (state !== 'failed') { state = 'stopped'; detail = ''; }
        return;
      }
      state = 'stopping';
      handle = undefined;
      try {
        owned.terminate();
        await owned.waitForExit(AbortSignal.timeout(stopTimeoutMs));
        state = 'stopped';
        detail = '';
      } catch (error) {
        state = 'failed';
        detail = `停止失败：${sanitize(spawnFailure(error), secrets)}`;
        logger.warn?.(`[shotweave] 停止后端失败：${detail}`);
      }
    })().finally(() => { stopPromise = undefined; });
    return stopPromise;
  }

  return {
    start, stop, unavailableDetail,
    get status() { return { state, detail, port, owned: !!handle }; },
  };
}
