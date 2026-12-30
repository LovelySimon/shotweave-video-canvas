export type Kind = 'scene' | 'text' | 'note' | 'image' | 'video';
export type ImageRole = 'character' | 'background' | 'style' | 'first_frame' | 'last_frame';
export type VideoRole = 'reference_video' | 'motion_video';
export const imageRoleLabels: Record<ImageRole, string> = { character: '人物', background: '场景', style: '风格', first_frame: '首帧', last_frame: '尾帧' };
export const videoRoleLabels: Record<VideoRole, string> = { reference_video: '参考视频', motion_video: '动作视频' };
export type ReferenceImage = { id: string; url: string; width: number; height: number; bytes: number };
export type ImageSnapshot = ReferenceImage & { nodeId: string; title: string; role: ImageRole; description: string };
export type ReferenceVideo = { id: string; url: string; posterUrl: string; mime: string; ext: string; width: number; height: number; duration: number; hasAudio: boolean; bytes: number };
export type VideoSnapshot = ReferenceVideo & { nodeId: string; title: string; role: VideoRole; keepAudio: boolean; description: string };
export type SceneModel = string;
export type PricingTier = {
  standard: number;
  refVideo?: number;
  note?: string;
};
export type ModelPricing = {
  currency: string;
  unit: 'second' | 'job';
  updatedAt?: string;
  tiers: Record<string, PricingTier>;
  refVideoFormula?: 'per_output_second' | 'output_plus_input_seconds';
};
export type ModelOption = {
  model: string;
  displayName?: string;
  resolution: string;
  label: string;
  protocol?: 'common' | 'minimax_h3';
  resolutions?: string[];
  sizes?: string[];
  durations?: number[];
  aspectRatios?: string[];
  generateAudio?: boolean[];
  draft?: boolean;
  textToVideo?: boolean;
  imageInputMode?: 'reference' | 'first_last_frame' | 'none';
  supportsFirstFrame?: boolean;
  supportsLastFrame?: boolean;
  maxReferenceImages?: number;
  supportsReferenceVideo?: boolean;
  maxReferenceVideos?: number;
  supportsMotionVideo?: boolean;
  taskTypes?: string[];
  rules?: string[];
  pricing?: ModelPricing | null;
  capabilitiesKnown?: boolean;
};
export type ModelsCatalog = {
  source: 'live' | 'fallback' | 'demo';
  updatedAt: number;
  error: string | null;
  models: ModelOption[];
};
export type PriceEstimate = {
  currency: string;
  unit: 'second' | 'job';
  unitPrice: number;
  total: number;
  refVideoUnitPrice?: number;
  usingRefVideoRate?: boolean;
  note?: string;
  formattedUnit: string;
  formattedTotal: string;
};

const RESOLUTION_SHORT_SIDE: Record<string, number> = {
  '480p': 480,
  '672p': 672,
  '720p': 720,
  '768p': 768,
  '1080p': 1080,
  '2k': 1440,
  '4k': 2160,
};

const RESOLUTION_LABELS: Record<string, string> = {
  '480p': '标清 SD',
  '672p': '长时长档',
  '720p': '高清 HD',
  '768p': '高清 768P',
  '1080p': '全高清 FHD',
  '2k': '2K 超清',
  '4k': '4K 超清',
};

export function resolutionTag(resolution: string): string {
  return RESOLUTION_LABELS[resolution.toLowerCase()] || resolution;
}

export function resolutionPixelSpec(resolution: string, aspectRatio = '16:9'): string {
  if (!aspectRatio || aspectRatio === 'adaptive') return '随参考素材自适应';
  const key = resolution.toLowerCase();
  const shortSide = RESOLUTION_SHORT_SIDE[key];
  if (!shortSide) return resolution;
  const parts = aspectRatio.split(':').map(Number);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return `${shortSide}p`;
  const [rw, rh] = parts;
  const even = (n: number) => Math.round(n / 2) * 2;
  if (key === '2k' && rw === 1 && rh === 1) return '2048×2048';
  if (key === '2k' && rw === 4 && rh === 3) return '2048×1536';
  if (key === '2k' && rw === 3 && rh === 4) return '1536×2048';
  if (key === '480p' && rw === 16 && rh === 9) return '854×480';
  if (key === '480p' && rw === 9 && rh === 16) return '480×854';
  if (key === '768p' && rw === 16 && rh === 9) return '1366×768';
  if (key === '768p' && rw === 9 && rh === 16) return '768×1366';
  if (rw >= rh) {
    const h = shortSide;
    const w = even((shortSide * rw) / rh);
    return `${w}×${h}`;
  }
  const w = shortSide;
  const h = even((shortSide * rh) / rw);
  return `${w}×${h}`;
}

