from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class CanvasNode(StrictModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    kind: Literal["scene", "text", "note", "image", "video"]
    title: str = Field(max_length=120)
    prompt: str = Field(default="", max_length=12000)
    x: float = Field(ge=-100000, le=100000)
    y: float = Field(ge=-100000, le=100000)
    duration: int | None = Field(default=None, ge=1, le=60)
    model: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_.:/-]{1,120}$")
    resolution: str | None = Field(default=None, max_length=32)
    aspectRatio: str | None = Field(default=None, max_length=24)
    imageId: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    imageRole: Literal["character", "background", "style", "first_frame", "last_frame"] | None = None
    videoId: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    videoRole: Literal["reference_video", "motion_video"] | None = None
    videoDuration: float | None = Field(default=None, gt=0, le=60)
    keepAudio: bool | None = None


class CanvasEdge(StrictModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    source: str
    target: str
    kind: Literal["sequence", "text", "image", "video"]
    order: int = Field(default=0, ge=0, le=10000)


class Viewport(StrictModel):
    x: float = 0
    y: float = 0
    zoom: float = Field(default=0.8, ge=0.15, le=2)


class Graph(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    brief: str = Field(default="", max_length=12000)
    nodes: list[CanvasNode] = Field(default_factory=list, max_length=150)
    edges: list[CanvasEdge] = Field(default_factory=list, max_length=600)
    viewport: Viewport = Field(default_factory=Viewport)
    selectedVersions: dict[str, str] = Field(default_factory=dict, max_length=150)
    sequenceStart: str | None = None

    @model_validator(mode="after")
    def valid_graph(self):
        nodes = {n.id: n for n in self.nodes}
        if len(nodes) != len(self.nodes) or len({e.id for e in self.edges}) != len(self.edges):
            raise ValueError("节点或连线 ID 重复")
        incoming, outgoing, pairs = {}, {}, set()
        for edge in self.edges:
            if edge.source not in nodes or edge.target not in nodes or edge.source == edge.target:
                raise ValueError("连线端点无效")
            a, b = nodes[edge.source], nodes[edge.target]
            pair = (edge.kind, edge.source, edge.target)
            if pair in pairs:
                raise ValueError("请勿重复连接")
            pairs.add(pair)
            if edge.kind == "text":
                if a.kind != "text" or b.kind != "scene":
                    raise ValueError("文本引用只能从共享文本连接到镜头")
            elif edge.kind == "image":
                if a.kind != "image" or b.kind != "scene":
                    raise ValueError("图片引用只能从参考图连接到镜头")
            elif edge.kind == "video":
                if a.kind != "video" or b.kind != "scene":
                    raise ValueError("视频引用只能从参考视频连接到镜头")
            else:
                if a.kind != "scene" or b.kind != "scene":
                    raise ValueError("顺序线只能连接镜头")
                if edge.source in outgoing or edge.target in incoming:
                    raise ValueError("镜头序列不能分叉或汇合，请断开旧顺序线")
                outgoing[edge.source] = edge.target
                incoming[edge.target] = edge.source
        for node_id in outgoing:
            seen, current = set(), node_id
            while current in outgoing:
                if current in seen:
                    raise ValueError("镜头序列不能构成循环")
                seen.add(current)
                current = outgoing[current]
        if any(n.kind != "scene" and n.duration is not None for n in self.nodes):
            raise ValueError("只有镜头节点可以设置时长")
        if any(n.kind != "scene" and n.model is not None for n in self.nodes):
            raise ValueError("只有镜头节点可以设置模型")
        if any(n.kind != "scene" and (n.resolution is not None or n.aspectRatio is not None) for n in self.nodes):
            raise ValueError("只有镜头节点可以设置分辨率或画幅")
        legacy_h3 = {None, "minimax-h3-2K", "H3-768P", "MiniMax-H3"}
        for n in self.nodes:
            if n.kind == "scene" and n.duration is not None and n.model in legacy_h3 and not (5 <= n.duration <= 15):
                raise ValueError("MiniMax-H3 镜头时长必须为 5 到 15 秒")
        if any(node_id not in nodes or nodes[node_id].kind != "scene" for node_id in self.selectedVersions):
            raise ValueError("选用版本必须属于有效镜头")
        if self.sequenceStart and (self.sequenceStart not in nodes or nodes[self.sequenceStart].kind != "scene"):
            raise ValueError("序列起点必须是有效镜头")
        return self

    def final_prompt(self, scene_id: str) -> str:
        scene = next((n for n in self.nodes if n.id == scene_id and n.kind == "scene"), None)
        if scene is None or not scene.prompt.strip():
            raise ValueError("请先填写镜头 prompt")
        by_id = {n.id: n for n in self.nodes}
        refs = sorted((e for e in self.edges if e.target == scene_id and e.kind == "text"), key=lambda e: (e.order, e.id))
        images = self.image_references(scene_id)
        videos = self.video_references(scene_id)
        roles = {"character": "人物", "background": "场景", "style": "风格", "first_frame": "首帧", "last_frame": "尾帧"}
        video_roles = {"reference_video": "参考视频", "motion_video": "动作视频"}
        descriptions = [f"[Picture {i + 1} / 参考图 {i + 1} · {roles[n.imageRole or 'character']}：{n.title}]" + (f"\n{n.prompt.strip()}" if n.prompt.strip() else "") for i, n in enumerate(images)]
        video_descriptions = [f"[Video {i + 1} / 参考视频 {i + 1} · {video_roles[n.videoRole or 'reference_video']}：{n.title}]" + (f"\n{n.prompt.strip()}" if n.prompt.strip() else "") for i, n in enumerate(videos)]
        return "\n\n".join(part.strip() for part in [self.brief, *(by_id[e.source].prompt for e in refs), *descriptions, *video_descriptions, scene.prompt] if part.strip())

    def image_references(self, scene_id: str) -> list[CanvasNode]:
        by_id = {n.id: n for n in self.nodes}
        refs = sorted((e for e in self.edges if e.target == scene_id and e.kind == "image"), key=lambda e: (e.order, e.id))
        return [by_id[e.source] for e in refs]

    def video_references(self, scene_id: str) -> list[CanvasNode]:
        by_id = {n.id: n for n in self.nodes}
        refs = sorted((e for e in self.edges if e.target == scene_id and e.kind == "video"), key=lambda e: (e.order, e.id))
        return [by_id[e.source] for e in refs]

    def sequence(self, root: str) -> list[CanvasNode]:
        nodes = {node.id: node for node in self.nodes if node.kind == "scene"}
        next_scene = {edge.source: edge.target for edge in self.edges if edge.kind == "sequence"}
        if root not in nodes or root in next_scene.values():
            raise ValueError("所选镜头序列已变化，请重新选择")
        result = [nodes[root]]
        while result[-1].id in next_scene:
            result.append(nodes[next_scene[result[-1].id]])
        return result


class Mutation(StrictModel):
    requestId: str = Field(pattern=r"^[a-zA-Z0-9_-]{16,100}$")


class CreateProject(Mutation):
    graph: Graph


class SaveProject(CreateProject):
    revision: int = Field(ge=1)


class DeleteProject(Mutation):
    revision: int = Field(ge=1)


class Generate(Mutation):
    projectId: str
    revision: int = Field(ge=1)
    sceneIds: list[str] = Field(min_length=1, max_length=20)


class CreateExport(Mutation):
    projectId: str
    revision: int = Field(ge=1)
    sequenceStart: str
    runIds: list[str] = Field(min_length=1, max_length=150)


class RecoverTask(Mutation):
    taskId: str = Field(pattern=r"^[a-zA-Z0-9_.:-]{1,200}$")


class UploadImage(Mutation):
    dataUrl: str = Field(max_length=2900000)


class AssistantChat(Mutation):
    projectId: str = Field(min_length=1, max_length=80)
    threadId: str = Field(pattern=r"^[a-zA-Z0-9_-]{16,80}$")
    message: str = Field(min_length=1, max_length=12000)
    writeMode: Literal["read_only", "edit"] = "read_only"


class AssistantDeleteRequest(Mutation):
    projectId: str = Field(min_length=1, max_length=80)
    nodeId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")


class AssistantApprovalDecision(Mutation):
    decision: Literal["approve", "reject"]
