/**
 * One bounded Pi coding-agent turn for ShotWeave.
 *
 * Python starts this process with a JSON request on stdin. It speaks LF-delimited
 * JSON events on stdout. The only tools it exposes are canvas tools defined in
 * canvas-tools.mjs; Pi's file, shell and extension discovery are disabled.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createCanvasTools, TOOL_LABELS } from './canvas-tools.mjs';

let requestText = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) requestText += chunk;
const input = JSON.parse(requestText);
const writeMode = input.policy?.mode === 'edit' ? 'edit' : 'read_only';
const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
const clean = error => String(error?.message || error || '未知错误').replaceAll(input.model?.apiKey || '\u0000', '***').slice(0, 1800);
const systemPrompt = [
  '你是镜织 ShotWeave 的本机画布助手，由 Pi coding agent 运行。',
  `当前项目 ID：${input.projectId}。`,
  '你只能通过提供的 canvas_* 工具读写当前项目。你不能访问文件、Shell、网络浏览器、其他项目或直接修改数据库。',
  '规则：',
  '1. 操作前先用 canvas_read 查看最新画布、节点 ID、连线和 revision；使用真实 ID，不要虚构节点。',
  '2. 只做用户要求的事。保留未提及的节点、设定、模型参数和历史版本；不要把候选想法自动写入画布，除非用户要求修改。',
  '3. 新增镜头默认没有自动顺序线；需要播放顺序时用 canvas_connect（kind=sequence）连接。文本/图片引用分别使用 kind=text/image。',
  '4. 不要调用任何生成、上传、删除成片或计费操作。你只能调整画布文字、节点、连线与参数。用户想生成视频时，告知用户在画布中确认并点击「生成」。',
  '5. 工具失败（包括版本冲突）时如实说明，读取最新画布后再决定；不要声称已保存不存在的改动。',
  '6. 修改完成时用简洁中文总结实际改动和后续建议；没有改动时也要明确说明。',
  writeMode === 'edit'
    ? '7. 本轮允许普通画布编辑，但删除只能调用 canvas_request_delete_node 提交待确认申请。工具返回申请后还没有删除；必须告诉用户到确认卡中自行确认，绝不能声称节点已删除。'
    : '7. 本轮是只读模式。只使用 canvas_read 和 canvas_options；如果用户要求修改或删除，说明需要用户在发送区选择「允许修改本轮」后另行发送。',
].join('\n');

let session;
let runtime;
let runDirectory;
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      try { await session?.abort(); } catch { /* the parent is stopping the child */ }
      process.exit(0);
    })();
  });
}

async function prepareModel(config) {
  const baseUrl = (config.baseUrl || '').trim().replace(/\/+$/, '');
  const provider = baseUrl ? 'shotweave' : (config.provider || 'deepseek').trim();
  const modelId = (config.model || '').trim();
  if (!modelId) throw new Error('未配置 CANVAS_AGENT_MODEL');
  if (!config.apiKey) throw new Error('未配置 CANVAS_AGENT_API_KEY');
  runDirectory = await mkdtemp(join(input.runtimeDir, 'run-'));
  const modelsPath = join(runDirectory, 'models.json');
  const authPath = join(runDirectory, 'auth.json');
  if (baseUrl) {
    await writeFile(modelsPath, JSON.stringify({
      providers: {
        shotweave: {
          baseUrl, api: 'openai-completions', apiKey: '$SHOTWEAVE_AGENT_RUNTIME_KEY',
          compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
          models: [{
            id: modelId, name: modelId, reasoning: false, input: ['text'],
            contextWindow: 128000, maxTokens: 8192,
          }],
        },
      },
    }, null, 2), { mode: 384 });
  } else {
    await writeFile(modelsPath, '{"providers":{}}\n', { mode: 384 });
  }
  process.env.SHOTWEAVE_AGENT_RUNTIME_KEY = config.apiKey;
  runtime = await ModelRuntime.create({ authPath, modelsPath, refreshOnCreate: false });
  await runtime.setRuntimeApiKey(provider, config.apiKey);
  const model = runtime.getModel(provider, modelId);
  if (!model) {
    const known = runtime.getModels(provider).map(item => item.id).slice(0, 12).join(', ');
    throw new Error(`模型 ${provider}/${modelId} 不存在。${known ? `可用示例：${known}` : '请检查 CANVAS_AGENT_PROVIDER 和 CANVAS_AGENT_MODEL。'}`);
  }
  return model;
}

try {
  const model = await prepareModel(input.model);
  const resourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
  const sessionManager = input.sessionFile
    ? SessionManager.open(input.sessionFile, input.sessionDir, input.workDir)
    : SessionManager.create(input.workDir, input.sessionDir);
  const policy = { mode: writeMode, token: String(input.policy?.token || '') };
  const tools = createCanvasTools({ apiBaseUrl: input.apiBaseUrl, projectId: input.projectId, policy });
  const created = await createAgentSession({
    cwd: input.workDir, agentDir: runDirectory, model, thinkingLevel: input.model.thinkingLevel || 'off',
    modelRuntime: runtime, resourceLoader, tools: tools.map(tool => tool.name), customTools: tools,
    sessionManager, settingsManager: SettingsManager.inMemory({
      compaction: { enabled: false }, retry: { enabled: true, maxRetries: 1 },
    }),
  });
  session = created.session;
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      emit({ type: 'delta', text: event.assistantMessageEvent.delta });
    } else if (event.type === 'tool_execution_start') {
      emit({ type: 'tool_start', name: event.toolName, label: TOOL_LABELS[event.toolName] || event.toolName });
    } else if (event.type === 'tool_execution_end') {
      const details = event.result?.details || {};
      emit({
        type: 'tool_end', name: event.toolName, label: TOOL_LABELS[event.toolName] || event.toolName,
        ok: !event.isError, changed: Boolean(details.changed), revision: details.revision,
      });
      if (!event.isError && details.approval) emit({ type: 'approval', approval: details.approval });
    } else if (event.type === 'auto_retry_start') {
      emit({ type: 'status', text: '模型服务暂时失败，正在重试…' });
    }
  });
  await session.prompt(input.prompt);
  unsubscribe();
  const errorMessage = session.agent?.state?.errorMessage;
  if (errorMessage) throw new Error(errorMessage);
  const text = session.getLastAssistantText()?.trim();
  if (!text) throw new Error('模型没有返回文字内容');
  emit({ type: 'done', text, sessionFile: sessionManager.getSessionFile?.() || null });
} catch (error) {
  if (stopping) {
    emit({ type: 'stopped' });
  } else {
    emit({ type: 'error', message: clean(error) });
    process.exitCode = 1;
  }
} finally {
  try { session?.dispose(); } catch { /* best effort after a failed turn */ }
  try { await runtime?.dispose?.(); } catch { /* best effort after a failed turn */ }
  if (runDirectory) await rm(runDirectory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
}
