import { LoaderCircle, Trash2 } from 'lucide-react';
import { Dialog } from './Dialog';
import type { ProjectSummary } from './domain';

export function DeleteProjectDialog({ target, error, busy, onCancel, onConfirm }: {
  target: ProjectSummary; error: string; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const active = [
    target.activeRunCount > 0 ? `${target.activeRunCount} 个生成任务` : '',
    target.activeExportCount > 0 ? `${target.activeExportCount} 个导出任务` : '',
  ].filter(Boolean);
  const blocking = active.length > 0;
  return <Dialog title="删除项目" onClose={() => { if (!busy) onCancel(); }}>
    <div className="delete-project-summary">
      <div className="delete-project-target">
        <span className="project-cover landscape-0"><Trash2 size={19} /></span>
        <div><strong>{target.title}</strong><small>{target.sceneCount} 个镜头 · {target.runCount} 个历史版本 · {target.exportCount} 个导出</small></div>
      </div>
      <p className="dialog-note">删除后无法恢复，将同时清理：</p>
      <ul className="delete-project-impact">
        <li>项目画布，以及 {target.runCount} 个历史任务记录与对应的成片、封面文件</li>
        <li>{target.exportCount} 个整片导出记录与视频文件</li>
        <li>关联的 AI 助手对话、消息和待确认的删除申请</li>
        <li>仅被该项目引用的参考图；其他项目或历史任务仍在使用的参考图会保留</li>
      </ul>
      {blocking && <p className="warning-copy" role="status">仍有 {active.join('、')}正在处理或等待重试，暂时不能删除。请等待任务结束后再删除项目。</p>}
      {error && <p className="delete-project-error" role="alert">{error}</p>}
    </div>
    <div className="dialog-footer">
      <button type="button" className="secondary-button" disabled={busy} onClick={onCancel}>保留项目</button>
      <button type="button" className="danger-button delete-confirm-button" disabled={busy || blocking} onClick={onConfirm}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
        {busy ? '正在删除…' : '确认删除项目'}
      </button>
    </div>
  </Dialog>;
}
