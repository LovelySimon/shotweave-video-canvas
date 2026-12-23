import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Install DOM before loading React DOM so its input/composition feature checks
// match a browser rather than the Node process that runs the domain tests.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'KeyboardEvent', 'InputEvent', 'CompositionEvent']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name as keyof Window] });
}
const { createElement } = await import('react');
const { render, fireEvent, cleanup, act } = await import('@testing-library/react');
const { ImeInput, ImeTextarea } = await import('../src/ImeTextField');

for (const [name, Field] of [['input', ImeInput], ['textarea', ImeTextarea]] as const) {
  test(`${name}: Chinese composition survives canvas refresh and publishes final text once`, () => {
    const updates: string[] = [];
    const props = { value: '原文', onValueChange: (value: string) => updates.push(value), 'aria-label': 'editor' };
    const view = render(createElement(Field, props));
    const field = view.getByLabelText('editor') as HTMLInputElement;
    field.focus();
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: '原文zhong' }, isComposing: true });
    assert.deepEqual(updates, []);
    view.rerender(createElement(Field, { ...props, value: '后台刷新内容' }));
    assert.equal(field.value, '原文zhong');
    assert.equal(document.activeElement, field);
    fireEvent.input(field, { target: { value: '原文中文' }, isComposing: true });
    fireEvent.compositionEnd(field, { data: '中文' });
    fireEvent.input(field, { target: { value: '原文中文' }, isComposing: false });
    assert.deepEqual(updates, ['原文中文']);
    view.rerender(createElement(Field, { ...props, value: '原文中文' }));
    assert.equal(field.value, '原文中文');
    assert.equal(view.getByLabelText('editor'), field);
    assert.equal(document.activeElement, field);
    fireEvent.blur(field);
    assert.deepEqual(updates, ['原文中文']);
    cleanup();
  });

  test(`${name}: normal edits, clearing, blur fallback and external undo remain available`, () => {
    const updates: string[] = [];
    const props = { value: 'start', onValueChange: (value: string) => updates.push(value), 'aria-label': 'editor' };
    const view = render(createElement(Field, props));
    const field = view.getByLabelText('editor') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'start A' } });
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    assert.deepEqual(updates, ['start A', '']);
    view.rerender(createElement(Field, { ...props, value: '撤销恢复' }));
    assert.equal(field.value, '撤销恢复');
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: '离开前中文' }, isComposing: true });
    fireEvent.blur(field);
    assert.deepEqual(updates, ['start A', '', '离开前中文']);
    cleanup();
  });

  test(`${name}: rapid typing survives an unrelated render and commits after the pause`, async () => {
    const updates: string[] = [];
    const props = { value: '', onValueChange: (value: string) => updates.push(value), 'aria-label': 'editor' };
    const view = render(createElement(Field, props));
    const field = view.getByLabelText('editor') as HTMLInputElement;
    for (const text of ['中', '中文', '中文输入', '中文输入不丢字']) {
      fireEvent.input(field, { target: { value: text } });
      view.rerender(createElement(Field, { ...props }));
      assert.equal(field.value, text);
    }
    assert.deepEqual(updates, []);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    assert.deepEqual(updates, ['中文输入不丢字']);
    view.rerender(createElement(Field, { ...props, value: '中文输入不丢字' }));
    view.rerender(createElement(Field, { ...props, value: '撤销' }));
    assert.equal(field.value, '撤销');
    cleanup();
  });

  test(`${name}: composition keys stay inside the editor without blocking candidate selection`, () => {
    const keys: string[] = [];
    const view = render(createElement('div', { onKeyDown: (event: { key: string }) => keys.push(event.key) }, createElement(Field, { value: '', onValueChange: () => {}, 'aria-label': 'editor' })));
    const field = view.getByLabelText('editor');
    fireEvent.compositionStart(field);
    assert.equal(fireEvent.keyDown(field, { key: 'Enter', keyCode: 229, isComposing: true }), true);
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: 'a' });
    assert.deepEqual(keys, ['a']);
    cleanup();
  });
}
