import { useState } from 'react';
import { Film, GripVertical } from 'lucide-react';
import type { CanvasNode, Run } from './domain';
import { useApi } from './app-runtime';

export type SequenceClip = { node: CanvasNode; run?: Run; duration: number };

function timecode(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function SequenceTrack({ clips, focused, onFocus, onMove }: {
  clips: SequenceClip[];
  focused: string | null;
  onFocus: (id: string) => void;
  onMove: (source: string, target: string) => void;
}) {
  const { url } = useApi();
  const [drag, setDrag] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const reset = () => { setDrag(null); setTarget(null); };
  let elapsed = 0;

  return <div className="sequence-track" aria-label="拖动镜头调整顺序">
    {clips.map(({ node, run, duration }, index) => {
      const start = elapsed;
      elapsed += duration;
      const dropIndex = clips.findIndex(clip => clip.node.id === drag);
      return <div key={node.id} className="track-segment" style={{ width: 145 + duration * 6 }}>
        <div className="track-time"><span>{timecode(start)}</span><span>{index === clips.length - 1 ? timecode(elapsed) : ''}</span></div>
        <button type="button" draggable={clips.length > 1} aria-pressed={node.id === focused}
          className={'sequence-clip' + (node.id === focused ? ' focused' : '')}
          data-dragging={drag === node.id}
          data-drop={target === node.id && drag !== node.id ? (dropIndex < index ? 'after' : 'before') : undefined}
          onClick={() => onFocus(node.id)}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', node.id);
            setDrag(node.id);
          }}
          onDragOver={event => {
            if (!drag || drag === node.id) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setTarget(node.id);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(null);
          }}
          onDrop={event => {
            if (!drag) return;
            event.preventDefault();
            onMove(drag, node.id);
            reset();
          }}
          onDragEnd={reset}>
          <span className={'clip-image landscape-' + (index % 3)}>
            {run?.posterUrl ? <img src={url(run.posterUrl)} alt="" draggable={false} /> : run?.assetUrl ? <Film size={20} /> : <span className="clip-placeholder" />}
          </span>
          <span className="clip-content">
            <span className="clip-number">{String(index + 1).padStart(2, '0')}<small>{duration}s</small></span>
            <strong title={node.title}>{node.title || '未命名镜头'}</strong>
            <small className={run ? '' : 'clip-missing'}>{run ? 'v' + run.version + (run.mode === 'demo' ? ' · 演示' : ' · 已选用') : '缺少成片'}</small>
          </span>
          {clips.length > 1 && <GripVertical size={13} className="clip-grip" />}
        </button>
      </div>;
    })}
    {!clips.length && <p className="empty-copy">添加镜头，用顺序线连接你的故事。</p>}
  </div>;
}
