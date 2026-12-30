import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageMeter, estimatePayloadBreakdown } from '../backend/agent/usage.mjs';

test('assistant usage meter allocates reported prompt tokens across Pi, canvas, and dialogue', () => {
  const payload = {
    messages: [
      { role: 'system', content: '画布助手的固定系统指令和明确边界。' },
      { role: 'user', content: '请检查当前镜头提示词。' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', function: { name: 'canvas_read', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '{"nodes":[{"title":"镜头 01","promptPreview":"夕阳下的花田"}]}' },
    ],
    tools: [{ type: 'function', function: { name: 'canvas_read', description: '读取画布索引' } }],
  };
  const estimate = estimatePayloadBreakdown(payload);
  assert.ok(estimate.piFixed > 0);
  assert.ok(estimate.canvas > 0);
  assert.ok(estimate.conversation > 0);

  const meter = createUsageMeter();
  meter.capturePayload(payload);
  meter.captureMessage({
    role: 'assistant',
    content: [{ type: 'toolCall', name: 'canvas_read', arguments: {} }],
    usage: { input: 10, cacheRead: 90, cacheWrite: 0, output: 20 },
  });
  const usage = meter.snapshot();
  assert.equal(usage.promptTokens, 100);
  assert.equal(usage.uncachedInputTokens, 10);
  assert.equal(usage.cachedInputTokens, 90);
  assert.equal(usage.outputTokens, 20);
  assert.equal(usage.totalTokens, 120);
  assert.equal(usage.modelRequests, 1);
  assert.equal(usage.modelResponses, 1);
  assert.equal(usage.toolCalls, 1);
  assert.equal(usage.piFixedEstimate + usage.canvasEstimate + usage.conversationEstimate, 100);
});
