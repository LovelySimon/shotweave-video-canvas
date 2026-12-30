import test from 'node:test';
import assert from 'node:assert/strict';
import { appendImageReferences, appendVideoReferences, copyNodes, edgeError, estimateSceneCost, finalPrompt, imageReferences, moveSequenceClip, removeNodes, resolutionPixelSpec, sceneDuration, sceneModel, sequences, stable, videoReferences } from '../src/domain.ts';
import type { Graph, CanvasEdge } from '../src/domain.ts';

function graph(): Graph {
  return { title: 'test', brief: 'global', nodes: [
    { id: 'a', kind: 'scene', title: 'A', prompt: 'shot A', x: 0, y: 0 },
    { id: 'b', kind: 'scene', title: 'B', prompt: 'shot B', x: 400, y: 0 },
    { id: 'c', kind: 'scene', title: 'C', prompt: 'shot C', x: 800, y: 0 },
    { id: 't', kind: 'text', title: 'style', prompt: 'shared', x: 0, y: -200 },
    { id: 'n', kind: 'note', title: 'note', prompt: 'NEVER SUBMIT', x: 0, y: -500 },
  ], edges: [{ id: 'ab', source: 'a', target: 'b', kind: 'sequence', order: 0 }], viewport: { x: 0, y: 0, zoom: 1 }, selectedVersions: { a: 'run-original' }, sequenceStart: 'a' };
}
const edge = (source: string, target: string, kind: 'text' | 'sequence' = 'sequence'): CanvasEdge => ({ id: 'new', source, target, kind, order: 0 });
test('timeline reorder moves one clip across the chain and preserves references and versions', () => {
  const g = graph();
  g.edges.push({ ...edge('b', 'c'), id: 'bc' }, { ...edge('t', 'b', 'text'), id: 'tb' });
  const reordered = moveSequenceClip(g, 'a', 'c');
  assert.deepEqual(sequences(reordered)[0].map(node => node.id), ['b', 'c', 'a']);
  assert.equal(reordered.sequenceStart, 'b');
  assert.deepEqual(reordered.edges.find(item => item.id === 'tb'), g.edges.find(item => item.id === 'tb'));
  assert.deepEqual(reordered.selectedVersions, g.selectedVersions);
  assert.deepEqual(sequences(g)[0].map(node => node.id), ['a', 'b', 'c']);
  assert.equal(moveSequenceClip(g, 'a', 't'), g);
});

test('quick reference picker appends uploaded choices without duplicates', () => {
  const g = graph();
  g.nodes.push(...['person', 'location', 'pending'].map((id, index) => ({
    id, kind: 'image' as const, title: id, prompt: '', x: 0, y: 0, imageId: index < 2 ? 'a'.repeat(64) : null,
  })));
  g.edges.push({ id: 'existing', source: 'person', target: 'a', kind: 'image', order: 900 });
  assert.throws(() => appendImageReferences(g, 'a', ['location'], 1), /最多引用/);
  const next = appendImageReferences(g, 'a', ['location', 'person', 'pending', 'location'], 9);
  assert.deepEqual(imageReferences(next, 'a').map(node => node.id), ['person', 'location']);
  assert.deepEqual(imageReferences(g, 'a').map(node => node.id), ['person']);
  assert.equal(appendImageReferences(next, 'a', ['location'], 9), next);
});

test('sequence edges reject cycles, forks, merges and invalid ports', () => {
  const g = graph();
  assert.match(edgeError(g, edge('b', 'a'))!, /循环/);
  assert.match(edgeError(g, edge('a', 'c'))!, /分叉/);
  assert.match(edgeError(g, edge('c', 'b'))!, /分叉/);
  assert.match(edgeError(g, edge('t', 'a'))!, /顺序线/);
  assert.match(edgeError(g, edge('n', 'a', 'text'))!, /文本引用/);
  assert.equal(edgeError(g, edge('t', 'a', 'text')), null);
  assert.equal(edgeError(g, edge('b', 'c')), null);
});
test('final prompt uses explicit text order and excludes playback predecessor and notes', () => {
  const g = graph();
  g.nodes.push({ id: 't2', kind: 'text', title: 'role', prompt: 'role first', x: 0, y: 0 });
  g.edges.push({ ...edge('t', 'b', 'text'), id: 'tb', order: 10 }, { ...edge('t2', 'b', 'text'), id: 't2b', order: 2 });
  assert.equal(finalPrompt(g, 'b'), 'global\n\nrole first\n\nshared\n\nshot B');
});
test('disconnected candidate scenes are separate sequences, independent of position', () => {
  const g = graph(); g.nodes[0].x = 10000;
  assert.deepEqual(sequences(g).map(list => list.map(n => n.id)), [['a', 'b'], ['c']]);
});
test('copy creates new drafts without run associations; deletion leaves original graph untouched', () => {
  const g = graph(), before = stable(g);
  const copied = copyNodes(g, new Set(['a', 'b']));
  assert.equal(copied.copiedIds.length, 2);
  assert.equal(copied.graph.edges.length, 2);
  assert.deepEqual(copied.graph.selectedVersions, { a: 'run-original' });
  assert.equal(stable(g), before);
  const deleted = removeNodes(g, new Set(['a']));
  assert.equal(deleted.edges.length, 0); assert.deepEqual(deleted.selectedVersions, {}); assert.equal(deleted.sequenceStart, null);
});

