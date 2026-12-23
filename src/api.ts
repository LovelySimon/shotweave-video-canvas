import type { Graph } from './domain';

export type Pending = { requestId: string; path: string; method: string; body: Record<string, unknown>; label: string; projectId?: string; nodeId?: string };
export class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }
const prefix = 'frame-outbox:';
let storageAvailable = true;

export function putLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); storageAvailable = true; }
  catch { storageAvailable = false; throw new Error('浏览器本地存储不可用，无法安全记录 requestId。请导出草稿并释放存储空间。'); }
}
export function readLocal<T>(key: string): T | null { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
export function pendingRequests(): Pending[] {
  return Object.keys(localStorage).filter(k => k.startsWith(prefix)).map(k => readLocal<Pending>(k)).filter((p): p is Pending => !!p && p.requestId === p.body.requestId && /^\/api\/(projects|runs|images|exports)(\/|$)/.test(p.path));
}

export async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw await responseError(response);
  return response.json();
}
async function responseError(response: Response) {
  const body = await response.json().catch(() => ({}));
  return new ApiError(typeof body.detail === 'string' ? body.detail : `请求未成功（${response.status}），请检查输入或服务状态`, response.status);
}
export async function mutate<T>(operation: Pending): Promise<T> {
  putLocal(prefix + operation.requestId, operation);
  if (!storageAvailable) throw new Error('无法保存请求标识');
  try {
    const response = await fetch(operation.path, { method: operation.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(operation.body), signal: AbortSignal.timeout(30000) });
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) localStorage.removeItem(prefix + operation.requestId);
      throw await responseError(response);
    }
    const result = await response.json();
    localStorage.removeItem(prefix + operation.requestId);
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new Error('请求结果尚未确认，已保留原 requestId；请恢复同一请求，不要另建任务。');
  }
}
export function draftKey(projectId: string) { return 'frame-draft:' + projectId; }
export type Draft = { revision: number; graph: Graph };
