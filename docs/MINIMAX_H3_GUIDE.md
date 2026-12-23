# MiniMax-H3 视频生成调用与提示词知识库

> 整理日期：2026-12-11
>
> **资料来源与获取说明**：
> - **MiniMax 开放平台官方文档（已完整读取）**：
>   - 视频生成指南：<https://platform.minimax.cn/docs/guides/video-generation>（`video-generation.md`）
>   - 创建任务 OpenAPI 3.1.0：`video-generation-v2-create.md`
>   - 查询任务 OpenAPI 3.1.0：`video-generation-v2-query.md`
> - **官方 Prompt Skill（已下载至本机）**：
>   - 来源：<https://github.com/MiniMax-AI/MiniMax-H3/tree/main/.agents/skills/h3-prompt-writing>
>   - 推荐本地安装路径：`~/.agents/skills/h3-prompt-writing/`
> - **幻灵AI 网关指南（已补充完整正文）**：
>   - 来源：<https://api.huanling.icu/guides/minimax-h3>（由用户提供正文）
>   - 结合 API Key 只读查询 `GET https://api.huanling.icu/v1/models`，已完整核实幻灵AI 的 4 个端点、模型/分辨率配对、本地上传 `/v2/video_uploads`、多素材限制与错误处理规则。

---

## 1. 模型矩阵与输出规格

MiniMax 视频生成 V2 接口支持以下模型：

| 模型 ID | 定位 | 支持分辨率 | 支持时长（整数秒） | 额外能力 / 限制 |
| --- | --- | --- | --- | --- |
| `MiniMax-H3` | 高品质视频创作 | `768P` / `2K` | `4`～`15` 秒 | 唯一支持 `2K` 输出 |
| `MiniMax-H3-Highspeed` | 兼顾质量与速度 | `480P` / `768P` | `4`～`15` 秒 | 不支持 `2K` |
| `MiniMax-H3-Lite` | 轻量版本 | `480P` / `768P` | `4`～`15` 秒 | 不支持 `2K`；多模态参考（r2va）暂不支持 `ratio="adaptive"`，需显式指定比例 |
| `MiniMax-H3-Max` | 极速生成版本 | `480P` / `768P` | `5`～`15` 秒 | 不支持 `2K` 和 `4` 秒；支持 `extra.prompt_expansion_mode`（`disabled` / `balanced` / `quality`） |

- **幻灵AI 网关已核实模型 ID**（来自 `GET https://api.huanling.icu/v1/models`）：`H3-768P`、`MiniMax-H3`、`minimax-h3-2K`。
- **声音控制**：所有模式均支持可选布尔参数 `generate_audio`（默认 `true` 输出有声视频；设为 `false` 输出无声视频）。

---

## 2. 异步调用流程与接口端点

基础地址：官方为 `https://api.minimax.cn`；本项目通过 `VIDEO_API_BASE` 配置（默认 `https://api.huanling.icu`）。鉴权统一使用请求头 `Authorization: Bearer <API_KEY>`。

### 步骤 1：创建视频生成任务

- **端点**：`POST /v2/video_generation`
- **请求头**：`Content-Type: application/json`、`Authorization: Bearer <API_KEY>`
- **成功响应（HTTP 200）**：
  ```json
  {
    "task_id": "424010985738629"
  }
  ```

### 步骤 2：轮询查询任务状态

- **端点**：`GET /v2/query/video_generation/{task_id}`
- **轮询建议**：官方推荐间隔 10 秒（本项目默认 `VIDEO_POLL_SECONDS=15`）。
- **查询窗口**：仅支持查询最近 **7 天** 内的任务记录；超时返回 `invalid task_id`。
- **任务状态枚举（`task.status`）**：
  - `queued`：排队中
  - `running`：运行中
  - `succeeded`：成功（成片地址位于 `task.content.url`）
  - `failed`：失败（错误位于 `task.error.code` / `task.error.message`）
  - `cancelled`：已取消
- **响应格式（`response_format`）**：
  - `task`（默认）：`{"task": { "id": ..., "status": ..., "content": {"url": ...}, "usage": {...} }}`
  - `flat`：任务字段直接平铺在响应顶层。

### 步骤 3：下载视频成片

- 当 `status == "succeeded"` 时，直接下载 `task.content.url` 并保存为本地 MP4。
- 下载链接有时效性，需及时下载归档；若过期可重新调用查询接口刷新链接。

