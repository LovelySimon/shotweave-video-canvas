# 在 DSH 中使用镜织 ShotWeave

这是可选的本机集成，不会把镜织变成只能在 DSH 中使用的项目。独立入口和插件入口共享同一套 React 画布源码，分别构建；插件打开的是同一套项目、素材、任务和导出记录。插件不复制数据库、素材或 API 密钥，也不自动安装 Python 依赖。

## 最短路径

1. 在项目根目录按 [快速开始](../README.md#快速开始) 安装 Python 依赖（`.venv`），再运行 `npm install`、`npm run build`、`npm run build:dsh`。
2. 复制 `.env.example` 为 `.env`。视频先用 `VIDEO_MODE=demo` 即可；要使用画布 AI 助手，填写 `CANVAS_AGENT_PROVIDER`、`CANVAS_AGENT_MODEL`、`CANVAS_AGENT_API_KEY`（或 OpenAI-compatible 的 `CANVAS_AGENT_BASE_URL`）。详见 [AI 画布助手](CANVAS_ASSISTANT.md)。
3. 在 DSH 打开 **插件 → 添加插件**，选择本项目下的 `integrations/dsh` 目录，然后启用 **镜织 ShotWeave**。
4. 启用后由 DSH 自动启动后端（无需 `start.ps1`），点左侧 **镜织 ShotWeave** 打开画布；任意项目右上角点 **AI 助手**。
5. 修改 `.env` 或后端后，在 DSH 的插件列表把 **镜织 ShotWeave** 关掉再打开即可重启；如果后端不是你手动启动的，停用插件时 DSH 会自动停止它。

## 自动启动和停止

- **插件启用时**，DSH Host 会检查 `127.0.0.1:8000`：端口空闲或没有服务响应时，用项目的 `.venv` 启动 `python -m uvicorn backend.main:app`，等待 `/api/config` 就绪后再认为插件加载完成。启动的后端包含镜织原有的后台 worker，生成、轮询、下载和整片导出仍由它处理。
- **插件停用、卸载或 DSH 正常退出时**，DSH 会请求插件清理；插件只终止自己创建并确认就绪的后端子进程，然后等待进程退出。停用或退出会中断当时正在运行的任务，重新启动后会按镜织原有机制恢复已保存的任务记录。
- **已有兼容的镜织后端在运行时**，插件只注册画布入口并复用该服务，不会再次启动后端，也不会在插件停用/DSH 退出时停止这个外部进程。若你希望 DSH 管理生命周期，先关闭单独启动的镜织进程，再启用插件。重新加载插件会重启由它管理的后端。
- 插件启动的镜织后端可以在 DSH 运行时继续服务独立网页 <http://127.0.0.1:8000>；关闭 DSH 后若想继续用独立网页，再按 [快速开始](../README.md#快速开始) 单独启动。两种方式不要同时抢占同一端口。

## 安装与使用

1. 按 [快速开始](../README.md#快速开始) 在项目根目录创建 `.venv` 并安装 `requirements.txt`。在项目根目录运行 `npm run build` 和 `npm run build:dsh`：前者产出独立网页，后者产出插件的 `integrations/dsh/dist/client.js`。旧版 `dist/index.html` 仍可被独立服务使用，不是插件入口。
2. 在 DSH **插件 → 添加插件** 中选取本项目的 `integrations/dsh` 目录。插件清单要求 DSH `^0.3.0-rc.4`，需要包含 Web GUI、Web 服务与 Host 子进程服务的配置；无 GUI 的命令行配置不适用。本地目录安装会链接项目里的插件目录，插件可从真实路径找到项目根目录、`.venv` 和 `.env`。
3. 启用后会按上面的规则自动启动后端，无需运行 `start.ps1`。点 DSH 左侧 **镜织 ShotWeave** 打开画布；关闭侧栏时先展开，若曾取消固定则从左侧 **更多** 找回。「返回对话」回到 DSH。在项目右上角点 **AI 助手** 可让 Pi 助手修改画布（需要模型 Key，见 [AI 画布助手](CANVAS_ASSISTANT.md)）。在画布中生成视频仍要确认，真实模式可能计费。
4. 若某次把离线 tarball 安装到 DSH profile，而不是安装本地目录，插件目录不再位于项目内：请在启动 **DSH Host 进程前**设置 `SHOTWEAVE_PROJECT_ROOT` 为镜织项目的绝对路径（其中要有 `backend/main.py`、`requirements.txt`、`.venv` 和可选的 `.env`）。在 Agent 的终端里设置不会改变已经运行的 Host。

## 配置、数据和安全

- 插件默认端口是 `8000`，在 DSH Host 启动前设置 `SHOTWEAVE_DSH_PORT` 可改端口。若插件自动启动后端，它也必须使用同一个端口；若已经有单独启动的镜织，请确保它与该端口一致，否则插件会把该端口视为被其他应用占用并拒绝启动第二个服务。
- 插件使用项目 `.venv` 中的 Python（Windows `.venv\Scripts\python.exe`，其他系统 `.venv/bin/python`）。可用 `SHOTWEAVE_PYTHON` 指向其他已安装 `requirements.txt` 的 Python 解释器。找不到 Python、依赖或后端启动失败时，插件保留画布入口并在连接处显示失败原因和日志末尾，不会降级成假的后端。
- 自动启动时，插件镜像 `start.ps1` 的配置规则，从项目 `.env` 或 Host 环境读取 `VIDEO_*`（例如 `VIDEO_MODE`、`VIDEO_DATA_DIR`、`VIDEO_API_KEY`）和 `CANVAS_AGENT_*`（画布 AI 助手），在项目根目录作为工作目录启动。API 密钥只传给后端子进程，不进入插件配置、前端或日志诊断；未配置 `.env` 时使用原有 `demo` 默认值。数据目录和独立启动时相同，都在项目 `data/`（除非显式设置 `VIDEO_DATA_DIR`）。画布 AI 助手的配置和边界见 [AI 画布助手](CANVAS_ASSISTANT.md)。
- 独立网页和插件访问同一个服务时，**已保存**项目、素材、任务和导出记录共享；未保存草稿和待确认请求按网页来源隔离，请在原入口继续恢复。切换前建议等到画布显示「已保存」。同时编辑同一项目仍受后端版本冲突保护。
- 插件启动的镜织只监听 `127.0.0.1`。DSH 侧只开放画布所需的 API，需已认证的 DSH 所有者权限；代理不转发 DSH Cookie 或鉴权头，不接受任意上游 URL。插件不是公网或多用户部署方案。
- 若 DSH 被强制结束（例如进程被终止），操作系统没有机会完成清理，可能留下由本次 DSH 启动的后端。下次启用时它会被当成外部兼容服务复用而不会自动接管。需要 DSH 全程管理时，结束残留进程后再启用插件。正常停用、卸载和退出则等待插件清理完成。

## 故障排查

- **继续提示启动失败**：查看画布中的错误；常见原因是未建 `.venv`、依赖未安装、`.env` 中 `VIDEO_MODE`/模型参数无效，或端口被其他程序占用。修正后停用并重新启用插件（或重启 DSH）重试。若后端已停止，不要只点「重新连接」期待拉起，因为画布的重试只重新读取配置。
- **以前用旧版启动的镜织还占着 8000**：旧后端没有兼容识别响应。先停止旧的 `start.ps1`/uvicorn 进程，再启用或重载插件；新插件会启动新版后端。
- **提示找不到项目**：请从项目目录安装 `integrations/dsh` 本地目录；若用 tarball，设置 `SHOTWEAVE_PROJECT_ROOT` 后重启 DSH。也可用 `SHOTWEAVE_PYTHON` 指定解释器。
- **安装器报找不到 `pnpm.mjs`**：这是 DSH 安装器的运行时文件缺失。请先修复或重装 DSH 运行时，再从插件页安装；这不影响 `npm run build` 和独立网页。
- **AI 助手显示未配置或模型请求失败**：确认 `.env` 中已配置 `CANVAS_AGENT_API_KEY`（或可用的 `CANVAS_AGENT_BASE_URL`）并在修改后重启后端；独立模式下不要依赖仅在 DSH 里运行的本地模型网关。详情见 [AI 画布助手](CANVAS_ASSISTANT.md)。
- **退回独立模式**：禁用或卸载插件会停止由插件启动的后端；之后用 `start.ps1` 启动即可，不需要导入或迁移数据。

![DSH 中的 AI 画布助手](screenshots/canvas-assistant-markdown.png)

## 开发验收

日常改动以独立浏览器入口验证，不启用 DSH 插件；插件保持默认停用。只有在验证 DSH 集成本身时才临时打开插件开关，完成后停用。

`npm test` 包含后端监工的隔离测试：使用临时项目副本和随机端口，验证自动启动、停用停止、数据保留、复用外部服务不误杀、端口冲突和启动失败提示。也可以用已安装的 DSH 0.3.0-rc.4 运行时单独验证真实 `LocalSubprocessRuntime` 与 Cordis 生命周期；自动测试不接触用户现有的项目数据、密钥或付费模型。
