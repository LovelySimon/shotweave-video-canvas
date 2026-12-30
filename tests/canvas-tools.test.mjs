import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCanvasTools } from '../backend/agent/canvas-tools.mjs';

function payload(result) {
  return JSON.parse(result.content[0].text);
}

test('canvas tools return an index by default, full selected nodes on request, and compact mutation receipts', async t => {
  const graph = {
    title: '紧凑返回测试',
    brief: '统一电影感光线',
    nodes: [
      { id: 'scene-1', kind: 'scene', title: '镜头 01', prompt: '很长的镜头提示词'.repeat(80), x: 120, y: 240, duration: 5 },
      { id: 'text-1', kind: 'text', title: '人物设定', prompt: '橘猫角色设定'.repeat(40), x: 20, y: 30 },
    ],
    edges: [{ id: 'edge-1', source: 'text-1', target: 'scene-1', kind: 'text', order: 0 }],
    selectedVersions: { 'scene-1': 'old-version' },
  };
  let revision = 1;
  let savedGraph = null;
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    response.setHeader('content-type', 'application/json');
    if (request.method === 'PUT') {
      const body = JSON.parse(raw);
      savedGraph = body.graph;
      revision = body.revision + 1;
      response.end(JSON.stringify({ revision, updatedAt: 3 }));
    } else {
      response.end(JSON.stringify({ id: 'project-1', revision, updatedAt: 2, graph }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tools = createCanvasTools({
    apiBaseUrl: base, projectId: 'project-1', policy: { mode: 'edit', token: 'policy-token' },
  });
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));

  const index = payload(await byName.canvas_read.execute('read-index', {}, new AbortController().signal));
  assert.equal(index.detail, 'index');
  assert.equal(index.project.brief, '统一电影感光线');
  assert.equal(index.nodes.length, 2);
  assert.ok(index.nodes[0].promptPreview.endsWith('…'));
  assert.equal(index.nodes[0].prompt, undefined);
  assert.equal(index.nodes[0].x, undefined);
  assert.equal(index.edges[0].id, undefined);
  assert.ok(!JSON.stringify(index).includes('old-version'));

  const selected = payload(await byName.canvas_read.execute(
    'read-full', { detail: 'full', nodeIds: ['scene-1'] }, new AbortController().signal,
  ));
  assert.equal(selected.returnedNodeCount, 1);
  assert.equal(selected.nodes[0].id, 'scene-1');
  assert.ok(selected.nodes[0].prompt.length > 500);
  assert.equal(selected.nodes[0].x, 120);
  assert.equal(selected.edges[0].id, 'edge-1');
  await assert.rejects(
    byName.canvas_read.execute('read-missing', { nodeIds: ['missing'] }, new AbortController().signal),
    /找不到节点 missing/,
  );

  const updated = payload(await byName.canvas_update_node.execute(
    'update-1', { nodeId: 'scene-1', title: '新标题' }, new AbortController().signal,
  ));
  assert.equal(updated.revision, 2);
  assert.deepEqual(updated.node, { id: 'scene-1', kind: 'scene', title: '新标题' });
  assert.deepEqual(updated.changedFields, ['title']);
  assert.equal(updated.node.prompt, undefined);
  assert.ok(savedGraph.nodes[0].prompt.length > 500);
});
