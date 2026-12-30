# 镜织 ShotWeave 画布控制接口手册

> 本文件供 AI 助手与自动化脚本快速查阅如何通过本地 HTTP API 读写与控制画布，无需重新通读前后端源码。
> 对应源码参考：`backend/main.py`、`backend/models.py`、`backend/images.py`、`src/App.tsx`。

---

## 1. 基础连接与请求约束

- **Base URL**：`http://127.0.0.1:8000`（仅监听 loopback；`TrustedHostMiddleware` 仅放行 `localhost`、`127.0.0.1`、`testserver`）。
- **请求头要求**（所有 `POST` / `PUT` / `DELETE`）：
  - `Content-Type: application/json`（否则 `415`）。
  - 不要携带外部 `Origin` 请求头（本机 Python / `curl` 不带 `Origin` 即可；非同源 `Origin` 返回 `403`）。
  - 请求体大小上限：`/api/images` 为 **3 MB**，其余写接口为 **2 MB**（否则 `413`）。
- **幂等防重 `requestId`**：
  - 所有 `POST` / `PUT` / `DELETE` 请求体**必须**携带 `requestId`，格式匹配正则 `^[a-zA-Z0-9_-]{16,100}$`（推荐 `str(uuid.uuid4())`）。
  - 同一 `requestId` 携带相同参数重放会直接返回原响应；同一 `requestId` 携带不同参数返回 `409 Conflict`。
- **严格校验（`StrictModel`）**：所有输入模型均设置 `extra="forbid"`，**禁止传入未声明的多余字段**（否则 `422`）。
- **计费红线**：在 `VIDEO_MODE=live` 下，**严禁未经用户明确指示调用 `POST /api/runs`**（该接口会真实向模型服务提交并产生计费）；其余 `GET`、`PUT /api/projects/...`、`POST /api/images` 等操作均不触发视频生成计费。`DELETE /api/projects/{project_id}` 不调用上游生成接口，但会永久删除本地项目数据，调用前须经用户明确确认。

---

## 2. 全部 HTTP 端点一览

| 操作 | 方法与路径 | 说明与关键参数 |
| --- | --- | --- |
| 服务配置与状态 | `GET /api/config` | 返回 `mode`（`demo`/`live`）、`configured`、`referenceImages`（`liveReady`、`maxBytes`、`maxCount`）、`durationRange`（`min=5, max=15`）、`parameters`（`model`, `resolution`, `duration`, `ratio`） |
| 项目列表 | `GET /api/projects` | 返回 `[{id, title, updatedAt, sceneCount, revision, runCount, activeRunCount, exportCount, activeExportCount}]`，按 `updated_at DESC` 排序 |
| 新建项目 | `POST /api/projects` | Body: `{"requestId", "graph"}`（新项目 `graph.selectedVersions` 必须为 `{}`）。返回 `{"id", "graph", "revision": 1, "updatedAt"}` |
| 获取项目详情 | `GET /api/projects/{project_id}` | 返回 `{"id", "graph", "revision", "updatedAt"}` |
| **修改/保存画布** | `PUT /api/projects/{project_id}` | Body: `{"requestId", "revision", "graph"}`。乐观锁校验 `revision`（不匹配返回 `409`）；成功返回 `{"id", "revision": revision+1, "updatedAt"}` |
| **删除项目** | `DELETE /api/projects/{project_id}` | Body: `{"requestId", "revision"}`。`revision` 必须与当前项目一致（否则 `409`）；项目不存在返回 `404`；有活动生成/导出任务或正在运行的 AI 助手对话返回 `409`。成功返回 `{"id", "deleted": true, "deletedAt", "removed": {...}}`，同一 `requestId` 可安全重放 |
| 上传参考图 | `POST /api/images` | Body: `{"requestId", "dataUrl"}`。仅支持静态 PNG/JPEG/WebP（≤ 2 MB、≤ 1600 万像素），后端自动去元数据重编码为 PNG 并按内容 SHA-256 存储，返回 `{"id", "url", "width", "height", "bytes"}` |
| 读取参考图 | `GET /api/images/{image_id}` | `image_id` 为 64 位小写 hex |
| 查询项目任务 | `GET /api/runs?projectId={project_id}` | 返回该项目全部历史与进行中任务（按 `created_at DESC, version DESC`） |
| 提交生成（计费） | `POST /api/runs` | Body: `{"requestId", "projectId", "revision", "sceneIds"}`（1～20 个镜头，原子提交）。校验 prompt 非空、参考图已上传、单镜头参考图 ≤ 9 张、`live` 模式最终 prompt ≤ 7000 字符 |
| 重试查询/下载 | `POST /api/runs/{run_id}/retry` | Body: `{"requestId"}`。仅允许 `poll_wait`、`download_failed`、`download_wait` 状态 |
| 关联待确认任务 | `POST /api/runs/{run_id}/recover` | Body: `{"requestId", "taskId"}`。仅允许 `uncertain` 状态，用于手动绑定后台核实到的 `task_id` |
| 下载/播放成片 | `GET /api/assets/{run_id}` | 仅 `saved` 状态可用，支持 Range；加 `?download=true` 触发附件下载；`/poster` 返回封面 PNG |
| 提交整片导出 | `POST /api/exports` | Body: `{"requestId", "projectId", "revision", "sequenceStart", "runIds"}`。用当前播放链首镜头和有序的已选版本提交，202 返回队列记录，同一请求可重放 |
| 查询导出记录 | `GET /api/exports?projectId={project_id}` | 返回最近 30 条记录，含固定的版本顺序、状态及完成后的 `assetUrl` |
| 播放或下载整片 | `GET /api/exports/{export_id}/video` | 仅已完成记录可用，支持 Range，`?download=true` 触发下载 |