test('image references have their own ports and deterministic prompt order', async () => {
  const { imageReferences } = await import('../src/domain.ts');
  const g = graph();
  g.nodes.push({ id: 'person', kind: 'image', title: '人物', imageId: 'a'.repeat(64), imageRole: 'character', prompt: '保持服装', x: 0, y: 0 }, { id: 'room', kind: 'image', title: '房间', imageId: 'b'.repeat(64), imageRole: 'background', prompt: '空间布局', x: 0, y: 0 });
  const first: CanvasEdge = { id: 'photo1', source: 'person', target: 'a', kind: 'image', order: 2 };
  assert.equal(edgeError(g, first), null);
  assert.match(edgeError(g, { ...first, source: 't' })!, /图片引用/);
  assert.match(edgeError(g, { ...first, target: 't' })!, /图片引用/);
  g.edges.push(first, { id: 'photo2', source: 'room', target: 'a', kind: 'image', order: 1 });
  assert.deepEqual(imageReferences(g, 'a').map(n => n.id), ['room', 'person']);
  assert.equal(finalPrompt(g, 'a'), 'global\n\n[Picture 1 / 参考图 1 · 场景：房间]\n空间布局\n\n[Picture 2 / 参考图 2 · 人物：人物]\n保持服装\n\nshot A');
  assert.match(edgeError(g, { ...first, id: 'duplicate' })!, /已经连接/);
  const copied = copyNodes(g, new Set(['person', 'a']));
  assert.equal(copied.graph.nodes.find(n => n.id === copied.copiedIds[1])?.imageId, 'a'.repeat(64));
});

test('sceneDuration validates 5-15 integer seconds with fallback and copy preservation', () => {
  const g = graph();
  g.nodes[0].duration = 12;
  assert.equal(sceneDuration(g.nodes[0], 10), 12);
  assert.equal(sceneDuration(g.nodes[1], 10), 10);
  g.nodes[1].duration = 99;
  assert.equal(sceneDuration(g.nodes[1], 10), 10);
  const copied = copyNodes(g, new Set(['a']));
  assert.equal(copied.graph.nodes.find(n => n.id === copied.copiedIds[0])?.duration, 12);
});

test('sceneModel pairs resolutions and copy preserves explicit model', () => {
  const g = graph();
  assert.deepEqual(sceneModel(g.nodes[0], 'minimax-h3-2K', '2K'), { model: 'minimax-h3-2K', resolution: '2K' });
  g.nodes[0].model = 'H3-768P';
  assert.deepEqual(sceneModel(g.nodes[0], 'minimax-h3-2K', '2K'), { model: 'H3-768P', resolution: '768P' });
  const copied = copyNodes(g, new Set(['a']));
  assert.equal(copied.graph.nodes.find(n => n.id === copied.copiedIds[0])?.model, 'H3-768P');
});

