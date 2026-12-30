import { createHash, randomUUID } from 'node:crypto';
import { Type } from 'typebox';

export const TOOL_LABELS = {
  canvas_read: '读取画布',
  canvas_options: '查看视频模型参数',
  canvas_add_node: '新增节点',
  canvas_update_node: '修改节点',
  canvas_request_delete_node: '申请删除节点（需确认）',
  canvas_connect: '连接节点',
  canvas_disconnect: '断开连线',
  canvas_set_project: '修改项目设定',
};

export const TOOL_NAMES = Object.keys(TOOL_LABELS);
const nodeKinds = ['scene', 'text', 'note', 'image', 'video'];
const imageRoles = ['character', 'background', 'style', 'first_frame', 'last_frame'];
const videoRoles = ['reference_video', 'motion_video'];
const optionalText = Type.Optional(Type.String());
const optionalNumber = Type.Optional(Type.Number());
const nullableText = Type.Optional(Type.Union([Type.String(), Type.Null()]));
const nullableNumber = Type.Optional(Type.Union([Type.Number(), Type.Null()]));
const optionalKind = Type.Optional(Type.Union(nodeKinds.map(kind => Type.Literal(kind))));
const optionalRole = Type.Optional(Type.Union([...imageRoles.map(role => Type.Literal(role)), Type.Null()]));
const optionalVideoRole = Type.Optional(Type.Union([...videoRoles.map(role => Type.Literal(role)), Type.Null()]));
const optionalBoolean = Type.Optional(Type.Union([Type.Boolean(), Type.Null()]));

function nodeIsValidKind(kind) {
  return nodeKinds.includes(kind);
}

function autoPosition(graph, kind) {
  const scenes = graph.nodes.filter(node => node.kind === 'scene');
  if (kind === 'scene') {
    const maxX = graph.nodes.length ? Math.max(...graph.nodes.map(node => node.x)) : -420;
    return { x: maxX + 420, y: scenes[0]?.y ?? 0 };
  }
  const anchor = scenes[0] ?? graph.nodes[0] ?? { x: 0, y: 280 };
  let x = anchor.x;
  let y = (graph.nodes.length ? Math.min(...graph.nodes.map(node => node.y)) : anchor.y) - 280;
  while (graph.nodes.some(node => Math.abs(node.x - x) < 300 && Math.abs(node.y - y) < 220)) x += 340;
  return { x, y };
}

function compactText(value, limit = 180) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function compactNode(node) {
  const value = { id: node.id, kind: node.kind, title: node.title };
  if (node.prompt) {
    value.promptPreview = compactText(node.prompt);
    value.promptLength = node.prompt.length;
  }
  for (const field of ['duration', 'model', 'resolution', 'aspectRatio', 'imageRole', 'imageId', 'videoRole', 'videoId', 'videoDuration', 'keepAudio']) {
    if (node[field] !== undefined && node[field] !== null) value[field] = node[field];
  }
  return value;
}

function compactEdge(edge, includeId = false) {
  return {
    ...(includeId ? { id: edge.id } : {}),
    source: edge.source, target: edge.target, kind: edge.kind, order: edge.order,
  };
}

function nodeIdentity(node) {
  return { id: node.id, kind: node.kind, title: node.title };
}

function compactMutation(result, outcome) {
  return {
    projectId: result.projectId, revision: result.revision, updatedAt: result.updatedAt,
    ...outcome,
  };
}

