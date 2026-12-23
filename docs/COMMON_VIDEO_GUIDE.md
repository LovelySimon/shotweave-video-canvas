# 幻灵 AI 视频通用协议接入知识库

> 整理日期：2026-12-21  
> 来源：<https://api.huanling.icu/guides/common-video>（官方文档更新于 2026-12-17，已完整归档）  
> 适用范围：幻灵 AI「视频分组」全系视频模型统一接入（Seedance / Kling / HappyWan 等，按当前 API Key 查询 `GET /v1/videos/models` 为准）。

## 与旧版 MiniMax-H3 协议的核心差异速览

| 维度 | 旧版 MiniMax-H3 专用协议 | 幻灵 AI 视频通用协议（本文） |
| --- | --- | --- |
| 模型规格发现 | 仅 `GET /v1/models` | `GET /v1/models` + `GET /v1/videos/models`（返回各型号时长、分辨率、比例、音频、样片、素材角色及数量范围） |
| 提交接口 | `POST /v2/video_generation`（无幂等保证） | **推荐** `POST /v1/videos/requests/{request_id}`（原生幂等去重 7 天 + 回执续查 `GET /v1/videos/requests/{request_id}`）；也支持直接建单 `POST /v1/videos` |
| 请求结构 | `content[]`（`text`/`image_url`/`video_url`/`audio_url`） + `ratio` | 顶层扁平字段：`model`、`prompt`、`duration`、`resolution`、`aspect_ratio`、`media: [{role, url}]`（可选 `generate_audio`、`draft`/`draft_task_id`、`omni_reference_task_type` 等） |
| 本地素材上传 | `POST /v2/video_uploads`（multipart/form-data） | 两步分块上传：`POST /v1/video-uploads`（传 `sha256`/`bytes`/`mime`）→ 原始二进制 `PUT /v1/video-uploads/{id}/{offset}`（4 MiB 分块，支持断点续传） |
| 查询接口 | `GET /v2/query/video_generation/{task_id}` | `GET /v1/videos/{id}`（`id` 为 `uv_` 开头，即回执中的 `remote_id`） |
| 状态枚举 | `queued`/`processing`/`running`/`succeeded`/`failed`/`cancelled` | `pending_confirmation`/`queued`/`in_progress`/`completed`/`failed`/`unknown` |
| 成片下载 | `GET /v2/video_generation/{task_id}/content`（**需要带 API Key**） | 直接下载 `video_url` / `content_url`（**免 Key，严禁向成片链接发送 API Key**；注意 `completed` 后可能短暂为空需看 `delivery_error`） |

## 幻灵 AI 模型广场实付价卡速查（2026-12-21 标准时段 ×1）

> 来源：`https://api.huanling.icu/model-plaza`（已含有效倍率 ×1，实付以 `¥` 计，音频开关不额外加价；最终结算以平台实时价卡与使用记录为准）。

| 模型 ID | 计费方式 | 支持时长 | 480p | 720p | 1080p | 4k / 其他档位 |
| --- | --- | --- | --- | --- | --- | --- |
| `seedance-2.6-official-a` | 按秒 | 4–30s | — | ¥0.55/s（参考视频 ¥0.65/s） | ¥1.60/s（参考视频 ¥3.00/s） | 4k: ¥3.00/s（参考视频 ¥5.00/s） |
| `seedance-2.6-flash-official-a` | 按秒 | 4–30s | — | ¥0.12/s（参考视频 ¥0.22/s） | ¥0.55/s（参考视频 ¥1.00/s） | — |
| `seedance-2.5-official-a` | 按秒 | 4–30s | ¥0.31/s（参考 ¥0.30/s） | ¥0.55/s（参考 ¥0.55/s） | ¥1.60/s（参考 ¥2.10/s） | 4k: ¥3.50/s（参考 ¥4.65/s） |
| `seedance-2.5-flash-official-a` | 按秒 | 4–30s | ¥0.25/s（参考 ¥0.25/s） | ¥0.38/s（参考 ¥0.35/s） | — | — |
| `seedance-2.5-sec-a` | 按秒 | 5–30s | — | ¥0.32/s | — | — |
| `seedance-2.5-job-w` | 按次 | 4–30s | — | ¥6.00/次 | — | — |
| `seedance-2.0-official-a` | 按秒 | 4–15s | ¥0.25/s（参考 ¥0.25/s） | ¥0.30/s（参考 ¥0.30/s） | ¥0.80/s（参考 ¥1.30/s） | 4k: ¥1.90/s（参考 ¥2.90/s） |
| `seedance-2.0-fast-official-a` | 按秒 | 4–15s | ¥0.18/s（参考 ¥0.15/s） | ¥0.26/s（参考 ¥0.25/s） | — | — |
| `seedance-2.0-mini-official-a` | 按秒 | 4–15s | ¥0.13/s（参考 ¥0.10/s） | ¥0.18/s（参考 ¥0.15/s） | — | — |
| `seedance-2.0-fast-job-h` | 按次 | 4–15s | — | ¥1.20/次 | — | — |
| `happywan-official-a` | 按秒 | 4–45s | ¥0.15/s | ¥0.30/s | ¥0.60/s | 含参考视频按 `单价×(成片+参考秒数)` |
| `kling-4.5-preview-official-a` | 按秒 | 4–45s | ¥0.28/s（样片档） | — | ¥0.70/s（正片档） | 支持 480p → 1080p 转正 1 次 |
| `minimax-h3-job-a` | 按次 | 2–30s | — | — | — | 768p(2–15s) / 672p(20/30s)：¥0.60/次 |
| `muse-video-2.0-sec-a` | 按秒 | 4–60s | — | ¥0.10/s | — | — |
| `minimax-h3-2K`（旧 H3 组） | 按秒 | 5–15s | — | — | — | 2K: ¥0.10/s |
| `H3-768P` / `MiniMax-H3`（旧 H3 组） | 按秒 | 5–15s | — | — | — | 768P: ¥0.06/s |

---

# 视频通用协议接入（官方全文）

> 适用于幻灵 AI「视频分组」，更新于 2026-12-17。用业务编号提交，保存回执中的 `remote_id`。本站在后台跟进生成和结算，关闭客户端不会取消任务。查询到 `completed` 且 `video_url` 非空时，直接下载成片，**不要向成片链接发送 API Key**。

