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
# 如本机存在系统代理干扰直连 TLS，可设为 false
VIDEO_TRUST_ENV=false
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

---

## 本地数据与安全说明

- 项目画布、历史任务与快照存储在 `data/canvas.sqlite3`，视频成片位于 `data/assets/`，参考图与截取的尾帧位于 `data/images/`，整片导出位于 `data/exports/`。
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

更多技术文档见：
- [画布控制 API 手册](docs/CANVAS_CONTROL_API.md)
- [视频通用协议接入与价卡速查](docs/COMMON_VIDEO_GUIDE.md)
- [MiniMax-H3 指南](docs/MINIMAX_H3_GUIDE.md)
- [参考图工作流说明](docs/REFERENCE_IMAGES.md)
- [验证记录](docs/VALIDATION.md)

## License

[MIT](LICENSE)