export function createCanvasTools({ apiBaseUrl, projectId, policy }) {
  const base = String(apiBaseUrl).replace(/\/+$/, '');
  const projectUrl = `${base}/api/projects/${encodeURIComponent(projectId)}`;
  const writeMode = policy?.mode === 'edit' ? 'edit' : 'read_only';
  const policyToken = String(policy?.token || '');

  async function request(url, options = {}) {
    const response = await fetch(url, options);
    let data;
    try { data = await response.json(); } catch { data = undefined; }
    if (!response.ok) {
      const reason = typeof data?.detail === 'string' ? data.detail : `HTTP ${response.status}`;
      throw new Error(reason);
    }
    return data;
  }

  async function readProject(signal) {
    return request(projectUrl, { headers: { accept: 'application/json' }, signal });
  }

  async function mutateGraph(signal, mutate) {
    const current = await readProject(signal);
    const graph = current.graph;
    const outcome = await mutate(graph) ?? {};
    const saved = await request(projectUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-shotweave-assistant-policy': policyToken,
      },
      body: JSON.stringify({ requestId: randomUUID(), revision: current.revision, graph }),
      signal,
    });
    return { projectId, revision: saved.revision, updatedAt: saved.updatedAt, ...outcome };
  }

  function requireNode(graph, nodeId) {
    const node = graph.nodes.find(item => item.id === nodeId);
    if (!node) throw new Error(`找不到节点 ${nodeId}；请先用 canvas_read 查看当前节点 ID`);
    return node;
  }

  function readSuccess(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value) }], details: { changed: false } };
  }

  function mutationSuccess(summary, value) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ summary, ...value }) }],
      details: { changed: true, revision: value.revision },
    };
  }

  const tools = [
    {
      name: 'canvas_read', label: '读取画布', description: '读取当前项目的最新画布与 revision。默认返回紧凑节点索引、提示词预览和连线，不返回全部长提示词或坐标；需要完整提示词或坐标时设置 detail=full，并用 nodeIds 限定相关节点。修改前先调用；其他项目不可见。',
      promptSnippet: 'canvas_read：先读紧凑画布索引；需要完整文本时按 nodeIds 只读相关节点',
      parameters: Type.Object({
        detail: Type.Optional(Type.Union([Type.Literal('index'), Type.Literal('full')])),
        nodeIds: Type.Optional(Type.Array(Type.String())),
        kinds: Type.Optional(Type.Array(Type.Union(nodeKinds.map(kind => Type.Literal(kind))))),
        includeEdges: Type.Optional(Type.Boolean()),
      }),
      async execute(_toolCallId, params, signal) {
        const project = await readProject(signal);
        const graph = project.graph;
        const requestedIds = Array.isArray(params.nodeIds) ? [...new Set(params.nodeIds)] : null;
        if (requestedIds) {
          const missing = requestedIds.find(id => !graph.nodes.some(node => node.id === id));
          if (missing) throw new Error(`找不到节点 ${missing}；请先读取画布索引确认真实 ID`);
        }
        let selected = requestedIds
          ? graph.nodes.filter(node => requestedIds.includes(node.id))
          : graph.nodes;
        if (Array.isArray(params.kinds) && params.kinds.length) {
          selected = selected.filter(node => params.kinds.includes(node.kind));
        }
        const detail = params.detail === 'full' ? 'full' : 'index';
        const nodes = selected.map(node => detail === 'full' ? node : compactNode(node));
        const selectedIds = new Set(selected.map(node => node.id));
        const edges = params.includeEdges === false ? [] : graph.edges.filter(edge => {
          if (requestedIds) return selectedIds.has(edge.source) || selectedIds.has(edge.target);
          if (Array.isArray(params.kinds) && params.kinds.length) return selectedIds.has(edge.source) && selectedIds.has(edge.target);
          return true;
        }).map(edge => compactEdge(edge, detail === 'full'));
        return readSuccess({
          projectId, revision: project.revision, updatedAt: project.updatedAt,
          project: { title: graph.title, brief: graph.brief || '' }, sequenceStart: graph.sequenceStart || null,
          detail, nodeCount: graph.nodes.length, returnedNodeCount: nodes.length,
          edgeCount: graph.edges.length, returnedEdgeCount: edges.length, nodes, edges,
        });
      },
    },
    {
      name: 'canvas_options', label: '查看视频模型参数', description: '读取画布当前可用的视频模型目录、分辨率、时长范围、画幅和默认参数，用于选择符合规格的镜头参数。不会提交任务或计费。',
      promptSnippet: 'canvas_options：查看可用视频模型与参数范围',
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, signal) {
        const config = await request(`${base}/api/config`, { headers: { accept: 'application/json' }, signal });
        return readSuccess({
          mode: config.mode, durationRange: config.durationRange, parameters: config.parameters,
          models: (config.modelOptions || []).map(model => ({
            model: model.model, displayName: model.displayName, resolution: model.resolution,
            resolutions: model.resolutions, durations: model.durations, aspectRatios: model.aspectRatios,
            imageInputMode: model.imageInputMode, supportsFirstFrame: model.supportsFirstFrame,
            supportsLastFrame: model.supportsLastFrame, maxReferenceImages: model.maxReferenceImages,
            supportsReferenceVideo: model.supportsReferenceVideo, maxReferenceVideos: model.maxReferenceVideos,
            supportsMotionVideo: model.supportsMotionVideo,
            pricing: model.pricing,
          })),
        });
      },
    },
    {
      name: 'canvas_add_node', label: '新增节点',
      description: '新增一个节点。kind=scene 是视频镜头（可带 prompt/title/模型参数），text 是可被镜头引用的共享设定，image 是参考图卡，note 是备注。未填 x/y 时自动放置。新增镜头若没有 sequenceStart 会成为播放起点。返回新节点 ID 和最新 revision。',
      promptSnippet: 'canvas_add_node：新增镜头、共享文本、参考图或备注',
      promptGuidelines: ['新增节点后如需顺序播放，再用 canvas_connect 连接；不要假设已有镜头自动相连。'],
      parameters: Type.Object({
        kind: Type.Union(nodeKinds.map(kind => Type.Literal(kind))),
        title: optionalText, prompt: optionalText,
        x: optionalNumber, y: optionalNumber,
        duration: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
        model: nullableText, resolution: nullableText, aspectRatio: nullableText,
        imageRole: optionalRole, videoRole: optionalVideoRole, keepAudio: optionalBoolean,
      }),
      async execute(_toolCallId, params, signal) {
        if (!nodeIsValidKind(params.kind)) throw new Error('kind 必须是 scene、text、image、video 或 note');
        if (params.kind !== 'scene' && [params.duration, params.model, params.resolution, params.aspectRatio].some(value => value !== undefined && value !== null)) {
          throw new Error('只有 scene 镜头可以设置 duration、model、resolution 或 aspectRatio');
        }
        if (params.kind !== 'image' && params.imageRole !== undefined && params.imageRole !== null) {
          throw new Error('imageRole 只能用于 image 参考图节点');
        }
        if (params.kind !== 'video' && (params.videoRole !== undefined && params.videoRole !== null || params.keepAudio !== undefined && params.keepAudio !== null)) {
          throw new Error('videoRole 和 keepAudio 只能用于 video 参考视频节点');
        }
        return mutateGraph(signal, graph => {
          if (graph.nodes.length >= 150) throw new Error('画布已达到 150 个节点的上限');
          const position = autoPosition(graph, params.kind);
          const kind = params.kind;
          const count = graph.nodes.filter(node => node.kind === kind).length + 1;
          const defaultTitle = kind === 'scene' ? `镜头 ${String(count).padStart(2, '0')}` : kind === 'text' ? '共享设定' : kind === 'image' ? '新的参考图' : kind === 'video' ? '白模参考视频' : '创作备注';
          const node = {
            id: randomUUID(), kind, title: (params.title || defaultTitle).slice(0, 120), prompt: (params.prompt || '').slice(0, 12000),
            x: params.x ?? position.x, y: params.y ?? position.y,
          };
          if (kind === 'scene') {
            for (const field of ['duration', 'model', 'resolution', 'aspectRatio']) {
              if (params[field] !== undefined) node[field] = params[field];
            }
          }
          if (kind === 'image' && params.imageRole != null) node.imageRole = params.imageRole;
          if (kind === 'video') {
            node.videoRole = params.videoRole ?? 'reference_video';
            node.keepAudio = params.keepAudio ?? false;
          }
          graph.nodes.push(node);
          if (kind === 'scene' && !graph.sequenceStart) graph.sequenceStart = node.id;
          return { node, nodeCount: graph.nodes.length };
        }).then(result => mutationSuccess(
          `已新增${result.node.kind === 'scene' ? '镜头' : '节点'}「${result.node.title}」`,
          compactMutation(result, { node: nodeIdentity(result.node), nodeCount: result.nodeCount }),
        ));
      },
    },
    {
      name: 'canvas_update_node', label: '修改节点',
      description: '按节点 ID 修改一个节点的标题、提示词、位置或参数。只提供要修改的字段；传 null 可清除可空参数（如 duration、model、resolution、aspectRatio、imageRole）。镜头才可设置 duration/model/resolution/aspectRatio；image 才可设置 imageRole。',
      promptSnippet: 'canvas_update_node：按 ID 修改一个节点的文本或参数',
      parameters: Type.Object({
        nodeId: Type.String(), title: optionalText, prompt: optionalText,
        x: optionalNumber, y: optionalNumber,
        duration: nullableNumber, model: nullableText, resolution: nullableText, aspectRatio: nullableText,
        imageRole: optionalRole, videoRole: optionalVideoRole, keepAudio: optionalBoolean,
      }),
      async execute(_toolCallId, params, signal) {
        return mutateGraph(signal, graph => {
          const node = requireNode(graph, params.nodeId);
          const sceneOnly = ['duration', 'model', 'resolution', 'aspectRatio'];
          if (sceneOnly.some(field => params[field] !== undefined) && node.kind !== 'scene') throw new Error('只有 scene 镜头可以设置 duration、model、resolution 或 aspectRatio');
          if (params.imageRole !== undefined && node.kind !== 'image') throw new Error('imageRole 只能用于 image 参考图节点');
          if ((params.videoRole !== undefined || params.keepAudio !== undefined) && node.kind !== 'video') throw new Error('videoRole 和 keepAudio 只能用于 video 参考视频节点');
          const changed = [];
          for (const field of ['title', 'prompt', 'x', 'y', 'duration', 'model', 'resolution', 'aspectRatio', 'imageRole', 'videoRole', 'keepAudio']) {
            if (params[field] === undefined) continue;
            node[field] = params[field];
            changed.push(field);
          }
          if (!changed.length) throw new Error('没有提供要修改的字段');
          return { node: nodeIdentity(node), changedFields: changed };
        }).then(result => mutationSuccess(
          `已修改节点「${result.node.title}」的 ${result.changedFields.join('、')}`,
          compactMutation(result, { node: result.node, changedFields: result.changedFields }),
        ));
      },
    },
    {
      name: 'canvas_request_delete_node', label: '申请删除节点（需确认）',
      description: '按节点 ID 提交删除申请。这个工具不会删除任何内容；后端会记录目标节点、受影响的连线和当前版本，用户必须在画布中单独点击确认后才会删除。只应在用户明确要求移除节点时使用。',
      promptSnippet: 'canvas_request_delete_node：提交待用户确认的节点删除申请，不会立即删除',
      parameters: Type.Object({ nodeId: Type.String() }),
      async execute(_toolCallId, params, signal) {
        if (writeMode !== 'edit') throw new Error('本轮是只读模式，不能申请删除节点');
        const requestId = `del_${createHash('sha256').update(`${policyToken}:${_toolCallId}`).digest('hex').slice(0, 48)}`;
        const result = await request(`${base}/api/assistant/tool/delete-requests`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-shotweave-assistant-policy': policyToken },
          body: JSON.stringify({ requestId, projectId, nodeId: params.nodeId }),
          signal,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          details: { changed: false, approval: result.approval },
        };
      },
    },
    {
      name: 'canvas_connect', label: '连接节点',
      description: '创建一条连线。kind=sequence：scene→scene 的播放顺序，每个镜头最多一个前序和后继，不能分叉、汇合或成环。kind=text：共享文本 text→scene 引用。kind=image：参考图 image→scene 引用。order 是引用顺序（越小越靠前）；不填时图片/文本连接追加在末尾。',
      promptSnippet: 'canvas_connect：连接播放顺序、共享文本或参考图',
      parameters: Type.Object({
        sourceId: Type.String(), targetId: Type.String(),
        kind: Type.Union([Type.Literal('sequence'), Type.Literal('text'), Type.Literal('image'), Type.Literal('video')]),
        order: Type.Optional(Type.Integer()),
      }),
      async execute(_toolCallId, params, signal) {
        return mutateGraph(signal, graph => {
          const source = requireNode(graph, params.sourceId);
          const target = requireNode(graph, params.targetId);
          if (source.id === target.id) throw new Error('不能连接节点自身');
          if (params.kind === 'sequence') {
            if (source.kind !== 'scene' || target.kind !== 'scene') throw new Error('顺序线只能连接两个 scene 镜头');
            if (graph.edges.some(edge => edge.kind === 'sequence' && edge.source === source.id)) throw new Error('源镜头已有后继；请先用 canvas_disconnect 断开旧顺序线，避免分叉');
            if (graph.edges.some(edge => edge.kind === 'sequence' && edge.target === target.id)) throw new Error('目标镜头已有前序；请先用 canvas_disconnect 断开旧顺序线，避免汇合');
          } else if (params.kind === 'text') {
            if (source.kind !== 'text' || target.kind !== 'scene') throw new Error('文本引用必须从 text 共享文本指向 scene 镜头');
          } else if (params.kind === 'video') {
            if (source.kind !== 'video' || target.kind !== 'scene') throw new Error('视频引用必须从 video 参考视频指向 scene 镜头');
          } else {
            if (source.kind !== 'image' || target.kind !== 'scene') throw new Error('图片引用必须从 image 参考图指向 scene 镜头');
          }
          if (graph.edges.some(edge => edge.kind === params.kind && edge.source === source.id && edge.target === target.id)) throw new Error('这两个节点之间已有同类型连线');
          if (graph.edges.length >= 600) throw new Error('画布已达到 600 条连线上限');
          let order = params.order;
          if (order == null) {
            order = params.kind === 'sequence' ? 0 : Math.max(-1, ...graph.edges.filter(edge => edge.kind === params.kind && edge.target === target.id).map(edge => edge.order)) + 1;
          }
          const edge = { id: randomUUID(), source: source.id, target: target.id, kind: params.kind, order };
          graph.edges.push(edge);
          // Follow the new sequence to the first predecessor and keep a valid default chain.
          if (params.kind === 'sequence' && !graph.sequenceStart) {
            let root = source;
            const incoming = new Map(graph.edges.filter(item => item.kind === 'sequence').map(item => [item.target, item.source]));
            while (incoming.has(root.id)) root = graph.nodes.find(item => item.id === incoming.get(root.id)) ?? root;
            graph.sequenceStart = root.id;
          }
          return { edge: compactEdge(edge, true), edgeCount: graph.edges.length, sourceTitle: source.title, targetTitle: target.title };
        }).then(result => mutationSuccess(
          `已连接「${result.sourceTitle}」→「${result.targetTitle}」`,
          compactMutation(result, { edge: result.edge, edgeCount: result.edgeCount }),
        ));
      },
    },
    {
      name: 'canvas_disconnect', label: '断开连线', description: '断开一条连线。传 edgeId，或传 sourceId + targetId + kind。不会删除节点或历史成片。',
      promptSnippet: 'canvas_disconnect：按 edgeId 或端点断开连线',
      parameters: Type.Object({
        edgeId: optionalText, sourceId: optionalText, targetId: optionalText,
        kind: Type.Optional(Type.Union([Type.Literal('sequence'), Type.Literal('text'), Type.Literal('image'), Type.Literal('video')])),
      }),
      async execute(_toolCallId, params, signal) {
        if (!params.edgeId && !(params.sourceId && params.targetId && params.kind)) throw new Error('请提供 edgeId，或同时提供 sourceId、targetId、kind');
        return mutateGraph(signal, graph => {
          const edge = graph.edges.find(item => params.edgeId ? item.id === params.edgeId : item.source === params.sourceId && item.target === params.targetId && item.kind === params.kind);
          if (!edge) throw new Error('找不到匹配的连线；请先用 canvas_read 查看当前 edgeId');
          graph.edges = graph.edges.filter(item => item.id !== edge.id);
          return { removedEdge: compactEdge(edge, true), edgeCount: graph.edges.length };
        }).then(result => mutationSuccess(
          '已断开一条连线',
          compactMutation(result, { removedEdge: result.removedEdge, edgeCount: result.edgeCount }),
        ));
      },
    },
    {
      name: 'canvas_set_project', label: '修改项目设定', description: '修改项目标题或通用设定 brief（brief 会拼在全部镜头最终提示词前面）。只填需要改的字段，不会修改镜头或触发视频生成。',
      promptSnippet: 'canvas_set_project：修改项目名称或通用设定 brief',
      parameters: Type.Object({ title: optionalText, brief: optionalText }),
      async execute(_toolCallId, params, signal) {
        if (params.title === undefined && params.brief === undefined) throw new Error('请提供 title 或 brief');
        if (params.title !== undefined && !params.title.trim()) throw new Error('项目标题不能为空');
        if (params.title !== undefined && params.title.length > 120) throw new Error('项目标题不能超过 120 字符');
        if (params.brief !== undefined && params.brief.length > 12000) throw new Error('通用设定不能超过 12000 字符');
        return mutateGraph(signal, graph => {
          if (params.title !== undefined) graph.title = params.title;
          if (params.brief !== undefined) graph.brief = params.brief;
          const changedFields = ['title', 'brief'].filter(field => params[field] !== undefined);
          return { title: graph.title, changedFields };
        }).then(result => mutationSuccess(
          '已更新项目设定',
          compactMutation(result, { title: result.title, changedFields: result.changedFields }),
        ));
      },
    },
  ];

  // Tool labels belong to the runner's progress stream. This closure keeps
  // validation and mutation in one place rather than duplicating it in Python.
  for (const tool of tools) {
    const inner = tool.execute;
    tool.execute = async (...args) => {
      try { return await inner(...args); }
      catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw new Error(String(error?.message || error).slice(0, 2000));
      }
    };
  }
  if (writeMode === 'read_only') {
    return tools.filter(tool => tool.name === 'canvas_read' || tool.name === 'canvas_options');
  }
  return tools;
}
