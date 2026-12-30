# 镜织 ShotWeave · AI 分镜视频创作工作台

> **让想法，在画布上发生。**  
> 一款面向单人/创作者本机部署的 **AI 短视频分镜无限画布工作台**（React + React Flow + FastAPI + SQLite + FFmpeg）。支持多镜头节点编排、共享世界观/画风设定、多图参考与首尾帧控制、**一键抽尾帧续拍下一镜头**、多视频模型实时拉取与清晰度价卡试算、幂等防重队列及本地 MP4 整片拼接导出。

![ShotWeave 首页](docs/screenshots/ui-darkroom-home.png)

![ShotWeave 分镜画布与模型清晰度价卡](docs/screenshots/ui-live-pricing-canvas.png)

---

## 核心特性

- **电影暗房无限分镜画布（Cinema Darkroom UI）**：基于 `@xyflow/react` 构建，支持镜头（`SHOT`）、共享文本（`SHARED CONTEXT`）、参考图（`VISUAL REFERENCE`）、导演备注（`DIRECTOR'S NOTE`）四类卡片与三类语义连线（绿色播放顺序、天蓝共享文本、紫罗兰图片引用）。
- **多视频模型实时拉取与清晰度规格价卡**：
  - 后端通过 `GET /api/models` 安全代理拉取上游可用视频模型目录（API Key 永不进入前端），前端自动联动每个模型支持的 **分辨率（`480p` / `672p` / `720p` / `768p` / `1080p` / `2K` / `4k`）、像素尺寸、时长范围与画幅**。
  - 内置清晰度单价与当前时长实时估价对照表，并在生成确认弹窗汇总预估费用。
- **双协议适配（通用视频协议 + MiniMax-H3）**：
  - 支持幻灵 AI **视频通用协议**（`/v1/videos/models`、`/v1/video-uploads` 两步分块上传、`POST /v1/videos/requests/{request_id}` 7 天幂等提交与回执续查、`GET /v1/videos/{id}` 轮询、免 Key 成片下载），适配 Seedance / Kling / HappyWan / Muse / MiniMax 等多系列模型。
  - 兼容 MiniMax-H3 旧接口（`/v2/video_uploads` + `/v2/video_generation`）。
- **一键「截尾帧给下镜」无缝连拍**：
  - 任意已归档成片支持点击 **「截尾帧给下镜」**，后端通过 FFmpeg 无损解码最后一帧并生成参考图卡，自动连到下一镜头（无下镜则自动新建并继承参数与顺序线），支持作为 `首帧（first_frame）` 无缝续拍或切换为 `人物/场景` 参考图。
- **工程级防重与数据安全**：
  - 所有写接口使用稳定 `requestId` 事务幂等去重；断线或服务重启不自动重发计费请求，支持待确认任务人工关联恢复。
  - 默认 `demo` 演示模式生成带 `LOCAL DEMO - NOT AI VIDEO` 标记的本地风景短片，零费用体验全流程。
  - 底部 NLE 时间轴支持拖拽排序、连续预览与本机 FFmpeg 整片拼接导出 MP4。
- **项目管理与彻底删除**：首页和项目列表提供删除入口，删除前展示镜头、历史版本、导出与素材清理范围并二次确认。存在处理中的生成/导出任务或运行中的 AI 助手对话时会拒绝删除；共用参考图与其他项目素材保留，本地草稿和待确认请求同步清理。
- **AI 画布助手（可选，模型 API 由你配置）**：画布右上角「AI 助手」由 Pi coding agent 驱动，读取当前项目并调用受控画布工具来增删、改写和连接节点。只改画布，不自动生成视频；使用模型 API 可能单独计费。配置项和边界见 [AI 画布助手](docs/CANVAS_ASSISTANT.md)。

![模型目录与清晰度价卡总览](docs/screenshots/ui-live-pricing-settings.png)

---

## 快速开始

### 环境要求

- **Node.js** 22+（构建前端）
- **Python** 3.12+（后端 FastAPI + 后台队列 Worker）
- 内置 `imageio-ffmpeg`（安装 Python 依赖即可自动提供 FFmpeg，无需手动配置系统 PATH）

### 1. 安装依赖与构建前端

```powershell
# 创建 Python 虚拟环境（推荐使用 uv，也可用 python -m venv .venv）
uv venv .venv --python 3.12
uv pip install --python .venv\Scripts\python.exe -r requirements.txt

# 安装前端依赖并打包 dist/
npm install
npm run build
```

### 2. 配置环境变量（可选）

默认直接以 **本地演示模式（`VIDEO_MODE=demo`）** 运行，不调用付费接口。如需连接真实视频模型：

```powershell
Copy-Item .env.example .env
```

编辑 `.env`（**请勿提交 `.env` 到版本库**）：

```env
VIDEO_MODE=live
VIDEO_API_BASE=https://api.huanling.icu
VIDEO_API_KEY=你的API密钥
VIDEO_DOWNLOAD_HOSTS=api.huanling.icu
VIDEO_POLL_SECONDS=15
VIDEO_DATA_DIR=./data
# 使用系统代理访问上游；若当前网络必须经代理，请保持 true
VIDEO_TRUST_ENV=true
```

### 3. 启动服务

Windows PowerShell：

```powershell
.\start.ps1
# 指定其他端口：.\start.ps1 -Port 8001
```

Linux / macOS（启动前请先 `export` `.env` 中的 `VIDEO_*` 变量）：