### 其他配套 V2 端点（官方开放平台）

| 能力 | 端点 / `task_type` | 说明 |
| --- | --- | --- |
| H3-Context-IR（提示词增强） | `/v2/h3_context_ir` / `task_type=h3_context_ir` | 深度理解多模态上下文，返回结构化增强提示词（`task.content.prompt`），不生成视频 |
| 视频再生成（768P → 2K） | `/v2/video_regeneration` / `task_type=regeneration` | 支持按 7 天内 768P 源任务 `source_task_id`（需白名单）或传原 `content` + 含音轨的 `role=base_video` 视频再生成 2K |
| 任务列表与取消/删除 | 查询任务列表 / 取消排队中任务或删除终态记录 | 共用 7 天窗口 |

---

## 3. 请求参数与四种生成模式

### 3.1 顶层参数（`VideoGenerationV2Req`）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `model` | `string` | 是 | 模型名称（如官方 `MiniMax-H3`，或幻灵AI 网关暴露的 `minimax-h3-2K` / `H3-768P`） |
| `content` | `ContentItem[]` | 是 | 多模态输入数组；**必须包含 1 个非空 `type="text"` 项**（≤ 7000 字符） |
| `resolution` | `string` | 是 | `480P` / `768P` / `2K`（视模型支持范围） |
| `duration` | `integer` | 是 | 输出时长（整数秒，`4`～`15`） |
| `ratio` | `string` | 条件必填 | `adaptive`、`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`（规则见下） |
| `generate_audio` | `boolean` | 否 | 默认 `true`；设为 `false` 生成无声视频 |
| `aigc_watermark` | `boolean` | 否 | 默认 `false`；是否添加 AIGC 标识水印 |
| `callback_url` | `string` | 否 | 状态变更回调地址（配置后先发 `challenge` 校验，需 3 秒内原样返回） |
| `response_format` | `string` | 否 | `task`（默认）或 `flat` |
| `extra` | `object` | 否 | 仅 `MiniMax-H3-Max` 支持，含 `prompt_expansion_mode`（`disabled`/`balanced`/`quality`） |

### 3.2 四种模式的 `content[]` 组合与 `ratio` 规则

> **核心互斥约束**：图生视频（`first_frame` / `last_frame`）与多模态参考生视频（`reference_image` / `reference_video` / `reference_audio`）**严格互斥，不可在同一次请求中混用**。

1. **文生视频（T2VA）**
   - `content`：仅含 1 个 `{"type": "text", "text": "..."}`。
   - `ratio`：**必填，且不能为 `adaptive`**（须选 `21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16` 之一）。
   ```json
   {
     "model": "MiniMax-H3",
     "content": [
       { "type": "text", "text": "镜头拍摄一个女性坐在咖啡馆里，抬头看着窗外..." }
     ],
     "resolution": "2K",
     "duration": 5,
     "ratio": "16:9",
     "generate_audio": true
   }
   ```

2. **图生视频 - 首帧（I2VA）**
   - `content`：`text` + 1 个 `image_url`（`role: "first_frame"`；单图省略 `role` 时默认按 `first_frame` 处理）。
   - `ratio`：由输入图片决定，恒为 `adaptive`（传入其他合理值会被忽略）。
   ```json
   {
     "model": "MiniMax-H3",
     "content": [
       { "type": "text", "text": "Contemporary dance, the people in the picture are performing..." },
       { "type": "image_url", "image_url": { "url": "https://example.com/first.png" }, "role": "first_frame" }
     ],
     "resolution": "2K",
     "duration": 5
   }
   ```

3. **图生视频 - 首尾帧 / 尾帧（FL2VA / L2VA）**
   - `content`：`text` + `image_url`（`role: "first_frame"` 和/或 `role: "last_frame"`）。
   - `ratio`：恒为 `adaptive`。
   ```json
   {
     "model": "MiniMax-H3",
     "content": [
       { "type": "text", "text": "A little girl grows up." },
       { "type": "image_url", "image_url": { "url": "https://example.com/start.jpg" }, "role": "first_frame" },
       { "type": "image_url", "image_url": { "url": "https://example.com/end.jpg" }, "role": "last_frame" }
     ],
     "resolution": "2K",
     "duration": 5
   }
   ```