## 1. 接入前准备

- API 根地址：`https://api.huanling.icu`。下文路径已包含 `/v1`，不要拼成 `/v1/v1/...`。
- 在本站创建绑定 **视频分组** 的 API Key。
- 鉴权头统一使用 `Authorization: Bearer <你的 API Key>`。Key 只放在服务端环境变量里，不要写进前端代码、公开网页、链接参数或日志。
- 提交、查回执、查任务和上传素材都用**同一把 Key**。任务绑定提交时的用户、Key 和分组，换 Key 或改绑分组后可能查不到原单。
- 成片链接 `video_url` 和 `content_url` 本身就能授权读取。不要公开分享，也不要把完整链接或包含链接的响应写入日志。

下面的示例在 macOS / Linux 终端执行，需要 `curl` 和 Python 3.9 或以上版本。先设置环境变量：

```bash
export HL_BASE_URL='https://api.huanling.icu'
printf 'API Key: '
read -r -s HL_API_KEY
printf '\n'
export HL_API_KEY

curl -sS "$HL_BASE_URL/v1/models" -H "Authorization: Bearer $HL_API_KEY"
curl -sS "$HL_BASE_URL/v1/videos/models" -H "Authorization: Bearer $HL_API_KEY"
```

`GET /v1/models` 返回这把 Key 可以调用的模型 ID。`GET /v1/videos/models` 返回视频型号的规格，见第 5 节。

## 2. 快速上手

先确认第 1 节返回的目录里有示例型号和规格，或换成你能用的型号。每笔新业务只运行一次下面的提交命令。先保存唯一的 `request_id`，超时或断线时用它查回执，不要换编号重发。

```bash
REQUEST_ID="$(python3 -c 'import uuid; print(uuid.uuid4())')"
printf '%s\n' "$REQUEST_ID" > video-order-001.receipt

curl -sS -X POST "$HL_BASE_URL/v1/videos/requests/$REQUEST_ID" \
  -H "Authorization: Bearer $HL_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"seedance-2.5-job-h","prompt":"清晨的湖面上，一只蓝色纸船缓缓漂过，镜头平稳跟随","duration":5,"resolution":"720p","aspect_ratio":"16:9"}'
```

正常受理后返回回执：

```json
{
  "request_id": "52d6f019-1b2a-4e0b-a9ba-7542b866f023",
  "state": "accepted",
  "remote_id": "uv_3f9a...",
  "official_video_url": ""
}
```

`remote_id` 就是本站任务号，以 `uv_` 开头。用它查询任务：

```bash
TASK_ID='把回执里的 remote_id 填在这里'
curl -sS "$HL_BASE_URL/v1/videos/$TASK_ID" -H "Authorization: Bearer $HL_API_KEY"
```

等 `status` 为 `completed` 且 `video_url` 非空后，按第 8 节下载。**只有状态完成，链接仍为空**时，稍后再查同一任务，不要重新生成。

回执里还没有 `remote_id` 时，用同一个编号查回执：

```bash
curl -sS "$HL_BASE_URL/v1/videos/requests/$REQUEST_ID" -H "Authorization: Bearer $HL_API_KEY"
```

完整的提交、续查、下载和上传流程，可以直接使用第 11 节的 Python 客户端。

