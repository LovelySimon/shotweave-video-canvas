import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Bot, LoaderCircle, Plus, Send, Sparkles, Square, X } from 'lucide-react';
import { useApi } from './app-runtime';
import { AssistantMarkdown } from './AssistantMarkdown';

type AssistantStatus = {
  configured: boolean;
  reason?: string | null;
  provider: string;
  model: string;
  endpoint?: string;
  thinkingLevel?: string;
  piVersion?: string | null;
};
type AssistantUsage = {
  promptTokens: number; uncachedInputTokens: number; cachedInputTokens: number; cacheWriteTokens: number;
  outputTokens: number; totalTokens: number;
  piFixedEstimate: number; canvasEstimate: number; conversationEstimate: number;
  modelRequests: number; modelResponses: number; toolCalls: number;
};
type Step = { name: string; label: string; state: 'running' | 'done' | 'error' };
type AssistantMessage = {
  id: string; role: 'user' | 'assistant'; content: string; createdAt?: number; steps?: Step[];
  usage?: AssistantUsage | null;
};
type DeleteApproval = {
  id: string; projectId: string; threadId: string; nodeId: string; nodeTitle: string; nodeKind: string;
  expectedRevision: number; edgeCount: number; status: 'pending' | 'approved' | 'rejected' | 'stale';
  createdAt: number; decidedAt?: number | null;
};
type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool_start'; name: string; label?: string }
  | { type: 'tool_end'; name: string; label?: string; ok?: boolean; changed?: boolean; revision?: number }
  | { type: 'status'; text?: string }
  | { type: 'approval'; approval: DeleteApproval }
  | { type: 'done'; text: string; usage?: AssistantUsage | null }
  | { type: 'error'; message: string }
  | { type: 'stopped' };

type Props = {
  projectId: string;
  onBeforeSend: () => Promise<void>;
  onCanvasChanged: () => Promise<void> | void;
  onClose: () => void;
};

const suggestions = ['帮我把故事拆成 3 个镜头', '检查提示词和镜头顺序', '优化当前项目的通用设定'];
function formatTokens(value: number) {
  if (value < 1000) return String(value);
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0).replace(/\.0$/, '')}k`;
}
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
  ? crypto.randomUUID()
  : `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

function threadKey(namespace: string, projectId: string) { return `${namespace}assistant-thread:${projectId}`; }

