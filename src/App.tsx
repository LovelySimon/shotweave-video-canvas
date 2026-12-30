import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { applyNodeChanges, ReactFlow, Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlowProvider, useReactFlow } from '@xyflow/react';
import type { Connection, Node, NodeChange, NodeProps, ReactFlowProps } from '@xyflow/react';
import { ArrowDownToLine, ArrowLeft, ArrowLeftRight, ArrowRight, Check, ChevronDown, CircleHelp, Clapperboard, Copy, Download, Film, FolderOpen, Layers3, Link2, LoaderCircle, Maximize, MoreHorizontal, MousePointer2, Play, Plus, Redo2, RefreshCw, Save, Scissors, Settings2, Sparkles, StickyNote, Text, Trash2, Undo2, Upload, Video, X } from 'lucide-react';
import { appendImageReferences, appendVideoReferences, clone, copyNodes, edgeError, estimateSceneCost, finalPrompt, findPricingTier, formatMoney, id, imageReferences, imageRoleLabels, labels, moveSequenceClip, removeNodes, resolutionPixelSpec, resolutionTag, sceneAspectRatio, sceneDuration, sceneModel, seedGraph, sequences, stable, terminal, videoReferences, videoRoleLabels } from './domain';
import type { CanvasEdge, CanvasNode, Config, FilmExport, Graph, ImageRole, ModelOption, ModelsCatalog, ProjectDeletion, ReferenceImage, ReferenceVideo, Kind, Project, ProjectSummary, Run, SceneModel, VideoRole } from './domain';
import { ApiError, standaloneApi } from './api';
import type { Draft, Pending } from './api';
import { ApiContext, useApi } from './app-runtime';
import { ImeInput, ImeTextarea } from './ImeTextField';
import { ReferencePicker } from './ReferencePicker';
import { SequenceTrack } from './SequenceTrack';
import type { SequenceClip } from './SequenceTrack';
import { CanvasAssistant } from './CanvasAssistant';
import { Dialog } from './Dialog';
import { DeleteProjectDialog } from './DeleteProjectDialog';