## 3. 接口总览

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/v1/models` | 查看当前 Key 可调用的模型 ID |
| GET | `/v1/videos/models` | 视频型号规格表：时长、分辨率、比例、尺寸、音频开关和素材角色 |
| POST | `/v1/videos/requests/{request_id}` | **推荐**。用你保存的编号提交，可安全恢复 |
| GET | `/v1/videos/requests/{request_id}` | 查回执，拿到 `remote_id` 后查询任务 |
| POST | `/v1/videos` | 直接建单，返回任务对象。仅在能处理"提交结果未知"时使用 |
| GET | `/v1/videos/{id}` | 读取后台保存的任务状态、成片链接和用量 |
| POST | `/v1/video-uploads` | 创建或恢复素材分块上传会话 |
| PUT | `/v1/video-uploads/{id}/{offset}` | 从指定偏移量上传一个分块 |

`/v1/videos`、`/v1/video-uploads` 及其子路径也支持 `/v2`，例如 `POST /v2/videos/requests/{request_id}`。两个版本共用任务、回执和上传会话。通用模型列表仍用 `/v1/models`。

## 4. 请求字段

提交使用 UTF-8 JSON，`Content-Type: application/json`，请求体不超过 1 MiB。

| 字段 | 类型 | 规则 |
|---|---|---|
| `model` | string，必填 | 完整模型 ID，以 `GET /v1/models` 为准 |
| `prompt` | string | 普通生成和样片生成必填，转正时省略 |
| `draft` | boolean | 支持样片的型号传 `true` 生成 480p 样片 |
| `draft_task_id` | string | 转正时填写已完成样片的本站任务 ID，见下方示例 |
| `duration` | integer | 正整数，单位秒。普通按秒生成必填，样片默认 5 秒，转正时省略 |
| `resolution` | string | 如 `720p`、`1080p`、`auto`，按型号规格填写 |
| `aspect_ratio` | string | 如 `16:9`、`9:16`、`1:1` |
| `media` | array | 每项包含 `role` 和 `url`。通用接口最多 70 项，具体型号可能更少 |
| `generate_audio` | boolean | 仅在型号支持音频开关时填写，否则省略 |
| `orientation` | string | 动作控制型号专用，`FULL` 或 `HALF` |
| `keep_sound` | boolean | 动作控制型号专用，是否保留参考视频的声音 |
| `omni_reference_task_type` | string | 参考任务类型：`auto`（自动）、`reference`（参考）、`edit`（编辑）、`extend`（续写）。按型号的 `task_types` 选择 |
| `seed` | integer | 随机种子，`0` 也是显式传值 |
| `watermark` | boolean | 是否添加水印 |

最后三个字段只在支持相应扩展的型号上使用。不支持时请省略，即使传 `seed: 0` 或 `watermark: false` 也可能被拒绝。

兼容 OpenAI 视频格式的两个字段：

- `seconds`：时长，可写成数字或字符串（`5` 或 `"5"`）。与 `duration` 同时填写时必须一致。
- `size`：像素尺寸，如 `1280x720`。本站按短边换算分辨率、按约分换算比例（`1280x720` 即 `720p` + `16:9`）。与 `resolution`、`aspect_ratio` 同时填写时必须一致。

请求会先经过本站的格式检查。下列情况直接返回 400，不会提交到上游：

- 出现上表和两个兼容字段以外的顶层字段，包括大小写不同的字段名（如 `Duration`）。
- 同一个字段出现两次，或字段值为 `null`。
- `duration` 为 0 或负数，`seconds` 与 `duration` 不一致，`size` 与 `resolution` / `aspect_ratio` 冲突。
- `media` 里有未知的 `role`、同一个单张角色出现两次，或 `url` 不是 HTTPS 地址。

本站还会检查所选线路能否表达这些参数。不支持的字段或素材组合可能在提交到上游前就返回 400，其他规格由上游校验。

### 素材角色

| `role` | 素材 | 说明 |
|---|---|---|
| `first_frame`、`last_frame` | 图片 | 首帧、尾帧，各最多一张 |
| `reference_image` | 图片 | 普通参考图或多图融合，按数组顺序传入 |
| `reference_video` | 视频 | 可选 `media[].duration` 填该素材的时长（秒，可含小数），未知时省略。不要把它加到顶层 `duration` 上 |
| `reference_audio` | 音频 | 参考音频 |
| `character_image`、`motion_video` | 图片、视频 | 动作控制专用，各最多一项 |

每个 `url` 必须是上游服务器能直接读取的 HTTPS 地址，不能带用户名密码，也不能依赖登录 Cookie。本地文件先用第 9 节的分块上传换成 HTTPS 地址。素材地址本身就是访问凭据，不要公开分享；生成完成前要保证它一直可读。

带参考图的请求示例：

```json
{
  "model": "seedance-2.5-job-h",
  "prompt": "参考图中的人物在海边散步，傍晚暖色光线",
  "duration": 8,
  "resolution": "720p",
  "aspect_ratio": "9:16",
  "media": [
    {"role": "reference_image", "url": "https://your-assets.example/person.png"},
    {"role": "reference_image", "url": "https://your-assets.example/beach.png"}
  ]
}
```

`your-assets.example` 是示意地址，换成你自己的素材地址或本站上传返回的 `url`。

以支持续写的 HappyWan 型号为例，下面的请求用 10 秒视频续写 **6 秒**。`extend` 和 `adaptive` 都需要参考视频。其他型号请先查规格，不要照搬扩展参数。

```json
{
  "model": "happywan",
  "prompt": "延续原镜头，纸船从桥下驶向开阔的湖面",
  "duration": 6,
  "resolution": "720p",
  "aspect_ratio": "adaptive",
  "omni_reference_task_type": "extend",
  "seed": 0,
  "watermark": false,
  "media": [
    {"role": "reference_video", "url": "https://your-assets.example/boat.mp4", "duration": 10}
  ]
}
```

### 先生成样片，再转为正片

在 `GET /v1/videos/models` 中查看型号的 `draft` 规格。下例使用 `kling-4.5-preview`，支持文字、首帧或首尾帧生成 4–45 秒样片。普通正片直接指定 `1080p` 和时长。只有生成样片时才用 `480p`。

**第一步，提交样片。** 沿用第 1 节的环境变量。先保存业务编号，断线后按第 6 节查原回执。

```bash
DRAFT_REQUEST_ID="draft-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
echo "$DRAFT_REQUEST_ID"
curl -sS "$HL_BASE_URL/v1/videos/requests/$DRAFT_REQUEST_ID" \
  -H "Authorization: Bearer $HL_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"kling-4.5-preview","prompt":"金色阳光洒在海面，镜头缓慢推进","draft":true,"resolution":"480p","duration":10,"aspect_ratio":"16:9","generate_audio":true}'
```

**第二步，预览样片。** 保存回执中的 `remote_id`。直接建单时使用响应中的 `id`。两者都是本站 `uv_` 开头的任务 ID。按第 8 节查询，直到 `status` 为 `completed` 且 `video_url` 有值。提交时 `draft` 为 `true`，成功完成后变为对象，例如以下字段。

```json
{"draft":{"can_upgrade":true,"upgrade_expires_at":1797984000}}
```

`upgrade_expires_at` 是 Unix 时间戳，单位秒。每条样片完成后最多保留 7 天转正资格，若上游给出更早截止时间则以其为准。下载地址可能更早过期，请及时保存。`can_upgrade` 表示任务本身还有转正资格，提交时仍需通过账号、余额和线路检查。

**第三步，确认画面后用新编号转正。** 使用同一用户、API Key、分组和模型。输入刚才的 `uv_` 任务 ID。

```bash
read -r DRAFT_ID
FINAL_REQUEST_ID="final-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
echo "$FINAL_REQUEST_ID"
curl -sS "$HL_BASE_URL/v1/videos/requests/$FINAL_REQUEST_ID" \
  -H "Authorization: Bearer $HL_API_KEY" -H 'Content-Type: application/json' \
  -d "$(python3 -c 'import json,sys; print(json.dumps(dict(model="kling-4.5-preview",draft_task_id=sys.argv[1],resolution="1080p")))' "$DRAFT_ID")"