export function CanvasAssistant({ projectId, onBeforeSend, onCanvasChanged, onClose }: Props) {
  const { url, get, storageNamespace } = useApi();
  const [threadId, setThreadId] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [writeMode, setWriteMode] = useState<'read_only' | 'edit'>('read_only');
  const [approvals, setApprovals] = useState<DeleteApproval[]>([]);
  const [deciding, setDeciding] = useState('');
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  const decisionRequests = useRef(new Map<string, string>());

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    abort.current?.abort();
    abort.current = null;
    busy.current = false;
    setStreaming(false);
    setPhase('');
    setError('');
    setInput('');
    setWriteMode('read_only');
    setApprovals([]);
    setDeciding('');
    decisionRequests.current.clear();
    setMessages([]);
    let nextThread = '';
    try {
      nextThread = localStorage.getItem(threadKey(storageNamespace, projectId)) || '';
      if (!/^[a-zA-Z0-9_-]{16,80}$/.test(nextThread)) nextThread = '';
      if (!nextThread) { nextThread = newId(); localStorage.setItem(threadKey(storageNamespace, projectId), nextThread); }
    } catch { nextThread = newId(); }
    setThreadId(nextThread);
    setStatusError('');
    void get<AssistantStatus>('/api/assistant/status').then(next => { if (!cancelled) setStatus(next); })
      .catch(cause => { if (!cancelled) setStatusError((cause as Error).message || '暂时无法读取助手配置'); });
    void get<AssistantMessage[]>(`/api/assistant/messages?projectId=${encodeURIComponent(projectId)}&threadId=${encodeURIComponent(nextThread)}`)
      .then(history => { if (!cancelled) setMessages(history.map(message => ({ ...message, steps: [] }))); })
      .catch(() => { /* A new thread has no history; the status banner still explains unavailable services. */ });
    void get<DeleteApproval[]>(`/api/assistant/approvals?projectId=${encodeURIComponent(projectId)}&threadId=${encodeURIComponent(nextThread)}`)
      .then(items => { if (!cancelled) setApprovals(items.filter(item => item.status === 'pending')); })
      .catch(() => { /* Pending approval cards are an optional recovery path. */ });
    return () => {
      cancelled = true;
      mounted.current = false;
      abort.current?.abort();
      busy.current = false;
    };
  }, [projectId, get, storageNamespace]);

  useEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages, phase, streaming]);

  function updateAssistant(id: string, update: (message: AssistantMessage) => AssistantMessage) {
    setMessages(current => current.map(message => message.id === id ? update(message) : message));
  }

  function startNewConversation() {
    if (busy.current || !status?.configured) return;
    const next = newId();
    try { localStorage.setItem(threadKey(storageNamespace, projectId), next); } catch { /* keep the new id in memory */ }
    setThreadId(next); setMessages([]); setInput(''); setError(''); setPhase('');
    setWriteMode('read_only'); setApprovals([]); decisionRequests.current.clear();
  }

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!content || busy.current || !status?.configured) return;
    let ready = true;
    try { await onBeforeSend(); } catch (cause) { setError((cause as Error).message || '无法保存当前画布'); ready = false; }
    if (!ready || !mounted.current) return;
    busy.current = true;
    const requestMode = writeMode;
    setStreaming(true); setError(''); setPhase('正在连接 Pi…'); setInput(''); setWriteMode('read_only');
    const controller = new AbortController();
    abort.current = controller;
    const userId = newId(), assistantId = newId();
    let assistantStarted = false;
    setMessages(current => [...current, { id: userId, role: 'user', content, steps: [] }]);
    const ensureAssistant = () => {
      if (assistantStarted) return;
      assistantStarted = true;
      setMessages(current => [...current, { id: assistantId, role: 'assistant', content: '', steps: [] }]);
    };
    let canvasTouched = false;
    let terminalEvent = false;
    const syncCanvas = async () => { try { await onCanvasChanged(); } catch { /* the next turn will surface stale data */ } };
    const apply = (event: StreamEvent) => {
      if (!mounted.current) return;
      if (event.type === 'delta') {
        ensureAssistant();
        setPhase('');
        updateAssistant(assistantId, message => ({ ...message, content: message.content + event.text }));
      } else if (event.type === 'tool_start') {
        ensureAssistant();
        const label = event.label || event.name;
        setPhase(`正在${label}…`);
        updateAssistant(assistantId, message => ({ ...message, steps: [...(message.steps || []), { name: event.name, label, state: 'running' }], content: message.content }));
      } else if (event.type === 'tool_end') {
        const label = event.label || event.name;
        ensureAssistant();
        updateAssistant(assistantId, message => {
          const steps = [...(message.steps || [])];
          const index = steps.findIndex(step => step.name === event.name && step.state === 'running');
          if (index === -1) steps.push({ name: event.name, label, state: event.ok === false ? 'error' : 'done' });
          else steps[index] = { ...steps[index], state: event.ok === false ? 'error' : 'done' };
          return { ...message, steps };
        });
        setPhase(event.ok === false ? `${label}失败，模型正在检查…` : `已完成${label}`);
        if (event.changed) { canvasTouched = true; void syncCanvas(); }
      } else if (event.type === 'status') {
        setPhase(event.text || '模型处理中…');
      } else if (event.type === 'approval') {
        if (event.approval.status === 'pending') {
          setApprovals(current => current.some(item => item.id === event.approval.id) ? current : [...current, event.approval]);
        }
      } else if (event.type === 'done') {
        terminalEvent = true;
        ensureAssistant();
        updateAssistant(assistantId, message => ({
          ...message, content: event.text, usage: event.usage,
          steps: (message.steps || []).map(step => step.state === 'running' ? { ...step, state: 'done' } : step),
        }));
        setPhase(''); setError(''); canvasTouched = true;
      } else if (event.type === 'error') {
        terminalEvent = true;
        setPhase('');
        setError(event.message || '助手执行失败');
        if (assistantStarted) updateAssistant(assistantId, message => ({ ...message, steps: (message.steps || []).map(step => step.state === 'running' ? { ...step, state: 'error' } : step) }));
      }
    };
    try {
      const response = await fetch(url('/api/assistant/chat'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ requestId: newId(), projectId, threadId, message: content, writeMode: requestMode }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.detail === 'string' ? body.detail : `助手请求失败（${response.status}）`);
      }
      if (!response.body) throw new Error('服务端没有返回助手事件流');
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
          if (!data) continue;
          try { apply(JSON.parse(data) as StreamEvent); } catch { /* ignore a malformed event and keep the stream alive */ }
        }
      }
      if (buffer.trim()) {
        const data = buffer.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) { try { apply(JSON.parse(data) as StreamEvent); } catch { /* final partial frame */ } }
      }
      if (!terminalEvent && !controller.signal.aborted) {
        setError('助手连接意外结束，本次回复可能未完成。');
      }
      canvasTouched = true;
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = (cause as Error).message || '无法连接画布助手';
        setError(message);
        setPhase('');
      }
    } finally {
      if (mounted.current) {
        setStreaming(false); setPhase('');
        setMessages(current => current.map(message => message.id === assistantId
          ? { ...message, steps: (message.steps || []).map(step => step.state === 'running' ? { ...step, state: controller.signal.aborted ? 'error' : 'done' } : step) }
          : message));
      }
      if (abort.current === controller) abort.current = null;
      busy.current = false;
      if (canvasTouched) await syncCanvas();
    }
  }

  async function decideApproval(approval: DeleteApproval, decision: 'approve' | 'reject') {
    if (deciding) return;
    const key = `${approval.id}:${decision}`;
    let requestId = decisionRequests.current.get(key);
    if (!requestId) {
      requestId = newId();
      decisionRequests.current.set(key, requestId);
    }
    setDeciding(approval.id); setError('');
    try {
      const response = await fetch(url(`/api/assistant/approvals/${encodeURIComponent(approval.id)}/decision`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, decision }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : `确认操作失败（${response.status}）`);
      const next = body.approval as DeleteApproval;
      setApprovals(current => current.map(item => item.id === next.id ? next : item));
      decisionRequests.current.delete(key);
      if (next.status === 'stale') {
        setError('删除申请已失效：画布在确认前发生了变化。请让助手按最新画布重新提交申请。');
      } else if (body.changed) {
        await onCanvasChanged();
      }
    } catch (cause) {
      setError((cause as Error).message || '无法提交确认结果；重试会沿用同一个 requestId');
    } finally {
      setDeciding('');
    }
  }

  function onInputKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void send();
    }
  }

  const configured = Boolean(status?.configured);
  return <aside className="assistant-drawer" aria-label="AI 画布助手">
    <header className="assistant-head">
      <div className="assistant-brand"><span className="assistant-mark"><Sparkles size={17} /></span><div><span className="eyebrow">CANVAS COPILOT</span><h2>画布助手</h2></div></div>
      <div className="assistant-head-actions">
        <button type="button" className="text-button" onClick={startNewConversation} disabled={!configured || streaming} title="开始新的对话"><Plus size={13} />新对话</button>
        <button type="button" className="icon-button" onClick={onClose} aria-label="关闭 AI 助手" title="关闭"><X size={16} /></button>
      </div>
    </header>
    <div className="assistant-model-row">
      <span className={`assistant-model-dot ${configured ? 'ready' : ''}`} />
      <span>{configured ? 'Pi 画布代理' : 'Pi / 模型未配置'}</span>
      {status && <code title={status.reason || ''}>{status.model}</code>}
    </div>
    <div className="assistant-messages" ref={scroll} role="log" aria-live="polite" aria-label="助手对话">
      {!messages.length && <div className="assistant-welcome">
        <Bot size={26} strokeWidth={1.3} />
        <h3>让 AI 和你一起搭镜头</h3>
        <p>默认只读；选择「允许修改本轮」后才能改写和连接节点。删除始终需要你在确认卡中再次确认。助手不会自动生成视频或消耗视频额度。</p>
        {configured && !streaming && <div className="assistant-suggestions">{suggestions.map(suggestion =>
          <button key={suggestion} type="button" onClick={() => void send(suggestion)}>{suggestion}</button>)}</div>}
      </div>}
      {messages.map(message => <article key={message.id} className={`assistant-message ${message.role}`}>
        <div className="assistant-message-head">{message.role === 'assistant' ? <><Sparkles size={12} />镜织助手</> : '你'}</div>
        {message.role === 'assistant' && !!message.steps?.length && <div className="assistant-steps" aria-label="助手操作记录">{message.steps.map((step, index) =>
          <span key={`${step.name}-${index}`} className={`assistant-step ${step.state}`}>{step.state === 'running' ? <LoaderCircle size={11} className="spin" /> : <span className="assistant-step-dot" />}{step.label}</span>)}</div>}
        <div className={`assistant-message-text ${message.role === 'assistant' ? 'assistant-markdown' : ''}`}>
          {message.role === 'assistant'
            ? <AssistantMarkdown content={message.content || (streaming ? '正在思考…' : '')} />
            : message.content}
        </div>
        {message.role === 'assistant' && message.usage && <div className="assistant-usage" role="note"
          title="输入、缓存和输出来自模型返回的 usage；三类输入开销按每次请求的估算比例分配。">
          <span>Token {formatTokens(message.usage.totalTokens)}</span>
          <span>输入 {formatTokens(message.usage.promptTokens)}：Pi 固定约 {formatTokens(message.usage.piFixedEstimate)} · 画布约 {formatTokens(message.usage.canvasEstimate)} · 对话约 {formatTokens(message.usage.conversationEstimate)}</span>
          <span>输出 {formatTokens(message.usage.outputTokens)} · {message.usage.modelRequests} 次模型请求{message.usage.cachedInputTokens ? ` · 缓存命中 ${formatTokens(message.usage.cachedInputTokens)}` : ''}</span>
        </div>}
      </article>)}
      {phase && <div className="assistant-live" role="status"><LoaderCircle size={12} className="spin" /><span>{phase}</span></div>}
    </div>
    <div className="assistant-compose">
      {!configured && <div className="assistant-setup" role="status">
        <strong>{status ? '配置模型 API 后即可开始' : statusError || '正在读取助手状态…'}</strong>
        {status?.reason && <p>{status.reason}</p>}
        <code>CANVAS_AGENT_PROVIDER=deepseek<br />CANVAS_AGENT_MODEL=deepseek-flash<br />CANVAS_AGENT_API_KEY=你的密钥</code>
        <p>写入项目 <code>.env</code> 后重启后端或重新启用 DSH 插件。用其他 OpenAI 兼容接口时可设置 <code>CANVAS_AGENT_BASE_URL</code>。</p>
      </div>}
      {error && <div className="assistant-error" role="alert">{error}</div>}
      {approvals.filter(item => item.status === 'pending').map(approval => <div key={approval.id} className="assistant-approval" role="group" aria-label="删除节点确认">
        <strong>确认删除「{approval.nodeTitle}」？</strong>
        <p>节点 <code>{approval.nodeId}</code> 与 {approval.edgeCount} 条连线将从画布移除；历史成片和生成任务会保留。确认前画布不会改变。</p>
        <div>
          <button type="button" className="secondary-button" disabled={!!deciding} onClick={() => void decideApproval(approval, 'reject')}>{deciding === approval.id ? '处理中…' : '保留节点'}</button>
          <button type="button" className="danger-button" disabled={!!deciding} onClick={() => void decideApproval(approval, 'approve')}>{deciding === approval.id ? '处理中…' : '确认删除'}</button>
        </div>
      </div>)}
      <textarea aria-label="告诉 AI 助手要如何修改画布" placeholder={streaming ? '助手正在处理当前请求…' : '例如：帮我把第二镜拆成两个镜头，并调整顺序…'}
        value={input} disabled={!configured || streaming} maxLength={12000} rows={3}
        onChange={event => setInput(event.target.value)} onKeyDown={onInputKey} />
      <div className="assistant-compose-footer">
        <label className="assistant-policy">本轮权限
          <select aria-label="本轮画布权限" value={writeMode} disabled={!configured || streaming} onChange={event => setWriteMode(event.target.value as 'read_only' | 'edit')}>
            <option value="read_only">只读</option>
            <option value="edit">允许修改本轮</option>
          </select>
        </label>
        <span>Enter 发送 · Shift+Enter 换行</span>
        {streaming
          ? <button type="button" className="secondary-button assistant-stop" onClick={() => abort.current?.abort()}><Square size={12} fill="currentColor" />停止</button>
          : <button type="button" className="primary-button assistant-send" onClick={() => void send()} disabled={!configured || !input.trim()}><Send size={13} />发送</button>}
      </div>
    </div>
  </aside>;
}
