const MAX_TOKENS = 1_000_000_000_000;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu;
const TOOL_ROLES = new Set(['tool', 'function', 'toolResult']);
const SYSTEM_ROLES = new Set(['system', 'developer']);
const TOOL_BLOCKS = new Set(['toolCall', 'tool_use', 'tool_result', 'toolResult']);

function count(value) {
  return Number.isFinite(value) && value >= 0 ? Math.min(MAX_TOKENS, Math.floor(value)) : 0;
}

function safeJson(value) {
  try {
    return JSON.stringify(value ?? null) || '';
  } catch {
    return '';
  }
}

/** A deliberately local estimate used only to allocate reported prompt tokens. */
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : safeJson(value);
  if (!text) return 0;
  const cjk = text.match(CJK)?.length || 0;
  return Math.min(MAX_TOKENS, cjk + Math.ceil((text.length - cjk) / 4));
}

function contentEstimate(content) {
  if (!Array.isArray(content)) return estimateTokens(content);
  let canvas = 0;
  let conversation = 0;
  for (const block of content) {
    if (TOOL_BLOCKS.has(block?.type)) canvas += estimateTokens(block);
    else conversation += estimateTokens(block);
  }
  return { canvas, conversation };
}

export function estimatePayloadBreakdown(payload) {
  const estimates = { piFixed: 0, canvas: 0, conversation: 0 };
  if (!payload || typeof payload !== 'object') {
    estimates.conversation = estimateTokens(payload);
    return estimates;
  }
  if (payload.system !== undefined) {
    estimates.piFixed += estimateTokens({ system: payload.system });
  }
  if (payload.tools !== undefined) {
    estimates.piFixed += estimateTokens({ tools: payload.tools });
  }
  if (!Array.isArray(payload.messages)) {
    estimates.conversation += estimateTokens(payload.messages ?? payload.input ?? '');
    return estimates;
  }
  for (const message of payload.messages) {
    const role = String(message?.role || '');
    if (SYSTEM_ROLES.has(role)) {
      estimates.piFixed += estimateTokens(message);
      continue;
    }
    if (TOOL_ROLES.has(role)) {
      estimates.canvas += estimateTokens(message);
      continue;
    }
    const parts = contentEstimate(message?.content);
    let canvas = typeof parts === 'number' ? 0 : parts.canvas;
    let conversation = typeof parts === 'number' ? parts : parts.conversation;
    if (message && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      const { tool_calls, ...rest } = message;
      canvas += estimateTokens({ role, tool_calls });
      conversation = estimateTokens(rest);
    } else if (message) {
      conversation += estimateTokens({ role });
    }
    estimates.canvas += canvas;
    estimates.conversation += conversation;
  }
  return estimates;
}

function normalizeUsage(usage) {
  return {
    input: count(usage?.input),
    output: count(usage?.output),
    cacheRead: count(usage?.cacheRead),
    cacheWrite: count(usage?.cacheWrite),
  };
}

function allocate(total, estimates) {
  const weights = [estimates.piFixed, estimates.canvas, estimates.conversation].map(count);
  const sum = weights.reduce((value, item) => value + item, 0);
  if (!sum) return [0, 0, total];
  const first = Math.floor(total * weights[0] / sum);
  const second = Math.floor(total * weights[1] / sum);
  return [first, second, total - first - second];
}

function toolCallCount(message) {
  if (Array.isArray(message?.content)) return message.content.filter(block => block?.type === 'toolCall').length;
  return Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0;
}

export function createUsageMeter() {
  const totals = {
    promptTokens: 0,
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    piFixedEstimate: 0,
    canvasEstimate: 0,
    conversationEstimate: 0,
    modelRequests: 0,
    modelResponses: 0,
    toolCalls: 0,
  };
  let pending = [];

  return {
    capturePayload(payload) {
      pending.push(estimatePayloadBreakdown(payload));
      totals.modelRequests += 1;
    },
    captureMessage(message) {
      if (message?.role !== 'assistant') return;
      const usage = normalizeUsage(message.usage);
      const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
      const estimate = pending.at(-1) || { piFixed: 0, canvas: 0, conversation: 0 };
      const [piFixed, canvas, conversation] = allocate(promptTokens, estimate);
      totals.promptTokens += promptTokens;
      totals.uncachedInputTokens += usage.input;
      totals.cachedInputTokens += usage.cacheRead;
      totals.cacheWriteTokens += usage.cacheWrite;
      totals.outputTokens += usage.output;
      totals.piFixedEstimate += piFixed;
      totals.canvasEstimate += canvas;
      totals.conversationEstimate += conversation;
      totals.modelResponses += 1;
      totals.toolCalls += toolCallCount(message);
      pending = [];
    },
    snapshot() {
      return { ...totals, totalTokens: totals.promptTokens + totals.outputTokens };
    },
  };
}