```

转正请求只需 `model` 和 `draft_task_id`，可选 `resolution`（仅 `1080p`）和 `watermark`。上游继承原提示词、素材、时长、比例和音频设置。请省略 `prompt`、`media`、`duration`、`seconds`、`aspect_ratio`、`size`、`generate_audio` 和 `draft` 等字段。通用接口使用顶层 `draft_task_id`，不接收原生 `content` 数组。

样片与正片各有自己的回执和成片地址，分别按 480p、1080p 档和各自输出秒数结算。转正只允许一次。保存正片的新编号和任务 ID，后续按新任务查询。

- `404 video_not_found` 请核对样片 ID、Key、分组与保留期。
- `409 draft_unavailable` 请确认样片已完成、未过期、尚未占用转正名额，且原线路仍可用。
- 提交结果未知时只查原转正编号。上游明确拒绝受理后，先重查样片的 `can_upgrade`，再决定是否修正请求并使用新编号。已受理的转正任务即使生成失败也占用这一次机会。

## 5. 型号与规格

`GET /v1/videos/models` 的 `data` 数组列出视频型号。不带 Key 时返回公开分组的型号；带 Key 时按所属分组、白名单、可用线路和视频定价筛选。可以用 `GET /v1/videos/models?model=seedance-2.5-job-h` 精确查询一个型号。

| 字段 | 含义 |
|---|---|
| `id` | 请求中填写的 `model` |
| `text_to_video` | 是否支持纯文字生成 |
| `draft` | 样片规格包含 `resolution`、`upgrade_resolution`、`valid_days`、`max_upgrades`。缺失或为空时请勿假定支持 |
| `needs` | 必须携带的素材角色，没有则为 `null` |
| `durations`、`resolutions`、`aspect_ratios`、`sizes` | 可用取值 |
| `generate_audio` | 音频开关可用的取值，空数组表示省略该字段 |
| `task_types` | 部分型号声明的 `omni_reference_task_type` 可选值，不要把 `task_types` 原样提交 |
| `media` | 各素材角色是否可用，以及数量范围 `{min, max}` |
| `rules` | 需要组合判断的规则说明，如素材总数上限 |
| `capabilities_known` | 为 `false` 时规格未知或不同线路的声明有冲突，不代表型号不可用。不要将 `null` 当作不支持 |

规格可能来自本站维护的型号说明或上游声明，并非每种组合都经过实测。以你的 Key 查询到的目录为准，示例型号不是固定的可用清单。

## 6. 回执与安全续查

带编号提交的处理流程如下：

1. 生成唯一的 `request_id` 并持久化。建议用 UUID；允许 8–100 位英文字母、数字、下划线和短横线。
2. 调用 `POST /v1/videos/requests/{request_id}`。一笔业务始终使用同一个编号和同一份请求体。
3. 保存回包里的 `request_id`、`state`，以及出现后的 `remote_id`。
4. 提交超时、断线，或回执里还没有 `remote_id` 时，调用 `GET /v1/videos/requests/{request_id}` 查同一个回执，不要换编号重新提交。
5. 拿到 `remote_id` 后，查询原任务并保存返回的成片地址。

同一编号和请求体重复提交时，本站复用已保存的任务，不再发起生成。用同一个编号提交不同的内容，返回 `409 request_conflict`。回执的 `state` 表示**提交结果**，不是生成进度。回执里固定有 `official_video_url`（可能为 `""`）；任务结束后，回执还会包含第 8 节的任务字段。

| `state` | 含义 | 客户端处理 |
|---|---|---|
| `dispatching` | 正在提交到上游 | 稍后查回执 |
| `pending_confirmation` | 已接收，等待确认，暂时没有 `remote_id` | 保存 `id`，按 `status_url` 查询任务或继续查原回执。不要重发 |
| `accepted` | 已受理，回执里带 `remote_id` | 用 `remote_id` 查询任务 |
| `unconfirmed`、`unknown` | 暂时无法确认是否受理 | 继续查同一个回执；没有确认前不要换编号重发，避免重复扣费 |
| `rejected` | 明确被拒绝，回执里的 `error` 写明原因 | 按原因修改参数后，用**新编号**重新提交 |

带编号提交返回 `202` 时也要读回执，不能据此认定生成成功。上游明确拒绝提交时，本站保存拒绝结果；同编号重试不会再次发起生成。错误正文的处理见第 10 节。

编号按用户、Key 和分组去重，通常自提交起保留 7 天。样片记录至少保留到其转正截止时间。查询不延长有效期。过期后重用编号可能创建新任务并再次计费。

如果客户端刚保存编号就退出，或请求未到达本站，查回执可能返回 `404 video_not_found`。先排除 Key、分组或编号错误，稍后再查。确认原单未受理且仍在去重期内，才用**原编号和原请求体**补交。接近过期、时间不明或无法确认是否受理时，先联系客服核对。

## 7. 直接建单

`POST /v1/videos` 不需要自备编号，成功时直接返回任务对象（字段见第 8 节），其中的 `id` 就是任务号：

```bash
curl -sS -X POST "$HL_BASE_URL/v1/videos" \
  -H "Authorization: Bearer $HL_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"seedance-2.5-job-h","prompt":"雨夜街道的霓虹倒影","duration":5,"resolution":"720p","aspect_ratio":"16:9"}'
