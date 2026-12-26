# 镜织 ShotWeave · DSH 插件

把完整的镜织分镜画布放进 DeepSeek Harness（DSH）。插件只作为可选入口，独立网页和原来的启动方式继续可用；两个入口共用同一套后端、SQLite 数据、素材和后台任务。

这是可选的 DSH 集成，默认保持停用。日常开发和验收请使用独立浏览器入口，不要为验证改动而启用本插件；只有需要验证 DSH 集成本身时才临时启用。

## 安装前准备

插件**不包含 Python 环境或后端源码的独立副本**，它运行在 ShotWeave 项目目录及其 `.venv` 上。要求 DSH **`^0.3.0-rc.4`**（0.3.x 系列），并且包含 Web GUI、Web 服务和 Host 子进程服务。目前只在 Windows 的 DSH 0.3.0-rc.4 上验收过。

在 ShotWeave 项目根目录完成：

```powershell
# Python 依赖：按根目录 README 的“快速开始”创建 .venv 并安装 requirements.txt
npm install
npm run build
npm run build:dsh
Copy-Item .env.example .env
```

`npm run build:dsh` 必须生成 `integrations/dsh/dist/client.js`，否则 DSH 的插件页会报找不到客户端入口。

## 安装

1. 打开 DSH 左侧 **插件**，点 **添加插件**。
2. 选择本仓库的 **`integrations/dsh` 目录**（绝对路径）。不要选上层项目根目录。
3. 打开 **镜织 ShotWeave** 的开关。已启动的 DSH 会立即加载插件；如果页面没有出现入口，重新打开 DSH 或刷新页面。
4. 打开 DSH 左侧 **镜织 ShotWeave**。开启插件后不需要再运行 `start.ps1`：DSH 会自动使用项目 `.venv` 启动后端并运行后台 worker。

本地目录安装会以链接方式指向本仓库，因此在项目里重新 `npm run build:dsh` 后重新启用插件即可更新界面。也可以在本目录执行 `npm pack` 做离线分发；从压缩包安装到别处时，插件目录不再位于项目里，必须在启动 DSH 前设置 `SHOTWEAVE_PROJECT_ROOT` 为项目绝对路径。

## 配置 `.env`

`.env` 在 ShotWeave 项目根目录，不在插件目录里。修改后需要重启后端：在 DSH 插件列表关闭再打开 **镜织 ShotWeave**，或重启 DSH。

```env
# 本地演示模式，不调用付费视频接口
VIDEO_MODE=demo

# 画布 AI 助手（Pi coding agent）
CANVAS_AGENT_PROVIDER=deepseek
CANVAS_AGENT_MODEL=deepseek-flash
CANVAS_AGENT_API_KEY=你的模型API密钥
# 其他 OpenAI-compatible /v1 接口：
# CANVAS_AGENT_BASE_URL=https://your-provider.example/v1
# CANVAS_AGENT_MODEL=your-model-id
```

真实视频生成还需配置 `VIDEO_MODE=live`、`VIDEO_API_KEY` 和其他 `VIDEO_*` 项，见 [根目录 README](../../README.md) 与 `.env.example`。密钥只由本机后端读取，不会进入画布备份或插件前端。

## 使用

- 点 DSH 左侧 **镜织 ShotWeave** 打开主页、已有项目或新建项目。
- 在任意项目右上角点 **AI 助手**，例如输入「检查提示词是否一致」或「把故事拆成三个镜头并连好顺序」。助手能修改节点、文本、连线、镜头参数和项目设定；**不会自动生成视频或消耗视频生成额度**，模型 API 的费用另计。回复按 Markdown 渲染。
- 修改 `.env` 或 Python 代码后，关闭再打开插件开关即可重启后端。停用插件只停止它自己启动的后端；如果你曾手动运行 `start.ps1`，插件会复用且不会停止那个外部进程。
- 独立网页和插件共享**已保存**的项目、素材、任务和导出记录；未保存草稿与待确认请求按入口隔离，切换前等画布显示「已保存」。
- 若 DSH 被强制结束，可能遗留它启动的后端；下次启用会把它当成外部服务复用。需要 DSH 全程管理时，先结束残留进程再启用。
- DSH 应用升级若重置其运行时目录，可能再次出现安装器缺少 `pnpm` 的问题；这属于 DSH 运行时环境，不是 ShotWeave 插件代码。

## 更多说明

- [DSH 插件完整说明（端口、路径、数据和故障排查）](../../docs/DSH_PLUGIN.md)
- [AI 画布助手配置与工具边界](../../docs/CANVAS_ASSISTANT.md)
- [AI 助手界面截图](../../docs/screenshots/canvas-assistant-markdown.png)