4. **多模态参考生视频（Ref2VA / r2va）**
   - `content`：`text` + `reference_image`（≤ 9 张）+ 可选 `reference_video`（≤ 3 段）+ 可选 `reference_audio`（≤ 3 段），混合素材总计 ≤ 12 个文件。
   - `ratio`：可选，默认 `adaptive`，也可显式指定具体宽高比（`MiniMax-H3-Lite` 必须显式指定）。
   - 在 `text` 中可用自然语言按序指代素材（如「人物参考图1、图2，动作参考视频1，音色参考音频1」）。
   ```json
   {
     "model": "MiniMax-H3",
     "content": [
       { "type": "text", "text": "人物参考视频1的动作，表演街舞，人物参考图1 图2" },
       { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." }, "role": "reference_image" },
       { "type": "image_url", "image_url": { "url": "https://example.com/ref2.png" }, "role": "reference_image" },
       { "type": "video_url", "video_url": { "url": "https://example.com/dance.mp4" }, "role": "reference_video" }
     ],
     "resolution": "2K",
     "duration": 5,
     "ratio": "16:9"
   }
   ```

---

## 4. 输入媒体传输方式与限制

### 支持的 URL 形态（`image_url.url` / `video_url.url` / `audio_url.url`）

1. **公网 HTTP(S) URL**（推荐用于大文件）
2. **`mm_file://{file_id}`**（引用 MiniMax 平台已有文件或历史产物）
3. **Base64 Data URI**：
   - 图片：`data:image/<格式>;base64,<Base64>`（格式小写，如 `png`、`jpeg`、`webp`）
   - 视频：`data:video/mp4;base64,<Base64>`
   - 音频：`data:audio/<格式>;base64,<Base64>`（格式小写）
   - **请求体总大小限制 ≤ 64 MB**（Base64 体积会放大约 33%）。

### 各类素材规格限制

| 素材类型 | 格式 / 编码 | 单文件上限 | 数量 / 时长上限 | 尺寸与比例限制 |
| --- | --- | --- | --- | --- |
| 图片 (`image_url`) | JPG、JPEG、PNG、WEBP、HEIC、HEIF | ≤ 30 MB | 首帧 ≤ 1、尾帧 ≤ 1、参考图 ≤ 9 | 宽高 `[256, 5760]` px；宽/高 `[0.4, 2.5]` |
| 视频 (`video_url`) | MP4、MOV（H.264/AVC、H.265/HEVC；音频 AAC/MP3） | ≤ 50 MB | ≤ 3 段；单段 `[2, 15]` s；总时长 ≤ 15 s | 宽高 `[256, 5760]` px；宽/高 `[0.4, 2.5]`；帧率 `[23.976, 60]` |
| 音频 (`audio_url`) | WAV、MP3 | ≤ 15 MB | ≤ 3 段；单段 `[2, 15]` s；总时长 ≤ 15 s | — |
| 文本 (`text`) | UTF-8 字符串 | ≤ 7000 字符 | 必填 1 项 | — |
| 混合总计 | — | 请求体 ≤ 64 MB | 混合媒体文件总上限 12 个 | — |

---

## 5. 错误码与用量字段

- **错误响应格式（OpenAI 风格 `OaiError`）**：`{"type": "error", "error": {"type": "...", "message": "... (内部码)", "http_code": "..."}, "request_id": "..."}`
  - `400` (`bad_request_error`, 如 2013)：参数错误（如缺少非空 `text`、互斥 `role` 混用等）
  - `401` (`authorized_error`, 1004)：鉴权失败
  - `402` (`insufficient_balance_error`, 1008)：余额不足
  - `422` (`unprocessable_entity_error`, 1026)：输入涉及敏感内容
  - `429` (`rate_limit_error`, 1002)：触发限流，应退避重试
  - `500` (`server_error`, 1000) / `529` (`overloaded_error`)：服务端异常或过载
- **成功用量字段（`task.usage`）**：包含 `total_seconds`、`input_seconds`、`output_seconds`、`input_image_count`、`input_audio_seconds` 以及折算后的 `prompt_tokens` / `completion_tokens` / `total_tokens`。

---

## 6. H3 提示词编写规范（来自 `h3-prompt-writing` Skill）

默认可安装在本机 `~/.agents/skills/h3-prompt-writing/`：