```

### 已接收，等待确认

如果提交返回 HTTP `202` 且 `status` 为 `pending_confirmation`，说明生成请求已接收，本站正在后台等待任务确认。**保存 `id`，只查询，不要重新提交。** 例如下面的响应节选：

```json
{
  "id": "uv_...",
  "object": "video",
  "status": "pending_confirmation",
  "progress": 0,
  "status_url": "/v1/videos/uv_..."
}
```

用原 Key 向本站 `status_url` 发送 `GET`。查询成功返回 HTTP `200`，等待确认期间仍显示 `pending_confirmation`。确认后按第 8 节跟进进度，直到 `completed` 或 `failed`。带编号提交和同编号重放在等待确认时也返回 `202`，回执的 `state` 和 `status` 均为 `pending_confirmation`，确认后才有 `remote_id`。客户端和 AI 工具应把此状态视为非终态。

### 提交结果未知

如果收到 `X-Video-Request-ID` 响应头，可以保存其中的本站编号，用第 6 节的接口查回执。提交结果暂时无法确认时，返回 `409`：

```json
{
  "error": {
    "type": "submission_unconfirmed",
    "code": "submission_unconfirmed",
    "message": "Submission could not be confirmed; query the original task",
    "data": {"task_id": "uv_..."}
  }
}
```

收到后立即保存 `error.data.task_id`，用它查询任务，不要重新提交。直接建单时若断线且没拿到任何编号，请先联系客服核对。使用记录可能晚于生成结果，不能据此判断提交失败。新项目建议使用第 6 节的带编号提交。

## 8. 查询任务与下载

### 从使用记录找回成片

如果丢失接口返回值，生成完成并产生用量记录后，登录本站，在「使用记录」找到对应视频，点击「详情」。可复制任务号、回执编号，打开或复制成片链接，查看生成参数、提示词及提交时的参考图和参考视频链接。普通用户只能查看本人的记录，站点管理员可在「用量明细」中查看视频详情。任务通常从提交起保存 7 天，链接可能提前失效，请及时下载。旧任务可能没有保存输入素材，部分敏感链接会隐藏。暂无用量记录时，继续查询原任务，避免重复提交。

### 查询任务

```bash
curl -sS "$HL_BASE_URL/v1/videos/$TASK_ID" -H "Authorization: Bearer $HL_API_KEY"
```

提交后，本站会在后台查询上游并保存进度。客户端读取的是最近一次保存的状态，频繁查询不会让任务更快完成。下面是生成中的返回示例：

```json
{
  "id": "uv_3f9a...",
  "object": "video",
  "model": "seedance-2.5-job-h",
  "status": "in_progress",
  "progress": 42,
  "created_at": 1796443200,
  "duration": 5,
  "seconds": "5",
  "resolution": "720p",
  "aspect_ratio": "16:9",
  "status_url": "/v1/videos/uv_3f9a...",
  "video_url": "",
  "content_url": "",
  "official_video_url": "",
  "jm_video_url": ""
}
```

| 字段 | 说明 |
|---|---|
| `id` | 本站任务号 |
| `model` | 你提交时填写的模型 ID |
| `status` | 任务状态，见下表 |
| `progress` | 0–100，来自上游。上游不提供进度时为 0，完成时为 100。部分型号出片前一直是 0，不能据此估算剩余时间 |
| `created_at`、`completed_at` | Unix 秒级时间戳；`completed_at` 在任务结束后出现 |
| `duration`、`seconds` | 时长（秒）。前者是数字，后者是正时长对应的字符串。生成中可为请求值，完成后优先采用上游计量，见第 10 节 |
| `resolution`、`aspect_ratio`、`size` | 请求中的规格或由 `size` 换算的值；部分字段可能省略 |
| `status_url` | 本站查询任务的相对路径，需带原 Key |
| `poll_interval_seconds` | 部分型号返回的建议查询间隔，单位秒 |
| `video_url`、`content_url` | 同一个免 Key 的完整成片地址，未就绪时为 `""`。不要拼接 API 根地址 |
| `official_video_url`、`jm_video_url` | 上游额外提供且域名已识别的原片地址，后者是任务对象中的别名。没有时为 `""`，不影响正常下载，不用它判断生成是否成功 |
| `delivery_error` | 成片链接暂不可用的原因，见下文。它与生成失败的 `error` 不同 |
| `usage` | 完成后的用量，部分历史任务没有此字段，见第 10 节 |
| `error` | `failed` 时读取 `error.message`，见第 10 节 |

| `status` | 客户端处理 |
|---|---|
| `pending_confirmation` | 已接收，等待确认。继续查询同一任务，不要重新提交 |
| `queued` | 已受理，等待执行，稍后查询 |
| `in_progress` | 生成中，继续查询同一任务 |
| `completed` | 生成成功。检查成片地址，拿到后下载并校验文件 |
| `failed` | 读取 `error.message`，停止轮询 |
| `unknown` | 提交结果暂未确认，继续查询；不要当作失败重新提交 |

优先按 `poll_interval_seconds` 等待；未返回时可从 5 秒开始，逐步拉长间隔。遇到限流按 `Retry-After` 等待。客户端超时后可以继续查原单，即使停止查询，后台也会继续处理。

**`completed` 不保证链接已就绪。** 如果两个成片字段都为空，检查 `delivery_error`：`metadata_unavailable` 表示暂未拿到成片位置，`proxy_publication_pending` 表示本站代理链接尚未发布。稍后重查原任务；若持续为空或出现 `invalid_delivery_source`，请带任务号联系客服，不要重新提交。

### 下载成片

直接使用 `video_url`（或 `content_url`）。阿里云 OSS、腾讯云 COS、即梦剪映等已识别的国内视频地址会保留原链。其他来源和需要上游鉴权的成片使用本站临时链接，下载时由本站流式转发。两种链接都可能提前过期，请尽快保存。两者都不需要你的 Key。签名和查询参数要原样保留。下面的示例只允许 HTTPS：

```bash
VIDEO_URL='替换为任务返回的完整 HTTPS 成片链接'
curl -fsSL --proto '=https' "$VIDEO_URL" -o result.mp4.part
```

- 完整下载应返回 200。确认文件完整、可以播放后再改名。链接可能早于任务记录失效，请尽快保存到自己的存储。
- 下载遇到 403、404 或中断，不代表生成失败。查原任务核对链接，仍无法下载请联系客服。重查不保证能刷新已过期的签名。

用 `HEAD` 查看类型和大小，用 `Range` 分段读取：

```bash
curl -fsSIL --proto '=https' "$VIDEO_URL"
curl -fsSL --proto '=https' "$VIDEO_URL" -H 'Range: bytes=0-1048575' -o first-part.bin
```

分段能力取决于成片服务。续传时可用 `If-Range` 携带先前的强 ETag。收到 206 时核对 `Content-Range` 的起点再追加；200 表示收到完整文件，不能追加。416 表示请求的范围不可用。

## 9. 本地素材分块上传

上传只把文件存成临时素材，不会创建生成任务，也不收费。上传完成后拿到一个 HTTPS 地址，填进生成请求的 `media[].url`。上传使用与生成相同的 Key，不需要指定模型。

### 步骤

1. `POST /v1/video-uploads`，JSON 正文只包含三个字段：
   - `sha256`：完整文件的 SHA-256，小写 64 位十六进制。
   - `bytes`：文件字节数。
   - `mime`：文件类型，见下表。
2. 保存响应中的 `id`、`offset`、`chunk_bytes`。`chunk_bytes` 当前为 4 MiB。
3. 从文件的第 `offset` 字节开始读取至多 `chunk_bytes` 字节，以原始二进制 `PUT /v1/video-uploads/{id}/{offset}`。不要用 multipart 包装。
4. 每次都按响应里新的 `offset` 继续，直到响应中出现 `url`。
5. 中断后用同一把 Key、同一个文件和同一个 `mime` 重新执行第 1 步，本站会返回原会话和当前偏移量，从那里续传，已收到的分块不必重传。

```bash
FILE=reference.png
MIME=image/png
SHA=$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$FILE")
BYTES=$(wc -c < "$FILE" | tr -d ' ')
curl -sS -X POST "$HL_BASE_URL/v1/video-uploads" \
  -H "Authorization: Bearer $HL_API_KEY" -H 'Content-Type: application/json' \
  -d "{\"sha256\":\"$SHA\",\"bytes\":$BYTES,\"mime\":\"$MIME\"}"