test('resolutionPixelSpec and estimateSceneCost compute exact specs and prices', () => {
  assert.equal(resolutionPixelSpec('480p', '16:9'), '854×480');
  assert.equal(resolutionPixelSpec('720p', '16:9'), '1280×720');
  assert.equal(resolutionPixelSpec('1080p', '9:16'), '1080×1920');
  assert.equal(resolutionPixelSpec('4k', '16:9'), '3840×2160');
  const secSpec = {
    model: 'seedance-2.5-official-a',
    resolution: '720p',
    label: 'seedance-2.5-official-a · 720p',
    pricing: { currency: '¥', unit: 'second' as const, tiers: { '480p': { standard: 0.31 }, '720p': { standard: 0.55 }, '1080p': { standard: 1.6 } } },
  };
  assert.equal(estimateSceneCost(secSpec, '480p', 10)?.formattedTotal, '¥3.10');
  assert.equal(estimateSceneCost(secSpec, '720p', 10)?.formattedTotal, '¥5.50');
  assert.equal(estimateSceneCost(secSpec, '1080p', 5)?.formattedTotal, '¥8.00');
  const jobSpec = {
    model: 'minimax-h3-job-a',
    resolution: '768p',
    label: 'minimax-h3-job-a · 768p',
    pricing: { currency: '¥', unit: 'job' as const, tiers: { '768p': { standard: 0.6 }, '672p': { standard: 0.6 } } },
  };
  assert.equal(estimateSceneCost(jobSpec, '768p', 15)?.formattedTotal, '¥0.60');
  assert.equal(estimateSceneCost(jobSpec, '672p', 30)?.formattedUnit, '¥0.6/次');
});

test('video references validate ports, align Video N prompt order, and price V2V tiers', () => {
  const g = graph();
  g.nodes.push(
    { id: 'v1', kind: 'video', title: '白模推镜头', prompt: '严格沿用运镜', x: 0, y: -240, videoId: 'b'.repeat(64), videoRole: 'reference_video', videoDuration: 5, keepAudio: false },
    { id: 'v2', kind: 'video', title: '白模空镜', prompt: '', x: 300, y: -240, videoId: 'c'.repeat(64), videoRole: 'reference_video', videoDuration: 4, keepAudio: true },
    { id: 'v3', kind: 'video', title: '白模特写', prompt: '', x: 450, y: -240, videoId: 'd'.repeat(64), videoRole: 'reference_video', videoDuration: 3, keepAudio: false },
    { id: 'vpending', kind: 'video', title: '待上传', prompt: '', x: 600, y: -240, videoId: null },
  );
  assert.match(edgeError(g, { id: 'bad', source: 't', target: 'a', kind: 'video', order: 0 })!, /视频引用只能从参考视频连接到镜头/);
  assert.equal(edgeError(g, { id: 'ok', source: 'v1', target: 'a', kind: 'video', order: 0 }), null);
  const next = appendVideoReferences(g, 'a', ['v1', 'v2', 'vpending', 'v1'], 3);
  assert.deepEqual(videoReferences(next, 'a').map(n => n.id), ['v1', 'v2']);
  assert.equal(finalPrompt(next, 'a'), 'global\n\n[Video 1 / 参考视频 1 · 参考视频：白模推镜头]\n严格沿用运镜\n\n[Video 2 / 参考视频 2 · 参考视频：白模空镜]\n\nshot A');
  assert.throws(() => appendVideoReferences(next, 'a', ['v3'], 2), /最多引用/);

  const seedance = {
    model: 'seedance-2.6-official-a',
    resolution: '720p',
    label: 'seedance-2.6-official-a · 720p',
    pricing: { currency: '¥', unit: 'second' as const, tiers: { '720p': { standard: 0.55, refVideo: 0.65 }, '1080p': { standard: 1.6, refVideo: 3.0 } }, refVideoFormula: 'per_output_second' as const },
  };
  const sdStd = estimateSceneCost(seedance, '720p', 10);
  assert.equal(sdStd?.formattedTotal, '¥5.50');
  assert.equal(sdStd?.usingRefVideoRate, false);
  const sdV2v = estimateSceneCost(seedance, '720p', 10, [5]);
  assert.equal(sdV2v?.formattedTotal, '¥6.50');
  assert.equal(sdV2v?.usingRefVideoRate, true);

  const happywan = {
    model: 'happywan-official-a',
    resolution: '720p',
    label: 'happywan-official-a · 720p',
    pricing: { currency: '¥', unit: 'second' as const, tiers: { '720p': { standard: 0.3, refVideo: 0.3 } }, refVideoFormula: 'output_plus_input_seconds' as const },
  };
  const hwV2v = estimateSceneCost(happywan, '720p', 6, [5]);
  assert.equal(hwV2v?.formattedTotal, '¥3.30');
  assert.equal(hwV2v?.usingRefVideoRate, true);
});