```bash
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

浏览器访问 <http://127.0.0.1:8000> 即可开始创作。开发模式下可另开终端运行 `npm run dev`（<http://127.0.0.1:5173>，API 自动代理到 `8000`）。

### 可选：作为 DeepSeek Harness（DSH）插件使用

安装插件后，DSH 会自动启动和停止本项目的镜织后端；也可以在 DSH 内打开完整画布和 AI 助手。**独立网页、网页版 DSH 和桌面版 DSH 共用同一个后端**，已保存的项目、素材、任务和导出记录立即可见，不需要迁移数据。

插件默认保持停用，是可选入口，不是日常开发/验收环境的必需项。开发改动时用独立浏览器打开 <http://127.0.0.1:8000> 验证，不为验收启用插件。

插件要求 **DSH `^0.3.0-rc.4`**（0.3.x 系列，需包含 Web GUI 和服务端；当前在 0.3.0-rc.4 的 Windows 桌面版上验收）。插件不是独立的 Python 发行包，所以第一次使用前仍需在这个项目目录完成依赖安装和构建：

```powershell
# 在项目根目录执行。Python 依赖按上面的“快速开始”创建到 .venv。
npm install
npm run build          # 独立网页 dist/
npm run build:dsh      # 插件客户端 integrations/dsh/dist/client.js
Copy-Item .env.example .env
```

编辑 `.env`：

```env
# 先用本地演示模式跑通画布，不调用付费视频接口
VIDEO_MODE=demo

# 配置画布 AI 助手（Pi coding agent）。DeepSeek 官方示例：
CANVAS_AGENT_PROVIDER=deepseek
CANVAS_AGENT_MODEL=deepseek-flash
CANVAS_AGENT_API_KEY=你的模型API密钥

# 如果使用其他 OpenAI 兼容的 /v1 接口，填写地址和该服务的模型名：
# CANVAS_AGENT_BASE_URL=https://your-provider.example/v1
# CANVAS_AGENT_MODEL=your-model-id
# CANVAS_AGENT_API_KEY=该服务的密钥
```

然后在 DSH 中：

1. 打开 **插件 → 添加插件**，选择仓库里的 **`integrations/dsh`** 目录（绝对路径），完成后打开该插件的开关。不要选择仓库根目录，也不要把 `.build/*.tgz` 当作已经带 Python 环境的独立安装包。
2. 启用插件后不需要再运行 `start.ps1`。DSH 的服务端会自动使用项目 `.venv` 启动镜织后端，并在停用或卸载插件时停止**由它启动的**后端。
3. 点击 DSH 左侧 **镜织 ShotWeave** 打开画布；关闭左侧栏时可先展开，找不到入口时在 **更多** 中查看。点「返回对话」可回到 DSH 对话。
4. 在任意项目里点画布右上角 **AI 助手**。它可以新增、修改、删除节点和连接线，修改提示词/参数/项目设定；只改画布，不会自动生成视频。AI 助手需先配置 `CANVAS_AGENT_API_KEY`，模型配置和限制见 [AI 画布助手](docs/CANVAS_ASSISTANT.md)。
5. 修改 `.env` 或后端代码后，在 **插件** 列表把「镜织 ShotWeave」关掉再打开，即可重启由插件管理的后端，无需重装。视频生成仍沿用后端的配置和确认流程。

> 如果已经手动运行 `start.ps1`（或 uvicorn），插件会直接复用那个兼容后端，**停用插件时不会停止这个外部进程**。要让 DSH 全程管理启停，请先关闭手动启动的服务再启用插件。若 DSH 被强制结束而留下后端子进程，先结束残留进程再重新启用。

更完整的端口、Python/Node 路径、数据目录、强制退出边界和排错见 [DSH 插件使用说明](docs/DSH_PLUGIN.md)；插件目录本身也有 [独立说明](integrations/dsh/README.md)。

![DSH 中的 AI 画布助手](docs/screenshots/canvas-assistant-markdown.png)

---

## 本地数据与安全说明

- 项目画布、历史任务与快照存储在 `data/canvas.sqlite3`，视频成片位于 `data/assets/`，参考图与截取的尾帧位于 `data/images/`，整片导出位于 `data/exports/`。
- 可在项目列表删除项目：会清理该项目的画布、历史任务、成片/封面、整片导出、关联 AI 助手记录和仅被该项目引用的参考图；仍被其他项目或历史任务快照引用的图片会保留。
- 本项目设计为**本机单人创作工作台**，默认仅监听 `127.0.0.1` loopback 且无账号系统；请勿直接暴露到公网。
- `.gitignore` 已默认排除 `.env`、`data/`、`.venv/`、`node_modules/`、`dist/` 与测试缓存目录。

---

## 测试与验证

```powershell
# 后端单元测试（含幂等防重、参考图分块上传、通用视频协议、首尾帧映射、FFmpeg 抽尾帧与整片导出）
.venv\Scripts\python.exe -m pytest backend/tests -q

# 前端领域逻辑与中文输入法防丢字测试
npm test

# 生产构建检查
npm run build
```

日常界面和功能验收使用独立浏览器入口；不要启用 DSH 插件来做验收。插件只在需要验证 DSH 集成本身时才临时启用，完成后保持停用。

更多技术文档见：
- [画布控制 API 手册](docs/CANVAS_CONTROL_API.md)
- [DSH 插件使用说明](docs/DSH_PLUGIN.md)
- [AI 画布助手（Pi）](docs/CANVAS_ASSISTANT.md)
- [视频通用协议接入与价卡速查](docs/COMMON_VIDEO_GUIDE.md)
- [MiniMax-H3 指南](docs/MINIMAX_H3_GUIDE.md)
- [参考图工作流说明](docs/REFERENCE_IMAGES.md)
- [验证记录](docs/VALIDATION.md)

## License

[MIT](LICENSE)
