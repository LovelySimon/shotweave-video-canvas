// End-to-end: real ShotWeave backend -> Node Pi runner -> mock OpenAI-compatible API -> canvas tools.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

function messageText(message) {
  return typeof message?.content === 'string' ? message.content : Array.isArray(message?.content) ? message.content.map(part => part.text || '').join('') : '';
}

function startMockModel() {
  let callId = 0;
  const observations = { historySeen: false, authorization: [], requests: 0 };
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer test-pi-key');
    observations.authorization.push(request.headers.authorization);
    const body = JSON.parse(raw);
    observations.requests++;
    const messages = body.messages || [];
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { lastUser = i; break; }
    assert.ok(lastUser >= 0);
    const prompt = messageText(messages[lastUser]);
    const afterUser = messages.slice(lastUser + 1);
    const toolResults = afterUser.filter(message => message.role === 'tool');
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const id = `mock-${observations.requests}`;
    const send = delta => response.write('data: ' + JSON.stringify({
      id, object: 'chat.completion.chunk', created: 1, model: 'mock-model',
      choices: [{ index: 0, delta, finish_reason: null }],
    }) + '\n\n');
    const finish = reason => {
      response.write('data: ' + JSON.stringify({
        id, object: 'chat.completion.chunk', created: 1, model: 'mock-model',
        choices: [{ index: 0, delta: {}, finish_reason: reason }],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      }) + '\n\n');
      response.write('data: [DONE]\n\n');
      response.end();
    };
    const tool = (name, args) => {
      send({ role: 'assistant', content: '', tool_calls: [{ index: 0, id: `call_${++callId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      finish('tool_calls');
    };
    if (prompt.includes('做个新镜头')) {
      const outcomes = toolResults.map(message => { try { return JSON.parse(messageText(message)); } catch { return {}; } });
      const sceneId = outcomes.find(outcome => outcome.node?.kind === 'scene')?.node?.id;
      const textId = outcomes.find(outcome => outcome.node?.kind === 'text')?.node?.id;
      if (toolResults.length === 0) tool('canvas_add_node', { kind: 'scene', title: 'AI 镜头', prompt: '一只猫在窗边', duration: 5 });
      else if (toolResults.length === 1) tool('canvas_update_node', { nodeId: sceneId, title: 'AI 镜头 · 傍晚', prompt: '傍晚，一只猫坐在窗边看夕阳' });
      else if (toolResults.length === 2) tool('canvas_add_node', { kind: 'text', title: '角色设定', prompt: '一只橘色短毛猫' });
      else if (toolResults.length === 3) tool('canvas_connect', { sourceId: textId, targetId: sceneId, kind: 'text' });
      else {
        send({ role: 'assistant', content: '已完成：新增 AI 镜头并改了标题和提示词，添加角色设定并连接到镜头。已有镜头保留。' });
        finish('stop');
      }
      return;
    }
    if (prompt.includes('继续改')) {
      observations.historySeen = messages.some(message => message.role === 'assistant' && messageText(message).includes('已有镜头'));
      send({ role: 'assistant', content: '收到，上一轮画布内容还在。' });
      finish('stop');
      return;
    }
    if (prompt.includes('只读尝试修改')) {
      if (toolResults.length === 0) tool('canvas_add_node', { kind: 'scene', title: '不应写入', prompt: '只读保护' });
      else {
        send({ role: 'assistant', content: '当前是只读模式，没有修改画布。' });
        finish('stop');
      }
      return;
    }
    if (prompt.includes('申请删除镜头')) {
      const nodeId = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(prompt)?.[0];
      if (toolResults.length === 0) tool('canvas_request_delete_node', { nodeId });
      else {
        send({ role: 'assistant', content: '已提交删除申请，请你在确认卡中决定；节点尚未删除。' });
        finish('stop');
      }
      return;
    }
    send({ role: 'assistant', content: '我先改一下画布。' });
    finish('stop');
  });
  return { server, observations };
}

test('Pi canvas assistant uses bounded history, compact tools, usage metrics, and updates the real project', { timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shotweave-pi-agent-test-'));
  const mock = startMockModel();
  mock.server.listen(0, '127.0.0.1');
  await once(mock.server, 'listening');
  const mockPort = mock.server.address().port;
  const python = process.env.SHOTWEAVE_TEST_PYTHON || (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const child = spawn(python, ['-u', '-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '0', '--no-use-colors'], {
    env: {
      ...process.env, VIDEO_MODE: 'demo', VIDEO_API_KEY: '', VIDEO_DATA_DIR: dir,
      CANVAS_AGENT_API_KEY: 'test-pi-key', CANVAS_AGENT_BASE_URL: `http://127.0.0.1:${mockPort}/v1`,
      CANVAS_AGENT_MODEL: 'mock-model', CANVAS_AGENT_THINKING_LEVEL: 'off', CANVAS_AGENT_NODE: process.execPath,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-6000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    child.kill();
    await closed;
    await new Promise(resolve => { mock.server.close(resolve); mock.server.closeAllConnections(); });
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Startup timed out: ${output}`)), 10000);
    const data = () => {
      const match = /Uvicorn running on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (match) finish(null, Number(match[1]));
    };
    const gone = () => finish(new Error(`Backend exited: ${output}`));
    function finish(error, value) {
      clearTimeout(timer); child.off('close', gone); child.stderr.off('data', data);
      if (error) reject(error); else resolve(value);
    }
    child.once('close', gone); child.stderr.on('data', data);
  });
  const base = `http://127.0.0.1:${port}`;
  const status = await fetch(`${base}/api/assistant/status`).then(response => response.json());
  assert.equal(status.configured, true, status.reason);
  assert.equal(status.provider, 'shotweave');
  assert.equal(status.model, 'mock-model');
  assert.ok(!JSON.stringify(status).includes('test-pi-key'));
  const graph = { title: 'AI 测试画布', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, selectedVersions: {}, sequenceStart: null };
  const project = await fetch(`${base}/api/projects`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), graph }),
  }).then(response => response.json());
  const threadId = crypto.randomUUID();
  async function chat(message, writeMode = 'edit') {
    const response = await fetch(`${base}/api/assistant/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: crypto.randomUUID(), projectId: project.id, threadId, message, writeMode }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const raw = await response.text();
    return raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  }
  const first = await chat('帮我做个新镜头并配置角色设定');
  assert.ok(!first.some(event => event.type === 'error'), JSON.stringify(first.filter(event => event.type === 'error')));
  assert.ok(first.some(event => event.type === 'tool_end' && event.changed === true));
  assert.equal(first.at(-1)?.type, 'done');
  const firstUsage = first.at(-1)?.usage;
  assert.equal(firstUsage.promptTokens, 100);
  assert.equal(firstUsage.outputTokens, 50);
  assert.equal(firstUsage.totalTokens, 150);
  assert.equal(firstUsage.modelRequests, 5);
  assert.equal(firstUsage.toolCalls, 4);
  assert.equal(firstUsage.piFixedEstimate + firstUsage.canvasEstimate + firstUsage.conversationEstimate, 100);
  const saved = await fetch(`${base}/api/projects/${project.id}`).then(response => response.json());
  assert.ok(saved.revision > 1);
  const scene = saved.graph.nodes.find(node => node.kind === 'scene');
  const text = saved.graph.nodes.find(node => node.kind === 'text');
  assert.equal(scene?.title, 'AI 镜头 · 傍晚');
  assert.equal(scene?.prompt, '傍晚，一只猫坐在窗边看夕阳');
  assert.equal(scene?.duration, 5);
  assert.equal(text?.title, '角色设定');
  assert.ok(saved.graph.edges.some(edge => edge.kind === 'text' && edge.source === text.id && edge.target === scene.id));
  const history = await fetch(`${base}/api/assistant/messages?projectId=${project.id}&threadId=${threadId}`).then(response => response.json());
  assert.deepEqual(history.map(message => message.role), ['user', 'assistant']);
  assert.ok(history[1].content.includes('已有镜头'));
  assert.equal(history[1].usage.totalTokens, 150);
  const second = await chat('继续改一下标题');
  assert.ok(!second.some(event => event.type === 'error'));
  assert.equal(second.at(-1)?.usage.totalTokens, 30);
  assert.equal(mock.observations.requests, 6); // add, update, add text, connect, final, then one resume turn
  assert.equal(mock.observations.historySeen, true);
  assert.ok(mock.observations.authorization.every(value => value === 'Bearer test-pi-key'));

  const beforeReadOnly = await fetch(`${base}/api/projects/${project.id}`).then(response => response.json());
  const readOnly = await chat('只读尝试修改画布', 'read_only');
  // Pi records the model's attempted tool call in progress events, but the tool did not exist
  // in this turn and no successful canvas write may occur.
  assert.ok(readOnly.some(event => event.type === 'tool_end' && event.name === 'canvas_add_node' && event.ok === false));
  assert.ok(!readOnly.some(event => event.type === 'tool_end' && event.changed === true));
  const afterReadOnly = await fetch(`${base}/api/projects/${project.id}`).then(response => response.json());
  assert.equal(afterReadOnly.revision, beforeReadOnly.revision);
  assert.deepEqual(afterReadOnly.graph, beforeReadOnly.graph);

  const pending = await chat(`申请删除镜头 ${scene.id}`, 'edit');
  const approvalEvent = pending.find(event => event.type === 'approval');
  assert.equal(approvalEvent?.approval?.status, 'pending');
  assert.equal(approvalEvent?.approval?.nodeId, scene.id);
  const afterProposal = await fetch(`${base}/api/projects/${project.id}`).then(response => response.json());
  assert.equal(afterProposal.revision, afterReadOnly.revision);
  assert.ok(afterProposal.graph.nodes.some(node => node.id === scene.id));
  const decision = await fetch(`${base}/api/assistant/approvals/${approvalEvent.approval.id}/decision`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), decision: 'approve' }),
  }).then(response => response.json());
  assert.equal(decision.approval.status, 'approved');
  assert.equal(decision.changed, true);
  const afterApproval = await fetch(`${base}/api/projects/${project.id}`).then(response => response.json());
  assert.ok(!afterApproval.graph.nodes.some(node => node.id === scene.id));
  assert.ok(!afterApproval.graph.edges.some(edge => edge.source === scene.id || edge.target === scene.id));
  assert.equal(afterApproval.revision, decision.revision);
});
