import { useState } from 'react';
import { Check, Clapperboard, Layers3, Plus } from 'lucide-react';
import { imageRoleLabels, videoRoleLabels } from './domain';
import type { CanvasNode, ImageRole } from './domain';
import { useApi } from './app-runtime';

const roles: ImageRole[] = ['first_frame', 'last_frame', 'character', 'background', 'style'];

export function ReferencePicker({ images, references, limit, onApply, onNew, videos = [], videoReferences = [], videoLimit = 3, onApplyVideos, onNewVideo }: {
  images: CanvasNode[];
  references: CanvasNode[];
  limit: number;
  onApply: (ids: string[]) => void;
  onNew: () => void;
  videos?: CanvasNode[];
  videoReferences?: CanvasNode[];
  videoLimit?: number;
  onApplyVideos?: (ids: string[]) => void;
  onNewVideo?: () => void;
}) {
  const { url } = useApi();
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedVideos, setSelectedVideos] = useState<string[]>([]);
  const linked = new Set(references.map(node => node.id));
  const available = Math.max(0, limit - references.length);
  const pending = selected.filter(id => !linked.has(id) && images.some(node => node.id === id && node.imageId));

  const linkedVideos = new Set(videoReferences.map(node => node.id));
  const availableVideos = Math.max(0, videoLimit - videoReferences.length);
  const pendingVideos = selectedVideos.filter(id => !linkedVideos.has(id) && videos.some(node => node.id === id && node.videoId));
  const hasVideoSupport = Boolean(onApplyVideos);

  function applyAll() {
    if (pending.length) onApply(pending);
    if (pendingVideos.length && onApplyVideos) onApplyVideos(pendingVideos);
  }

  return <>
    <p className="picker-note">
      参考图 {references.length} / {limit} 张{hasVideoSupport ? ` · 参考视频 ${videoReferences.length} / ${videoLimit} 段` : ''} · 新选素材按勾选顺序加入镜头
    </p>
    <div className="picker-groups">
      {hasVideoSupport && <section aria-label="参考视频（V2V）">
        <h3>参考视频（V2V 白模 / 运镜参考）</h3>
        {videos.length > 0 ? <div className="picker-grid">
          {videos.map(node => {
            const index = pendingVideos.indexOf(node.id);
            const used = linkedVideos.has(node.id);
            const checked = used || index !== -1;
            const roleLabel = videoRoleLabels[node.videoRole || 'reference_video'];
            return <label className="picker-tile picker-video-tile" data-selected={checked} key={node.id}>
              <input type="checkbox" checked={checked} disabled={used || !node.videoId || (!checked && pendingVideos.length >= availableVideos)}
                onChange={() => setSelectedVideos(current => checked ? current.filter(id => id !== node.id) : [...current, node.id])}
                aria-label={node.title || roleLabel} />
              <span className="picker-image picker-video">
                {node.videoId ? <img src={url('/api/videos/' + node.videoId + '/poster')} alt="" loading="lazy" /> : <Clapperboard size={22} />}
                {node.videoDuration != null && <span className="picker-duration">{node.videoDuration}s</span>}
                {checked && <span className="picker-check">{used ? <Check size={12} /> : videoReferences.length + index + 1}</span>}
              </span>
              <span className="picker-label">
                <strong title={node.title}>{node.title || roleLabel}</strong>
                {used ? <small>已引用</small> : !node.videoId ? <small>待上传</small> : <small>{roleLabel}</small>}
              </span>
            </label>;
          })}
        </div> : <div className="picker-empty picker-empty-compact"><Clapperboard size={22} /><p>项目里还没有参考视频，可点下方「新建参考视频卡」上传 Blender 白模 MP4/MOV</p></div>}
      </section>}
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
      {!images.length && !hasVideoSupport && <div className="picker-empty"><Layers3 size={28} /><p>项目里还没有参考图</p></div>}
    </div>
    <div className="dialog-footer picker-footer">
      <div className="picker-footer-actions">
        <button type="button" className="secondary-button" disabled={!available} onClick={onNew}><Plus size={15} />新建参考图卡</button>
        {onNewVideo && <button type="button" className="secondary-button" disabled={!availableVideos} onClick={onNewVideo}><Plus size={15} />新建参考视频卡</button>}
      </div>
      <button type="button" className="primary-button" disabled={(!pending.length && !pendingVideos.length) || pending.length > available || pendingVideos.length > availableVideos} onClick={applyAll}>
        {pending.length && pendingVideos.length
          ? `添加 ${pending.length} 图 + ${pendingVideos.length} 视频`
          : pendingVideos.length
            ? `添加 ${pendingVideos.length} 段参考视频`
            : pending.length
              ? `添加 ${pending.length} 张参考图`
              : '添加参考素材'}
      </button>
    </div>
  </>;
}
