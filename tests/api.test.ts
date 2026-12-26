import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi, standaloneApi } from '../src/api';

test('embedded and standalone requests use different paths and outboxes', async t => {
  const storage = {
    setItem: (key: string, value: string) => Object.defineProperty(storage, key, { value, configurable: true, enumerable: true }),
    getItem: (key: string) => (storage as unknown as Record<string, string>)[key] ?? null,
    removeItem: (key: string) => Reflect.deleteProperty(storage, key),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  const embedded = createApi({ prefix: '/shotweave', storageNamespace: 'shotweave:dsh:' });
  const calls: unknown[] = [];
  let failure: 'offline' | 'unauthorized' | null = 'offline';
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    calls.push([path, init?.body]);
    if (failure === 'offline') throw new Error('disconnected');
    if (failure === 'unauthorized') return Response.json({ detail: 'Please sign in' }, { status: 401 });
    return Response.json({ ok: true });
  });
  const requestId = 'test-request-00001';
  const operation = { requestId, path: '/api/projects', method: 'POST', body: { requestId }, label: 'create' };
  assert.equal(standaloneApi.draftKey('p'), 'frame-draft:p');
  assert.equal(embedded.draftKey('p'), 'shotweave:dsh:frame-draft:p');
  await assert.rejects(embedded.mutate(operation), /结果尚未确认/);
  assert.deepEqual(standaloneApi.pendingRequests(), []);
  assert.deepEqual(embedded.pendingRequests(), [operation]);
  failure = 'unauthorized';
  await assert.rejects(embedded.mutate(embedded.pendingRequests()[0]), /Please sign in/);
  assert.deepEqual(embedded.pendingRequests(), [operation]);
  failure = null;
  await embedded.mutate(embedded.pendingRequests()[0]);
  assert.deepEqual(embedded.pendingRequests(), []);
  assert.deepEqual(calls, Array(3).fill(['/shotweave/api/projects', JSON.stringify(operation.body)]));
  assert.equal(embedded.url('/api/assets/run?download=true'), '/shotweave/api/assets/run?download=true');
  assert.equal(standaloneApi.url('/api/config'), '/api/config');
  assert.throws(() => embedded.url('https://example.com/'), /无效/);
});
