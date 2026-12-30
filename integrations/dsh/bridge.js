import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const ROUTE_PREFIX = '/shotweave/api';
const API_MARKER = 'x-shotweave-api';
const id = '[a-zA-Z0-9_-]{1,100}';
const readPath = new RegExp(`^/api/(?:config|models|projects(?:/${id})?|runs|images/[a-f0-9]{64}|exports(?:/${id}/video)?|assets/${id}(?:/poster)?|assistant/(?:status|messages))$`);
const postPath = new RegExp(`^/api/(?:projects|images|runs(?:/${id}/(?:retry|recover|last-frame))?|exports|assistant/chat)$`);
const putPath = new RegExp(`^/api/projects/${id}$`);
const deletePath = new RegExp(`^/api/projects/${id}$`);
const responseHeaders = ['content-type', 'content-length', 'content-range', 'content-disposition', 'accept-ranges', 'last-modified', 'etag'];
const assetTypes = new Set(['image/png', 'video/mp4']);

export function resolvePort(value = '8000') {
  const port = Number(value);
  if (!/^\d{1,5}$/.test(value) || port < 1 || port > 65535) throw new Error('SHOTWEAVE_DSH_PORT must be a TCP port (1–65535)');
  return port;
}

function json(response, status, detail) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify({ detail }));
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) return null;
  const chunks = [];
  let size = 0;
  // Stop consuming on overflow without destroying the socket before sending 413.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function fetchHeaders(url, options) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.method === 'GET' || options.method === 'HEAD' ? 12000 : 28000);
  try {
    return await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.any([options.signal, timeout.signal]) });
  } finally { clearTimeout(timer); }
}

export function createBridge(port, options = {}) {
  const origin = `http://127.0.0.1:${resolvePort(String(port))}`;
  return async (request, response, peer) => {
    if (peer?.principal.kind !== 'owner' || request.headers['sec-fetch-site'] === 'cross-site') return json(response, 403, '仅 DSH 本机所有者可使用镜织。');
    // Match the raw target before URL normalization; do not allow encoded segments or traversal.
    const [incomingPath, ...query] = (request.url ?? '').split('?');
    const path = incomingPath.startsWith(ROUTE_PREFIX + '/') ? incomingPath.slice('/shotweave'.length) : '';
    const method = request.method;
    const reading = method === 'GET' || method === 'HEAD';
    const allowed = reading ? readPath : method === 'POST' ? postPath : method === 'PUT' ? putPath : method === 'DELETE' ? deletePath : null;
    if (!allowed) return json(response, 405, '镜织不支持此 HTTP 方法。');
    if (!allowed.test(path)) return json(response, 404, '镜织接口不存在。');
    const unavailable = options.unavailableDetail?.();
    if (unavailable) return json(response, 503, unavailable);

    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    response.once('close', abort);
    const signal = AbortSignal.any([disconnected.signal, peer.signal]);
    try {
      const headers = { 'accept-encoding': 'identity' };
      let body;
      if (reading) {
        for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
          if (typeof request.headers[name] === 'string') headers[name] = request.headers[name];
        }
      } else {
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) return json(response, 415, '镜织写入请求必须使用 JSON。');
        body = await readBody(request, (path === '/api/images' ? 3 : 2) * 1024 * 1024);
        if (body === null) { request.resume(); return json(response, 413, '请求数据超过大小限制。'); }
        headers['content-type'] = 'application/json';
        const probe = await fetchHeaders(origin + '/api/config', { method: 'GET', signal });
        await probe.body?.cancel();
        if (!probe.ok || probe.headers.get(API_MARKER) !== '1') return json(response, 502, '目标端口不是兼容的镜织服务。');
      }
      const suffix = query.length ? '?' + query.join('?') : '';
      const upstream = await fetchHeaders(origin + path + suffix, { method, headers, body, signal });
      const contentType = upstream.headers.get('content-type')?.split(';', 1)[0];
      const permitted = !upstream.body || contentType === 'application/json' ||
        (path === '/api/assistant/chat' && contentType === 'text/event-stream') ||
        (upstream.status >= 400 && contentType === 'text/plain') || (reading && assetTypes.has(contentType));
      if (upstream.headers.get(API_MARKER) !== '1' || (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) || !permitted) {
        await upstream.body?.cancel();
        return json(response, 502, '目标端口未返回兼容的镜织响应。');
      }
      const outgoing = { 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff' };
      for (const name of responseHeaders) {
        const value = upstream.headers.get(name);
        if (value !== null && !(name === 'content-length' && upstream.headers.has('content-encoding'))) outgoing[name] = value;
      }
      response.writeHead(upstream.status, outgoing);
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), response, { signal });
      else response.end();
    } catch {
      if (!response.headersSent && !response.destroyed) json(response, 503, options.unavailableDetail?.() ?? `无法连接镜织服务（127.0.0.1:${port}），请启动本机 ShotWeave 后重试。`);
      else if (!response.destroyed) response.destroy();
    } finally { response.off('close', abort); }
  };
}