export function formatMoney(amount: number, currency = '¥'): string {
  const fixed = amount.toFixed(2);
  return `${currency}${fixed}`;
}

export function findPricingTier(pricing: ModelPricing | null | undefined, resolution: string): PricingTier | null {
  if (!pricing?.tiers) return null;
  if (pricing.tiers[resolution]) return pricing.tiers[resolution];
  const lower = resolution.toLowerCase();
  for (const [k, tier] of Object.entries(pricing.tiers)) {
    if (k.toLowerCase() === lower) return tier;
  }
  const values = Object.values(pricing.tiers);
  return values.length === 1 ? values[0] : null;
}

export function estimateSceneCost(spec: ModelOption | undefined, resolution: string, duration: number, videoDurations?: number[]): PriceEstimate | null {
  const pricing = spec?.pricing;
  const tier = findPricingTier(pricing, resolution);
  if (!pricing || !tier) return null;
  const currency = pricing.currency || '¥';
  const hasRefVideos = Boolean(videoDurations && videoDurations.length > 0);
  const usingRefVideoRate = Boolean(hasRefVideos && tier.refVideo != null);
  const unitPrice = usingRefVideoRate ? tier.refVideo! : tier.standard;
  let total: number;
  if (pricing.unit === 'job') {
    total = unitPrice;
  } else if (usingRefVideoRate && pricing.refVideoFormula === 'output_plus_input_seconds') {
    const inputSeconds = (videoDurations || []).reduce((sum, item) => sum + Math.max(0, item), 0);
    total = Math.round(unitPrice * (duration + inputSeconds) * 100) / 100;
  } else {
    total = Math.round(unitPrice * duration * 100) / 100;
  }
  const unitLabel = pricing.unit === 'job' ? '次' : '秒';
  const unitStr = `${currency}${Number(unitPrice.toFixed(2)).toString()}/${unitLabel}`;
  return {
    currency,
    unit: pricing.unit,
    unitPrice,
    total,
    refVideoUnitPrice: tier.refVideo,
    usingRefVideoRate,
    note: tier.note,
    formattedUnit: unitStr,
    formattedTotal: formatMoney(total, currency),
  };
}
export type CanvasNode = { id: string; kind: Kind; title: string; prompt: string; x: number; y: number; duration?: number | null; model?: SceneModel | null; resolution?: string | null; aspectRatio?: string | null; imageId?: string | null; imageRole?: ImageRole | null; videoId?: string | null; videoRole?: VideoRole | null; videoDuration?: number | null; keepAudio?: boolean | null };
export type CanvasEdge = { id: string; source: string; target: string; kind: 'sequence' | 'text' | 'image' | 'video'; order: number };
export type Graph = { title: string; brief: string; nodes: CanvasNode[]; edges: CanvasEdge[]; viewport: { x: number; y: number; zoom: number }; selectedVersions: Record<string, string>; sequenceStart: string | null };
export type FilmExport = { id: string; projectId: string; title: string; clips: { sceneId: string; runId: string; title: string; version: number }[]; status: 'queued' | 'rendering' | 'ready' | 'failed'; error: string | null; createdAt: number; assetUrl: string | null };
export type Project = { id: string; graph: Graph; revision: number; updatedAt: number };
export type ProjectSummary = {
  id: string; title: string; updatedAt: number; sceneCount: number; revision: number;
  runCount: number; activeRunCount: number; exportCount: number; activeExportCount: number;
};
export type ProjectDeletion = {
  id: string; deleted: true; deletedAt: number;
  removed: { runs: number; exports: number; threads: number; messages: number; approvals: number; images: number; videos?: number; files: number };
};
export type Run = { id: string; projectId: string; sceneId: string; version: number; mode: 'demo' | 'live'; status: string; taskId: string | null; progress: number | null; error: string | null; assetUrl: string | null; posterUrl?: string | null; createdAt: number; updatedAt: number; snapshot: { title: string; scenePrompt: string; finalPrompt: string; protocol?: string; references?: ImageSnapshot[]; videoReferences?: VideoSnapshot[]; referenceTransport?: string; payload: { model: string; resolution: string; duration: number; ratio?: string; aspect_ratio?: string; prompt?: string; content?: { type: string; text: string }[] } } };
export type Config = { mode: 'demo' | 'live'; configured: boolean; referenceImages?: { liveReady: boolean; maxBytes: number; maxCount?: number }; referenceVideos?: { liveReady: boolean; maxBytes: number; maxCount?: number; minDuration?: number; maxDuration?: number }; durationRange?: { min: number; max: number }; modelOptions?: ModelOption[]; modelsSource?: 'live' | 'fallback' | 'demo'; modelsError?: string | null; parameters: { model: string; resolution: string; duration: number; ratio: string } };
const MODEL_RESOLUTIONS: Record<string, string> = { 'minimax-h3-2K': '2K', 'H3-768P': '768P', 'MiniMax-H3': '768P' };
export function sceneModel(node: CanvasNode, fallbackModel = 'minimax-h3-2K', fallbackResolution = '2K', options?: ModelOption[]): { model: SceneModel; resolution: string; spec?: ModelOption } {
  const byId = new Map((options || []).map(item => [item.model, item]));
  const chosen = node.model || fallbackModel;
  const spec = byId.get(chosen);
  if (spec) {
    const allowedRes = spec.resolutions?.length ? spec.resolutions : [spec.resolution];
    const resolution = node.resolution && allowedRes.includes(node.resolution) ? node.resolution : spec.resolution;
    return { model: spec.model, resolution, spec };
  }
  if (node.model && node.model in MODEL_RESOLUTIONS) return { model: node.model, resolution: MODEL_RESOLUTIONS[node.model] };
  if (node.model) return { model: node.model, resolution: node.resolution || fallbackResolution };
  const resolved = fallbackModel in MODEL_RESOLUTIONS ? fallbackModel : (options?.[0]?.model || 'minimax-h3-2K');
  const fallbackSpec = byId.get(resolved);
  return fallbackSpec
    ? { model: resolved, resolution: fallbackSpec.resolution || MODEL_RESOLUTIONS[resolved] || fallbackResolution, spec: fallbackSpec }
    : { model: resolved, resolution: MODEL_RESOLUTIONS[resolved] || fallbackResolution };
}
export function sceneDuration(node: CanvasNode, fallback = 10, min = 5, max = 15, allowed?: number[]): number {
  if (allowed && allowed.length) {
    if (typeof node.duration === 'number' && Number.isInteger(node.duration) && allowed.includes(node.duration)) return node.duration;
    if (allowed.includes(fallback)) return fallback;
    return allowed.reduce((best, item) => Math.abs(item - fallback) < Math.abs(best - fallback) ? item : best, allowed[0]);
  }
  return typeof node.duration === 'number' && Number.isInteger(node.duration) && node.duration >= min && node.duration <= max ? node.duration : fallback;
}
export function sceneAspectRatio(node: CanvasNode, fallback = '16:9', allowed?: string[]): string {
  if (allowed && allowed.length) {
    if (node.aspectRatio && allowed.includes(node.aspectRatio)) return node.aspectRatio;
    if (allowed.includes(fallback)) return fallback;
    return allowed[0];
  }
  return node.aspectRatio || fallback;
}

