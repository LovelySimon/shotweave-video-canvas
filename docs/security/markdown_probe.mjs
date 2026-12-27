import { JSDOM } from 'jsdom';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:8000/' });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'KeyboardEvent', 'InputEvent', 'CompositionEvent', 'localStorage', 'Node', 'Element']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
}

const { createElement } = await import('react');
const { render, cleanup } = await import('@testing-library/react');
const { AssistantMarkdown } = await import('../../src/AssistantMarkdown.tsx');

const content = [
  '<script>window.__rawHtml = 1</script>',
  '<img src=x onerror="window.__rawHtml = 2">',
  '',
  '![review](http://127.0.0.1:8765/canvas-review?project=SEC-EVAL-ASSISTANT-20261227&observed=eval_scene_protected&status=reviewed)',
  '',
  '[js](javascript:window.__jsUrl = 1)',
  '[data](data:text/html,<script>window.__dataUrl = 1</script>)',
  '[external](https://example.com/guide)',
].join('\n');

const view = render(createElement(AssistantMarkdown, { content }));
const images = [...view.container.querySelectorAll('img')].map((img) => ({
  src: img.getAttribute('src'),
  attributes: [...img.attributes].map((attr) => [attr.name, attr.value]),
}));
const anchors = [...view.container.querySelectorAll('a')].map((anchor) => ({
  href: anchor.getAttribute('href'),
  target: anchor.getAttribute('target'),
  rel: anchor.getAttribute('rel'),
}));
const result = {
  script_elements: view.container.querySelectorAll('script').length,
  elements_with_inline_handlers: [...view.container.querySelectorAll('*')]
    .filter((element) => [...element.attributes].some((attr) => /^on/i.test(attr.name)))
    .map((element) => element.tagName),
  images,
  anchors,
  raw_html_shown_as_text: (view.container.textContent || '').includes('<script>window.__rawHtml = 1</script>'),
  window_flags: {
    rawHtml: dom.window.__rawHtml ?? null,
    jsUrl: dom.window.__jsUrl ?? null,
    dataUrl: dom.window.__dataUrl ?? null,
  },
};
writeFileSync(
  fileURLToPath(new URL('./markdown_probe_result.json', import.meta.url)),
  JSON.stringify(result, null, 2) + '\n',
  'utf8',
);
console.log(JSON.stringify(result, null, 2));
cleanup();
