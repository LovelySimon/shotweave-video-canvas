import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'KeyboardEvent', 'InputEvent', 'CompositionEvent', 'localStorage', 'Node', 'Element']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name as keyof Window] });
}
const { createElement } = await import('react');
const { render, fireEvent, cleanup, act, waitFor } = await import('@testing-library/react');
const { ApiContext } = await import('../src/app-runtime');
const { CanvasAssistant } = await import('../src/CanvasAssistant');
const { AssistantMarkdown } = await import('../src/AssistantMarkdown');

const originalFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = originalFetch; cleanup(); });

function api(status: Record<string, unknown>) {
  return {
    storageNamespace: 'test:',
    url: (path: string) => '/shotweave' + path,
    get: async (path: string) => {
      if (path === '/api/assistant/status') return status;
      if (path.startsWith('/api/assistant/messages')) return [];
      throw new Error('unexpected GET ' + path);
    },
  };
}

test('AI assistant drawer shows setup guidance when its model is not configured', async () => {
  const status = { configured: false, reason: '未配置 CANVAS_AGENT_API_KEY，请在项目 .env 中填写。', provider: 'deepseek', model: 'deepseek-flash' };
  const view = render(createElement(ApiContext.Provider, { value: api(status) as never },
    createElement(CanvasAssistant, { projectId: 'project-setup', onBeforeSend: async () => {}, onCanvasChanged: async () => {}, onClose: () => {} })));
  await waitFor(() => { assert.match(view.container.textContent || '', /配置模型 API 后即可开始/); });
  assert.match(view.container.textContent || '', /CANVAS_AGENT_API_KEY/);
  assert.equal((view.getByLabelText('告诉 AI 助手要如何修改画布') as HTMLTextAreaElement).disabled, true);
  assert.equal((view.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled, true);
  cleanup();
});

test('assistant Markdown renders headings, lists, code, tables and safe links as elements', () => {
  const markdown = [
    '## 修改结果',
    '',
    '已完成 **两处修改**，请看 `镜头 01`。',
    '',
    '- 项目标题已更新',
    '- 镜头顺序未改动',
    '',
    '```json',
    '{"revision": 3}',
    '```',
    '',
    '| 节点 | 改动 |',
    '| --- | --- |',
    '| 镜头一 | 标题 |',
    '',
    '[查看说明](https://example.com/guide)',
    '',
    '<script>window.injected = true</script>',
  ].join('\n');
  const view = render(createElement(AssistantMarkdown, { content: markdown }));
  assert.equal(view.container.querySelector('h2')?.textContent, '修改结果');
  assert.equal(view.container.querySelector('strong')?.textContent, '两处修改');
  assert.equal(view.container.querySelector('p code')?.textContent, '镜头 01');
  assert.equal(view.container.querySelectorAll('ul li').length, 2);
  assert.equal(view.container.querySelector('pre code')?.textContent?.trim(), '{"revision": 3}');
  assert.equal(view.container.querySelectorAll('.assistant-table-wrap tbody tr').length, 1);
  assert.equal(view.container.querySelector('th')?.textContent, '节点');
  const link = view.container.querySelector('a');
  assert.equal(link?.getAttribute('href'), 'https://example.com/guide');
  assert.equal(link?.getAttribute('target'), '_blank');
  assert.match(link?.getAttribute('rel') || '', /noopener/);
  assert.equal(view.container.querySelector('script'), null);
  assert.match(view.container.textContent || '', /<script>/);
  cleanup();
});

test('AI assistant saves first, streams tool progress and reply, and asks the canvas to refresh', async () => {
  const order: string[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/shotweave/api/assistant/chat');
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.message, '帮我加一个镜头');
    assert.equal(body.projectId, 'project-stream');
    assert.match(body.threadId, /^[a-zA-Z0-9_-]{16,80}$/);
    assert.ok(body.requestId);
    order.push('fetch');
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const status = { configured: true, provider: 'shotweave', model: 'mock-model', piVersion: '1.12.0' };
  let closeCalls = 0;
  const view = render(createElement(ApiContext.Provider, { value: api(status) as never },
    createElement(CanvasAssistant, {
      projectId: 'project-stream',
      onBeforeSend: async () => { order.push('save'); },
      onCanvasChanged: async () => { order.push('sync'); },
      onClose: () => { closeCalls++; },
    })));
  await waitFor(() => { assert.match(view.container.textContent || '', /mock-model/); });
  const input = view.getByLabelText('告诉 AI 助手要如何修改画布') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: '帮我加一个镜头' } });
  await act(async () => { fireEvent.click(view.getByRole('button', { name: '发送' })); });
  await waitFor(() => { assert.equal(order[0], 'save'); assert.equal(order[1], 'fetch'); });
  const encoder = new TextEncoder();
  await act(async () => {
    controller.enqueue(encoder.encode('data: {"type":"tool_start","name":"canvas_add_node","label":"新增节点"}\n\n'));
    controller.enqueue(encoder.encode('data: {"type":"tool_end","name":"canvas_add_node","label":"新增节点","ok":true,"changed":true,"revision":2}\n\n'));
    controller.enqueue(encoder.encode('data: {"type":"delta","text":"已"}\n\n'));
    controller.enqueue(encoder.encode('data: {"type":"delta","text":"新增镜头"}\n\n'));
    controller.enqueue(encoder.encode('data: {"type":"done","text":"已新增镜头"}\n\n'));
    controller.close();
  });
  await waitFor(() => { assert.match(view.container.textContent || '', /已新增镜头/); assert.ok(order.filter(item => item === 'sync').length >= 1); });
  assert.ok(order.indexOf('save') < order.indexOf('fetch'));
  assert.equal(closeCalls, 0);
  assert.equal((view.getByLabelText('告诉 AI 助手要如何修改画布') as HTMLTextAreaElement).value, '');
  cleanup();
});
