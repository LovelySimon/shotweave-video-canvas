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

test('discardProject removes only the deleted project draft and pending outbox entries', t => {
  const storage = {
    setItem: (key: string, value: string) => Object.defineProperty(storage, key, { value, configurable: true, enumerable: true }),
    getItem: (key: string) => (storage as unknown as Record<string, string>)[key] ?? null,
    removeItem: (key: string) => Reflect.deleteProperty(storage, key),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  const resources = createApi({ storageNamespace: 'app:' });
  const operation = (requestId: string, path: string, method: string, projectId?: string) => ({
    requestId, path, method, label: '测试', projectId, body: { requestId },
  });
  storage.setItem('app:frame-draft:p1', '{"revision":1}');
  storage.setItem('app:frame-draft:p2', '{"revision":1}');
  for (const item of [
    operation('1111111111111111', '/api/projects/p1', 'PUT', 'p1'),
    operation('2222222222222222', '/api/runs', 'POST', 'p1'),
    operation('3333333333333333', '/api/projects/p1', 'DELETE'),
    operation('4444444444444444', '/api/projects/p2', 'PUT', 'p2'),
    operation('5555555555555555', '/api/images', 'POST'),
  ]) storage.setItem('app:frame-outbox:' + item.requestId, JSON.stringify(item));
  storage.setItem('unrelated', 'keep');
  assert.equal(resources.pendingRequests().length, 5);

  resources.discardProject('p1');

  assert.equal(storage.getItem('app:frame-draft:p1'), null);
  assert.equal(storage.getItem('app:frame-draft:p2'), '{"revision":1}');
  assert.deepEqual(resources.pendingRequests().map(item => item.requestId).sort(), ['4444444444444444', '5555555555555555']);
  assert.equal(storage.getItem('app:frame-outbox:3333333333333333'), null);
  assert.equal(storage.getItem('unrelated'), 'keep');
});