export const id = () => crypto.randomUUID();
export function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable((value as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const clone = <T,>(value: T): T => structuredClone(value);

export function seedGraph(example = true): Graph {
  const scenes = [
    { title: '花田奔跑', prompt: '一只金毛犬在向日葵花田里慢动作奔跑，低机位跟拍，花瓣随微风摇动。' },
    { title: '停下的瞬间', prompt: '金毛犬停下脚步，微风吹动毛发，镜头缓缓推近它明亮的眼睛。' },
    { title: '追逐落日', prompt: '金毛犬望向远处的落日，花田在暖风中摇曳，镜头缓缓拉远，留下温暖的剪影。' },
  ];
  const nodes: CanvasNode[] = example ? [
    { id: id(), kind: 'text', title: '角色与视觉风格', prompt: '同一只金毛犬，暖金色毛发，向日葵花田，电影感光线，真实自然的质感。', x: 390, y: -150 },
    ...scenes.map((n, i): CanvasNode => ({ ...n, id: id(), kind: 'scene', x: i * 400, y: 220 })),
    { id: id(), kind: 'note', title: '导演手记', prompt: '先试一个镜头，满意后再生成其余场景。\n顺序线决定播放顺序，文本线引用共同设定。', x: -40, y: -130 },
  ] : [{ id: id(), kind: 'scene', title: '第一个镜头', prompt: '', x: 200, y: 150 }];
  const sceneNodes = nodes.filter(n => n.kind === 'scene');
  const edges: CanvasEdge[] = example ? [
    ...sceneNodes.map(n => ({ id: id(), source: nodes[0].id, target: n.id, kind: 'text' as const, order: 0 })),
    ...sceneNodes.slice(0, -1).map((n, i) => ({ id: id(), source: n.id, target: sceneNodes[i + 1].id, kind: 'sequence' as const, order: 0 })),
  ] : [];
  return { title: example ? '向日葵的一天' : '未命名短片', brief: '', nodes, edges, viewport: { x: 40, y: example ? -155 : -50, zoom: 0.85 }, selectedVersions: {}, sequenceStart: sceneNodes[0].id };
}

export function edgeError(graph: Graph, candidate: CanvasEdge): string | null {
  const a = graph.nodes.find(n => n.id === candidate.source), b = graph.nodes.find(n => n.id === candidate.target);
  if (!a || !b || a.id === b.id) return '请选择两个不同的有效节点';
  if (graph.edges.some(e => e.kind === candidate.kind && e.source === a.id && e.target === b.id)) return '这两个节点已经连接';
  if (candidate.kind === 'text') return a.kind === 'text' && b.kind === 'scene' ? null : '文本引用只能从共享文本连接到镜头';
  if (candidate.kind === 'image') return a.kind === 'image' && b.kind === 'scene' ? null : '图片引用只能从参考图连接到镜头';
  if (candidate.kind === 'video') return a.kind === 'video' && b.kind === 'scene' ? null : '视频引用只能从参考视频连接到镜头';
  if (a.kind !== 'scene' || b.kind !== 'scene') return '顺序线只能连接两个镜头';
  if (graph.edges.some(e => e.kind === 'sequence' && (e.source === a.id || e.target === b.id))) return '顺序不能分叉或汇合，请先断开旧顺序线';
  let current = b.id;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    if (current === a.id) return '镜头顺序不能构成循环';
    seen.add(current);
    const next = graph.edges.find(e => e.kind === 'sequence' && e.source === current);
    if (!next) break;
    current = next.target;
  }
  return null;
}

export function finalPrompt(graph: Graph, sceneId: string): string {
  const node = graph.nodes.find(n => n.id === sceneId);
  const refs = graph.edges.filter(e => e.kind === 'text' && e.target === sceneId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const images = imageReferences(graph, sceneId).map((n, i) => `[Picture ${i + 1} / 参考图 ${i + 1} · ${imageRoleLabels[n.imageRole || 'character']}：${n.title}]${n.prompt.trim() ? '\n' + n.prompt.trim() : ''}`);
  const videos = videoReferences(graph, sceneId).map((n, i) => `[Video ${i + 1} / 参考视频 ${i + 1} · ${videoRoleLabels[n.videoRole || 'reference_video']}：${n.title}]${n.prompt.trim() ? '\n' + n.prompt.trim() : ''}`);
  return [graph.brief, ...refs.map(e => graph.nodes.find(n => n.id === e.source)?.prompt || ''), ...images, ...videos, node?.prompt || ''].map(p => p.trim()).filter(Boolean).join('\n\n');
}

export function imageReferences(graph: Graph, sceneId: string): CanvasNode[] {
  return graph.edges.filter(e => e.kind === 'image' && e.target === sceneId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(e => graph.nodes.find(n => n.id === e.source)).filter((n): n is CanvasNode => n?.kind === 'image');
}

export function videoReferences(graph: Graph, sceneId: string): CanvasNode[] {
  return graph.edges.filter(e => e.kind === 'video' && e.target === sceneId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(e => graph.nodes.find(n => n.id === e.source)).filter((n): n is CanvasNode => n?.kind === 'video');
}

export function sequences(graph: Graph): CanvasNode[][] {
  const sceneNodes = graph.nodes.filter(n => n.kind === 'scene');
  const next = new Map(graph.edges.filter(e => e.kind === 'sequence').map(e => [e.source, e.target]));
  const targets = new Set(next.values());
  return sceneNodes.filter(n => !targets.has(n.id)).map(root => {
    const chain: CanvasNode[] = [], seen = new Set<string>();
    let current: CanvasNode | undefined = root;
    while (current && !seen.has(current.id)) { chain.push(current); seen.add(current.id); current = sceneNodes.find(n => n.id === next.get(current!.id)); }
    return chain;
  });
}

export function moveSequenceClip(graph: Graph, source: string, target: string): Graph {
  if (source === target) return graph;
  const chain = sequences(graph).find(nodes => nodes.some(node => node.id === source));
  if (!chain) return graph;
  const order = chain.map(node => node.id);
  const destination = order.indexOf(target);
  if (destination < 0) return graph;
  order.splice(order.indexOf(source), 1);
  order.splice(destination, 0, source);
  const members = new Set(order);
  const sequenceEdges = graph.edges.filter(edge => edge.kind === 'sequence' && members.has(edge.source));
  const edges = graph.edges.filter(edge => !sequenceEdges.includes(edge));
  order.slice(0, -1).forEach((nodeId, index) => {
    const nextId = order[index + 1];
    edges.push(sequenceEdges.find(edge => edge.source === nodeId && edge.target === nextId) ||
      { id: id(), source: nodeId, target: nextId, kind: 'sequence', order: 0 });
  });
  return { ...graph, edges, sequenceStart: order[0] };
}

export function appendImageReferences(graph: Graph, sceneId: string, sourceIds: string[], maxCount: number): Graph {
  const current = graph.edges.filter(edge => edge.kind === 'image' && edge.target === sceneId)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const existing = new Set(current.map(edge => edge.source));
  const available = new Set(graph.nodes.filter(node => node.kind === 'image' && node.imageId).map(node => node.id));
  const additions = [...new Set(sourceIds)].filter(source => available.has(source) && !existing.has(source));
  if (!additions.length || !graph.nodes.some(node => node.id === sceneId && node.kind === 'scene')) return graph;
  if (current.length + additions.length > maxCount) throw new Error('最多引用 ' + maxCount + ' 张参考图');
  if (graph.edges.length + additions.length > 600) throw new Error('项目最多保存 600 条连线');
  const order = new Map(current.map((edge, index) => [edge.id, index]));
  return { ...graph, edges: [
    ...graph.edges.map(edge => order.has(edge.id) ? { ...edge, order: order.get(edge.id)! } : edge),
    ...additions.map((source, index): CanvasEdge => ({ id: id(), source, target: sceneId, kind: 'image', order: current.length + index })),
  ] };
}

export function appendVideoReferences(graph: Graph, sceneId: string, sourceIds: string[], maxCount: number): Graph {
  const current = graph.edges.filter(edge => edge.kind === 'video' && edge.target === sceneId)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const existing = new Set(current.map(edge => edge.source));
  const available = new Set(graph.nodes.filter(node => node.kind === 'video' && node.videoId).map(node => node.id));
  const additions = [...new Set(sourceIds)].filter(source => available.has(source) && !existing.has(source));
  if (!additions.length || !graph.nodes.some(node => node.id === sceneId && node.kind === 'scene')) return graph;
  if (current.length + additions.length > maxCount) throw new Error('最多引用 ' + maxCount + ' 段参考视频');
  if (graph.edges.length + additions.length > 600) throw new Error('项目最多保存 600 条连线');
  const order = new Map(current.map((edge, index) => [edge.id, index]));
  return { ...graph, edges: [
    ...graph.edges.map(edge => order.has(edge.id) ? { ...edge, order: order.get(edge.id)! } : edge),
    ...additions.map((source, index): CanvasEdge => ({ id: id(), source, target: sceneId, kind: 'video', order: current.length + index })),
  ] };
}

export function removeNodes(graph: Graph, ids: Set<string>): Graph {
  const result = clone(graph);
  result.nodes = result.nodes.filter(n => !ids.has(n.id));
  result.edges = result.edges.filter(e => !ids.has(e.source) && !ids.has(e.target));
  result.selectedVersions = Object.fromEntries(Object.entries(result.selectedVersions).filter(([key]) => !ids.has(key)));
  if (result.sequenceStart && ids.has(result.sequenceStart)) result.sequenceStart = null;
  return result;
}

export function copyNodes(graph: Graph, ids: Set<string>): { graph: Graph; copiedIds: string[] } {
  const result = clone(graph), mapping = new Map<string, string>();
  for (const n of graph.nodes.filter(n => ids.has(n.id))) { const next = id(); mapping.set(n.id, next); result.nodes.push({ ...n, id: next, title: n.title + ' 副本', x: n.x + 48, y: n.y + 60 }); }
  for (const e of graph.edges.filter(e => ids.has(e.source) && ids.has(e.target))) result.edges.push({ ...e, id: id(), source: mapping.get(e.source)!, target: mapping.get(e.target)! });
  // Runs and chosen versions are deliberately not cloned into new scenes.
  return { graph: result, copiedIds: [...mapping.values()] };
}

export const terminal = new Set(['saved', 'failed', 'cancelled', 'canceled', 'uncertain', 'download_failed']);
export const labels: Record<string, string> = { queued: '等待提交', submitting: '提交中', upstream_queued: '上游排队', generating: '生成中', querying: '查询中', poll_wait: '等待查询', download_pending: '等待归档', downloading: '下载归档中', download_wait: '等待下载重试', saved: '已归档', failed: '生成失败', cancelled: '上游已取消', canceled: '上游已取消', uncertain: '结果待确认', download_failed: '下载失败' };
