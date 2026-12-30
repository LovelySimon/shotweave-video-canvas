import type { Graph } from './domain';

export type Pending = { requestId: string; path: string; method: string; body: Record<string, unknown>; label: string; projectId?: string; nodeId?: string };
export class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }

async function responseError(response: Response) {
  const body = await response.json().catch(() => ({}));
  return new ApiError(typeof body.detail === 'string' ? body.detail : `请求未成功（${response.status}），请检查输入或服务状态`, response.status);
}

export function createApi({ prefix = '', storageNamespace = '' } = {}) {
  const outbox = storageNamespace + 'frame-outbox:';
  const url = (path: string) => {
    if (!path.startsWith('/api/')) throw new Error('无效的镜织 API 地址');
    return prefix + path;
  };
  function putLocal(key: string, value: unknown) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { throw new Error('浏览器本地存储不可用，无法安全记录 requestId。请导出草稿并释放存储空间。'); }
  }
  function readLocal<T>(key: string): T | null { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
  function pendingRequests(): Pending[] {
    return Object.keys(localStorage).filter(k => k.startsWith(outbox)).map(k => readLocal<Pending>(k))
      .filter((p): p is Pending => !!p && !!p.body && p.requestId === p.body.requestId && /^\/api\/(projects|runs|images|videos|exports)(\/|$)/.test(p.path));
  }
  function discardProject(projectId: string) {
    localStorage.removeItem(storageNamespace + 'frame-draft:' + projectId);
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(outbox)) continue;
      const operation = readLocal<Pending>(key);
      if (operation?.projectId === projectId || operation?.path === `/api/projects/${projectId}`) localStorage.removeItem(key);
    }
  }
  async function get<T>(path: string): Promise<T> {
    const response = await fetch(url(path), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw await responseError(response);
    return response.json();
  }
  async function mutate<T>(operation: Pending): Promise<T> {
    const key = outbox + operation.requestId;
    const target = url(operation.path);
    putLocal(key, operation);
    try {
      const response = await fetch(target, { method: operation.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(operation.body), signal: AbortSignal.timeout(30000) });
      if (!response.ok) {
        // The host may refuse a replay before it reaches the backend. Keep the original ID.
        const hostDenied = prefix && (response.status === 401 || response.status === 403);
        if (!hostDenied && response.status >= 400 && response.status < 500) localStorage.removeItem(key);
        throw await responseError(response);
      }
      const result = await response.json();
      localStorage.removeItem(key);
      return result;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new Error('请求结果尚未确认，已保留原 requestId；请恢复同一请求，不要另建任务。');
    }
  }
  async function uploadBinary<T>(path: string, file: File, requestId: string, mime?: string): Promise<T> {
    const target = url(path);
    const contentType = mime || file.type || (file.name.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
    try {
      const response = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': contentType, 'X-Request-Id': requestId },
        body: file,
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw await responseError(response);
      return response.json();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new Error('参考视频上传未完成，请检查网络或文件大小后重试。');
    }
  }
  return { url, get, mutate, uploadBinary, putLocal, readLocal, pendingRequests, discardProject, storageNamespace, draftKey: (projectId: string) => storageNamespace + 'frame-draft:' + projectId };
}
export const standaloneApi = createApi();
export type Draft = { revision: number; graph: Graph };