- **基础模式（T2VA / I2VA / FL2VA / L2VA）**（见 `references/base-en.txt`）：
  - 固定按三段式输出：`integrated_multimodal_description` → `overall_soundscape` → `non_diegetic_music`。
  - 镜头切换使用明确时间轴标记（如 `[Shot 1]`、`[Shot 2] At 00:02.800, ...`），与目标 `duration` 精确匹配。
- **全能参考模式（Ref2VA）**（见 `references/ref-en.txt`）：
  - 固定按六段式输出：`subject_definitions` → `summary` → `retention_analysis` → `detailed_description` → `overall_soundscape` → `non_diegetic_music`。
  - 跨段保持参考素材标签一致，逐镜头写清构图、主体、环境、动作、运镜、声音与参考元素出现时机。
- **通用规则**：
  - 改写结构正文使用英文；**对白、歌词、画面内可见文字保留原语言**。
  - 避免笼统的剧情梗概、未解析的参考标签或与请求时长不符的时间标注。

---

## 7. 幻灵AI 网关专属规范与差异（`https://api.huanling.icu`）

> Base URL 固定为 `https://api.huanling.icu`，**不要额外拼接 `/v1`**；所有接口均携带 `Authorization: Bearer <API_KEY>`，且查询与下载必须使用创建任务时的**同一把 Key**。不可通过 `/v1/chat/completions` 调用。

### 7.1 幻灵AI 端点一览

| 操作 | 方法与路径 | 说明 |
| --- | --- | --- |
| 上传本地参考素材 | `POST /v2/video_uploads` | `multipart/form-data`，字段名固定 `file`，每次 1 个文件；返回顶层 JSON（无 `data` 包装），含签名 HTTPS `url` 与 `expires_at`（约 24 小时有效）；**不触发视频生成计费** |
| 创建视频任务 | `POST /v2/video_generation` | 提交 JSON（`content[]` 结构），超时建议 `(15, 300)` 秒 |
| 查询任务 | `GET /v2/query/video_generation/{task_id}` | 建议间隔 10–15 秒，超时 `(15, 60)` 秒；状态含 `queued`、`processing`、`running`、`succeeded`、`failed`、`cancelled`、`canceled` |
| 下载生成视频 | `GET /v2/video_generation/{task_id}/content` | 即成功时 `task.content.url`；需要 Bearer 鉴权，支持 Range；非永久存储，成功后尽快归档 |

- **不支持的端点**：幻灵AI 网关**没有**任务列表、取消任务或删除任务接口。

### 7.2 幻灵AI 模型与参数配对（大小写敏感）

| `model` | 必须搭配的 `resolution` | `duration`（整数秒） | 说明 |
| --- | --- | --- | --- |
| `H3-768P` | `768P` | `5`–`15` | 推荐新接入使用 |
| `minimax-h3-2K` | `2K` | `5`–`15` | 推荐新接入使用；**必须搭配 `2K`**，否则报模型/分辨率不匹配 |
| `MiniMax-H3` | `768P` | 入口 `1`–`15` | 兼容旧接入；1–4 秒需所在分组渠道支持 |

### 7.3 幻灵AI 三种素材传入方式

1. **公网 HTTPS 文件直链**：必须能直接 GET 返回文件；**不接受**本地路径、`file://`、`blob:`、`mm_file://`、内网地址、需登录分享页或跳转（下载**不跟随重定向**）。
2. **本站上传（推荐）**：先调 `POST /v2/video_uploads`（不手写 multipart `Content-Type`），响应示例：
   ```json
   {
     "id": "example-material.png",
     "url": "https://example.com/signed-material.png?signature=example",
     "mime_type": "image/png",
     "bytes": 2105971,
     "expires_at": 1795593600,
     "width": 1086,
     "height": 1448,
     "has_audio": false
   }
   ```
   将 `material["url"]` 原样放入 `image_url.url` / `video_url.url` / `audio_url.url`（不要删改签名参数，不要附加 API Key）；视频/音频响应另含 `duration`。
3. **JSON 内携带 Base64 Data URI**：如 `data:image/png;base64,...`（不接受裸 Base64），大文件优先使用 `POST /v2/video_uploads`。

### 7.4 幻灵AI 新档位与官方开放平台的核心差异