删除项目会在一个本地事务中移除项目画布、全部生成任务记录与对应的成片/封面文件、全部整片导出记录与视频文件、关联的 AI 助手线程/消息/待确认申请及已记录的 Pi 会话文件。参考图按引用关系清理：只有不再出现在任何剩余项目画布或剩余任务快照中的图片才会从数据库和磁盘删除；被其他项目或历史任务共用的图片会保留。活动任务不会被删除接口取消，需等待其结束后再删除。文件在数据库事务提交后清理，若此时单个文件清理失败，项目仍已不可访问，极端情况下可能留下无法通过 API 访问的孤立文件。

---

## 3. `Graph` 画布数据结构与校验规则

### 3.1 顶层 `Graph`

```json
{
  "title": "未命名短片",
  "brief": "",
  "nodes": [],
  "edges": [],
  "viewport": { "x": 0, "y": 0, "zoom": 0.85 },
  "selectedVersions": {},
  "sequenceStart": null
}
```

- `title`：1～120 字符（必填）。
- `brief`：0～12000 字符，项目通用设定，会拼接在所有镜头最终 prompt 最前面。
- `nodes`：最多 **150** 个；`edges`：最多 **600** 条。
- `viewport.zoom`：`[0.15, 2]`。
- `selectedVersions`：`{sceneId: runId}`，修改项目时其中引用的每个 `runId` 必须属于本项目、该镜头且状态为 `'saved'`。
- `sequenceStart`：有效镜头节点 ID 或 `null`（多条独立序列链时用来指定默认播放链起点）。

### 3.2 四类节点 `CanvasNode`

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `id` | `^[a-zA-Z0-9_-]{1,80}$` | 不可重复（推荐 `str(uuid.uuid4())`） |
| `kind` | `"scene"` \| `"text"` \| `"note"` \| `"image"` | 镜头 / 共享文本 / 导演备注 / 参考图 |
| `title` | 0～120 字符 | 卡片标题 |
| `prompt` | 0～12000 字符 | `scene` 为镜头提示词；`text` 为共享设定；`image` 为参考图说明；`note` 为纯备注（不参与生成） |
| `x`, `y` | `[-100000, 100000]` | 画布坐标；新增横向镜头建议在前一镜头基础上 `x + 420` |
| `duration` | `5`～`15` 整数或 `null` | **仅 `kind == "scene"` 允许设置**（非镜头节点必须为 `null`）；为 `null` 时生成采用服务端默认时长（10 秒） |
| `model` | `"minimax-h3-2K"` \| `"H3-768P"` \| `"MiniMax-H3"` \| `null` | **仅 `kind == "scene"` 允许设置**（非镜头节点必须为 `null`）；自动配对分辨率（`2K` / `768P`），为 `null` 时采用服务端默认模型 |
| `imageId` | 64 位 hex 或 `null` | 由 `POST /api/images` 返回的图片内容 SHA-256 |
| `imageRole` | `"character"` \| `"background"` \| `"style"` \| `null` | 参考图用途（人物 / 场景 / 风格） |

### 3.3 三类连线 `CanvasEdge`

```json
{
  "id": "uuid-or-alnum",
  "source": "源节点ID",
  "target": "目标节点ID",
  "kind": "sequence | text | image",
  "order": 0
}
```

| `kind` | 端口方向限制 | 结构约束与语义 |
| --- | --- | --- |
| `"sequence"` | `scene` → `scene` | **仅决定播放顺序**，不向下一镜头传递 prompt 或视频。禁止自环、循环、分叉（同一 `source` 最多 1 条出边）、汇合（同一 `target` 最多 1 条入边） |
| `"text"` | `text` → `scene` | 将共享文本节点内容注入目标镜头 prompt；`order`（0～10000）越小越靠前 |
| `"image"` | `image` → `scene` | 将参考图连接到镜头（单镜头生成时最多 9 条）；按 `(order, id)` 升序编号为 `Picture 1`、`Picture 2`… |

> 同 `kind` + `source` + `target` 的连线不可重复。

### 3.4 最终 Prompt 拼装顺序

`backend/models.py`（`Graph.final_prompt`）与 `src/domain.ts`（`finalPrompt`）按以下顺序用 `\n\n` 拼接非空片段（**不含 `note` 节点，也不含上一镜头内容**）：

