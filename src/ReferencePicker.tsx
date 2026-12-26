import { useState } from 'react';
import { Check, Layers3, Plus } from 'lucide-react';
import { imageRoleLabels } from './domain';
import type { CanvasNode, ImageRole } from './domain';
import { useApi } from './app-runtime';

const roles: ImageRole[] = ['first_frame', 'last_frame', 'character', 'background', 'style'];

export function ReferencePicker({ images, references, limit, onApply, onNew }: {
  images: CanvasNode[];
  references: CanvasNode[];
  limit: number;
  onApply: (ids: string[]) => void;
  onNew: () => void;
}) {
  const { url } = useApi();
  const [selected, setSelected] = useState<string[]>([]);
  const linked = new Set(references.map(node => node.id));
  const available = Math.max(0, limit - references.length);
  const pending = selected.filter(id => !linked.has(id) && images.some(node => node.id === id && node.imageId));

  return <>
    <p className="picker-note">{references.length} / {limit} 张已引用 · 新选的图片按勾选顺序加入镜头</p>
    <div className="picker-groups">
      {roles.map(role => {
        const group = images.filter(node => (node.imageRole || 'character') === role);
        if (!group.length) return null;
        return <section key={role} aria-label={imageRoleLabels[role]}>
          <h3>{imageRoleLabels[role]}</h3>
          <div className="picker-grid">
            {group.map(node => {
              const index = pending.indexOf(node.id);
              const used = linked.has(node.id);
              const checked = used || index !== -1;
              return <label className="picker-tile" data-selected={checked} key={node.id}>
                <input type="checkbox" checked={checked} disabled={used || !node.imageId || (!checked && pending.length >= available)}
                  onChange={() => setSelected(current => checked ? current.filter(id => id !== node.id) : [...current, node.id])}
                  aria-label={node.title || imageRoleLabels[role]} />
                <span className="picker-image">{node.imageId ? <img src={url('/api/images/' + node.imageId)} alt="" loading="lazy" /> : <Layers3 size={22} />}
                  {checked && <span className="picker-check">{used ? <Check size={12} /> : references.length + index + 1}</span>}
                </span>
                <span className="picker-label"><strong title={node.title}>{node.title || imageRoleLabels[role]}</strong>
                  {used ? <small>已引用</small> : !node.imageId ? <small>待上传</small> : null}</span>
              </label>;
            })}
          </div>
        </section>;
      })}
      {!images.length && <div className="picker-empty"><Layers3 size={28} /><p>项目里还没有参考图</p></div>}
    </div>
    <div className="dialog-footer picker-footer">
      <button type="button" className="secondary-button" disabled={!available} onClick={onNew}><Plus size={15} />新建参考图卡</button>
      <button type="button" className="primary-button" disabled={!pending.length || pending.length > available} onClick={() => onApply(pending)}>
        {pending.length ? '添加 ' + pending.length + ' 张参考图' : '添加参考图'}
      </button>
    </div>
  </>;
}