| 维度 | MiniMax 官方开放平台 | 幻灵AI 网关（`H3-768P` / `minimax-h3-2K` 新档位） |
| --- | --- | --- |
| 本地文件上传 | `mm_file://{file_id}` | **不支持 `mm_file://`**，改用 `POST /v2/video_uploads` 返回 24 小时签名 HTTPS URL（或 Base64 Data URI） |
| 图片限制 | 单张 ≤ 30 MB，格式含 HEIC/HEIF | PNG/JPEG/WebP/GIF，单张 **≤ 20 MiB**，总像素 **≤ 16,777,216**，最多 9 张 |
| 音频格式 | WAV、MP3 | MP3、WAV、M4A、OGG、FLAC（≤ 15 MiB，最多 3 个） |
| 原始素材总上限 | 请求体 ≤ 64 MB | 原始素材合计 **≤ 128 MiB**，媒体总数 ≤ 12 |
| 音频控制字段 | 顶层 `generate_audio` | 素材项 `has_audio`（仅视频，默认 `true`）+ 顶层 `use_original_audio`（默认 `true`，不影响独立参考音频） |
| 首尾帧 / 回调 | 支持 `first_frame` / `last_frame` / `callback_url` | 新档位支持单图输入，但**不支持 `last_frame` 和 `callback_url`**；多图或图/视频混合时必须显式写 `role` |
| 提示词引用编号 | 如图1、视频1、音频1 | 推荐 `Picture 1`（或 `Image 1`）、`Video 1`、`Audio 1`（从 1 开始按同类型顺序编号） |
| 查询状态值 | `queued` / `running` / `succeeded` / `failed` / `cancelled` | 新增 `processing` 与 `canceled` 兼容；`progress` 非必返字段 |
| 任务幂等与取消 | 有任务列表与取消接口 | **无列表/取消接口，无创建幂等保证**（不可依赖 `Idempotency-Key`）；超时/5xx/502 严禁自动重提 |

### 7.5 幻灵AI 常见错误与计费规则

- `unsupported type "image"` → 必须写 `type: "image_url"` 且嵌套 `image_url: {"url": "..."}`。
- `模型/分辨率不匹配` → `minimax-h3-2K` 必须配 `2K`，`H3-768P` 必须配 `768P`。
- `502` / 创建超时 → 保存请求时间、模型、错误和请求 ID 交管理员核对，**不自动重提**。
- `503`（上传接口）→ 网关素材存储或媒体检查暂不可用。
- **计费**：按模型、分辨率、计费秒数及分组倍率结算；上传素材不计视频生成费；失败/取消不计费；未看到扣费记录不能推定上游未创建任务。

---

## 8. 对镜织 ShotWeave 项目的对接要点

1. **多图参考真实接入路径已完全打通设计**：
   - 幻灵AI 明确支持两种本机图片上传方式：推荐先 `POST /v2/video_uploads`（不计费，24 小时签名 URL）再提交 `POST /v2/video_generation`，也支持直接传 `data:image/png;base64,...`。
   - 请求结构固定为 `{"type": "image_url", "role": "reference_image", "image_url": {"url": "..."}}`（最多 9 张），提示词中使用 `Picture 1`、`Picture 2` 按序引用。
   - 本项目现有的图片校验（静态 PNG/JPEG/WebP、≤ 2 MB、≤ 1600 万像素）完全满足幻灵AI（≤ 20 MiB、≤ 16,777,216 像素）的硬限制。
2. **现有后端代码可顺手加固的 2 个细节**：
   - `backend/provider.py` 中 `submit()` 当前 `timeout=30`，幻灵AI 指南建议创建超时设为 300 秒（避免慢响应误判为 `SubmissionUnknown`）；`query()` 状态集合建议补充 `"canceled"`（美式单 l）。
   - 下载地址 `https://api.huanling.icu/v2/video_generation/{task_id}/content` 就在默认白名单 `VIDEO_DOWNLOAD_HOSTS=api.huanling.icu` 中，且支持 Range 与 Bearer 鉴权，与现有 `Provider.download` 完全契合。
3. **后续可扩展参数**：
   - 可在前端检查器开放 `duration`（5～15 秒）、`ratio`（`21:9` / `16:9` / `4:3` / `1:1` / `3:4` / `9:16` / `adaptive`）、`H3-768P` 与 `minimax-h3-2K` 切换，以及参考视频/音频支持。