type FlowNode = Node<{ item: CanvasNode }, Kind>;
const DEFAULT_PARAMETERS = { model: 'minimax-h3-2K', resolution: '2K', duration: 10, ratio: '16:9' };
const DEFAULT_MODEL_OPTIONS: ModelOption[] = [
  { model: 'minimax-h3-2K', displayName: 'MiniMax H3-2K', resolution: '2K', label: 'minimax-h3-2K · 2K', protocol: 'minimax_h3', resolutions: ['2K'], durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], supportsReferenceVideo: true, maxReferenceVideos: 3, pricing: { currency: '¥', unit: 'second', tiers: { '2K': { standard: 0.1 } } } },
  { model: 'H3-768P', displayName: 'MiniMax H3-768P', resolution: '768P', label: 'H3-768P · 768P', protocol: 'minimax_h3', resolutions: ['768P'], durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], supportsReferenceVideo: true, maxReferenceVideos: 3, pricing: { currency: '¥', unit: 'second', tiers: { '768P': { standard: 0.06 } } } },
];
type Editor = { graph: Graph; runs: Run[]; config: Config | null; modelOptions: ModelOption[]; patch: (nodeId: string, key: 'title' | 'prompt', value: string) => void; setDuration: (nodeId: string, duration: number) => void; setModel: (nodeId: string, model: SceneModel) => void; setResolution: (nodeId: string, resolution: string) => void; setAspectRatio: (nodeId: string, ratio: string) => void; focus: (nodeId: string) => void; generate: (ids: string[]) => void; toggle: (nodeId: string) => void; uploadImage: (nodeId: string, file?: File) => void; imageBusy: string | null; uploadVideo: (nodeId: string, file?: File) => void; videoBusy: string | null; extractLastFrame: (sceneId: string, run: Run) => void; lastFrameBusy: string | null; pickReferences: (sceneId: string) => void; setImageRole: (nodeId: string, role: ImageRole) => void; setVideoRole: (nodeId: string, role: VideoRole) => void; setKeepAudio: (nodeId: string, keepAudio: boolean) => void };
const EditorContext = createContext<Editor | null>(null);
function useEditor() { return useContext(EditorContext)!; }
function IconButton({ title, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) { return <button type="button" className="icon-button" title={title} aria-label={title} {...props}>{children}</button>; }
function Status({ run }: { run?: Run }) { return <span className={`status status-${run?.status || 'draft'}`}>{run && !terminal.has(run.status) && <LoaderCircle size={11} className="spin" />}{run ? labels[run.status] || run.status : '草稿'}</span>; }

function SceneNode({ data, selected }: NodeProps<FlowNode>) {
  const { url } = useApi();
  const { graph, runs, config, modelOptions, patch, setDuration, setModel, setResolution, setAspectRatio, focus, generate, toggle, extractLastFrame, lastFrameBusy, pickReferences } = useEditor(), node = data.item;
  const parameters = config?.parameters || DEFAULT_PARAMETERS;
  const modelInfo = sceneModel(node, parameters.model, parameters.resolution, modelOptions);
  const spec = modelInfo.spec;
  const minDur = config?.durationRange?.min ?? 5, maxDur = config?.durationRange?.max ?? 15;
  const durationOptions = spec?.durations?.length ? spec.durations : Array.from({ length: maxDur - minDur + 1 }, (_, idx) => minDur + idx);
  const resolutionOptions = spec?.resolutions?.length ? spec.resolutions : [modelInfo.resolution];
  const ratioOptions = spec?.aspectRatios?.length ? spec.aspectRatios : [];
  const duration = sceneDuration(node, parameters.duration, minDur, maxDur, spec?.durations);
  const ratio = sceneAspectRatio(node, parameters.ratio, spec?.aspectRatios);
  const references = imageReferences(graph, node.id);
  const vRefs = videoReferences(graph, node.id);
  const videoDurations = vRefs.map(n => n.videoDuration || 0).filter(d => d > 0);
  const cost = estimateSceneCost(spec, modelInfo.resolution, duration, vRefs.length ? videoDurations : undefined);
  const pixelSpec = resolutionPixelSpec(modelInfo.resolution, ratio);
  const selectorModels = modelOptions.some(opt => opt.model === modelInfo.model)
    ? modelOptions
    : [{ model: modelInfo.model, resolution: modelInfo.resolution, label: `${modelInfo.model} · ${modelInfo.resolution}` }, ...modelOptions];
  const versions = runs.filter(r => r.sceneId === node.id), latest = versions[0];
  const chosen = versions.find(r => r.id === graph.selectedVersions[node.id]);
  const running = versions.some(r => !terminal.has(r.status));
  const changed = latest && (
    latest.snapshot.finalPrompt !== finalPrompt(graph, node.id)
    || latest.snapshot.payload.model !== modelInfo.model
    || latest.snapshot.payload.resolution !== modelInfo.resolution
    || latest.snapshot.payload.duration !== duration
    || stable((latest.snapshot.references || []).map(r => r.id)) !== stable(references.map(n => n.imageId || null))
    || stable((latest.snapshot.videoReferences || []).map(v => ({ id: v.id, keepAudio: v.keepAudio, role: v.role }))) !== stable(vRefs.map(n => ({ id: n.videoId || null, keepAudio: !!n.keepAudio, role: n.videoRole || 'reference_video' })))
  );
  const index = sequences(graph).flat().findIndex(n => n.id === node.id);
  return <article className={`canvas-node scene-node ${selected ? 'is-selected' : ''}`} aria-label={`镜头 ${node.title}`} onClick={() => focus(node.id)}>
    <Handle type="target" position={Position.Top} id="text" className="text-handle" aria-label="共享文本输入" />
    <Handle type="target" position={Position.Top} id="image" className="image-handle image-input" aria-label="参考图输入" />
    <Handle type="target" position={Position.Top} id="video" className="video-handle video-input" aria-label="参考视频输入" />
    <Handle type="target" position={Position.Left} id="sequence" className="sequence-handle" aria-label="前一个镜头" />
    <Handle type="source" position={Position.Right} id="sequence" className="sequence-handle" aria-label="下一个镜头" />
    <header className="node-header"><div className="node-index"><label className="node-select nodrag nopan" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!selected} aria-label={`选择镜头 ${node.title}`} onChange={() => toggle(node.id)} /></label><Film size={13} /><span>SHOT {String(index + 1).padStart(2, '0')}</span></div><Status run={latest} /></header>
    <ImeInput className="node-title nodrag nopan" aria-label="镜头标题" value={node.title} maxLength={120} onValueChange={value => patch(node.id, 'title', value)} />
    <div className={`scene-preview landscape-${index % 3} nodrag nopan`}>
      {chosen?.assetUrl ? <><video src={url(chosen.assetUrl)} poster={chosen.posterUrl ? url(chosen.posterUrl) : undefined} controls preload="metadata" aria-label={`${node.title} 视频预览`} /><span className="preview-version">v{chosen.version}{chosen.mode === 'demo' ? ' / 本地示意' : ''}</span></> : <><div className="landscape-sun" /><div className="landscape-hill" /><div className="preview-empty"><Clapperboard size={22} strokeWidth={1.2} /><span>生成后在此预览</span></div></>}
    </div>
    <div className="node-editor"><label htmlFor={`prompt-${node.id}`}>镜头提示词 <span>PROMPT</span></label><ImeTextarea id={`prompt-${node.id}`} className="nodrag nopan nowheel" value={node.prompt} placeholder="描述主体、动作、场景和运镜…" maxLength={12000} onValueChange={value => patch(node.id, 'prompt', value)} />
      <div className="scene-references nodrag nopan">
        <div className="scene-reference-actions">
          <button type="button" className="node-reference-button" aria-label={'为' + (node.title || '镜头') + '选择参考素材'} onClick={event => { event.stopPropagation(); pickReferences(node.id); }}>
            <Plus size={13} />添加参考{(references.length + vRefs.length) > 0 && <span>{references.length + vRefs.length}</span>}
          </button>
          {chosen?.assetUrl && <button type="button" className="node-lastframe-button" disabled={!!lastFrameBusy} title="截取当前成片的最后一帧作为图片卡，并自动连到下一个镜头（无下镜则新建）" aria-label={'截取' + (node.title || '镜头') + '尾帧给下一镜头'} onClick={event => { event.stopPropagation(); extractLastFrame(node.id, chosen); }}>
            {lastFrameBusy === node.id ? <LoaderCircle size={12} className="spin" /> : <Scissors size={12} />}{lastFrameBusy === node.id ? '截帧中' : '截尾帧给下镜'}
          </button>}
        </div>
        {references.length > 0 && <div className="scene-image-strip" aria-label="已引用参考图">{references.map((n, i) => <span key={n.id} title={String(i + 1) + ' · ' + imageRoleLabels[n.imageRole || 'character'] + ' · ' + n.title}>{n.imageId ? <img src={url('/api/images/' + n.imageId)} alt={n.title} draggable={false} /> : <span>待上传</span>}<small>{imageRoleLabels[n.imageRole || 'character']}</small></span>)}</div>}
        {vRefs.length > 0 && <div className="scene-video-strip" aria-label="已引用参考视频">{vRefs.map((n, i) => <span key={n.id} title={`Video ${i + 1} · ${videoRoleLabels[n.videoRole || 'reference_video']} · ${n.title}`}>{n.videoId ? <img src={url('/api/videos/' + n.videoId + '/poster')} alt={n.title} draggable={false} /> : <Video size={14} />}<small>V{i + 1}{n.videoDuration ? ` · ${n.videoDuration}s` : ''}</small></span>)}</div>}
      </div>
      <div className="node-parameters"><select className="nodrag nopan node-model-select" aria-label="镜头模型" value={modelInfo.model} onClick={e => e.stopPropagation()} onChange={e => setModel(node.id, e.target.value as SceneModel)}>{selectorModels.map(opt => <option key={opt.model} value={opt.model}>{opt.model}</option>)}</select>{resolutionOptions.length > 1 ? <select className="nodrag nopan" aria-label="镜头分辨率" value={modelInfo.resolution} onClick={e => e.stopPropagation()} onChange={e => setResolution(node.id, e.target.value)}>{resolutionOptions.map(res => <option key={res} value={res}>{res}</option>)}</select> : <span title={pixelSpec}>{modelInfo.resolution}</span>}<select className="nodrag nopan" aria-label="镜头时长" value={duration} onClick={e => e.stopPropagation()} onChange={e => setDuration(node.id, Number(e.target.value))}>{durationOptions.map(d => <option key={d} value={d}>{d}s</option>)}</select>{ratioOptions.length > 1 ? <select className="nodrag nopan" aria-label="镜头画幅" value={ratio} onClick={e => e.stopPropagation()} onChange={e => setAspectRatio(node.id, e.target.value)}>{ratioOptions.map(ar => <option key={ar} value={ar}>{ar}</option>)}</select> : <span>{ratio}</span>}{cost && <span className="node-price-pill" title={`${modelInfo.resolution} · ${pixelSpec} · ${cost.formattedUnit}`}>{cost.unit === 'job' ? cost.formattedUnit : `约 ${cost.formattedTotal}`}</span>}</div>
      {latest?.progress != null && !terminal.has(latest.status) && <div className="run-progress" role="progressbar" aria-label="生成进度" aria-valuenow={latest.progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${latest.progress}%` }} /></div>}
      <div className="node-bottom"><span className={changed ? 'input-changed' : ''}>{changed ? '输入已更新 · 旧版本保留' : versions.length ? `${versions.length} 个版本` : '尚未生成'}</span><button className="node-generate nodrag" disabled={!node.prompt.trim() || running} onClick={e => { e.stopPropagation(); generate([node.id]); }}>{running ? <LoaderCircle size={13} className="spin" /> : <Play size={12} fill="currentColor" />}{running ? '处理中' : versions.length ? '新版本' : '生成'}</button></div>
    </div>
  </article>;
}
function TextNode({ data, selected }: NodeProps<FlowNode>) {
  const { patch, focus, toggle } = useEditor(), node = data.item, note = node.kind === 'note';
  return <article className={`canvas-node ${note ? 'note-node' : 'text-node'} ${selected ? 'is-selected' : ''}`} onClick={() => focus(node.id)} aria-label={`${note ? '备注' : '共享文本'} ${node.title}`}>
    {!note && <Handle type="source" position={Position.Bottom} id="text" className="text-handle" aria-label="引用到镜头" />}
    <header className="node-header"><div className="node-index"><label className="node-select nodrag nopan" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!selected} aria-label={`选择节点 ${node.title}`} onChange={() => toggle(node.id)} /></label>{note ? <StickyNote size={13} /> : <Text size={13} />}<span>{note ? 'DIRECTOR’S NOTE' : 'SHARED CONTEXT'}</span></div>{note && <span className="note-hint">不参与生成</span>}</header>
    <ImeInput className="node-title nodrag nopan" aria-label={note ? '备注标题' : '共享文本标题'} value={node.title} maxLength={120} onValueChange={value => patch(node.id, 'title', value)} />
    <ImeTextarea className="nodrag nopan nowheel" aria-label={note ? '备注内容' : '共享文本内容'} placeholder={note ? '记下你的创作想法…' : '写下角色、风格或场景设定，再连接到镜头…'} value={node.prompt} maxLength={12000} onValueChange={value => patch(node.id, 'prompt', value)} />
    {!note && <footer>从下方蓝色端口连接到镜头顶部</footer>}
  </article>;
}
function ImageNode({ data, selected }: NodeProps<FlowNode>) {
  const { url } = useApi();
  const { patch, focus, toggle, uploadImage, imageBusy, setImageRole } = useEditor(), node = data.item;
  const input = useRef<HTMLInputElement>(null), [missing, setMissing] = useState(false);
  useEffect(() => setMissing(false), [node.imageId]);
  return <article className={`canvas-node image-node ${selected ? 'is-selected' : ''}`} aria-label={`参考图 ${node.title}`} onClick={() => focus(node.id)}>
    <Handle type="source" position={Position.Bottom} id="image" className="image-handle" aria-label="引用图片到镜头" />
    <header className="node-header"><div className="node-index"><label className="node-select nodrag nopan" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!selected} aria-label={`选择节点 ${node.title}`} onChange={() => toggle(node.id)} /></label><Layers3 size={13} /><span>VISUAL REFERENCE</span></div><span className="image-role-badge">{imageRoleLabels[node.imageRole || 'character']}</span></header>
    <ImeInput className="node-title nodrag nopan" aria-label="参考图标题" value={node.title} maxLength={120} onValueChange={value => patch(node.id, 'title', value)} />
    <div className="reference-preview">{node.imageId && !missing ? <img src={url(`/api/images/${node.imageId}`)} alt={node.title} draggable={false} onError={() => setMissing(true)} /> : <div className="reference-empty"><Layers3 size={28} strokeWidth={1} /><span>{missing ? '图片缺失，请重新上传' : '添加人物画像或场景背景'}</span></div>}</div>
    <div className="image-node-fields nodrag nopan"><label>参考用途<select aria-label="参考图用途" value={node.imageRole || 'character'} onChange={e => setImageRole(node.id, e.target.value as ImageRole)}>{Object.entries(imageRoleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="上传参考图文件" onChange={e => { uploadImage(node.id, e.target.files?.[0]); e.target.value = ''; }} /><button className="secondary-button" disabled={!!imageBusy} onClick={e => { e.stopPropagation(); input.current?.click(); }}>{imageBusy === node.id ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}{imageBusy === node.id ? '上传中' : node.imageId ? '更换图片' : '上传图片'}</button>
    <ImeTextarea aria-label="参考图说明" placeholder="例如：保持人物发型与服装，背景只参考空间布局…" maxLength={12000} value={node.prompt} onValueChange={value => patch(node.id, 'prompt', value)} /><p>PNG / JPEG / WebP · 每张 ≤ 2 MB<br />紫色端口连接镜头的参考图输入</p></div>
  </article>;
}
function VideoNode({ data, selected }: NodeProps<FlowNode>) {
  const { url } = useApi();
  const { patch, focus, toggle, uploadVideo, videoBusy, setVideoRole, setKeepAudio } = useEditor(), node = data.item;
  const input = useRef<HTMLInputElement>(null), [missing, setMissing] = useState(false);
  useEffect(() => setMissing(false), [node.videoId]);
  const role = node.videoRole || 'reference_video';
  return <article className={`canvas-node video-node ${selected ? 'is-selected' : ''}`} aria-label={`参考视频 ${node.title}`} onClick={() => focus(node.id)}>
    <Handle type="source" position={Position.Bottom} id="video" className="video-handle" aria-label="引用视频到镜头" />
    <header className="node-header"><div className="node-index"><label className="node-select nodrag nopan" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!selected} aria-label={`选择节点 ${node.title}`} onChange={() => toggle(node.id)} /></label><Video size={13} /><span>VIDEO REFERENCE</span></div><span className="video-role-badge">{videoRoleLabels[role]}{node.videoDuration ? ` · ${node.videoDuration}s` : ''}</span></header>
    <ImeInput className="node-title nodrag nopan" aria-label="参考视频标题" value={node.title} maxLength={120} onValueChange={value => patch(node.id, 'title', value)} />
    <div className="reference-preview video-reference-preview nodrag nopan">{node.videoId && !missing ? <video src={url(`/api/videos/${node.videoId}`)} poster={url(`/api/videos/${node.videoId}/poster`)} controls muted preload="metadata" aria-label={`${node.title} 参考视频预览`} onError={() => setMissing(true)} /> : <div className="reference-empty video-reference-empty"><Video size={28} strokeWidth={1.1} /><span>{missing ? '视频缺失，请重新上传' : '上传 Blender 白模 / 运镜参考 MP4'}</span></div>}</div>
    <div className="video-node-fields nodrag nopan">
      <label>视频用途<select aria-label="参考视频用途" value={role} onChange={e => setVideoRole(node.id, e.target.value as VideoRole)}>{Object.entries(videoRoleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="video-audio-toggle"><input type="checkbox" checked={!!node.keepAudio} onChange={e => setKeepAudio(node.id, e.target.checked)} /><span>保留参考视频原声（白模建议关闭）</span></label>
      <input ref={input} type="file" hidden accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="上传参考视频文件" onChange={e => { uploadVideo(node.id, e.target.files?.[0]); e.target.value = ''; }} />
      <button className="secondary-button" disabled={!!videoBusy} onClick={e => { e.stopPropagation(); input.current?.click(); }}>{videoBusy === node.id ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}{videoBusy === node.id ? '上传解析中' : node.videoId ? '更换视频' : '上传 MP4 / MOV'}</button>
      <ImeTextarea aria-label="参考视频说明" placeholder="例如：严格沿用 Video 1 的推拉运镜与空间透视，将白模替换为写实雨夜街景…" maxLength={12000} value={node.prompt} onValueChange={value => patch(node.id, 'prompt', value)} />
      <p>MP4 / MOV · 单段 ≤ 50 MB · MiniMax-H3 需 2–15 秒<br />琥珀色端口连接镜头的参考视频输入（V2V）</p>
    </div>
  </article>;
}
const sameCard = (a: NodeProps<FlowNode>, b: NodeProps<FlowNode>) => a.data === b.data && a.selected === b.selected && a.isConnectable === b.isConnectable;
const nodeTypes = { scene: memo(SceneNode, sameCard), text: memo(TextNode, sameCard), note: memo(TextNode, sameCard), image: memo(ImageNode, sameCard), video: memo(VideoNode, sameCard) };

// Pointer movement stays local to the canvas. Persist one graph edit on release,
// rather than cloning, serializing and writing the entire project on every frame.
function InteractiveCanvas({ nodes = [], onNodesChange, onNodeDragStop, ...props }: ReactFlowProps<FlowNode>) {
  const [liveNodes, setLiveNodes] = useState(nodes);
  const dragging = useRef(new Set<string>());
  useEffect(() => {
    setLiveNodes(previous => {
      const moving = new Map(previous.filter(n => dragging.current.has(n.id)).map(n => [n.id, n]));
      return nodes.map(n => moving.has(n.id) ? { ...n, position: moving.get(n.id)!.position, dragging: true } : n);
    });
  }, [nodes]);
  const updateNodes = useCallback((changes: NodeChange<FlowNode>[]) => {
    setLiveNodes(previous => applyNodeChanges(changes, previous));
    const selection = changes.filter(c => c.type === 'select');
    if (selection.length) onNodesChange?.(selection);
  }, [onNodesChange]);
  // Local state owns pointer geometry only. Always render the latest graph data:
  // copying node props through an effect can briefly replay the previous input.
  const localById = new Map(liveNodes.map(node => [node.id, node]));
  const renderedNodes = nodes.map(node => {
    const local = localById.get(node.id);
    return local ? { ...local, ...node, position: dragging.current.has(node.id) ? local.position : node.position, measured: local.measured, dragging: local.dragging } : node;
  });
  return <ReactFlow<FlowNode> {...props} nodes={renderedNodes} onNodesChange={updateNodes}
    onNodeDragStart={(_, node, moved) => { dragging.current = new Set([node.id, ...moved.map(n => n.id)]); }}
    onNodeDragStop={(event, node, moved) => { dragging.current.clear(); onNodeDragStop?.(event, node, moved); }} />;
}

export function App({ api = standaloneApi, embedded = false }: { api?: typeof standaloneApi; embedded?: boolean }) {
  return <ApiContext.Provider value={api}><ReactFlowProvider><Workspace embedded={embedded} /></ReactFlowProvider></ApiContext.Provider>;
}
function Workspace({ embedded }: { embedded: boolean }) {
  const flow = useReactFlow<FlowNode>();
  const { url, draftKey, get, mutate, uploadBinary, pendingRequests, discardProject, putLocal, readLocal, storageNamespace } = useApi();
  const workspace = useRef<HTMLDivElement>(null), flowStage = useRef<HTMLElement>(null), editorLayout = useRef<HTMLElement>(null);
  const DEFAULT_ASSISTANT_WIDTH = 372, MIN_ASSISTANT_WIDTH = 300;
  const assistantWidthKey = `${storageNamespace}assistant-width`;
  const [assistantWidth, setAssistantWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(`${storageNamespace}assistant-width`));
      return Number.isFinite(saved) && saved >= MIN_ASSISTANT_WIDTH && saved <= 900 ? Math.round(saved) : DEFAULT_ASSISTANT_WIDTH;
    } catch { return DEFAULT_ASSISTANT_WIDTH; }
  });
  const [resizingAssistant, setResizingAssistant] = useState(false);
  const [config, setConfig] = useState<Config | null>(null), [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [modelsCatalog, setModelsCatalog] = useState<ModelsCatalog | null>(null), [modelsLoading, setModelsLoading] = useState(false);
  const [project, setProject] = useState<Project | null>(null), [graph, setGraph] = useState<Graph | null>(null), [runs, setRuns] = useState<Run[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set()), [focused, setFocused] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState('saved'), [toast, setToast] = useState(''), [bootError, setBootError] = useState(''), [online, setOnline] = useState(true);
  const [pending, setPending] = useState<Pending[]>([]), [busy, setBusy] = useState(false), [generateIds, setGenerateIds] = useState<string[] | null>(null);
  const [showSettings, setShowSettings] = useState(false), [showHelp, setShowHelp] = useState(false), [showProjects, setShowProjects] = useState(false), [showTasks, setShowTasks] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null), [deleteError, setDeleteError] = useState('');
  const [recoverRun, setRecoverRun] = useState<Run | null>(null), [recoverTaskId, setRecoverTaskId] = useState('');
  const [preview, setPreview] = useState<SequenceClip[] | null>(null), [previewIndex, setPreviewIndex] = useState(0);
  const [referenceScene, setReferenceScene] = useState<string | null>(null);
  const [exports, setExports] = useState<FilmExport[]>([]), [showExports, setShowExports] = useState(false);
  const graphRef = useRef<Graph | null>(null), projectRef = useRef<Project | null>(null), revision = useRef(1), savedHash = useRef(''), blocked = useRef(false);
  const past = useRef<Graph[]>([]), future = useRef<Graph[]>([]), editGroup = useRef({ key: '', at: 0 });
  const saving = useRef<Promise<void> | null>(null), fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true), polling = useRef(false);
  const commandBusy = useRef(false);
  const assistantSync = useRef<Promise<void> | null>(null);
  const [imageBusy, setImageBusy] = useState<string | null>(null);
  const [videoBusy, setVideoBusy] = useState<string | null>(null);
  const [lastFrameBusy, setLastFrameBusy] = useState<string | null>(null);
  const notify = useCallback((message: string) => setToast(message), []);
  const syncPending = () => { try { setPending(pendingRequests()); } catch { notify('浏览器本地存储不可用，请先导出草稿。'); } };
  function openProjects() {
    setDeleteTarget(null); setDeleteError(''); setShowProjects(true);
    void get<ProjectSummary[]>('/api/projects').then(setProjects).catch(() => notify('项目列表暂时不可用'));
  }
  function forgetDeletedProject(projectId: string) {
    discardProject(projectId);
    setProjects(current => current.filter(item => item.id !== projectId));
    if (projectRef.current?.id === projectId) {
      projectRef.current = null; graphRef.current = null; revision.current = 1; savedHash.current = '';
      blocked.current = false; past.current = []; future.current = [];
      setProject(null); setGraph(null); setRuns([]); setExports([]); setSelected(new Set());
      setFocused(null); setReferenceScene(null); setPreview(null); setShowExports(false);
      setShowTasks(false); setShowAssistant(false); setGenerateIds(null); setRecoverRun(null); setRecoverTaskId('');
      setSaveStatus('saved');
    }
    setDeleteTarget(null); setDeleteError('');
  }
  async function completeProjectDeletion(projectId: string, message: string) {
    forgetDeletedProject(projectId);
    try { setProjects(await get<ProjectSummary[]>('/api/projects')); } catch { /* keep the locally filtered list */ }
    setShowProjects(false);
    notify(message);
  }
  async function deleteProject(target: ProjectSummary) {
    if (commandBusy.current) return;
    commandBusy.current = true; setBusy(true); setDeleteError('');
    try {
      let latestRevision = target.revision;
      if (projectRef.current?.id === target.id) {
        await save();
        latestRevision = (await get<Project>(`/api/projects/${target.id}`)).revision;
      }
      const requestId = id();
      await mutate<ProjectDeletion>({
        requestId, path: `/api/projects/${target.id}`, method: 'DELETE', label: '删除项目',
        projectId: target.id, body: { requestId, revision: latestRevision },
      });
      await completeProjectDeletion(target.id, `已删除项目「${target.title}」及其本地素材。`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        await completeProjectDeletion(target.id, '项目已不存在，已清理本地列表和草稿。');
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        try {
          const latest = await get<ProjectSummary[]>('/api/projects');
          setProjects(latest);
          const refreshed = latest.find(item => item.id === target.id);
          if (!refreshed) {
            forgetDeletedProject(target.id);
            notify('项目已不存在，已清理本地列表和草稿。');
            return;
          }
          setDeleteTarget(refreshed);
        } catch { /* show the original conflict reason */ }
      }
      setDeleteError((error as Error).message || '删除项目失败');
    } finally {
      commandBusy.current = false; setBusy(false); syncPending();
    }
  }

  const refreshModels = useCallback(async (force = false) => {
    setModelsLoading(true);
    try {
      const catalog = await get<ModelsCatalog>(force ? '/api/models?refresh=1' : '/api/models');
      if (mounted.current) setModelsCatalog(catalog);
      if (force) {
        if (catalog.error) notify(`拉取模型列表异常：${catalog.error}`);
        else notify(`已拉取 ${catalog.models.length} 个可用视频模型`);
      }
    } catch {
      if (force) notify('暂时无法拉取模型列表，请检查后端连接');
    } finally {
      if (mounted.current) setModelsLoading(false);
    }
  }, [get, notify]);

  const connectService = useCallback(async () => {
    try {
      const [config, projects] = await Promise.all([get<Config>('/api/config'), get<ProjectSummary[]>('/api/projects')]);
      if (!mounted.current) return;
      setConfig(config); setProjects(projects); setBootError(''); void refreshModels(false);
    } catch (error) {
      if (mounted.current) setBootError(embedded && error instanceof ApiError
        ? error.message
        : '无法连接本地服务，请先启动后端，然后重新连接。');
    }
  }, [embedded, get, refreshModels]);
  useEffect(() => {
    mounted.current = true;
    void connectService();
    syncPending();
    return () => { mounted.current = false; };
  }, [connectService]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 6000); return () => clearTimeout(timer); }, [toast]);

  const clampAssistantWidth = useCallback((raw: number) => {
    const layoutWidth = editorLayout.current?.getBoundingClientRect().width || window.innerWidth || 1280;
    const railWidth = layoutWidth <= 1120 ? 60 : 68;
    const minCanvas = layoutWidth <= 1120 ? 220 : 260;
    const maxWidth = Math.max(MIN_ASSISTANT_WIDTH, Math.min(860, Math.floor(layoutWidth - railWidth - 8 - minCanvas)));
    return Math.max(MIN_ASSISTANT_WIDTH, Math.min(maxWidth, Math.round(raw)));
  }, []);

  const persistAssistantWidth = useCallback((next: number) => {
    const clamped = clampAssistantWidth(next);
    setAssistantWidth(clamped);
    try { localStorage.setItem(assistantWidthKey, String(clamped)); } catch { /* ignore storage quota errors */ }
  }, [assistantWidthKey, clampAssistantWidth]);

  useEffect(() => {
    if (!showAssistant) return;
    const onResize = () => setAssistantWidth(current => clampAssistantWidth(current));
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [showAssistant, clampAssistantWidth]);

  const startAssistantResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const layout = editorLayout.current;
    if (!layout) return;
    setResizingAssistant(true);
    let latest = assistantWidth;
    const updateFromClientX = (clientX: number) => {
      const rect = layout.getBoundingClientRect();
      latest = clampAssistantWidth(rect.right - clientX);
      setAssistantWidth(latest);
    };
    const onMove = (moveEvent: PointerEvent) => { updateFromClientX(moveEvent.clientX); };
    const finish = () => {
      setResizingAssistant(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try { localStorage.setItem(assistantWidthKey, String(latest)); } catch { /* ignore */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, [assistantWidth, assistantWidthKey, clampAssistantWidth]);

  const onAssistantResizerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 24;
    if (event.key === 'ArrowLeft') { event.preventDefault(); persistAssistantWidth(assistantWidth + step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); persistAssistantWidth(assistantWidth - step); }
    else if (event.key === 'Home' || event.key === '0') { event.preventDefault(); persistAssistantWidth(DEFAULT_ASSISTANT_WIDTH); }
  }, [assistantWidth, persistAssistantWidth]);

  const refreshRuns = useCallback(async (projectId: string) => {
    const result = await get<Run[]>(`/api/runs?projectId=${encodeURIComponent(projectId)}`);
    if (projectRef.current?.id === projectId) { setRuns(previous => stable(previous) === stable(result) ? previous : result); setOnline(true); }
  }, [get]);
  useEffect(() => {
    if (!project) return;
    const check = async () => { if (polling.current) return; polling.current = true; try { await refreshRuns(project.id); } catch { setOnline(false); } finally { polling.current = false; } };
    void check(); const interval = setInterval(check, 1800); return () => clearInterval(interval);
  }, [project?.id, refreshRuns]);

  const refreshExports = useCallback(async (projectId: string) => {
    const result = await get<FilmExport[]>('/api/exports?projectId=' + encodeURIComponent(projectId));
    if (projectRef.current?.id === projectId) setExports(previous => stable(previous) === stable(result) ? previous : result);
  }, [get]);
  useEffect(() => {
    if (!project) return;
    let inFlight = false;
    const check = async () => {
      if (inFlight) return;
      inFlight = true;
      try { await refreshExports(project.id); } catch { /* The next poll retries the read. */ }
      finally { inFlight = false; }
    };
    void check();
    const interval = setInterval(check, 1800);
    return () => clearInterval(interval);
  }, [project?.id, refreshExports]);

  function keepDraft(next: Graph) {
    if (!projectRef.current) return;
    try { putLocal(draftKey(projectRef.current.id), { graph: next, revision: revision.current }); }
    catch (error) { notify((error as Error).message); setSaveStatus('error'); }
  }
  function change(next: Graph | ((old: Graph) => Graph), options: { history?: boolean; group?: string } = {}) {
    const old = graphRef.current; if (!old) return;
    const result = typeof next === 'function' ? next(clone(old)) : next;
    if (stable(old) === stable(result)) return;
    const coalesce = options.group && editGroup.current.key === options.group && Date.now() - editGroup.current.at < 900;
    if (options.history !== false && !coalesce) { past.current = [...past.current.slice(-49), clone(old)]; future.current = []; }
    editGroup.current = { key: options.group || '', at: Date.now() };
    graphRef.current = result; setGraph(result); keepDraft(result); if (!blocked.current) setSaveStatus('dirty');
  }
  function patch(nodeId: string, key: 'title' | 'prompt', value: string) { change(g => { const n = g.nodes.find(n => n.id === nodeId); if (n) n[key] = value; return g; }, { group: `${nodeId}:${key}` }); }
  function setDuration(nodeId: string, duration: number) {
    const clamped = Math.max(1, Math.min(60, Math.round(duration)));
    change(g => {
      const n = g.nodes.find(n => n.id === nodeId && n.kind === 'scene');
      if (!n) return g;
      n.duration = clamped;
      if (n.model === 'minimax-h3-job-a') n.resolution = clamped >= 20 ? '672p' : '768p';
      return g;
    });
  }
  function setModel(nodeId: string, model: SceneModel) {
    if (!model) return;
    const activeOptions = modelsCatalog?.models?.length ? modelsCatalog.models : (config?.modelOptions || DEFAULT_MODEL_OPTIONS);
    const spec = activeOptions.find(item => item.model === model);
    change(g => {
      const n = g.nodes.find(n => n.id === nodeId && n.kind === 'scene');
      if (!n) return g;
      n.model = model;
      if (spec) {
        const resList = spec.resolutions?.length ? spec.resolutions : [spec.resolution];
        if (!n.resolution || !resList.includes(n.resolution)) n.resolution = spec.resolution;
        if (spec.durations?.length) {
          const curDur = n.duration ?? config?.parameters.duration ?? 10;
          if (!spec.durations.includes(curDur)) {
            n.duration = spec.durations.reduce((best, item) => Math.abs(item - curDur) < Math.abs(best - curDur) ? item : best, spec.durations[0]);
          }
        }
        if (spec.aspectRatios?.length) {
          const curAr = n.aspectRatio || config?.parameters.ratio || '16:9';
          if (!spec.aspectRatios.includes(curAr)) n.aspectRatio = spec.aspectRatios.includes('16:9') ? '16:9' : spec.aspectRatios[0];
        } else {
          n.aspectRatio = null;
        }
      }
      return g;
    });
  }
  function setResolution(nodeId: string, resolution: string) {
    change(g => {
      const n = g.nodes.find(n => n.id === nodeId && n.kind === 'scene');
      if (!n) return g;
      n.resolution = resolution;
      if (n.model === 'minimax-h3-job-a') {
        const cur = n.duration ?? config?.parameters.duration ?? 10;
        if (resolution === '672p' && cur < 20) n.duration = 20;
        if (resolution === '768p' && cur >= 20) n.duration = 10;
      }
      return g;
    });
  }
  function setAspectRatio(nodeId: string, ratio: string) {
    change(g => { const n = g.nodes.find(n => n.id === nodeId && n.kind === 'scene'); if (n) n.aspectRatio = ratio; return g; });
  }
  function setImageRole(nodeId: string, role: ImageRole) { change(g => { const n = g.nodes.find(n => n.id === nodeId && n.kind === 'image'); if (n) n.imageRole = role; return g; }); }
  function setVideoRole(nodeId: string, role: VideoRole) { change(g => { const n = g.nodes.find(n => n.id === nodeId && n.kind === 'video'); if (n) n.videoRole = role; return g; }); }
  function setKeepAudio(nodeId: string, keepAudio: boolean) { change(g => { const n = g.nodes.find(n => n.id === nodeId && n.kind === 'video'); if (n) n.keepAudio = keepAudio; return g; }); }
  async function uploadVideo(nodeId: string, file?: File) {
    if (!file || commandBusy.current || !projectRef.current) return;
    const lower = file.name.toLowerCase();
    const mime = file.type === 'video/mp4' || file.type === 'video/quicktime'
      ? file.type
      : lower.endsWith('.mov') ? 'video/quicktime' : lower.endsWith('.mp4') ? 'video/mp4' : '';
    const maxBytes = config?.referenceVideos?.maxBytes ?? 50 * 1024 * 1024;
    if (!mime || file.size > maxBytes) { notify('请选择 50 MB 以内的 MP4 或 MOV 视频文件'); return; }
    commandBusy.current = true; setVideoBusy(nodeId); setBusy(true);
    const currentId = projectRef.current.id;
    try {
      const requestId = id();
      const video = await uploadBinary<ReferenceVideo>('/api/videos', file, requestId, mime);
      if (projectRef.current?.id === currentId) {
        change(g => {
          const n = g.nodes.find(n => n.id === nodeId && n.kind === 'video');
          if (n) { n.videoId = video.id; n.videoDuration = video.duration; }
          return g;
        });
      }
      notify(`参考视频已存到本机（${video.width}×${video.height} · ${video.duration}s）。连到镜头后即可进行 V2V 生成。`);
    } catch (e) { notify((e as Error).message); } finally { commandBusy.current = false; setVideoBusy(null); setBusy(false); syncPending(); }
  }
  async function promoteAsReferenceVideo(sceneId: string, run: Run) {
    if (commandBusy.current || !projectRef.current || !graphRef.current) return;
    if (graphRef.current.nodes.length >= 148) { notify('当前项目节点数已接近上限，无法继续新增参考视频与镜头'); return; }
    commandBusy.current = true; setLastFrameBusy(sceneId); setBusy(true);
    const currentId = projectRef.current.id;
    try {
      const requestId = id();
      const video = await mutate<ReferenceVideo>({
        requestId, path: `/api/runs/${run.id}/as-reference-video`, method: 'POST', projectId: currentId, nodeId: sceneId,
        label: '设为参考视频', body: { requestId },
      });
      if (projectRef.current?.id !== currentId || !graphRef.current) return;
      const currentGraph = graphRef.current;
      const sourceScene = currentGraph.nodes.find(n => n.id === sceneId && n.kind === 'scene');
      if (!sourceScene) return;
      const nextEdge = currentGraph.edges.find(e => e.kind === 'sequence' && e.source === sceneId);
      const existingNext = nextEdge ? currentGraph.nodes.find(n => n.id === nextEdge.target && n.kind === 'scene') : undefined;
      const targetSceneId = existingNext ? existingNext.id : id();
      const videoNodeId = id();
      let createdNextTitle = existingNext?.title || '';
      change(g => {
        const src = g.nodes.find(n => n.id === sceneId && n.kind === 'scene');
        if (!src) return g;
        let nextNode = existingNext ? g.nodes.find(n => n.id === existingNext.id) : undefined;
        if (!nextNode) {
          const shotNum = g.nodes.filter(n => n.kind === 'scene').length + 1;
          createdNextTitle = `镜头 ${String(shotNum).padStart(2, '0')}`;
          nextNode = {
            id: targetSceneId, kind: 'scene', title: createdNextTitle, prompt: '', x: src.x + 420, y: src.y,
            ...(src.model ? { model: src.model } : {}), ...(src.resolution ? { resolution: src.resolution } : {}),
            ...(src.duration != null ? { duration: src.duration } : {}), ...(src.aspectRatio ? { aspectRatio: src.aspectRatio } : {}),
          };
          g.nodes.push(nextNode);
          g.edges.push({ id: id(), source: src.id, target: nextNode.id, kind: 'sequence', order: 0 });
        }
        const vidX = Math.round((src.x + nextNode.x) / 2);
        let vidY = Math.round(Math.min(src.y, nextNode.y) - 360);
        while (g.nodes.some(n => Math.abs(n.x - vidX) < 300 && Math.abs(n.y - vidY) < 280)) vidY -= 280;
        g.nodes.push({
          id: videoNodeId, kind: 'video', title: `${src.title || '上一镜头'} · 参考视频`,
          prompt: '沿用 Video 1 的运镜轨迹与场景透视，升级光影质感与细节表现。',
          x: vidX, y: vidY, videoId: video.id, videoRole: 'reference_video', videoDuration: video.duration, keepAudio: false,
        });
        const refs = g.edges.filter(e => e.kind === 'video' && e.target === nextNode!.id).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
        refs.forEach((e, idx) => { e.order = idx + 1; });
        g.edges.push({ id: id(), source: videoNodeId, target: nextNode.id, kind: 'video', order: 0 });
        return g;
      });
      setSelected(new Set([targetSceneId])); setFocused(targetSceneId);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        void flow.fitView({ nodes: [{ id: videoNodeId }, { id: targetSceneId }], padding: 0.22, minZoom: 0.45, maxZoom: 0.9, duration: 280 });
      }));
      notify(`已将「${sourceScene.title}」成片设为参考视频（${video.duration}s）并连到「${createdNextTitle}」。`);
    } catch (e) { notify((e as Error).message); } finally { commandBusy.current = false; setLastFrameBusy(null); setBusy(false); syncPending(); }
  }
  async function uploadImage(nodeId: string, file?: File) {
    if (!file || commandBusy.current || !projectRef.current) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) { notify('请选择 2 MB 以内的 PNG、JPEG 或 WebP 静态图片'); return; }
    commandBusy.current = true; setImageBusy(nodeId); setBusy(true);
    const currentId = projectRef.current.id;
    try {
      if (pendingRequests().some(p => p.path === '/api/images' && p.nodeId === nodeId)) throw new Error('此图片上传结果待确认，请先恢复同一请求。');
      const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('无法读取图片')); reader.readAsDataURL(file); });
      const requestId = id();
      const image = await mutate<ReferenceImage>({ requestId, path: '/api/images', method: 'POST', projectId: currentId, nodeId, label: '上传参考图', body: { requestId, dataUrl } });
      if (projectRef.current?.id === currentId) change(g => { const n = g.nodes.find(n => n.id === nodeId); if (n) n.imageId = image.id; return g; });
      notify('参考图已存到本机。连接到镜头后，生成快照会保留这张图片。');
    } catch (e) { notify((e as Error).message); } finally { commandBusy.current = false; setImageBusy(null); setBusy(false); syncPending(); }
  }
  async function extractLastFrame(sceneId: string, run: Run) {
    if (commandBusy.current || !projectRef.current || !graphRef.current) return;
    if (graphRef.current.nodes.length >= 148) { notify('当前项目节点数已接近上限，无法继续新增尾帧与镜头'); return; }
    commandBusy.current = true; setLastFrameBusy(sceneId); setBusy(true);
    const currentId = projectRef.current.id;
    try {
      const requestId = id();
      const image = await mutate<ReferenceImage>({
        requestId, path: `/api/runs/${run.id}/last-frame`, method: 'POST', projectId: currentId, nodeId: sceneId,
        label: '截取视频尾帧', body: { requestId },
      });
      if (projectRef.current?.id !== currentId || !graphRef.current) return;
      const currentGraph = graphRef.current;
      const sourceScene = currentGraph.nodes.find(n => n.id === sceneId && n.kind === 'scene');
      if (!sourceScene) return;

      const activeOptions = modelsCatalog?.models?.length ? modelsCatalog.models : (config?.modelOptions || DEFAULT_MODEL_OPTIONS);
      const nextEdge = currentGraph.edges.find(e => e.kind === 'sequence' && e.source === sceneId);
      const existingNext = nextEdge ? currentGraph.nodes.find(n => n.id === nextEdge.target && n.kind === 'scene') : undefined;

      const targetSceneId = existingNext ? existingNext.id : id();
      const targetModelId = existingNext?.model ?? sourceScene.model ?? config?.parameters.model ?? DEFAULT_PARAMETERS.model;
      const targetSpec = activeOptions.find(opt => opt.model === targetModelId);
      const defaultRole: ImageRole = targetSpec?.supportsFirstFrame ? 'first_frame' : 'character';
      const imageNodeId = id();
      let createdNextTitle = existingNext?.title || '';

      change(g => {
        const src = g.nodes.find(n => n.id === sceneId && n.kind === 'scene');
        if (!src) return g;
        let nextNode = existingNext ? g.nodes.find(n => n.id === existingNext.id) : undefined;
        if (!nextNode) {
          const shotNum = g.nodes.filter(n => n.kind === 'scene').length + 1;
          createdNextTitle = `镜头 ${String(shotNum).padStart(2, '0')}`;
          nextNode = {
            id: targetSceneId,
            kind: 'scene',
            title: createdNextTitle,
            prompt: '',
            x: src.x + 420,
            y: src.y,
            ...(src.model ? { model: src.model } : {}),
            ...(src.resolution ? { resolution: src.resolution } : {}),
            ...(src.duration != null ? { duration: src.duration } : {}),
            ...(src.aspectRatio ? { aspectRatio: src.aspectRatio } : {}),
          };
          g.nodes.push(nextNode);
          g.edges.push({ id: id(), source: src.id, target: nextNode.id, kind: 'sequence', order: 0 });
        }
        const imgX = Math.round((src.x + nextNode.x) / 2);
        let imgY = Math.round(Math.min(src.y, nextNode.y) - 340);
        while (g.nodes.some(n => Math.abs(n.x - imgX) < 300 && Math.abs(n.y - imgY) < 260)) imgY -= 280;
        g.nodes.push({
          id: imageNodeId,
          kind: 'image',
          title: `${src.title || '上一镜头'} · 尾帧`,
          prompt: defaultRole === 'first_frame' ? '承接上一镜头结尾画面作为首帧，保持人物、动作与光影自然延续。' : '承接上一镜头结尾的人物形象、服装与场景光影。',
          x: imgX,
          y: imgY,
          imageId: image.id,
          imageRole: defaultRole,
        });
        const refs = g.edges.filter(e => e.kind === 'image' && e.target === nextNode!.id).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
        refs.forEach((e, idx) => { e.order = idx + 1; });
        g.edges.push({ id: id(), source: imageNodeId, target: nextNode.id, kind: 'image', order: 0 });
        return g;
      });
      setSelected(new Set([targetSceneId]));
      setFocused(targetSceneId);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        void flow.fitView({ nodes: [{ id: imageNodeId }, { id: targetSceneId }], padding: 0.22, minZoom: 0.45, maxZoom: 0.9, duration: 280 });
      }));
      notify(defaultRole === 'first_frame'
        ? `已截取「${sourceScene.title}」尾帧并连到「${createdNextTitle}」（默认设为「首帧」无缝续拍；如需仅参考人物形象，可在尾帧卡片切换为「人物」或「场景」）。`
        : `已截取「${sourceScene.title}」尾帧并作为「人物」参考图连到「${createdNextTitle}」。`);
    } catch (e) { notify((e as Error).message); } finally { commandBusy.current = false; setLastFrameBusy(null); setBusy(false); syncPending(); }
  }
  const focus = (nodeId: string) => setFocused(nodeId);
  const toggle = (nodeId: string) => { setSelected(previous => { const next = new Set(previous); next.has(nodeId) ? next.delete(nodeId) : next.add(nodeId); return next; }); setFocused(nodeId); };
  function undo(redo = false) {
    const source = redo ? future : past, target = redo ? past : future;
    const next = source.current.pop(); if (!next || !graphRef.current) return;
    target.current.push(clone(graphRef.current)); change(next, { history: false });
  }

  async function save(): Promise<void> {
    if (saving.current) return saving.current;
    if (!projectRef.current || !graphRef.current) return;
    if (blocked.current) throw new Error('项目存在版本冲突，请导出本地备份后重新打开。');
    const currentId = projectRef.current.id;
    const task = async () => {
      try {
        while (graphRef.current && projectRef.current?.id === currentId) {
          const waiting = pendingRequests().find(p => p.projectId === currentId && p.method === 'PUT');
          if (!waiting && stable(graphRef.current) === savedHash.current) { setSaveStatus('saved'); return; }
          setSaveStatus('saving');
          const requestId = waiting?.requestId || id();
          const operation: Pending = waiting || { requestId, path: `/api/projects/${currentId}`, method: 'PUT', label: '保存项目', projectId: currentId, body: { requestId, revision: revision.current, graph: clone(graphRef.current) } };
          const result = await mutate<{ revision: number; updatedAt: number }>(operation);
          revision.current = result.revision; savedHash.current = stable(operation.body.graph);
          if (projectRef.current) { projectRef.current = { ...projectRef.current, revision: result.revision, updatedAt: result.updatedAt }; setProject(projectRef.current); }
          if (graphRef.current) keepDraft(graphRef.current);
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) { blocked.current = true; setSaveStatus('conflict'); }
        else setSaveStatus('error');
        throw error;
      } finally { syncPending(); }
    };
    saving.current = task();
    try { await saving.current; } finally { saving.current = null; }
  }
  useEffect(() => {
    if (!graph || !project || blocked.current || stable(graph) === savedHash.current) return;
    const timer = setTimeout(() => { void save().catch(error => notify(error.message)); }, 1000);
    return () => clearTimeout(timer);
  }, [graph, project?.id]);

  async function openProject(record: Project) {
    if (saving.current) await saving.current;
    const unsentSave = pendingRequests().find(p => p.projectId === record.id && p.method === 'PUT');
    let recoveredRevision: number | null = null;
    if (unsentSave) {
      try {
        const ack = await mutate<{ revision: number }>(unsentSave);
        record = await get<Project>(`/api/projects/${record.id}`);
        if (ack.revision === record.revision && stable(record.graph) === stable(unsentSave.body.graph)) recoveredRevision = Number(unsentSave.body.revision);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
      } finally { syncPending(); }
    }
    let next = record.graph; blocked.current = false;
    const local = readLocal<Draft>(draftKey(record.id));
    if (local && stable(local.graph) !== stable(next)) {
      if (local.revision === record.revision || local.revision === recoveredRevision) { next = local.graph; notify('已恢复此浏览器中尚未同步的草稿。'); }
      else { next = local.graph; blocked.current = true; notify('检测到本地草稿与服务端版本冲突，请先导出备份，再重新载入服务端版本。'); }
    }
    projectRef.current = record; graphRef.current = next; revision.current = record.revision; savedHash.current = stable(record.graph);
    past.current = []; future.current = []; setProject(record); setGraph(next); setRuns([]); setExports([]); setShowExports(false); setReferenceScene(null); setPreview(null); setSelected(new Set()); setFocused(next.nodes.find(n => n.kind === 'scene')?.id || null);
    setSaveStatus(blocked.current ? 'conflict' : stable(next) === savedHash.current ? 'saved' : 'dirty'); setShowProjects(false); setOnline(true);
  }
  const syncAssistantCanvas = useCallback(() => {
    const previous = assistantSync.current ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const currentId = projectRef.current?.id;
      if (!currentId) return;
      try {
        const record = await get<Project>(`/api/projects/${currentId}`);
        if (projectRef.current?.id !== currentId || record.revision <= revision.current) return;
        if (blocked.current || stable(graphRef.current) !== savedHash.current) {
          notify('AI 助手已更新服务端画布，但本地还有未保存的修改。请先备份并处理保存冲突。');
          return;
        }
        projectRef.current = record; graphRef.current = record.graph; revision.current = record.revision;
        savedHash.current = stable(record.graph); blocked.current = false;
        past.current = []; future.current = [];
        setProject(record); setGraph(record.graph); setSaveStatus('saved'); setOnline(true);
        try { putLocal(draftKey(record.id), { graph: record.graph, revision: record.revision }); } catch { /* server copy remains authoritative */ }
        const ids = new Set(record.graph.nodes.map(node => node.id));
        setSelected(old => new Set([...old].filter(id => ids.has(id))));
        setFocused(old => old && ids.has(old) ? old : record.graph.nodes.find(node => node.kind === 'scene')?.id ?? null);
        void refreshRuns(record.id).catch(() => { /* status polling retries */ });
      } catch { /* keep the current canvas on transient read errors */ }
    });
    assistantSync.current = task;
    void task.finally(() => { if (assistantSync.current === task) assistantSync.current = null; }).catch(() => {});
    return task;
  }, [draftKey, get, notify, putLocal, refreshRuns]);
  async function createProject(example: boolean, imported?: Graph) {
    if (commandBusy.current) return; commandBusy.current = true; setBusy(true);
    try {
      if (projectRef.current) await save();
      if (pendingRequests().some(p => p.path === '/api/projects' && p.method === 'POST')) throw new Error('有新建项目请求待确认，请先点击恢复请求。');
      const requestId = id(), next = imported || seedGraph(example);
      next.selectedVersions = {};
      const result = await mutate<Project>({ requestId, path: '/api/projects', method: 'POST', label: imported ? '导入项目' : '新建项目', body: { requestId, graph: next } });
      setProjects(await get('/api/projects')); await openProject(result);
      if (imported) notify('已导入画布。视频文件及使用版本不随 JSON 迁移，原项目历史仍保留。');
    } catch (error) { notify((error as Error).message); } finally { commandBusy.current = false; setBusy(false); syncPending(); }
  }
  async function chooseProject(projectId: string) { if (commandBusy.current) return; commandBusy.current = true; setBusy(true); try { if (projectRef.current) await save(); await openProject(await get(`/api/projects/${projectId}`)); } catch (e) { notify((e as Error).message); } finally { commandBusy.current = false; setBusy(false); } }
  function downloadBackup() {
    if (!graphRef.current) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ schemaVersion: 1, graph: graphRef.current }, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `${graphRef.current.title || 'frame'}-画布.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importFile(file?: File) {
    if (!file) return;
    try { if (file.size > 2 * 1024 * 1024) throw new Error('备份文件不能超过 2 MB'); const parsed = JSON.parse(await file.text()); if (parsed.schemaVersion !== 1 || !parsed.graph || !Array.isArray(parsed.graph.nodes)) throw new Error('不是受支持的画布备份'); await createProject(false, parsed.graph); }
    catch (error) { notify((error as Error).message); }
    if (fileInput.current) fileInput.current.value = '';
  }
  async function recoverPending(operation: Pending) {
    if (commandBusy.current) return; commandBusy.current = true; setBusy(true);
    try {
      if (operation.method === 'PUT' && operation.projectId === projectRef.current?.id) { await save(); }
      else {
        if (operation.path === '/api/images' && operation.projectId !== projectRef.current?.id) throw new Error('请先打开此参考图所在项目，再恢复上传请求。');
        const result = await mutate<Project | Run | Run[] | ReferenceImage | ProjectDeletion>(operation);
        if (operation.method === 'DELETE' && /^\/api\/projects\/[a-zA-Z0-9_-]+$/.test(operation.path)) {
          const deletedId = operation.projectId || operation.path.split('/').pop() || '';
          await completeProjectDeletion(deletedId, '已恢复同一次删除请求，没有创建其他操作。');
          return;
        }
        if (operation.path === '/api/images') {
          change(g => { const n = g.nodes.find(n => n.id === operation.nodeId && n.kind === 'image'); if (n) n.imageId = (result as ReferenceImage).id; return g; });
        }
        else if (operation.path === '/api/projects') { setProjects(await get('/api/projects')); await openProject(result as Project); }
        else if (operation.projectId === projectRef.current?.id) {
          if (operation.path === '/api/exports') { await refreshExports(operation.projectId!); setShowExports(true); }
          else await refreshRuns(operation.projectId!);
        }
        else notify('原请求已恢复，可以打开相应项目查看。');
      }
      notify('已恢复同一个请求，没有另建任务。');
    } catch (error) { notify((error as Error).message); } finally { commandBusy.current = false; setBusy(false); syncPending(); }
  }
  function addNode(kind: Kind, connectToScene?: string) {
    if (!graphRef.current) return;
    if (graphRef.current.nodes.length >= 150) { notify('首版每个项目最多 150 个节点'); return; }
    if (kind === 'image' && connectToScene) {
      if (imageReferences(graphRef.current, connectToScene).length >= (config?.referenceImages?.maxCount ?? 9)) { notify('此镜头的参考图已达上限'); return; }
      if (graphRef.current.edges.length >= 600) { notify('项目最多保存 600 条连线'); return; }
    }
    if (kind === 'video' && connectToScene) {
      if (videoReferences(graphRef.current, connectToScene).length >= (config?.referenceVideos?.maxCount ?? 3)) { notify('此镜头的参考视频已达上限'); return; }
      if (graphRef.current.edges.length >= 600) { notify('项目最多保存 600 条连线'); return; }
    }
    const canvas = flowStage.current?.getBoundingClientRect();
    const position = flow.screenToFlowPosition({ x: (canvas?.left || 60) + (canvas?.width || 700) / 2, y: (canvas?.top || 60) + 130 });
    position.x -= 160;
    while (graphRef.current.nodes.some(n => Math.abs(n.x - position.x) < 350 && Math.abs(n.y - position.y) < (n.kind === 'scene' ? 470 : 270))) position.x += 380;
    const number = graphRef.current.nodes.filter(n => n.kind === 'scene').length + 1;
    const node: CanvasNode = {
      id: id(), kind,
      title: kind === 'scene' ? `镜头 ${String(number).padStart(2, '0')}` : kind === 'text' ? '共享设定' : kind === 'image' ? '新的参考图' : kind === 'video' ? '白模参考视频' : '创作备注',
      prompt: '', x: position.x, y: position.y,
      ...(kind === 'image' ? { imageRole: 'character' as const } : {}),
      ...(kind === 'video' ? { videoRole: 'reference_video' as const, keepAudio: false } : {}),
    };
    change(g => { g.nodes.push(node); if (kind === 'scene' && !g.sequenceStart) g.sequenceStart = node.id; if ((kind === 'image' || kind === 'video') && connectToScene && g.nodes.some(n => n.id === connectToScene && n.kind === 'scene')) {
      const refs = g.edges.filter(edge => edge.kind === kind && edge.target === connectToScene)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      refs.forEach((edge, index) => { edge.order = index; });
      g.edges.push({ id: id(), source: node.id, target: connectToScene, kind, order: refs.length });
    } return g; }); setSelected(new Set([node.id])); setFocused(node.id);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void flow.fitView({ nodes: [{ id: node.id }], padding: 0.2, minZoom: 0.5, maxZoom: 0.95, duration: 220 }).then(() => {
        if (kind === 'scene') workspace.current?.querySelector<HTMLElement>(`#prompt-${CSS.escape(node.id)}`)?.focus({ preventScroll: true });
      });
    }));
    notify(kind === 'scene' ? '镜头已添加并定位，直接填写卡片中的提示词，再点击「生成」。' : kind === 'image' ? '参考图卡片已添加，点击「上传图片」加入人物或背景。' : kind === 'video' ? '参考视频卡片已添加，点击「上传 MP4 / MOV」导入 Blender 白模或运镜参考视频。' : '节点已添加并定位到画布中央。');
  }
  function copySelected() { if (!graphRef.current || !selected.size) return; if (graphRef.current.nodes.length + selected.size > 150) { notify('复制后超过首版 150 个节点限制'); return; } const result = copyNodes(graphRef.current, selected); change(result.graph); setSelected(new Set(result.copiedIds)); setFocused(result.copiedIds[0] || null); }
  function deleteSelected() { if (!selected.size || !graphRef.current) return; change(removeNodes(graphRef.current, selected)); setSelected(new Set()); setFocused(null); notify('已移除节点；历史任务与视频仍保留，可在任务列表找到。'); }
  const keyActions = useRef({ undo, copySelected, deleteSelected, save }); keyActions.current = { undo, copySelected, deleteSelected, save };
  const onShortcut = useCallback((event: KeyboardEvent | ReactKeyboardEvent<HTMLDivElement>) => {
    if (('nativeEvent' in event ? event.nativeEvent.isComposing : event.isComposing) || event.keyCode === 229) return;
    if (!projectRef.current || event.defaultPrevented || workspace.current?.querySelector('[role="dialog"]')) return;
    const input = event.target;
    if (input instanceof Element && input.closest('input,textarea,select,[contenteditable="true"]')) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (!(command && ['s', 'z', 'y', 'd'].includes(key)) && key !== 'delete' && key !== 'backspace') return;
    event.preventDefault(); event.stopPropagation();
    if (key === 's') void keyActions.current.save().catch(e => notify(e.message));
    else if (key === 'z') keyActions.current.undo(event.shiftKey);
    else if (key === 'y') keyActions.current.undo(true);
    else if (key === 'd') keyActions.current.copySelected();
    else keyActions.current.deleteSelected();
  }, [notify]);
  useEffect(() => {
    if (embedded) return;
    document.addEventListener('keydown', onShortcut); return () => document.removeEventListener('keydown', onShortcut);
  }, [embedded, onShortcut]);

  function connect(candidate: CanvasEdge) {
    const g = graphRef.current; if (!g) return;
    const error = edgeError(g, candidate); if (error) { notify(error); return; }
    if (g.edges.length >= 600) { notify('项目最多保存 600 条连线'); return; }
    if (candidate.kind === 'image' || candidate.kind === 'video') {
      const refs = g.edges.filter(edge => edge.kind === candidate.kind && edge.target === candidate.target)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      const limit = candidate.kind === 'video' ? (config?.referenceVideos?.maxCount ?? 3) : (config?.referenceImages?.maxCount ?? 9);
      if (refs.length >= limit) { notify(candidate.kind === 'video' ? '此镜头的参考视频已达上限' : '此镜头的参考图已达上限'); return; }
      const order = new Map(refs.map((edge, index) => [edge.id, index]));
      change(old => ({ ...old, edges: [...old.edges.map(edge => order.has(edge.id) ? { ...edge, order: order.get(edge.id)! } : edge), { ...candidate, order: refs.length }] }));
      return;
    }
    change(old => { old.edges.push(candidate); return old; });
  }
  function fromConnection(connection: Connection): CanvasEdge | null {
    if (!connection.source || !connection.target || connection.sourceHandle !== connection.targetHandle) return null;
    const kind = connection.sourceHandle === 'image' ? 'image' : connection.sourceHandle === 'video' ? 'video' : connection.sourceHandle === 'text' ? 'text' : 'sequence';
    return { id: id(), source: connection.source, target: connection.target, kind, order: graphRef.current?.edges.length || 0 };
  }
  function openGenerate(ids: string[]) {
    if (!graphRef.current) return;
    if (pendingRequests().some(p => p.projectId === projectRef.current?.id && p.path === '/api/runs')) { notify('有生成请求待确认，请先恢复原请求。'); return; }
    const valid = ids.filter(nodeId => graphRef.current!.nodes.some(n => n.id === nodeId && n.kind === 'scene'));
    if (!valid.length) { notify('请先选中要生成的镜头'); return; }
    if (valid.some(nodeId => !graphRef.current!.nodes.find(n => n.id === nodeId)!.prompt.trim())) { notify('请先填写所有选中镜头的提示词'); return; }
    if (valid.some(nodeId => runs.some(r => r.sceneId === nodeId && !terminal.has(r.status)))) { notify('选中的镜头还有运行中的任务，请等待完成'); return; }
    if (valid.length > 20) { notify('每次最多提交 20 个镜头'); return; }
    for (const sceneId of valid) {
      const sceneNode = graphRef.current!.nodes.find(n => n.id === sceneId)!;
      const spec = sceneModel(sceneNode, config?.parameters.model, config?.parameters.resolution, modelOptions).spec;
      const limit = spec?.maxReferenceImages ?? config?.referenceImages?.maxCount ?? 9;
      if (imageReferences(graphRef.current!, sceneId).length > limit) {
        notify(spec?.imageInputMode === 'first_last_frame' ? `模型 ${spec.model} 仅支持首帧/尾帧（最多 ${limit} 张图片）` : `单个镜头最多引用 ${limit} 张参考图`);
        return;
      }
      const vRefs = videoReferences(graphRef.current!, sceneId);
      if (vRefs.length) {
        if (spec && spec.capabilitiesKnown !== false && !spec.supportsReferenceVideo && !spec.supportsMotionVideo) {
          notify(`模型 ${spec.model} 不支持参考视频（V2V），请切换为 Seedance / HappyWan / MiniMax-H3 等模型`);
          return;
        }
        const vLimit = spec?.maxReferenceVideos || config?.referenceVideos?.maxCount || 3;
        if (vRefs.length > vLimit) { notify(`单个镜头最多引用 ${vLimit} 段参考视频`); return; }
        if (spec?.protocol === 'minimax_h3') {
          const invalidDur = vRefs.find(v => v.videoDuration != null && (v.videoDuration < 2 || v.videoDuration > 15));
          if (invalidDur) { notify(`MiniMax-H3 要求参考视频时长为 2–15 秒，当前「${invalidDur.title}」为 ${invalidDur.videoDuration} 秒`); return; }
          const totalDur = vRefs.reduce((sum, v) => sum + (v.videoDuration || 0), 0);
          if (totalDur > 15) { notify(`MiniMax-H3 参考视频总时长不能超过 15 秒（当前合计 ${totalDur.toFixed(1)} 秒）`); return; }
        }
      }
    }
    if (config?.mode === 'live' && valid.some(sceneId => finalPrompt(graphRef.current!, sceneId).length > 7000)) { notify('单个镜头最终提示词不能超过 7000 字符'); return; }
    const images = valid.flatMap(sceneId => imageReferences(graphRef.current!, sceneId));
    if (images.some(n => !n.imageId)) { notify('有已连接的参考图尚未上传，请先上传图片或断开引用。'); return; }
    const videos = valid.flatMap(sceneId => videoReferences(graphRef.current!, sceneId));
    if (videos.some(n => !n.videoId)) { notify('有已连接的参考视频尚未上传，请先上传 MP4/MOV 或断开引用。'); return; }
    if (images.length && config?.mode === 'live' && config.referenceImages && !config.referenceImages.liveReady) { notify('参考图已保存；当前后端未启用多图参考生成，未创建计费任务。'); return; }
    setGenerateIds(valid);
  }
  async function submitGeneration() {
    if (commandBusy.current || !generateIds || !projectRef.current) return; commandBusy.current = true; setBusy(true);
    try {
      await save(); const requestId = id(), currentId = projectRef.current.id;
      await mutate<Run[]>({ requestId, path: '/api/runs', method: 'POST', label: `生成 ${generateIds.length} 个镜头`, projectId: currentId, body: { requestId, projectId: currentId, revision: revision.current, sceneIds: generateIds } });
      setGenerateIds(null); await refreshRuns(currentId); notify(config?.mode === 'demo' ? '已加入本地演示队列，不调用付费模型。' : '已加入生成队列，可在画布或任务列表查看。');
    } catch (error) { setGenerateIds(null); notify((error as Error).message); } finally { commandBusy.current = false; setBusy(false); syncPending(); }
  }
  async function runAction(run: Run, recover = false) {
    if (recover) { setRecoverTaskId(''); setRecoverRun(run); }
    else await submitRunAction(run);
  }
  async function submitRunAction(run: Run, taskId?: string) {
    if (commandBusy.current) return; commandBusy.current = true; setBusy(true);
    try {
      const requestId = id();
      await mutate<Run>({ requestId, path: `/api/runs/${run.id}/${taskId ? 'recover' : 'retry'}`, method: 'POST', label: taskId ? '关联已有任务' : '恢复查询或下载', projectId: run.projectId, body: { requestId, ...(taskId ? { taskId } : {}) } });
      if (taskId) setRecoverRun(null);
      await refreshRuns(run.projectId);
    } catch (error) { if (taskId) setRecoverRun(null); notify((error as Error).message); }
    finally { commandBusy.current = false; setBusy(false); syncPending(); }
  }

  // First completed version becomes usable; subsequent generations never replace an explicit choice.
  useEffect(() => {
    if (!graphRef.current) return;
    const choices = { ...graphRef.current.selectedVersions }; let updated = false;
    for (const node of graphRef.current.nodes.filter(n => n.kind === 'scene')) {
      if (!choices[node.id]) { const first = runs.filter(r => r.sceneId === node.id && r.status === 'saved').sort((a, b) => a.version - b.version)[0]; if (first) { choices[node.id] = first.id; updated = true; } }
    }
    if (updated) change(g => ({ ...g, selectedVersions: choices }), { history: false });
  }, [runs]);

  const flowNodes = useMemo(() => graph?.nodes.map(item => ({ id: item.id, type: item.kind, position: { x: item.x, y: item.y }, selected: selected.has(item.id), data: { item } })) || [], [graph?.nodes, selected]);
  const flowEdges = useMemo(() => graph?.edges.map(e => {
    const color = e.kind === 'image' ? '#c084fc' : e.kind === 'video' ? '#f59e0b' : e.kind === 'text' ? '#4fb3d9' : '#3ec98a';
    const label = e.kind === 'image' ? '图片引用' : e.kind === 'video' ? '视频引用' : e.kind === 'text' ? '文本引用' : '顺序';
    return { ...e, sourceHandle: e.kind, targetHandle: e.kind, type: 'smoothstep', animated: false, className: `edge-${e.kind}`, label, markerEnd: { type: MarkerType.ArrowClosed, color }, style: { stroke: color, strokeWidth: 2, strokeDasharray: e.kind === 'text' ? '6 4' : undefined }, labelStyle: { fill: '#d6d9e2', fontSize: 10, fontWeight: 500 }, labelBgStyle: { fill: '#151922', stroke: 'rgba(255,248,236,0.12)', strokeWidth: 1 }, labelBgPadding: [8, 4] as [number, number], labelBgBorderRadius: 6 };
  }) || [], [graph?.edges]);
  const focusedNode = graph?.nodes.find(n => n.id === focused);
  const chains = graph ? sequences(graph) : [], chain = chains.find(list => list.some(n => n.id === graph?.sequenceStart)) || chains[0] || [];
  const selectedScenes = graph?.nodes.filter(n => selected.has(n.id) && n.kind === 'scene').map(n => n.id) || [];
  const activeRuns = runs.filter(r => !terminal.has(r.status));
  const parameters = config?.parameters || DEFAULT_PARAMETERS;
  const modelOptions = modelsCatalog?.models?.length ? modelsCatalog.models : (config?.modelOptions || DEFAULT_MODEL_OPTIONS);
  const minDur = config?.durationRange?.min ?? 5, maxDur = config?.durationRange?.max ?? 15;
  const focusedModelInfo = focusedNode?.kind === 'scene' ? sceneModel(focusedNode, parameters.model, parameters.resolution, modelOptions) : null;
  const focusedSpec = focusedModelInfo?.spec;
  const focusedSelectorModels = focusedModelInfo && !modelOptions.some(opt => opt.model === focusedModelInfo.model)
    ? [{ model: focusedModelInfo.model, resolution: focusedModelInfo.resolution, label: `${focusedModelInfo.model} · ${focusedModelInfo.resolution}` }, ...modelOptions]
    : modelOptions;
  const focusedResolutionOptions = focusedSpec?.resolutions?.length ? focusedSpec.resolutions : (focusedModelInfo ? [focusedModelInfo.resolution] : []);
  const focusedDurationOptions = focusedSpec?.durations?.length ? focusedSpec.durations : Array.from({ length: maxDur - minDur + 1 }, (_, idx) => minDur + idx);
  const focusedRatioOptions = focusedSpec?.aspectRatios?.length ? focusedSpec.aspectRatios : [];
  const focusedDuration = focusedNode?.kind === 'scene' ? sceneDuration(focusedNode, parameters.duration, minDur, maxDur, focusedSpec?.durations) : parameters.duration;
  const focusedRatio = focusedNode?.kind === 'scene' ? sceneAspectRatio(focusedNode, parameters.ratio, focusedSpec?.aspectRatios) : parameters.ratio;
  const focusedVideoRefs = focusedNode?.kind === 'scene' && graph ? videoReferences(graph, focusedNode.id) : [];
  const focusedVideoDurations = focusedVideoRefs.map(v => v.videoDuration || 0).filter(d => d > 0);
  const focusedCost = focusedModelInfo ? estimateSceneCost(focusedSpec, focusedModelInfo.resolution, focusedDuration, focusedVideoRefs.length ? focusedVideoDurations : undefined) : null;
  useEffect(() => {
    if (!project) return;
    const stage = flowStage.current;
    if (!stage) return;
    let narrow: boolean | null = null;
    const observer = new ResizeObserver(entries => {
      const next = entries[0].contentRect.width < 600;
      if (next !== narrow) {
        const previous = narrow; narrow = next;
        if (next || previous === true) requestAnimationFrame(() => {
          const first = graphRef.current?.nodes.find(n => n.kind === 'scene');
          void flow.fitView({ ...(next && first ? { nodes: [{ id: first.id }] } : {}), padding: next ? 0.12 : 0.15, maxZoom: next ? 0.8 : 0.9 });
        });
      }
    });
    observer.observe(stage); return () => observer.disconnect();
  }, [project?.id, flow]);
  const chosenRuns = new Map(runs.filter(run => run.assetUrl && run.status === 'saved').map(run => [run.id, run]));
  const clips: SequenceClip[] = chain.map(node => {
    const run = chosenRuns.get(graph?.selectedVersions[node.id] || '');
    const duration = run?.mode === 'demo' ? 5 : run?.snapshot.payload.duration ?? sceneDuration(node, parameters.duration, minDur, maxDur);
    return { node, run, duration };
  });
  const missingClips = clips.filter(clip => !clip.run);
  const latestExport = exports[0];
  const exportPending = pending.some(operation => operation.projectId === project?.id && operation.path === '/api/exports');
  const exportLabels: Record<FilmExport['status'], string> = { queued: '等待拼接', rendering: '正在拼接', ready: '已导出', failed: '导出失败' };
  const referenceTarget = graph?.nodes.find(node => node.id === referenceScene && node.kind === 'scene');

  function locateScene(sceneId: string) {
    setFocused(sceneId);
    setSelected(new Set([sceneId]));
    void flow.fitView({ nodes: [{ id: sceneId }], maxZoom: 0.95, padding: 0.3, duration: 250 });
  }

  function reorderScene(source: string, target: string) {
    change(current => moveSequenceClip(current, source, target));
    setFocused(source);
    setSelected(new Set([source]));
  }

  function moveScene(offset: number) {
    const index = chain.findIndex(node => node.id === focused);
    const target = chain[index + offset];
    if (index >= 0 && target && focused) reorderScene(focused, target.id);
  }

  function checkSequenceReady() {
    if (!clips.length) return false;
    if (!missingClips.length) return true;
    locateScene(missingClips[0].node.id);
    notify('以下镜头尚未选用已归档版本：' + missingClips.map(clip => clip.node.title || '未命名镜头').join('、'));
    return false;
  }

  function previewSequence() {
    if (!checkSequenceReady()) return;
    setPreviewIndex(0);
    setPreview(clips);
  }

  async function submitExport() {
    const projectId = projectRef.current?.id;
    if (!projectId || commandBusy.current || !checkSequenceReady()) return;
    commandBusy.current = true;
    setBusy(true);
    try {
      if (pendingRequests().some(operation => operation.projectId === projectId && operation.path === '/api/exports')) {
        throw new Error('上一次导出结果待确认，请先恢复同一个请求');
      }
      await save();
      const requestId = id();
      const result = await mutate<FilmExport>({
        requestId, path: '/api/exports', method: 'POST', projectId, label: '导出整片',
        body: { requestId, projectId, revision: revision.current, sequenceStart: chain[0].id, runIds: clips.map(clip => clip.run!.id) },
      });
      setExports(current => current.some(item => item.id === result.id) ? current : [result, ...current]);
      setShowExports(true);
    } catch (error) { notify((error as Error).message); }
    finally { commandBusy.current = false; setBusy(false); syncPending(); }
  }

  const projectList = <div className="project-options">
    <div className="new-project-options">
      <button onClick={() => void createProject(false)} disabled={busy}><Plus size={18} />空白项目<span>从第一个镜头开始</span></button>
      <button onClick={() => void createProject(true)} disabled={busy}><Clapperboard size={18} />三镜头示例<span>体验完整创作流程</span></button>
    </div>
    <div className="section-heading">最近的项目 <span>{projects.length}</span></div>
    {projects.map((p, index) => <div key={p.id} className="project-row">
      <button type="button" className="project-row-main" disabled={busy} onClick={() => void chooseProject(p.id)}>
        <span className={`project-cover landscape-${index % 3}`}><Film size={19} /></span>
        <span><strong>{p.title}</strong><small>{p.sceneCount} 个镜头 · {p.runCount} 个版本 · {new Date(p.updatedAt * 1000).toLocaleString('zh-CN')}</small></span>
        <ArrowRight className="project-row-arrow" size={16} />
      </button>
      <button type="button" className="project-delete-button" disabled={busy} aria-label={`删除项目 ${p.title}`} title="删除项目" onClick={() => { setDeleteTarget(p); setDeleteError(''); setShowProjects(true); }}>
        <Trash2 size={15} />
      </button>
    </div>)}
    {!projects.length && <p className="empty-copy">你的下一个故事，从这里开始。</p>}
  </div>;

  return <div className="application" ref={workspace} onKeyDown={embedded ? onShortcut : undefined}>
    <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label="导入画布备份" onChange={e => void importFile(e.target.files?.[0])} />
    <header className="app-header"><button className="brand" onClick={openProjects} aria-label="打开项目"><span className="brand-symbol"><Clapperboard size={20} /></span><span>镜织<small>SHOTWEAVE</small></span></button><span className="header-divider" />
      {graph ? <div className="project-name"><ImeInput aria-label="项目名称" maxLength={120} value={graph.title} onValueChange={value => change(g => ({ ...g, title: value || '未命名短片' }), { group: 'project-title' })} /><button className={`save-state ${saveStatus}`} onClick={() => void save().catch(e => notify(e.message))}>{saveStatus === 'saving' ? <LoaderCircle size={12} className="spin" /> : saveStatus === 'saved' ? <Check size={12} /> : <Save size={12} />}{({ saved: '已保存', dirty: '待保存', saving: '保存中', error: '保存失败 · 重试', conflict: '版本冲突' } as Record<string, string>)[saveStatus]}</button></div> : <span className="header-subtitle">AI 分镜创作工作台</span>}
      <div className="header-actions"><span className={`mode-pill ${config?.mode || ''}`}><span />{config?.mode === 'live' ? '真实生成' : config ? '演示模式' : '连接中'}</span>{graph && <><button className={`text-button assistant-toggle ${showAssistant ? 'active' : ''}`} onClick={() => setShowAssistant(open => !open)} title="打开 AI 画布助手" aria-pressed={showAssistant}><Sparkles size={14} />AI 助手</button><button className="text-button backup-button" onClick={downloadBackup}><Download size={15} />备份画布</button><button className="primary-button" disabled={!selectedScenes.length || busy} onClick={() => openGenerate(selectedScenes)}><Play size={13} fill="currentColor" />生成选中{selectedScenes.length > 0 && <span className="button-count">{selectedScenes.length}</span>}</button></>}<IconButton title="服务设置" onClick={() => setShowSettings(true)}><Settings2 size={18} /></IconButton></div>
    </header>
    {pending.length > 0 && <div className="notice pending-notice"><span>有 {pending.length} 个请求尚未确认 · {pending[0].label}。已保留原请求标识。</span><button disabled={busy} onClick={() => void recoverPending(pending[0])}><RefreshCw size={13} />恢复同一请求</button></div>}
    {!online && graph && <div className="notice">暂时无法连接服务。已保存任务仍由后台处理，恢复连接后继续查询；不会自动重新生成。</div>}
    {saveStatus === 'conflict' && graph && <div className="notice"><span>本地草稿与服务端版本冲突。先备份草稿，再载入服务端项目。</span><button onClick={downloadBackup}>导出本地备份</button><button onClick={async () => { try { const record = await get<Project>(`/api/projects/${project!.id}`); localStorage.removeItem(draftKey(record.id)); blocked.current = false; await openProject(record); } catch (e) { notify((e as Error).message); } }}>载入服务端版本</button></div>}
    {!graph ? <main className="home"><div className="home-intro"><span className="eyebrow">WEAVE YOUR SHOTS INTO STORIES</span><h1>让想法，<br />在画布上发生。</h1><p>连接场景，写下镜头，生成你的下一支短片。</p><div className="home-note"><span>01 构思场景</span><ArrowRight size={14} /><span>02 生成镜头</span><ArrowRight size={14} /><span>03 串成故事</span></div><button className="text-button" onClick={() => fileInput.current?.click()}><Upload size={15} />导入画布备份</button>{bootError && <div className="home-error"><p>{bootError}</p><button className="secondary-button" onClick={() => void connectService()}>重新连接</button></div>}</div><div className="home-projects">{projectList}</div></main> : <>
      <main ref={editorLayout} className={`editor-layout ${showAssistant ? 'assistant-open' : ''} ${resizingAssistant ? 'is-resizing-assistant' : ''}`} style={showAssistant ? ({ '--assistant-width': `${assistantWidth}px` } as React.CSSProperties) : undefined}><nav className="tool-rail" aria-label="画布工具"><div className="rail-top"><button className="rail-tool active" aria-label="选择与移动" title="拖动卡片移动；拖动空白处平移；Shift 框选"><MousePointer2 size={19} /><span>选择</span></button><span className="rail-rule" /><button className="rail-tool rail-add" title="新增镜头：添加后直接填写提示词" onClick={() => addNode('scene')}><Plus size={20} /><span>加镜头</span></button><button className="rail-tool" onClick={() => addNode('text')}><Text size={20} /><span>文本</span></button><button className="rail-tool" onClick={() => addNode('image')}><Layers3 size={20} /><span>参考图</span></button><button className="rail-tool" title="新增参考视频卡（支持 Blender 白模 MP4/MOV V2V）" onClick={() => addNode('video')}><Video size={20} /><span>参考视频</span></button><button className="rail-tool" onClick={() => addNode('note')}><StickyNote size={20} /><span>备注</span></button></div><div className="rail-bottom"><button className="rail-tool" onClick={() => setShowTasks(true)}><Layers3 size={20} /><span>任务{activeRuns.length ? ` ${activeRuns.length}` : ''}</span></button><button className="rail-tool" onClick={openProjects}><FolderOpen size={20} /><span>项目</span></button><button className="rail-tool" aria-label="帮助与快捷键" onClick={() => setShowHelp(true)}><CircleHelp size={19} /><span>帮助</span></button></div></nav>
      <section className="flow-stage" ref={flowStage} aria-label="分镜画布" tabIndex={embedded ? 0 : undefined}>
        <div className="canvas-heading"><div><span className="eyebrow">STORY CANVAS</span><h1>每一个镜头，都通向故事。</h1></div><div className="canvas-heading-actions"><div className="canvas-legend"><span className="legend-sequence" />播放顺序<span className="legend-text" />共享文本</div><button className="secondary-button add-video-reference-button" onClick={() => addNode('video')}><Video size={14} />参考视频</button><button className="secondary-button add-reference-button" onClick={() => addNode('image')}><Upload size={14} />参考图</button><button className="primary-button add-scene-button" onClick={() => addNode('scene')}><Plus size={16} />新增镜头</button></div></div>
        <div className="canvas-edit-tools"><IconButton title="撤销 Ctrl+Z" disabled={!past.current.length} onClick={() => undo()}><Undo2 size={16} /></IconButton><IconButton title="重做 Ctrl+Shift+Z" disabled={!future.current.length} onClick={() => undo(true)}><Redo2 size={16} /></IconButton><span /><IconButton title="复制选中节点 Ctrl+D" disabled={!selected.size} onClick={copySelected}><Copy size={15} /></IconButton><IconButton title="移除选中节点 Delete" disabled={!selected.size} onClick={deleteSelected}><Trash2 size={15} /></IconButton></div>
        <EditorContext.Provider value={{ graph, runs, config, modelOptions, patch, setDuration, setModel, setResolution, setAspectRatio, focus, generate: openGenerate, toggle, uploadImage: (nodeId, file) => void uploadImage(nodeId, file), imageBusy, uploadVideo: (nodeId, file) => void uploadVideo(nodeId, file), videoBusy, extractLastFrame: (sceneId, run) => void extractLastFrame(sceneId, run), lastFrameBusy, setImageRole, setVideoRole, setKeepAudio, pickReferences: sceneId => { setFocused(sceneId); setReferenceScene(sceneId); } }}><InteractiveCanvas key={project!.id} nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} minZoom={0.15} maxZoom={2} defaultViewport={graph.viewport} deleteKeyCode={null} selectionKeyCode="Shift" multiSelectionKeyCode={['Meta', 'Control']} panOnDrag={[0, 1, 2]} selectionOnDrag={false} selectNodesOnDrag={false} connectionRadius={24}
          onInit={instance => { void instance.setViewport(graphRef.current!.viewport); }}
          onNodesChange={(changes: NodeChange<FlowNode>[]) => {
            const selection = changes.filter(c => c.type === 'select');
            if (selection.length) setSelected(previous => { const next = new Set(previous); selection.forEach(c => c.selected ? next.add(c.id) : next.delete(c.id)); return stable([...previous].sort()) === stable([...next].sort()) ? previous : next; });
          }}
          onNodeDragStop={(_, node, moved) => {
            const positions = new Map([node, ...moved].map(n => [n.id, n.position]));
            change(g => { for (const n of g.nodes) { const position = positions.get(n.id); if (position) { n.x = position.x; n.y = position.y; } } return g; });
          }}
          onMoveEnd={(_, viewport) => change(g => ({ ...g, viewport }), { history: false })}
          onConnect={connection => { const edge = fromConnection(connection); if (edge) connect(edge); else notify('请连接相同类型的端口：蓝色文本、紫色图片、琥珀色视频，或绿色顺序端口。'); }}
          isValidConnection={connection => { const edge = fromConnection(connection as Connection); return !!edge && !edgeError(graphRef.current!, edge); }}
          onEdgesDelete={edges => change(g => ({ ...g, edges: g.edges.filter(e => !edges.some(item => item.id === e.id)) }))}
          onEdgeDoubleClick={(_, edge) => change(g => ({ ...g, edges: g.edges.filter(e => e.id !== edge.id) }))}
          proOptions={{ hideAttribution: false }}>
          <Background variant={BackgroundVariant.Dots} gap={24} size={1.25} color="#262c38" /><Controls showInteractive={false} position="bottom-left" orientation="horizontal" /><MiniMap position="bottom-right" pannable zoomable nodeColor={n => n.type === 'text' ? '#4fb3d9' : n.type === 'note' ? '#e5b55c' : n.type === 'image' ? '#c084fc' : n.type === 'video' ? '#f59e0b' : '#3ec98a'} maskColor="rgba(10,12,16,.76)" />
        </InteractiveCanvas></EditorContext.Provider>
        <div className="canvas-hint">拖动卡片移动 · 拖动空白处平移 · Shift 框选 · 滚轮缩放</div>
      </section>
      <aside className={`inspector ${showAssistant ? 'assistant-hidden' : ''}`} aria-label="镜头参数与版本"><header className="inspector-heading"><span className="eyebrow">INSPECTOR</span><h2>{focusedNode ? focusedNode.kind === 'scene' ? '镜头详情' : focusedNode.kind === 'text' ? '共享设定' : focusedNode.kind === 'image' ? '参考图' : focusedNode.kind === 'video' ? '参考视频' : '创作备注' : '项目设定'}</h2></header>
        {focusedNode ? <><div className="inspector-title">{focusedNode.title || '未命名节点'}<span>{focusedNode.kind === 'scene' ? 'SCENE' : focusedNode.kind === 'text' ? 'CONTEXT' : focusedNode.kind === 'image' ? 'IMAGE' : focusedNode.kind === 'video' ? 'VIDEO' : 'NOTE'}</span></div>
        {focusedNode.kind === 'scene' && focusedModelInfo ? <>
          <section className="inspector-section"><div className="section-heading">生成参数 <div className="section-heading-actions"><span className="model-count-badge">{modelOptions.length} 模型</span><IconButton title="拉取最新视频模型列表" disabled={modelsLoading} onClick={() => void refreshModels(true)}><RefreshCw size={12} className={modelsLoading ? 'spin' : ''} /></IconButton></div></div><div className="parameter-grid"><div className="parameter-span"><label htmlFor="inspector-model">模型</label><select id="inspector-model" aria-label="生成模型" value={focusedModelInfo.model} onChange={e => setModel(focusedNode.id, e.target.value as SceneModel)}>{focusedSelectorModels.map(opt => <option key={opt.model} value={opt.model}>{opt.model}</option>)}</select></div><div><label htmlFor="inspector-resolution">分辨率</label>{focusedResolutionOptions.length > 1 ? <select id="inspector-resolution" aria-label="生成分辨率" value={focusedModelInfo.resolution} onChange={e => setResolution(focusedNode.id, e.target.value)}>{focusedResolutionOptions.map(res => { const t = findPricingTier(focusedSpec?.pricing, res); const u = focusedSpec?.pricing?.unit === 'job' ? '次' : 's'; return <option key={res} value={res}>{t ? `${res} · ¥${t.standard}/${u}` : res}</option>; })}</select> : <strong>{focusedModelInfo.resolution}</strong>}</div><div><label htmlFor="inspector-duration">时长</label><select id="inspector-duration" aria-label="生成时长" value={focusedDuration} onChange={e => setDuration(focusedNode.id, Number(e.target.value))}>{focusedDurationOptions.map(d => <option key={d} value={d}>{d} 秒</option>)}</select></div><div><label htmlFor="inspector-ratio">画幅</label>{focusedRatioOptions.length > 1 ? <select id="inspector-ratio" aria-label="生成画幅" value={focusedRatio} onChange={e => setAspectRatio(focusedNode.id, e.target.value)}>{focusedRatioOptions.map(ar => <option key={ar} value={ar}>{ar}</option>)}</select> : <strong>{focusedRatioOptions[0] || parameters.ratio}</strong>}</div></div>
            <div className="spec-pricing-card">
              <div className="spec-pricing-head">
                <div><span className="spec-label">当前输出规格</span><strong>{focusedModelInfo.resolution} · {resolutionPixelSpec(focusedModelInfo.resolution, focusedRatio)}</strong></div>
                {focusedCost ? <div className="spec-estimate"><span className="spec-label">{focusedCost.usingRefVideoRate ? '预估 V2V 生成价' : '预估生成价'}</span><strong>约 {focusedCost.formattedTotal}</strong><small>{focusedCost.unit === 'job' ? `按次计费 · ${focusedCost.formattedUnit}` : focusedCost.usingRefVideoRate && focusedSpec?.pricing?.refVideoFormula === 'output_plus_input_seconds' ? `${focusedCost.formattedUnit} × (${focusedDuration}s + 参考 ${focusedVideoDurations.reduce((a, b) => a + b, 0).toFixed(1)}s)` : `${focusedCost.formattedUnit} × ${focusedDuration}s`}</small></div> : <div className="spec-estimate"><span className="spec-label">预估生成价</span><small>以模型广场为准</small></div>}
              </div>
              <div className="tier-matrix" aria-label="分辨率规格与价格对照">
                {focusedResolutionOptions.map(res => {
                  const est = estimateSceneCost(focusedSpec, res, focusedDuration, focusedVideoRefs.length ? focusedVideoDurations : undefined);
                  const active = res === focusedModelInfo.resolution;
                  const px = resolutionPixelSpec(res, focusedRatio);
                  return <button type="button" key={res} className={`tier-row ${active ? 'active' : ''}`} onClick={() => setResolution(focusedNode.id, res)}>
                    <span className="tier-res"><strong>{res}</strong><small>{est?.note || resolutionTag(res)}</small></span>
                    <span className="tier-px">{px}</span>
                    <span className="tier-price">{est ? <><strong>{est.formattedUnit}</strong><small>{est.unit === 'job' ? '同价' : `当前约 ${est.formattedTotal}`}{!est.usingRefVideoRate && est.refVideoUnitPrice != null && est.refVideoUnitPrice !== est.unitPrice ? ` · 参考视频 ¥${est.refVideoUnitPrice}/秒` : ''}</small></> : <small>—</small>}</span>
                  </button>;
                })}
              </div>
              {focusedSpec?.pricing?.updatedAt && <p className="spec-footnote">价格参照幻灵 AI 模型广场（{focusedSpec.pricing.updatedAt} 标准时段 ×1{focusedVideoRefs.length ? '，已按参考视频 V2V 档位估算' : '，无参考视频'}）；实际扣费以平台结算为准。</p>}
            </div>
            {focusedSpec && <div className="model-capabilities"><span>{focusedSpec.protocol === 'common' ? '视频通用协议' : 'MiniMax H3'}</span>{focusedSpec.supportsReferenceVideo ? <span className="cap-v2v">支持 V2V 参考视频 ≤ {focusedSpec.maxReferenceVideos || 3}</span> : focusedSpec.capabilitiesKnown !== false ? <span className="cap-muted">不支持参考视频</span> : null}{focusedSpec.generateAudio?.length ? <span>支持音频</span> : null}{focusedSpec.draft ? <span>支持样片转正</span> : null}{focusedSpec.imageInputMode === 'first_last_frame' ? <span>首尾帧 ≤ {focusedSpec.maxReferenceImages || 2}</span> : focusedSpec.maxReferenceImages ? <span>参考图 ≤ {focusedSpec.maxReferenceImages}</span> : null}</div>}
            {focusedSpec?.rules?.length ? <details className="prompt-details"><summary>查看该模型规格说明（{focusedSpec.rules.length} 条）<ChevronDown size={13} /></summary><p>{focusedSpec.rules.map((r, i) => `${i + 1}. ${r}`).join('\n')}</p></details> : null}
            <p className="subtle">已从服务端动态拉取模型目录（{modelsCatalog?.source === 'live' ? '实时在线' : '默认配置'}），切换模型会自动适配支持的分辨率、时长与画幅。</p></section>
          <section className="inspector-section"><div className="section-heading">共享文本引用 <Link2 size={13} /></div><ReferenceEditor graph={graph} sceneId={focusedNode.id} change={change} connect={connect} />
            <details className="prompt-details"><summary>查看最终提交 prompt <ChevronDown size={13} /></summary><p>{finalPrompt(graph, focusedNode.id) || '填写提示词后显示完整输入。'}</p></details></section>
          <section className="inspector-section image-context-panel"><div className="section-heading">参考图上下文 <Layers3 size={13} /></div><ReferenceEditor graph={graph} sceneId={focusedNode.id} change={change} connect={connect} kind="image" /><button className="secondary-button full-width" onClick={() => addNode('image', focusedNode.id)}><Plus size={14} />新增并引用参考图</button><p className="subtle">按顺序引用人物、场景或风格图片。{config?.mode === 'demo' ? '演示仅保存输入，示意视频不会使用图片生成。' : '支持最多 9 张参考图，提交时自动上传到接口；提示词中可用 Picture 1、Picture 2 按顺序引用。'}</p></section>
          <section className="inspector-section video-context-panel"><div className="section-heading">参考视频 V2V 上下文 <Video size={13} /></div><ReferenceEditor graph={graph} sceneId={focusedNode.id} change={change} connect={connect} kind="video" /><button className="secondary-button full-width" onClick={() => addNode('video', focusedNode.id)}><Plus size={14} />新增并引用参考视频</button><p className="subtle">可导入 Blender 白模预览视频（MP4/MOV）锁定运镜与透视。{config?.mode === 'demo' ? '演示仅保存视频快照，示意短片不会执行 V2V。' : '提示词可用 Video 1 按顺序引用；MiniMax-H3 支持 2–15 秒，Seedance / HappyWan 走通用分块上传。'}</p></section>
          <section className="inspector-section"><div className="section-heading">版本历史 <span>{runs.filter(r => r.sceneId === focusedNode.id).length}</span></div><Versions sceneId={focusedNode.id} graph={graph} runs={runs} choose={run => change(g => ({ ...g, selectedVersions: { ...g.selectedVersions, [run.sceneId]: run.id } }))} action={runAction} busy={busy} />
            <button className="secondary-button full-width" onClick={() => openGenerate([focusedNode.id])} disabled={busy || !focusedNode.prompt.trim()}><Plus size={14} />生成新版本</button></section>
          <section className="inspector-section"><div className="section-heading">下一个镜头</div><ConnectionEditor graph={graph} sceneId={focusedNode.id} connect={connect} disconnect={edgeId => change(g => ({ ...g, edges: g.edges.filter(e => e.id !== edgeId) }))} />
            {(() => {
              const chosenRun = runs.find(r => r.sceneId === focusedNode.id && r.id === graph.selectedVersions[focusedNode.id] && r.assetUrl);
              return chosenRun ? <div className="inspector-handoff-actions">
                <button type="button" className="secondary-button full-width lastframe-inspector-button" disabled={!!lastFrameBusy || busy} onClick={() => void extractLastFrame(focusedNode.id, chosenRun)}>{lastFrameBusy === focusedNode.id ? <LoaderCircle size={14} className="spin" /> : <Scissors size={14} />}{lastFrameBusy === focusedNode.id ? '正在截取尾帧…' : '截取当前成片尾帧 → 衔接下一镜头'}</button>
                <button type="button" className="secondary-button full-width v2v-inspector-button" disabled={!!lastFrameBusy || busy} onClick={() => void promoteAsReferenceVideo(focusedNode.id, chosenRun)}>{lastFrameBusy === focusedNode.id ? <LoaderCircle size={14} className="spin" /> : <Video size={14} />}作为参考视频（V2V）→ 衔接下一镜头</button>
              </div> : null;
            })()}
          </section>
        </> : <p className="inspector-explainer">{focusedNode.kind === 'text' ? '共享文本连接到镜头顶部后，会自动加入完整提示词。修改设定保留旧版本，不会自动生成。' : focusedNode.kind === 'image' ? '在卡片中上传人物画像或场景背景，选择用途并补充说明。通过紫色端口或镜头详情引用；同一张图可被多个镜头复用。更换图片不会覆盖历史快照。' : focusedNode.kind === 'video' ? '在卡片中上传 Blender 白模运镜视频或参考短片（MP4/MOV ≤ 50 MB）。通过琥珀色端口连接到镜头即可做 V2V 重绘；白模视频建议关闭「保留原声」。' : '备注只记录创作思路，不会进入模型提示词。'}</p>}</> : <p className="inspector-explainer">选中镜头可查看完整提示词、关联设定与历史版本。</p>}
        <section className="inspector-section project-brief"><label className="section-heading" htmlFor="project-brief">项目通用设定</label><ImeTextarea id="project-brief" value={graph.brief} maxLength={12000} placeholder="所有镜头共同遵循的要求（可选）" onValueChange={value => change(g => ({ ...g, brief: value }), { group: 'brief' })} /><p className="subtle">拼装顺序：通用设定 → 引用文本 → 镜头提示词。</p></section>
      </aside>{showAssistant && graph && project && <>
        <div
          className={`assistant-resizer ${resizingAssistant ? 'is-active' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整画布与 AI 助手宽度比例"
          aria-valuemin={MIN_ASSISTANT_WIDTH}
          aria-valuenow={assistantWidth}
          tabIndex={0}
          title="左右拖动调整画布与 AI 助手比例（双击恢复默认宽度）"
          onPointerDown={startAssistantResize}
          onDoubleClick={() => persistAssistantWidth(DEFAULT_ASSISTANT_WIDTH)}
          onKeyDown={onAssistantResizerKey}
        ><span className="assistant-resizer-grip" /></div>
        <CanvasAssistant key={project.id} projectId={project.id}
          onBeforeSend={async () => { if (blocked.current) throw new Error('项目存在保存冲突，请先处理冲突后再使用 AI 助手。'); await save(); }}
          onCanvasChanged={syncAssistantCanvas} onClose={() => setShowAssistant(false)} />
      </>}</main>
      <section className="sequence-panel" aria-label="成片序列">
        <header>
          <div className="sequence-title"><h2>镜头轨道</h2><span className="sequence-count">{chain.length} 镜头 · {clips.reduce((sum, clip) => sum + clip.duration, 0)}s</span>
            {chains.length > 1 && <select aria-label="选择播放序列" value={chain[0]?.id || ''} onChange={e => change(g => ({ ...g, sequenceStart: e.target.value }))}>
              {chains.map((list, i) => <option value={list[0].id} key={list[0].id}>序列 {i + 1} · {list[0].title}</option>)}
            </select>}
          </div>
          <div className="sequence-actions">
            <IconButton title="选中镜头前移" disabled={chain.findIndex(n => n.id === focused) <= 0} onClick={() => moveScene(-1)}><ArrowLeft size={15} /></IconButton>
            <IconButton title="选中镜头后移" disabled={chain.findIndex(n => n.id === focused) < 0 || chain.findIndex(n => n.id === focused) >= chain.length - 1} onClick={() => moveScene(1)}><ArrowRight size={15} /></IconButton>
            <button className="secondary-button" onClick={previewSequence} disabled={!chain.length}><Play size={13} />连续预览</button>
            <button className="primary-button" onClick={() => void submitExport()} disabled={!chain.length || busy || exportPending}><ArrowDownToLine size={14} />导出整片</button>
          </div>
        </header>
        <SequenceTrack key={project!.id + ':' + chain[0]?.id} clips={clips} focused={focused} onFocus={locateScene} onMove={reorderScene} />
        <footer className="track-footer">
          <span><span className="live-dot" />{activeRuns.length ? String(activeRuns.length) + ' 个生成任务运行中' : '拖动片段可调整镜头顺序'}</span>
          <div>
            {!!missingClips.length && <button className="track-missing-button" onClick={() => locateScene(missingClips[0].node.id)}>{missingClips.length} 个镜头缺少成片</button>}
            {latestExport && <button className="track-export-status" onClick={() => setShowExports(true)}>
              {['queued', 'rendering'].includes(latestExport.status) ? <LoaderCircle size={12} className="spin" /> : <Film size={12} />}
              {exportLabels[latestExport.status]} · 导出记录
            </button>}
          </div>
        </footer>
      </section>
    </>}
    {toast && <div className="toast" role="status"><span>{toast}</span><button aria-label="关闭提示" onClick={() => setToast('')}><X size={15} /></button></div>}
    {showProjects && (deleteTarget
      ? <DeleteProjectDialog target={deleteTarget} error={deleteError} busy={busy} onCancel={() => { setDeleteTarget(null); setDeleteError(''); }} onConfirm={() => void deleteProject(deleteTarget)} />
      : <Dialog title="你的故事" onClose={() => setShowProjects(false)}>{projectList}<div className="dialog-footer"><button className="text-button" onClick={() => fileInput.current?.click()}><Upload size={14} />导入备份</button>{graph && <button className="secondary-button" onClick={() => setShowProjects(false)}>回到画布</button>}</div></Dialog>)}
    {generateIds && graph && (() => {
      const items = generateIds.map(nodeId => {
        const itemNode = graph.nodes.find(n => n.id === nodeId);
        const itemModel = itemNode ? sceneModel(itemNode, parameters.model, parameters.resolution, modelOptions) : { model: parameters.model, resolution: parameters.resolution };
        const itemDur = itemNode ? sceneDuration(itemNode, parameters.duration, minDur, maxDur, itemModel.spec?.durations) : parameters.duration;
        const itemRatio = itemNode ? sceneAspectRatio(itemNode, parameters.ratio, itemModel.spec?.aspectRatios) : parameters.ratio;
        const itemVideos = videoReferences(graph, nodeId);
        const itemVideoDurs = itemVideos.map(v => v.videoDuration || 0).filter(d => d > 0);
        const itemCost = estimateSceneCost(itemModel.spec, itemModel.resolution, itemDur, itemVideos.length ? itemVideoDurs : undefined);
        return { nodeId, itemNode, itemModel, itemDur, itemRatio, itemVideos, itemCost };
      });
      const knownCosts = items.filter(it => it.itemCost);
      const totalEstimate = knownCosts.reduce((sum, it) => sum + (it.itemCost?.total || 0), 0);
      const anyVideos = items.some(it => it.itemVideos.length > 0);
      return <Dialog title={config?.mode === 'demo' ? '运行本地演示' : '确认生成镜头'} onClose={() => { if (!busy) setGenerateIds(null); }}><div className="generation-summary"><span className="large-number">{String(generateIds.length).padStart(2, '0')}</span><div>个独立视频任务<p>{knownCosts.length ? `预估合计约 ${formatMoney(totalEstimate)}（标准时段 ×1${anyVideos ? '，含参考视频 V2V 档位' : ''}，最终以平台结算为准）` : '按各镜头所选模型、分辨率、画幅与时长提交'}</p></div></div><div className="generation-items">{items.map(({ nodeId, itemNode, itemModel, itemDur, itemRatio, itemCost }) => <div key={nodeId}><Film size={16} /><span>{itemNode?.title}</span><span>{itemModel.model} · {itemModel.resolution} ({resolutionPixelSpec(itemModel.resolution, itemRatio)}) · {itemDur}s{itemCost ? ` · 约 ${itemCost.formattedTotal}` : ''}</span></div>)}</div><p className="dialog-note">{config?.mode === 'demo' ? '将生成带有演示标记的本地风景短片，用于体验队列、预览和下载。内容并非 AI 生成，不消耗额度。' : '会调用已配置的真实视频接口并可能计费；预估价参照模型广场标准时段，实际扣费以平台使用记录为准。关闭页面不影响后台任务。'}</p><div className="generation-reference-context">{generateIds.map(sceneId => { const refs = imageReferences(graph, sceneId); const vRefs = videoReferences(graph, sceneId); return (refs.length || vRefs.length) ? <div key={sceneId}><strong>{graph.nodes.find(n => n.id === sceneId)?.title} · {refs.length ? `${refs.length} 张参考图` : ''}{refs.length && vRefs.length ? ' · ' : ''}{vRefs.length ? `${vRefs.length} 段参考视频` : ''}</strong><div className="reference-thumbnails">{refs.map((n, i) => <figure key={n.id}><img src={url(`/api/images/${n.imageId}`)} alt={n.title} /><figcaption>{i + 1} · {imageRoleLabels[n.imageRole || 'character']} · {n.title}</figcaption></figure>)}{vRefs.map((n, i) => <figure key={n.id} className="reference-video-figure"><img src={url(`/api/videos/${n.videoId}/poster`)} alt={n.title} /><figcaption>Video {i + 1} · {n.videoDuration ? `${n.videoDuration}s · ` : ''}{n.keepAudio ? '保留原声' : '静音重绘'} · {n.title}</figcaption></figure>)}</div></div> : null; })}</div>{(generateIds.some(sceneId => imageReferences(graph, sceneId).length > 0) || anyVideos) && <p className="warning-copy">{config?.mode === 'demo' ? '本地演示将记录参考图/视频快照；示意短片不响应参考素材。' : anyVideos ? '提交时将自动上传参考视频与参考图（上传本身不计视频生成费），提示词按 Video 1 / Picture 1 顺序引用。' : items.some(it => it.itemModel.spec?.imageInputMode === 'first_last_frame') ? '所选模型仅支持首尾帧：第 1 张图片将作为首帧（first_frame），第 2 张将作为尾帧（last_frame）自动上传提交。' : '提交时将自动上传参考图（上传本身不计视频生成费），提示词按 Picture 1、Picture 2 顺序引用。'}</p>}{runs.some(r => generateIds.includes(r.sceneId) && r.status === 'uncertain') && <p className="warning-copy">选中镜头存在结果待确认的旧任务，创建新版本可能重复计费。建议先核对旧 task_id。</p>}<div className="dialog-footer"><button className="secondary-button" disabled={busy} onClick={() => setGenerateIds(null)}>返回编辑</button><button className="primary-button" disabled={busy || !config?.configured} onClick={() => void submitGeneration()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Play size={14} />}{busy ? '正在提交' : config?.configured ? '确认运行' : '后端尚未配置密钥'}</button></div></Dialog>;
    })()}
    {showSettings && <Dialog title="生成服务与模型目录" wide onClose={() => setShowSettings(false)}><div className="service-status"><span className="live-dot" /><strong>{config?.mode === 'live' ? '真实接口模式' : '本地演示模式'}</strong><span>{config?.configured ? '可用' : '未配置'}</span></div><p className="dialog-note">默认模型：{parameters.model} · {parameters.resolution} · {parameters.duration} 秒 · {parameters.ratio}。API Key 由本机后端保存，不进入浏览器、画布备份或前端代码。</p>
      <div className="models-catalog-box"><div className="section-heading">已拉取的视频模型与清晰度价卡（{modelOptions.length}）<button type="button" className="text-button" disabled={modelsLoading} onClick={() => void refreshModels(true)}><RefreshCw size={12} className={modelsLoading ? 'spin' : ''} />刷新模型列表</button></div>
        {modelsCatalog?.error && <p className="warning-copy">{modelsCatalog.error}</p>}
        <div className="models-catalog-grid">{modelOptions.map(opt => { const resList = opt.resolutions || [opt.resolution]; return <div className="model-catalog-card" key={opt.model}><div className="model-catalog-head"><strong title={opt.model}>{opt.model}</strong><span className="model-proto-tag">{opt.pricing?.unit === 'job' ? '按次' : '按秒'}</span></div><div className="model-catalog-tiers">{resList.map(res => { const t = findPricingTier(opt.pricing, res); const u = opt.pricing?.unit === 'job' ? '次' : '秒'; return <span key={res} className="catalog-tier-chip"><b>{res}</b>{t ? ` ¥${t.standard}/${u}` : ''}</span>; })}</div><div className="model-catalog-meta">{opt.supportsReferenceVideo ? <span className="catalog-v2v-tag">支持 V2V</span> : null}{opt.durations?.length ? <span>时长 {opt.durations[0]}–{opt.durations[opt.durations.length - 1]}s</span> : null}{opt.generateAudio?.length ? <span>有声可控</span> : null}{opt.draft ? <span>样片转正</span> : null}</div></div>; })}</div>
      </div>
      <div className="settings-instructions"><p>启动前在后端 .env 中配置：</p><code>VIDEO_MODE=live<br />VIDEO_API_KEY=你的密钥<br />VIDEO_MODEL=seedance-2.6-official-a<br />VIDEO_RESOLUTION=720p<br />VIDEO_DURATION=10<br />VIDEO_DOWNLOAD_HOSTS=api.huanling.icu</code><p>重启后端生效。已接入幻灵 AI 视频通用协议（/v1/videos/models、/v1/videos/requests、/v1/video-uploads 分块上传）并兼容 MiniMax-H3 旧接口。</p></div><p className="subtle">默认接口：https://api.huanling.icu<br />演示视频带有 LOCAL DEMO 标记，不能代替真实模型效果。</p><div className="dialog-footer"><button className="secondary-button" onClick={async () => { try { setConfig(await get('/api/config')); await refreshModels(true); } catch { notify('无法连接服务'); } }}><RefreshCw size={14} />刷新状态与模型</button><button className="primary-button" onClick={() => setShowSettings(false)}>回到创作</button></div></Dialog>}
    {showHelp && <Dialog title="画布操作指南" onClose={() => setShowHelp(false)}><div className="help-list"><p><strong>新增镜头</strong>点击画布右上角「＋新增镜头」或左侧「加镜头」。新卡片会自动定位，填写提示词后点击卡内「生成」。</p><p><strong>移动与选择</strong>拖动卡片标题或非编辑区域移动。勾选卡片复选框或 Ctrl 点击可多选，Shift 拖动框选。滚轮缩放，拖动画布空白处即可平移（左键、中键和右键均可）。</p><p><strong>三种连接</strong>绿色左右端口连接播放顺序；蓝色端口引用共享文本；紫色端口引用人物、场景或风格图片。点击镜头详情「新增并引用参考图」可以自动连线，再在新卡片上传图片。也可在右侧面板用下拉菜单连接和断开。</p><p><strong>版本与费用</strong>修改输入不自动生成。新版本保留旧结果，选中的版本用于序列预览和整片导出。镜头连线不保证人物一致或无缝衔接。</p><p><strong>快捷键</strong>Ctrl+Z 撤销，Ctrl+Shift+Z 重做，Ctrl+D 复制，Delete 移除。编辑文本时保留原生键盘行为。</p><p><strong>保存与备份</strong>输入停止后自动保存；本地草稿与未确认请求会保留。JSON 备份只含画布，不包含视频文件或密钥。</p></div></Dialog>}
    {showTasks && <Dialog title="任务与素材" wide onClose={() => setShowTasks(false)}><p className="dialog-note">关闭页面后后台仍会处理已提交任务。移除节点不会删除任务或视频。不同模式的旧任务需在相同模式下恢复。</p><div className="task-list">{runs.map(run => <div className="task-row" key={run.id}><div><strong>{run.snapshot.title} <small>v{run.version} · {run.mode === 'demo' ? '演示' : '真实'}</small></strong><Status run={run} /><p>{run.error || (run.taskId ? `task_id: ${run.taskId}` : '已保存提交快照')}</p>{run.progress != null && !terminal.has(run.status) && <span>{run.progress}%</span>}</div><div className="task-actions">{graph?.nodes.some(n => n.id === run.sceneId) && <button className="text-button" onClick={() => { setFocused(run.sceneId); setShowTasks(false); void flow.fitView({ nodes: [{ id: run.sceneId }], duration: 250, maxZoom: 0.9 }); }}>定位</button>}{run.assetUrl && <a className="secondary-button" href={url(run.assetUrl) + '?download=true'} download><ArrowDownToLine size={14} />下载</a>}{['download_failed', 'download_wait', 'poll_wait'].includes(run.status) && <button className="secondary-button" disabled={busy} onClick={() => void runAction(run)}><RefreshCw size={14} />{run.status === 'poll_wait' ? '继续查询' : '重试下载'}</button>}{run.status === 'uncertain' && <button className="secondary-button" disabled={busy} onClick={() => void runAction(run, true)}>关联 task_id</button>}</div></div>)}{!runs.length && <p className="empty-copy">还没有生成任务。先从一个镜头开始。</p>}</div></Dialog>}
    {referenceTarget && graph && <Dialog title="添加镜头参考素材（图片 / V2V 视频）" wide onClose={() => setReferenceScene(null)}>
      <ReferencePicker key={referenceTarget.id} images={graph.nodes.filter(node => node.kind === 'image')} references={imageReferences(graph, referenceTarget.id)}
        limit={config?.referenceImages?.maxCount ?? 9}
        videos={graph.nodes.filter(node => node.kind === 'video')} videoReferences={videoReferences(graph, referenceTarget.id)}
        videoLimit={config?.referenceVideos?.maxCount ?? 3}
        onApply={sources => {
          try {
            change(current => appendImageReferences(current, referenceTarget.id, sources, config?.referenceImages?.maxCount ?? 9));
            setReferenceScene(null);
            notify('参考素材已添加到镜头');
          } catch (error) { notify((error as Error).message); }
        }}
        onApplyVideos={sources => {
          try {
            change(current => appendVideoReferences(current, referenceTarget.id, sources, config?.referenceVideos?.maxCount ?? 3));
            setReferenceScene(null);
            notify('参考视频已添加到镜头');
          } catch (error) { notify((error as Error).message); }
        }}
        onNew={() => { setReferenceScene(null); addNode('image', referenceTarget.id); }}
        onNewVideo={() => { setReferenceScene(null); addNode('video', referenceTarget.id); }} />
    </Dialog>}
    {recoverRun && <Dialog title="关联已有任务" onClose={() => { if (!busy) setRecoverRun(null); }}>
      <p className="dialog-note">填写在服务商后台核实过的 task_id。此操作只恢复查询，不重新生成。</p>
      <form onSubmit={e => { e.preventDefault(); if (recoverTaskId.trim()) void submitRunAction(recoverRun, recoverTaskId.trim()); }}>
        <label>task_id <input aria-label="task_id" value={recoverTaskId} onChange={e => setRecoverTaskId(e.target.value)} disabled={busy} required /></label>
        <div className="dialog-footer"><button type="button" className="secondary-button" onClick={() => setRecoverRun(null)} disabled={busy}>取消</button><button type="submit" className="primary-button" disabled={busy || !recoverTaskId.trim()}>恢复查询</button></div>
      </form>
    </Dialog>}
    {preview && (() => {
      const { node, run } = preview[previewIndex];
      return <Dialog title={'序列预览 · ' + (previewIndex + 1) + ' / ' + preview.length} wide onClose={() => setPreview(null)}>
        <div className="sequence-player"><video key={run?.id} src={run?.assetUrl ? url(run.assetUrl) : undefined} controls autoPlay playsInline aria-label={node.title}
          onEnded={() => setPreviewIndex(index => Math.min(index + 1, preview.length - 1))} /></div>
        <div className="dialog-footer"><span>{node.title} · v{run?.version}{run?.mode === 'demo' ? ' · 本地演示短片' : ''}</span>
          <div className="button-row">
            <button className="secondary-button" disabled={previewIndex === 0} onClick={() => setPreviewIndex(i => i - 1)}><ArrowLeft size={14} />上一镜头</button>
            <button className="primary-button" disabled={previewIndex >= preview.length - 1} onClick={() => setPreviewIndex(i => i + 1)}>下一镜头<ArrowRight size={14} /></button>
          </div>
        </div>
      </Dialog>;
    })()}
    {showExports && <Dialog title="整片导出" wide onClose={() => setShowExports(false)}>
      <p className="dialog-note">按提交时的镜头顺序和版本在本机拼接。导出完成后可在这里下载 MP4。</p>
      <div className="export-history">{exports.map(item => <article className="export-row" key={item.id}>
        <div className="export-details"><strong>{item.title}</strong><span>{item.clips.length} 镜头 · {new Date(item.createdAt * 1000).toLocaleString('zh-CN')}</span>
          <p>{item.clips.map(clip => clip.title + ' v' + clip.version).join(' → ')}</p>{item.error && <p className="warning-copy">{item.error}</p>}
        </div>
        {item.assetUrl ? <a className="primary-button" href={url(item.assetUrl) + '?download=true'} download><ArrowDownToLine size={15} />下载 MP4</a> :
          <span className="export-badge">{item.status !== 'failed' && <LoaderCircle size={13} className="spin" />}{exportLabels[item.status]}</span>}
      </article>)}</div>
      {!exports.length && <p className="empty-copy">暂无导出记录。</p>}
    </Dialog>}
  </div>;
}

function ReferenceEditor({ graph, sceneId, change, connect, kind = 'text' }: { graph: Graph; sceneId: string; change: (next: Graph | ((old: Graph) => Graph)) => void; connect: (edge: CanvasEdge) => void; kind?: 'text' | 'image' | 'video' }) {
  const { url } = useApi();
  const [source, setSource] = useState(''), image = kind === 'image', video = kind === 'video';
  const refs = graph.edges.filter(e => e.kind === kind && e.target === sceneId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  function move(index: number, offset: number) { const other = index + offset; if (other < 0 || other >= refs.length) return; const order = [...refs]; [order[index], order[other]] = [order[other], order[index]]; change(g => { order.forEach((edge, i) => { const current = g.edges.find(e => e.id === edge.id); if (current) current.order = i; }); return g; }); }
  return <><div className={`reference-list ${image ? 'image-reference-list' : video ? 'video-reference-list' : ''}`}>{refs.map((edge, index) => { const node = graph.nodes.find(n => n.id === edge.source)!; return <div key={edge.id}><span>{image ? node.imageId ? <img src={url(`/api/images/${node.imageId}`)} alt={node.title} /> : <Layers3 size={18} /> : video ? node.videoId ? <img src={url(`/api/videos/${node.videoId}/poster`)} alt={node.title} /> : <Video size={18} /> : <Text size={12} />}<span>{image && `${index + 1} · ${imageRoleLabels[node.imageRole || 'character']} · `}{video && `Video ${index + 1} · ${node.videoDuration ? `${node.videoDuration}s · ` : ''}`}{node.title}{(image && !node.imageId || video && !node.videoId) && <small>待上传</small>}</span></span><div><IconButton title={image ? '图片引用前移' : video ? '视频引用前移' : '引用前移'} disabled={index === 0} onClick={() => move(index, -1)}><ArrowLeft size={11} /></IconButton><IconButton title={image ? '图片引用后移' : video ? '视频引用后移' : '引用后移'} disabled={index === refs.length - 1} onClick={() => move(index, 1)}><ArrowRight size={11} /></IconButton><IconButton title={image ? '断开图片引用' : video ? '断开视频引用' : '断开文本引用'} onClick={() => change(g => ({ ...g, edges: g.edges.filter(e => e.id !== edge.id) }))}><X size={12} /></IconButton></div></div>; })}</div><div className="inline-connect"><select aria-label={image ? '选择要引用的参考图' : video ? '选择要引用的参考视频' : '选择要引用的共享文本'} value={source} onChange={e => setSource(e.target.value)}><option value="">{image ? '引用已有参考图…' : video ? '引用已有参考视频…' : '添加共享文本…'}</option>{graph.nodes.filter(n => n.kind === kind && !refs.some(e => e.source === n.id)).map(n => <option value={n.id} key={n.id}>{n.title}</option>)}</select><IconButton title={image ? '连接参考图' : video ? '连接参考视频' : '连接共享文本'} disabled={!source || !graph.nodes.some(n => n.id === source && n.kind === kind) || refs.some(e => e.source === source)} onClick={() => { connect({ id: id(), source, target: sceneId, kind, order: refs.length ? Math.max(...refs.map(e => e.order)) + 1 : 0 }); setSource(''); }}><Plus size={14} /></IconButton></div></>;
}
function ConnectionEditor({ graph, sceneId, connect, disconnect }: { graph: Graph; sceneId: string; connect: (edge: CanvasEdge) => void; disconnect: (id: string) => void }) {
  const [target, setTarget] = useState('');
  const edge = graph.edges.find(e => e.kind === 'sequence' && e.source === sceneId);
  return edge ? <div className="existing-connection"><span><ArrowRight size={14} />{graph.nodes.find(n => n.id === edge.target)?.title}</span><IconButton title="断开镜头顺序" onClick={() => disconnect(edge.id)}><X size={13} /></IconButton></div> : <div className="inline-connect"><select aria-label="选择下一个镜头" value={target} onChange={e => setTarget(e.target.value)}><option value="">选择下一个镜头…</option>{graph.nodes.filter(n => n.kind === 'scene' && n.id !== sceneId).map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select><IconButton title="连接下一个镜头" disabled={!target || !graph.nodes.some(n => n.id === target)} onClick={() => { connect({ id: id(), source: sceneId, target, kind: 'sequence', order: 0 }); setTarget(''); }}><Link2 size={14} /></IconButton></div>;
}
function Versions({ sceneId, graph, runs, choose, action, busy }: { sceneId: string; graph: Graph; runs: Run[]; choose: (run: Run) => void; action: (run: Run, recover?: boolean) => Promise<void>; busy: boolean }) {
  const { url } = useApi();
  const versions = runs.filter(r => r.sceneId === sceneId);
  return <div className="versions">{versions.map(run => <div className={`version ${graph.selectedVersions[sceneId] === run.id ? 'chosen' : ''}`} key={run.id}><div className="version-top"><strong>v{run.version}<span>{run.mode === 'demo' ? '演示' : '真实'} · {run.snapshot.payload.model} · {run.snapshot.payload.duration}s</span></strong><Status run={run} /></div><small>{new Date(run.createdAt * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>{run.error && <p className="version-error">{run.error}</p>}<details className="snapshot-details"><summary>提交快照</summary><p>{run.snapshot.finalPrompt}</p>{(!!run.snapshot.references?.length || !!run.snapshot.videoReferences?.length) && <div className="reference-thumbnails snapshot-images">{(run.snapshot.references || []).map((image, i) => <figure key={`${image.nodeId}-${i}`}><img src={url(image.url)} alt={`${image.title} · 此版本参考图`} /><figcaption>{i + 1} · {imageRoleLabels[image.role]} · {image.title}</figcaption></figure>)}{(run.snapshot.videoReferences || []).map((video, i) => <figure key={`${video.nodeId}-v-${i}`} className="reference-video-figure"><img src={url(video.posterUrl)} alt={`${video.title} · 此版本参考视频`} /><figcaption>Video {i + 1} · {video.duration}s · {video.title}</figcaption></figure>)}</div>}</details><div className="version-actions">{run.assetUrl && <><button onClick={() => choose(run)} disabled={graph.selectedVersions[sceneId] === run.id}>{graph.selectedVersions[sceneId] === run.id ? <><Check size={12} />已选用</> : '选为使用版本'}</button><a aria-label={`下载版本 ${run.version}`} href={url(run.assetUrl) + '?download=true'} download><Download size={14} /></a></>}{['download_failed', 'download_wait', 'poll_wait'].includes(run.status) && <button disabled={busy} onClick={() => void action(run)}><RefreshCw size={12} />{run.status === 'poll_wait' ? '恢复查询' : '重试下载'}</button>}{run.status === 'uncertain' && <button disabled={busy} onClick={() => void action(run, true)}>关联已有 task_id</button>}</div></div>)}{!versions.length && <div className="empty-version"><Layers3 size={23} strokeWidth={1.3} /><p>还没有版本</p><small>生成后会保留每一次的输入与结果。</small></div>}</div>;
}