1. `graph.brief`（项目通用设定）
2. 按 `(order, id)` 排序的所有 `kind="text"` 引用节点 `prompt`
3. 按 `(order, id)` 排序的所有 `kind="image"` 引用节点说明：
   `[Picture {i+1} / 参考图 {i+1} · {人物|场景|风格}：{node.title}]`（如有 `node.prompt` 则换行追加）
4. 当前 `scene` 节点的 `prompt`

---

## 4. 操控画布标准流程（Python 模板）

```python
import base64
import uuid
from pathlib import Path
import httpx

BASE = "http://127.0.0.1:8000"

with httpx.Client(timeout=15) as client:
    # 1. 找到项目列表（或直接使用已知 project_id）
    projects = client.get(f"{BASE}/api/projects").json()
    project_id = projects[0]["id"]

    # 2. 获取当前最新 graph 与 revision
    proj = client.get(f"{BASE}/api/projects/{project_id}").json()
    graph = proj["graph"]
    revision = proj["revision"]

    # 3. （可选）上传一张本地参考图
    raw = Path("character.png").read_bytes()
    data_url = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    img = client.post(
        f"{BASE}/api/images",
        json={"requestId": str(uuid.uuid4()), "dataUrl": data_url},
    ).json()

    # 4. 修改节点 / 添加镜头 / 连线（保持 Extra 字段为零）
    scene_id = str(uuid.uuid4())
    graph["nodes"].append({
        "id": scene_id,
        "kind": "scene",
        "title": "新镜头",
        "prompt": "填写按 h3-prompt-writing 规范编写的提示词",
        "x": 1600,
        "y": 200,
        "duration": 8,
        "imageId": None,
        "imageRole": None,
    })

    # 5. 提交保存（乐观锁校验 revision）
    res = client.put(
        f"{BASE}/api/projects/{project_id}",
        json={"requestId": str(uuid.uuid4()), "revision": revision, "graph": graph},
    )
    res.raise_for_status()
```

---

## 5. 与用户浏览器画面同步的注意事项

1. **后端改完后浏览器不会自动拉取画布**：前端目前只定时轮询 `GET /api/runs`，不会自动轮询 `GET /api/projects/{id}`。
2. **引导用户同步操作**：通过 `PUT /api/projects/{id}` 更新画布导致服务端 `revision` 递增后，需提示用户在浏览器：
   - 按 **F5 刷新页面** 并重新打开该项目；
   - 若顶部出现黄色提示条「检测到本地草稿与服务端版本冲突」，点击 **「载入服务端版本」**，即可清掉浏览器旧草稿并显示最新画布。
3. **只读查看当前状态**：如需在不发请求的情况下查看用户最新保存的项目或任务报错，可直接以只读模式查询 `data/canvas.sqlite3`（`file:data/canvas.sqlite3?mode=ro`）。

---

## 6. AI 画布助手接口

画布助手由本机 Pi coding agent 运行，模型与工具边界见 [CANVAS_ASSISTANT.md](CANVAS_ASSISTANT.md)。这些接口只操作当前画布，不会自动提交视频生成任务。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/assistant/status` | 返回 `configured`、`provider`、`model`、`endpoint`、`thinkingLevel`、`piVersion` 和配置失败 `reason`；不包含 API Key |
| `GET /api/assistant/messages?projectId={id}&threadId={thread}` | 返回本项目的对话摘要 `{id, role, content, createdAt}` |
| `POST /api/assistant/chat` | JSON `{requestId, projectId, threadId, message, writeMode}`；`writeMode` 为 `read_only`（默认）或 `edit`。返回 `text/event-stream`，事件包括 `delta` / `tool_start` / `tool_end` / `approval` / `status` / `done` / `error` |
| `GET /api/assistant/approvals?projectId={id}&threadId={thread}` | 返回当前线程的删除申请及 `pending` / `approved` / `rejected` / `stale` 状态 |
| `POST /api/assistant/approvals/{id}/decision` | 用户确认接口，JSON `{requestId, decision}`，`decision` 为 `approve` 或 `reject`；只有这里会执行已申请的删除，同一 `requestId` 可安全重放 |

`threadId` 为 16–80 位字母、数字、下划线或连字符，同一线程只能属于一个项目。同一线程已有请求执行时返回 409。浏览器断开事件流会终止当前 Pi 子进程；后端超时由 `CANVAS_AGENT_TIMEOUT_SECONDS`（默认 120 秒）控制。模型未配置时返回 503，并在 `detail` 给出缺少的环境变量。

每次聊天由后端签发仅在该轮有效的画布权限。只读轮不向 Pi 注册任何写工具，写工具请求也不能通过后端权限校验。编辑轮的删除工具只登记“待确认申请”，不会改动画布；用户点击确认后，独立决策接口以申请时记录的节点 ID 和 `revision` 做校验，版本已变化时把申请标为 `stale` 而不执行删除。