```

返回示例：

```json
{"id": "vu_8c1e...", "offset": 0, "chunk_bytes": 4194304}
```

不超过 4 MiB 的文件可以一次传完：

```bash
UPLOAD_ID='把响应里的 id 填在这里'
curl -sS -X PUT "$HL_BASE_URL/v1/video-uploads/$UPLOAD_ID/0" \
  -H "Authorization: Bearer $HL_API_KEY" -H 'Content-Type: application/octet-stream' \
  --data-binary @"$FILE"
```

完成后的响应里带 `url`：

```json
{"id": "vu_8c1e...", "offset": 1048576, "chunk_bytes": 4194304, "url": "https://..."}
```

更大的文件需要按偏移量逐块上传，可以直接使用第 11 节 Python 客户端的 `upload` 命令。

### 支持的文件

| 类型 | `mime` | 单文件上限 |
|---|---|---:|
| 图片 | `image/jpeg`、`image/png`、`image/webp` | 20 MiB |
| 视频 | `video/mp4`、`video/quicktime`、`video/webm` | 100 MiB |
| 音频 | `audio/mpeg`、`audio/mp3`、`audio/wav`、`audio/x-wav`、`audio/mp4`、`audio/x-m4a` | 50 MiB |

传完最后一块时，本站会核对完整文件的 SHA-256 和文件头是否与 `mime` 一致，通过后才返回 `url`。上传成功只说明文件完整，不代表型号一定接受它。素材的时长、编码、数量等是否符合要求，仍按型号规格由上游判断。

### 有效期与限制

- 上传会话和返回的 `url`，从首次创建会话起约 24 小时后失效。重复执行第 1 步不会延长有效期。提交生成前确认素材还在有效期内，过期了就重新上传。
- 每把 Key 同时最多保留 100 个有效会话，未传完的文件声明大小合计不超过 512 MiB，超出时返回 429。
- 素材 `url` 拿到就能访问，不要公开分享或写进公开日志。长期使用的素材请放在你自己的存储里。

### 上传错误

| 状态码 | 含义与处理 |
|---|---|
| 400 | 元数据格式错误、出现多余字段，或偏移量格式不对 |
| 403 | Key 所在分组没有视频权限 |
| 404 | 会话不存在，或不属于这把 Key |
| 409 | 偏移量与服务端不一致。重新执行第 1 步拿到当前 `offset` 再续传 |
| 410 | 会话已过期，重新上传 |
| 413 | 文件超过类型上限，或分块超过 4 MiB / 超出声明的文件长度 |
| 415 | 不支持的 `mime` |
| 422 | SHA-256 或文件头与声明不一致。已收到的数据会清空，核对文件和 `mime` 后从偏移量 0 重新上传 |
| 429 | 会话数或待传总量超限，或请求过于频繁，稍后重试 |
| 503 | 素材存储暂时不可用，稍后用原会话续传 |

上传失败时不要继续提交缺少素材的生成请求，也不要悄悄改成纯文字生成。

## 10. 错误处理与计费

### 错误响应

本站自己产生的错误使用统一格式：

```json
{"error": {"type": "invalid_request_error", "message": "duration must be a positive integer"}}
```

上游明确拒绝提交并返回 HTTP 错误时，本站保留状态码和 `Retry-After`。非空且不超过 64 KiB 的正文按原格式返回，不一定是 JSON；正文为空或过大时，改为返回带 `error` 的回执。后台查询上游时遇到 403、429 或 5xx 会退避重试，不会仅凭这次查询异常把生成标为失败。

任务失败（`status: failed`）和回执被拒（`state: rejected`）时，`error` 是对象。优先读取 `message`，不要假定一定有 `code`：

```json
{
  "error": {
    "code": "video_generation_failed",
    "message": "quota",
    "upstream": {"...": "上游的原始错误内容"}
  }
}
```

上游错误本身已经带 `message` 时原样给出；否则本站补上 `code` 和 `message`，并把上游的原始内容放在 `upstream` 里。程序读取 `error.message` 即可。

| 现象 | 处理 |
|---|---|
| 400 `invalid_request_error` | 检查字段名、类型和取值，对照 `GET /v1/videos/models` |
| 本站 API 返回 401、403 | 检查 Key 是否有效、是否绑定视频分组、模型是否在 `GET /v1/models` 中。成片链接的 403 另见第 8 节 |
| 404 `video_not_found` | 核对任务号或编号，以及是否用了提交时的同一把 Key |
| 409 `request_conflict` | 同一个编号提交了不同内容。原编号对应原请求，新业务换新编号 |
| 409 `submission_unconfirmed` | 保存 `error.data.task_id` 并查询原任务，不要重新提交 |
| 429 | 按 `Retry-After` 等待后重试查询；提交走原编号恢复 |
| 503 `video_no_eligible_account` | 暂时没有可用线路，稍后重试 |
| 503 `video_pricing_missing` | 该型号暂未开放计费，联系客服 |
| 502 `video_direct_url_unavailable` | 暂无可用下载地址。重查原任务的链接和 `delivery_error`，不要重提生成 |
| 502、503 或连接中断 | 查询请求退避重试；提交请求用原编号查回执，不要换编号重发 |

联系客服时请提供本站任务号（`uv_` 开头）或 `request_id`、提交时间、模型 ID、HTTP 状态码和脱敏后的错误正文。不要发送完整 Key、素材或成片链接、`Authorization` 头。

### 计费

提交时检查余额并锁定单价。生成成功并保存成片地址后，本站在后台结算。**不查询、不下载也会结算**。同一任务只扣一次，重复查询、下载和上传素材不另收费。提交被拒或生成失败不收生成费。余额不足会影响新建任务，不影响原单查询和下载。

- **样片与转正**分别使用 480p 和 1080p 按秒价档。缺少实际输出秒数时，`usage.billing_pending` 为 `true`，已交付的视频仍可下载。请等样片补齐秒数且 `draft.can_upgrade` 为 `true` 后再转正。
- **普通档**：按次型号收一次费用；按秒型号用每秒单价乘输出秒数。输出秒数优先取上游计量，缺失时采用请求时长。本站不会为了测时而下载成片。
- **参考视频档**：型号开启参考档且请求包含 `reference_video` 时，改用参考档每秒单价乘输出秒数，不再叠加普通档费用或参考素材秒数。即使普通档按次收费，也按此规则切换。只传参考图或音频不会触发参考视频档。

例如，第 4 节的续写任务用了 10 秒参考视频，若上游计量为 6 秒输出，启用参考档时就按 **6 秒**收费，不是 16 秒。具体单价和分组倍率以模型广场为准。对应的完成响应节选如下：

```json
{
  "status": "completed",
  "progress": 100,
  "duration": 6,
  "seconds": "6",
  "video_url": "https://media.example/boat.mp4",
  "content_url": "https://media.example/boat.mp4",
  "official_video_url": "",
  "jm_video_url": "",
  "usage": {
    "video_count": 1,
    "output_video_duration": 6,
    "input_video_duration": 10,
    "billing_seconds": 6
  }
}
```

| `usage` 字段 | 含义 |
|---|---|
| `video_count` | 本次生成的视频数量 |
| `output_video_duration` | 输出时长（秒），与 `duration` 一致，可能是请求值而非实测值 |
| `input_video_duration` | 参考视频总时长（秒）。有参考视频但时长未知时可为 `null`，不是零秒 |
| `billing_seconds` | 按秒收费时为输出秒数，普通按次收费时为 `0`，不表示免费 |
| `billing_pending` | 为 `true` 时计量待确认，`billing_seconds` 为 `null`。已有链接仍可下载，不要重新生成 |

`usage` 说明用量，不是扣款凭证。账单可能晚于成片链接出现，最终扣费请查看使用记录。

## 11. Python 客户端

下面的客户端只依赖 Python 3.9+ 标准库，覆盖带编号提交、断线后按原回执续查、轮询、下载校验和本地素材分块上传。保存为 `hl_video.py` 后使用：

```bash
python3 hl_video.py upload --file ./reference.png --mime image/png
python3 hl_video.py submit --request ./request.json --state ./order-001.json --output ./order-001.mp4
python3 hl_video.py resume --state ./order-001.json --output ./order-001.mp4
```

- `upload` 输出的 URL 填进请求文件的 `media[].url`。
- `submit` 先把 `request_id` 和请求体写进状态文件，再提交。一单一个状态文件，已存在时拒绝提交，避免重复下单。
- 提交超时、连接中断或返回常见 5xx 时，客户端按原编号查回执，不自动重发生成请求。
- `resume` 默认只续查和下载。进程中断、等待超时或下载失败后，继续使用原状态文件。
- **仅在确认原单未受理、站点、Key 和分组均未改变时**，才给 `resume` 追加 `--retry-missing`。它只在查回执返回 `404 video_not_found` 时尝试用原编号和原请求体补交一次，可能产生费用。为避开 7 天去重期限的边界，示例只允许在创建状态文件后的前 6 天内补交，缺少创建时间的旧文件仅支持续查。
- 查询会参考 `poll_interval_seconds`，遇到 429、常见 5xx 或网络错误时退避。生成完成但地址仍为空时继续查原任务。
- 下载只使用任务返回的 HTTPS 成片地址，不携带本站 Key。
- 下载先写入 `.part` 文件，核对 MP4 文件头和服务端声明的长度后再改名。状态文件可能含素材链接，需妥善保管。

```python
#!/usr/bin/env python3
"""幻灵 AI 视频通用协议客户端：带编号提交、回执续查、轮询、下载、分块上传。

环境变量 HL_API_KEY 必填，HL_BASE_URL 默认 https://api.huanling.icu。
  python3 hl_video.py submit --request req.json --state order.json --output out.mp4
  python3 hl_video.py resume --state order.json --output out.mp4
  python3 hl_video.py upload --file reference.png --mime image/png
"""
import argparse
import hashlib
import http.client
import json
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from email.utils import parsedate_to_datetime

