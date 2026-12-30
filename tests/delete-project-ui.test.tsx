import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'InputEvent', 'CompositionEvent', 'localStorage', 'Node', 'Element']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name as keyof Window] });
}
const { createElement } = await import('react');
const { render, fireEvent, cleanup } = await import('@testing-library/react');
const { DeleteProjectDialog } = await import('../src/DeleteProjectDialog');

test.after(() => cleanup());

const target = {
  id: 'project-1', title: '雨夜重逢', updatedAt: 1700000000, sceneCount: 2, revision: 4,
  runCount: 5, activeRunCount: 0, exportCount: 3, activeExportCount: 0,
};

test('delete project dialog explains the impact and supports confirm, cancel and Escape', () => {
  let confirmed = 0, cancelled = 0;
  const view = render(createElement(DeleteProjectDialog, {
    target, error: '', busy: false, onCancel: () => { cancelled += 1; }, onConfirm: () => { confirmed += 1; },
  }));
  const dialog = view.getByRole('dialog', { name: '删除项目' });
  const text = dialog.textContent || '';
  assert.match(text, /雨夜重逢/);
  assert.match(text, /2 个镜头 · 5 个历史版本 · 3 个导出/);
  assert.match(text, /删除后无法恢复/);
  assert.match(text, /AI 助手对话/);
  assert.match(text, /其他项目或历史任务仍在使用的参考图会保留/);
  const confirm = view.getByRole('button', { name: '确认删除项目' }) as HTMLButtonElement;
  assert.equal(confirm.disabled, false);
  fireEvent.click(confirm);
  assert.equal(confirmed, 1);
  fireEvent.click(view.getByRole('button', { name: '保留项目' }));
  assert.equal(cancelled, 1);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  assert.equal(cancelled, 2);
  cleanup();
});

test('delete project dialog blocks confirmation while generation or export tasks are active', () => {
  let confirmed = 0, cancelled = 0;
  const view = render(createElement(DeleteProjectDialog, {
    target: { ...target, activeRunCount: 2, activeExportCount: 1 }, error: '', busy: false,
    onCancel: () => { cancelled += 1; }, onConfirm: () => { confirmed += 1; },
  }));
  const warning = view.getByRole('status');
  assert.match(warning.textContent || '', /2 个生成任务、1 个导出任务/);
  assert.match(warning.textContent || '', /暂时不能删除/);
  const confirm = view.getByRole('button', { name: '确认删除项目' }) as HTMLButtonElement;
  assert.equal(confirm.disabled, true);
  fireEvent.click(confirm);
  assert.equal(confirmed, 0);
  fireEvent.click(view.getByRole('button', { name: '保留项目' }));
  assert.equal(cancelled, 1);
  cleanup();
});

test('delete project dialog shows server conflicts and locks controls while deleting', () => {
  let cancelled = 0;
  const view = render(createElement(DeleteProjectDialog, {
    target, error: '项目内容已经更新，请刷新项目列表后重新确认删除', busy: false,
    onCancel: () => { cancelled += 1; }, onConfirm: () => {},
  }));
  assert.match(view.getByRole('alert').textContent || '', /请刷新项目列表后重新确认删除/);
  view.rerender(createElement(DeleteProjectDialog, {
    target, error: '', busy: true, onCancel: () => { cancelled += 1; }, onConfirm: () => {},
  }));
  const deleting = view.getByRole('button', { name: '正在删除…' }) as HTMLButtonElement;
  const keep = view.getByRole('button', { name: '保留项目' }) as HTMLButtonElement;
  assert.equal(deleting.disabled, true);
  assert.equal(keep.disabled, true);
  fireEvent.keyDown(view.getByRole('dialog', { name: '删除项目' }), { key: 'Escape' });
  assert.equal(cancelled, 0);
  cleanup();
});