BASE_URL = os.environ.get("HL_BASE_URL", "https://api.huanling.icu").rstrip("/")
RETRYABLE = {408, 429, 500, 502, 503, 504}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # 不跟随跳转，避免把 Key 发到本站以外的地址。
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def check_media_url(url):
    target = urllib.parse.urlsplit(url)
    if target.scheme != "https" or not target.hostname or target.username is not None:
        sys.exit("请使用不含用户信息的 HTTPS 成片链接")


class MediaRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_media_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


MEDIA_OPENER = urllib.request.build_opener(MediaRedirect)


class APIError(Exception):
    def __init__(self, status, body, retry_after=None):
        super().__init__(f"HTTP {status}: {body[:2000]}")
        self.status, self.body, self.retry_after = status, body, retry_after


def api_key():
    key = os.environ.get("HL_API_KEY", "").strip()
    if not key:
        sys.exit("请先设置环境变量 HL_API_KEY")
    return key


def call(method, path, body=None, content_type="application/json", timeout=60):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(BASE_URL + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + api_key())
    if data is not None:
        req.add_header("Content-Type", content_type)
    try:
        resp = OPENER.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        raise APIError(e.code, e.read().decode("utf-8", "replace"), e.headers.get("Retry-After")) from None
    with resp:
        return json.loads(resp.read().decode("utf-8"))


def wait_seconds(attempt, retry_after=None):
    if retry_after:
        value = retry_after.strip()
        if value.isdigit():
            return int(value)
        try:
            return max(0, parsedate_to_datetime(value).timestamp() - time.time())
        except (ValueError, TypeError, OverflowError):
            pass
    return min(5 * (1.5 ** min(attempt, 7)), 60) + random.uniform(0, 1)


def wait_for_poll(delay, deadline):
    if delay >= deadline - time.time():
        sys.exit(f"本次剩余时间不足，请至少等待 {delay:.0f} 秒后再运行 resume")
    time.sleep(delay)


def get_with_retry(path, deadline):
    attempt = 0
    while True:
        try:
            return call("GET", path, timeout=30)
        except APIError as e:
            if e.status not in RETRYABLE:
                raise
            wait_for_poll(wait_seconds(attempt, e.retry_after), deadline)
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            wait_for_poll(wait_seconds(attempt), deadline)
        attempt += 1


def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_state(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def submit(args):
    if os.path.exists(args.state):
        sys.exit(f"{args.state} 已存在。续查请用 resume，新业务请换一个状态文件")
    with open(args.request, encoding="utf-8") as f:
        request = json.load(f)
    # 先把编号和请求体落盘，再提交；进程中断后可凭它安全续查。
    state = {"request_id": str(uuid.uuid4()), "request": request, "task_id": None,
             "created_at": time.time(), "base_url": BASE_URL}
    save_state(args.state, state)
    try:
        receipt = call("POST", "/v1/videos/requests/" + state["request_id"], request, timeout=120)
        print("回执：", state["request_id"], receipt.get("state"))
        if receipt.get("remote_id") or receipt.get("state") == "pending_confirmation":
            state["task_id"] = receipt.get("remote_id") or receipt["id"]
            save_state(args.state, state)
    except APIError as e:
        if e.status not in RETRYABLE:
            print("提交被拒绝：", e.body)
            sys.exit(1)
        print(f"提交结果暂未确认（HTTP {e.status}），改为查询原回执")
        if e.retry_after:
            wait_for_poll(wait_seconds(0, e.retry_after), state["created_at"] + args.wait_minutes * 60)
    except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
        print(f"提交连接中断（{e}），改为查询原回执")
    resume(args)


def read_receipt(state, deadline, retry_missing):
    path = "/v1/videos/requests/" + state["request_id"]
    try:
        return get_with_retry(path, deadline)
    except APIError as e:
        if e.status != 404 or not retry_missing:
            raise
        if json.loads(e.body).get("error", {}).get("type") != "video_not_found":
            raise
    age = time.time() - state.get("created_at", 0)
    if state.get("base_url") != BASE_URL or not 0 <= age < 6 * 86400:
        sys.exit("无法确认原站点或安全补交期限，请先核对原单")
    return call("POST", path, state["request"], timeout=120)


def resume(args):
    state = load_state(args.state)
    deadline = time.time() + args.wait_minutes * 60
    attempt = 0
    while not state.get("task_id"):
        receipt = read_receipt(state, deadline, attempt == 0 and args.retry_missing)
        if receipt.get("state") == "rejected":
            print("提交被拒绝：", json.dumps(receipt.get("error"), ensure_ascii=False))
            sys.exit(1)
        if receipt.get("remote_id") or receipt.get("state") == "pending_confirmation":
            state["task_id"] = receipt.get("remote_id") or receipt["id"]
            save_state(args.state, state)
            break
        wait_for_poll(wait_seconds(attempt), deadline)
        attempt += 1
    task_id = state["task_id"]
    print("任务号：", task_id)
    attempt = 0
    while True:
        task = get_with_retry("/v1/videos/" + task_id, deadline)
        status = task.get("status")
        print(f"状态 {status}，进度 {task.get('progress', 0)}%")
        if status == "completed":
            url = task.get("video_url") or task.get("content_url")
            if url:
                return download(url, args.output)
            print("成片链接暂不可用：", task.get("delivery_error", "等待发布"))
        if status == "failed":
            error = task.get("error") or {}
            print("生成失败：", error.get("message"))
            sys.exit(1)
        wait_for_poll(task.get("poll_interval_seconds") or wait_seconds(min(attempt, 4)), deadline)
        attempt += 1


def download(url, output):
    part = output + ".part"
    check_media_url(url)
    req = urllib.request.Request(url)
    try:
        with MEDIA_OPENER.open(req, timeout=300) as resp, open(part, "wb") as f:
            if resp.status != 200:
                sys.exit(f"下载返回 HTTP {resp.status}")
            expected = resp.headers.get("Content-Length")
            while chunk := resp.read(1 << 20):
                f.write(chunk)
            if expected is not None and f.tell() != int(expected):
                sys.exit("下载不完整，请用 resume 重试")
    except urllib.error.HTTPError as e:
        sys.exit(f"下载返回 HTTP {e.code}，请用 resume 重查原单")
    except (OSError, http.client.HTTPException):
        sys.exit("下载中断或文件写入失败，请检查网络和存储后用 resume 重试")
    with open(part, "rb") as f:
        head = f.read(12)
    if os.path.getsize(part) == 0 or head[4:8] != b"ftyp":
        sys.exit(f"下载内容不是 MP4，已保留 {part} 供排查")
    os.replace(part, output)
    print("已保存：", output, os.path.getsize(output), "字节")


def upload(args):
    sha = hashlib.sha256()
    with open(args.file, "rb") as f:
        while chunk := f.read(1 << 20):
            sha.update(chunk)
    meta = {"sha256": sha.hexdigest(), "bytes": os.path.getsize(args.file), "mime": args.mime}
    session = call("POST", "/v1/video-uploads", meta)
    with open(args.file, "rb") as f:
        while "url" not in session:
            f.seek(session["offset"])
            chunk = f.read(session["chunk_bytes"])
            try:
                session = call("PUT", f"/v1/video-uploads/{session['id']}/{session['offset']}", chunk, "application/octet-stream", timeout=120)
            except APIError as e:
                if e.status not in RETRYABLE | {409}:
                    raise
                time.sleep(wait_seconds(0, e.retry_after) if e.status != 409 else 0)
                session = call("POST", "/v1/video-uploads", meta)  # 取服务端当前偏移量续传
            print(f"已上传 {session['offset']}/{meta['bytes']} 字节")
    print(session["url"])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.set_defaults(retry_missing=False)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("submit", "resume"):
        p = sub.add_parser(name)
        if name == "submit":
            p.add_argument("--request", required=True, help="请求体 JSON 文件")
        else:
            p.add_argument("--retry-missing", action="store_true", help="确认原单未受理且 Key 和分组未变后才允许补交一次")
        p.add_argument("--state", required=True, help="状态文件，一单一个")
        p.add_argument("--output", required=True, help="成片保存路径")
        p.add_argument("--wait-minutes", type=float, default=30, help="本次最长等待分钟数")
    p = sub.add_parser("upload")
    p.add_argument("--file", required=True)
    p.add_argument("--mime", required=True)
    args = parser.parse_args()
    try:
        {"submit": submit, "resume": resume, "upload": upload}[args.command](args)
    except APIError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
```

---

[实时价格：模型广场](/model-plaza) · [查看用量：使用记录](/usage)