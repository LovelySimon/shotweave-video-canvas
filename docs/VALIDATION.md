# 验证记录

## 2026-12-19：镜头参考图、轨道调序和导出

- 前端 17 项、后端 20 项测试通过，生产构建通过。后端有一条既有 anyio 弃用提示。
- 浏览器隔离演示项目中先勾选场景、再勾选人物，保存后卡片和右侧面板都显示「1 · 场景」「2 · 人物」。把第三个片段拖到开头，预览前两镜头按新的顺序播放，导出记录为「夕阳回望 v1 → 走入花田 v1 → 跟拍奔跑 v1」。完成浏览器 MP4 下载，刷新后可重新打开导出记录，浏览器无控制台错误。
- 后端测试验证选用版本和顺序快照、同 requestId 重放、跨版本拒绝、缺片校验及 MP4 Range。使用分辨率、帧率和音轨不同的两段视频验证拼接顺序，抽查视频颜色和输出音轨。
- 最终编码调整将帧率转换放在缩放前，音轨按视频帧数补齐，避免每段末尾误少一帧。对同一组演示素材重新拼接，FFmpeg 确认成品 1280×720、30 fps、15.00 秒和 450 帧。
- 本轮使用本地素材验收。真实多图生成渠道沿用既有适配。界面截图见 [参考图选择](screenshots/shot-reference-picker.jpg) 与 [镜头轨道](screenshots/shot-timeline.jpg)。

## 2026-12-12：安装与落库 `perspective-illusion`（Three.js 第二视频生成路径）

- 从 GitHub `dotslashsimran/simcraft`（`skills/video/perspective-illusion/`）下载全部 23 个文件至 `~/.agents/skills/perspective-illusion/`，包含 `SKILL.md`、`reference.md`、`scripts/blink_map.py`、`templates/render*.mjs`、`templates/*.html` 与 `templates/cutouts/*.png`。
- 完成 `SKILL.md`、`reference.md`、`render_fast.mjs`、`render_smooth.mjs`、`render.mjs`、`blink_map.py` 及 `scramble_night.html` 头部阅读，核实本机 Node `v24.13.0` 与 `.venv` 内嵌 `ffmpeg-win-x86_64-v7.1.exe` 可用；同时记录 Windows 适配差异（Chromium 渲染需将 macOS 专属 `--use-angle=metal` 调整为 `--use-angle=d3d11` 或默认 ANGLE，`blink_map.py` 依赖尚未安装的 `numpy`）。
- 工作流文档已落库至 `docs/PERSPECTIVE_ILLUSION_WORKFLOW.md`，并在 `AGENTS.md` 与 `docs/PLAN.md` 建立索引。本次未新建 Three.js 测试渲染工程。

## 2026-12-11：支持前端按镜头切换模型与设置时长（`minimax-h3-2K` ↔ `H3-768P`，5–15 秒）

- `backend/models.py` 在 `CanvasNode` 新增 `model`（`minimax-h3-2K` / `H3-768P` / `MiniMax-H3`，仅镜头节点可设），`backend/main.py` 在 `/api/config` 下发 `modelOptions` 并在 `/api/runs` 严格配对分辨率（`minimax-h3-2K → 2K`，`H3-768P / MiniMax-H3 → 768P`）。
- `src/domain.ts` 与 `src/App.tsx` 在镜头卡片参数栏、右侧检查器开放模型下拉切换，自动联动显示对应分辨率，并在生成确认弹窗、版本历史及输入变更检测中同步反映当前模型。
- `tests/domain.test.ts` 与 `backend/tests/test_p0.py` 补充前端 `sceneModel` 配对/复制与后端单镜头模型覆盖/非镜头拒绝测试，并同步更新 `docs/CANVAS_CONTROL_API.md`。

- `backend/provider.py` 与 `backend/worker.py` 适配上游返回或 302 重定向到外部公网媒体节点（如 `http://183.136.133.18:4710/...`）的下载场景：仅对受信任 HTTPS 白名单域名携带 Bearer 密钥，外部 `http/https` 媒体地址自动剥离 `Authorization` 并保留公网 IP 校验防 SSRF。
- `backend/config.py` 与 `backend/main.py` 默认开启 `trust_env=True`（可通过 `VIDEO_TRUST_ENV` 控制），确保请求尊重本机系统代理；`backend/provider.py` 的参考图上传对瞬时 `httpx.TransportError` 补充 1 次自动重试并保留安全的异常类名提示。
- `backend/config.py` 新增 `VIDEO_DURATION`（默认 `10` 秒），`backend/models.py` 在 `CanvasNode` 新增 `duration`（5–15 整数秒，仅允许镜头节点设置，兼容未设该字段的旧项目），`backend/main.py` 在 `/api/config` 下发 `durationRange` 并在 `/api/runs` 优先采用镜头节点 `duration`。
- `src/domain.ts` 与 `src/App.tsx` 在镜头卡片参数栏、右侧检查器「生成参数」开放 5–15 秒下拉选择，同步更新序列总时长计算、生成确认弹窗、版本标签及变更检测。
- `tests/domain.test.ts` 与 `backend/tests/test_p0.py` 补充前端时长兜底/复制保留与后端单镜头覆盖/越界拒单测试。

## 2026-12-11：接通幻灵AI 多图参考真实生成（`/v2/video_uploads` + `reference_image`）

- 依据幻灵AI 指南与 MiniMax V2 文档完成适配：`backend/provider.py` 新增 `upload_image`（`POST /v2/video_uploads`，`multipart/form-data` 字段 `file`），`submit` 按序上传最多 9 张参考图并组装 `{"type": "image_url", "role": "reference_image", "image_url": {"url": ...}}`；创建超时提升至 300 秒，加入 `402` 拒单与 `canceled` 状态兼容；上传失败抛出 `Rejected`（标 `failed`）不进入 `uncertain`。
- `backend/main.py` 开放 `/api/config` 的 `referenceImages.liveReady=True`、`maxCount=9`，拦截单镜头超过 9 张图及 `live` 模式超过 7000 字符最终 prompt；`src/domain.ts` 与 `backend/models.py` 同步标注 `[Picture N / 参考图 N · 用途：标题]`，前端解除 `live` 含图拦截并更新引导文案。
- 边界：所有 HTTP 上传、生成、查询行为均通过 `MockTransport` 验证，尚未向真实上游发起计费含图生成任务。

## 2026-12-11：默认模型切换为 minimax-h3-2K

- 只读查询 `GET https://api.huanling.icu/v1/models`（使用当前 `.env` 密钥，未输出密钥内容），返回可用模型 `H3-768P`、`MiniMax-H3`、`minimax-h3-2K`（HTTP 200）。
- 后端 `backend/config.py` 新增 `VIDEO_MODEL`（默认 `minimax-h3-2K`）与 `VIDEO_RESOLUTION`（默认 `2K`；当模型为 `H3-768P` 等非 2K 名称且未显式指定分辨率时为 `768P`），`backend/main.py` 统一通过 `settings.parameters` 输出 `/api/config` 与构建任务提交 `payload`。
- 前端 `src/App.tsx` 移除镜头卡片、检查器、生成确认窗中的硬编码 `H3-768P / 768P`，改为读取 `config.parameters`。
- 自动检查：`npm.cmd run build` 通过，`npm.cmd test` 13 项通过，`pytest backend\tests -q`（指定可写 `--basetemp`）15 项通过。
- 文档与 Skill 落库：已抓取 MiniMax 开放平台 `video-generation.md`、`video-generation-v2-create.md`、`video-generation-v2-query.md` 并结合幻灵AI `/guides/minimax-h3` 完整指南整理写入 `docs/MINIMAX_H3_GUIDE.md`；已从 GitHub `MiniMax-AI/MiniMax-H3` 下载 `h3-prompt-writing` skill 全部 4 个文件至 `~/.agents/skills/h3-prompt-writing/`。
- 启动器修复：`start.ps1` 原为无 BOM UTF-8，在 Windows PowerShell 5.1 下中文报错字符串解析失败；已补充 UTF-8 BOM，PowerShell AST 语法检查通过并可正常启动 uvicorn。
- 边界：本次未向真实 `POST /v2/video_generation` 发送任何计费生成任务；`Provider.submit` 实际发送的 JSON 载荷由 `MockTransport` 单元测试验证。

## 2026-11-13：中文输入与 Agent 分工修订

已按用户最新要求更新项目 AGENTS.md：主 Agent 全权负责代码、测试及修复，撤销 Grok 子 Agent 强制分工。检查当前子 Agent 均为已完成或已中断，无运行中子 Agent。

输入路径原先每个字符都更新项目图，再经 InteractiveCanvas 的 effect 复制节点 props，存在旧受控值回写的时间窗。浏览器逐字输入验收复现了中文丢字。修复包括：由浏览器原生文本缓冲保留当前编辑值；组词完成/失焦立即提交、普通输入停顿 250ms 后提交；节点文字直接渲染最新图数据；组词按键不触发画布或弹窗快捷键。

- `npm.cmd test`：13 项通过（5 项领域测试、8 项编辑组件测试）。组件测试覆盖两类字段的 compositionStart → input → 父级刷新 → compositionEnd → 最终 input 顺序、只提交一次、焦点/DOM 不变、失焦兜底、普通输入/清空/外部撤销、连续输入合并与组词按键传播。
- `npm.cmd run build`：TypeScript 检查和生产构建通过。
- 实际浏览器新建独立「中文输入验证」项目：输入中文项目名与镜头标题，逐字输入「一只金毛犬在向日葵花田里慢动作奔跑，电影感光线。」完整无丢字；项目通用设定填写中文，等待已保存后刷新重新打开，两处文字完整保留。
- 浏览器控制台 error/warn 为空；验收未点击生成、未创建上游任务。现有用户项目内容未改动。
- 原生输入法候选窗的完整操作未自动化验收；组词事件时序由上述组件测试覆盖，浏览器验证采用文字输入。
- 截图：[中文输入与保存](screenshots/chinese-input-fix.png)。本次仅修改前端输入路径与项目约定，后端沿用前次 14 项通过记录，未重复执行。


## 2026-11-13：人物与场景参考图

构建通过，后端 **14 项**、前端 **5 项**测试通过（合计 19 项；后端仍有一条第三方 anyio 弃用提示）。新增验证涵盖上传重放/参数冲突、格式拒绝、图片元数据清除、引用顺序、不可变快照、替换/删除节点后旧图片可读、缺图和非法图片连线拒绝、真实模式批量原子拒绝、provider 在任何网络调用前拒绝未适配图片请求。

实际浏览器验收使用本机生成的几何人物轮廓和房间示意图，不使用用户个人图片：

- 创建「多图参考 · 人物与场景」项目，通过「新增并引用参考图」加入两张图；使用文件选择器上传成功。
- 设置人物/场景用途和说明，场景引用前移后，最终 prompt 及确认清单均显示正确编号与两张缩略图。
- 本地演示生成一个版本并归档，版本快照显示两张参考图。
- 将人物图片更换为另一张，当前卡片图片 ID 与旧快照人物 ID 不同，图片均正常加载；镜头标为输入已更新，原视频保留。
- 刷新并重新打开：人物/场景图片、用途、引用顺序、说明及一个版本保留，未新增任务。
- 390×844 检查：页面内容宽 375px，无横向溢出，顶部参考图入口位于可见范围。完成后恢复桌面视口。
- 控制台无错误。截图：[桌面](screenshots/reference-images-desktop.jpg)、[手机](screenshots/reference-images-mobile.jpg)。

边界：没有真实 API Key 测试，也没有向上游提交图片。服务商首页可读但 doc_url 为空；Tavily 检索尝试受当日额度限制，未获得多图协议。当前 `referenceImages.liveReady=false`，含图片引用的真实任务会被拒绝，纯文本接口保持原行为。演示视频不根据图片生成。JSON 不包含图片二进制，跨机器迁移需复制 data/images 或重新上传。

## 2026-11-13：拖拽与新增镜头修订

- 定位原拖动路径：每次 position change 都进入项目 change，进行整图 structuredClone、stable 序列化和 localStorage 同步写入。现改为 InteractiveCanvas 局部更新，onNodeDragStop 一次提交坐标；卡片 memo 避免位置变化导致内容重复渲染。
- 实际浏览器：点击右上「新增镜头」得到第二张卡片，新卡不重叠；自动定位后焦点为新 prompt 输入框，能够直接填写，生成按钮随之启用。
- 实际拖动新卡片：坐标从 (627.647, 211.765) 变为 (701.331, 239.133)；一次撤销回到原坐标，重做恢复新坐标。
- 左键拖动空白处：视口平移 50px / 25px，节点自身坐标未变。
- 等待已保存后刷新并重新打开：提示词、拖动坐标及平移视口均保留。控制台错误为空。
- 生产构建通过；前端现有 4 项测试再次通过。此次没有后端代码变更，未重复后端测试；没有进行 FPS 基准测量。
- 使用单独的「交互验证 · 新增与拖拽」项目验收，结束后返回用户原来的「未命名短片」项目。
- 新界面截图：[p0-interaction-fix.jpg](screenshots/p0-interaction-fix.jpg)。

## 2026-11-13：P0 开发与验收

独立目录 `ai-video-canvas/`，未修改既有 Android / Linux 服务。前端 React + TypeScript + React Flow，后端 FastAPI + SQLite + 独立 worker。默认演示模式，不使用用户 API Key，不产生计费任务。

### 构建与自动测试

| 命令 | 结果 |
| --- | --- |
| `npm.cmd run build` | TypeScript 检查及 Vite 生产构建通过 |
| `npm.cmd test` | 4 项通过 |
| `.venv\Scripts\python.exe -m pytest backend\tests -q` | 10 项通过；1 条 anyio 第三方弃用提示 |

自动测试覆盖：

- 稳定 requestId 重放、同 ID 不同参数拒绝、保存 revision 冲突、批量任务原子提交。
- prompt 拼装顺序、输入快照、循环/分叉/汇合及节点类型校验、独立镜头链、复制为草稿。
- POST 超时不重提、手动关联 task_id、查询/下载失败不新增生成任务、worker 重启恢复。
- 鉴权下载允许域名、重定向防止 Bearer 泄露、拒绝私网地址。
- 跨站写入检查、删除卡片保留历史、禁止选用其他镜头的版本。
- 本地演示 MP4 生成及归档、视频 Range、poster PNG、重开保留数据。

真实 provider 使用模拟 HTTP 响应验证；这些测试不证明上游实际计费、参数兼容性或真实 CDN 下载成功。

### 实际浏览器验收

- 新建三镜头示例、卡内修改 prompt、单镜头提交确认及结果归档。
- 多选两个镜头、核对两个任务后提交，均归档成功。
- 复制两个节点、撤销恢复原图；拖动镜头保存位置。
- 共享文本断开和下拉重新连接，最终 prompt 正确；镜头前后调整改变播放顺序。
- 三镜头连续预览、下一镜头；本地视频可播放，时长 5 秒，媒体 readyState=4。
- 生成 v2 保留 v1，明确选用 v2；单片下载得到本地 MP4。
- 刷新、重新打开项目、实际停止并重启后端后，输入/版本/关联仍在，未新增任务。
- 桌面 1280×720、手机 390×844 截图；320×740 检查页面无横向溢出。
- 最后检查浏览器控制台无错误。

已修复并复验：React Flow 多选状态循环引起的白屏；丢失保存 ACK 后同 requestId 重放与本地草稿恢复；窄屏恢复桌面视口后看不到节点；演示视频初始预览黑屏（添加 poster）。

桌面证据：[p0-desktop.jpg](screenshots/p0-desktop.jpg)；手机证据：[p0-mobile.jpg](screenshots/p0-mobile.jpg)。

鼠标端口拖线有实现与图校验测试，浏览器实际验证的是右侧下拉连接。JSON 导入导出已实现，但未完成浏览器下载文件及再导入的端到端核验。启动器语法通过；实际服务使用相同 uvicorn 入口运行，未独立完整演练 start.ps1 启停。

### 交付边界

- 默认演示为 960×540、5 秒、带 `LOCAL DEMO - NOT AI VIDEO` 标记的本地风景短片，不响应 prompt，不代表 AI 效果。真实请求参数仍为示例 H3-768P / 768P / 5 秒 / 16:9。
- 未使用真实密钥；真实任务创建、查询及鉴权下载需要配置后单独验收。服务商下载域名须明确配置。
- 连续预览播放独立片段；整片 MP4 拼接属于 P1，尚未实现。
- 当前本机单人版，loopback 监听，无公网账号权限系统。
- JSON 仅备份画布，不含视频与密钥；导入新项目不关联旧版本。完整迁移需停服务复制 data 目录。
- 本地 requestId 防重不代表上游 exactly-once；未知 task_id 的创建请求保守进入待确认，不自动重发。

## 2026-11-12：调研与交互示意

- 查阅 FLORA Canvas、Spaces、Figma Weave、Krea Nodes、LTX Studio、ComfyUI 和 React Flow 官方资料；来源见 [RESEARCH.md](RESEARCH.md)。
- 对照用户 HTTP 示例区分镜头顺序/文本引用、生成/归档、本地 requestId/上游幂等；图生视频、首尾帧、远程取消仍未核实。
- 当日交互示意 17,119 字节，HTML 引用和静态 ID 检查通过，Node vm.Script 语法检查通过。当日未做浏览器验收；后续 P0 证据以上方 11 月 13 日记录为准。

## 品牌更名（2026-11-13）

名称更新为「镜织 ShotWeave」。保留 frame-outbox/frame-draft 存储键以兼容原有浏览器数据；已生成文件不重写。执行生产构建校验及静态品牌引用检查。

## 前端视觉重构：电影暗房工坊深色主题（2026-12-21）

- 变更文件：`index.html`、`src/App.tsx`、`src/styles.css`、`src/production.css`（及打包产物 `dist/`）。
- 核心改动：重构为深色电影暗房视觉体系（曜石黑底色 + 钨丝琥珀主色 + 镜头翠绿/共享文本天蓝/参考图紫罗兰语义色），引入 `Noto Serif SC` + `Noto Sans SC` + `JetBrains Mono` 字体层级；优化右侧参数栅格比例解决 `minimax-h3-2K` 下拉截断问题；修复底部时间轴标尺顶部裁切；将撤销/重做/复制/删除工具条移至画布左下角与缩放控件并排，避免遮挡节点卡片。
- 验证结果：
  - `npm test`：17/17 全部通过（0 失败）。
  - `npm run build`：`tsc -b && vite build` 通过（`dist/assets/index-BQ4SxJNU.css`、`dist/assets/index-DcczdpUa.js`）。
  - 无头 Chrome 1440×900 实机渲染截图核验：`docs/screenshots/ui-darkroom-home.png`、`docs/screenshots/ui-live-pricing-canvas.png`。

## 幻灵 AI 视频通用协议接入、前端动态拉取模型与规格价卡（2026-12-21）

- 变更文件：`backend/pricing.py`、`backend/provider.py`、`backend/models.py`、`backend/config.py`、`backend/worker.py`、`backend/main.py`、`backend/tests/test_common_video.py`、`src/domain.ts`、`src/App.tsx`、`src/styles.css`、`tests/domain.test.ts`、`docs/COMMON_VIDEO_GUIDE.md`、`AGENTS.md`。
- 核心能力：
  - 新增 `GET /api/models`（支持 `?refresh=1` 与 60 秒内存缓存、瞬断自动重试），由后端安全携 `VIDEO_API_KEY` 拉取幻灵 AI `/v1/videos/models` 与 `/v1/models`，实机拉取到账号下全部 14 个视频模型。
  - 在 `Provider` / `Worker` 完整打通幻灵 AI 视频通用协议（`/v1/video-uploads` 两步分块上传、`POST /v1/videos/requests/{request_id}` 幂等提交与回执续查、`GET /v1/videos/{id}` 轮询、免 Key 成片下载），并保持旧 MiniMax-H3 协议 100% 兼容。
  - 内置 17 条视频路线实付价卡（`backend/pricing.py`，来源 2026-12-21 模型广场标准时段 ×1）与像素规格映射（`480p` / `672p` / `720p` / `768p` / `1080p` / `2K` / `4k` 按所选画幅自动换算像素尺寸），在镜头卡片、右侧参数面板、生成确认弹窗与模型目录弹窗实时展示单价与预估总价。
- 验证结果：
  - `pytest backend/tests`：22/22 全部通过（0 失败）。
  - `npm test`：18/18 全部通过（0 失败）。
  - `npm run build`：`tsc -b && vite build` 通过。
  - 隔离临时数据目录实机核验截图：`docs/screenshots/ui-live-pricing-canvas.png`、`docs/screenshots/ui-live-pricing-settings.png`（确认实时拉取 14 个模型、切换 `seedance-2.5-official-a` 显示 `480p`/`720p`/`1080p`/`4k` 像素规格及实时估价）。

## 首尾帧角色适配与「截尾帧给下镜」闭环（2026-12-23）

- 变更文件：`backend/images.py`、`backend/models.py`、`backend/provider.py`、`backend/main.py`、`backend/tests/test_common_video.py`、`src/domain.ts`、`src/ReferencePicker.tsx`、`src/App.tsx`、`src/production.css`。
- 核心能力：
  - 新增 `POST /api/runs/{run_id}/last-frame`（稳定 `requestId` 幂等重放），后端通过 `imageio_ffmpeg` 抽取已归档 MP4 的精确最后一帧并规范化存入本地 `reference_images`（SHA-256 去重 PNG）。
  - 扩展 `imageRole` 支持 `first_frame`（首帧）与 `last_frame`（尾帧），并按模型能力自动映射及拦截不支持的混用（例如 `kling-4.5-preview-official-a` 仅首尾帧模式）。
  - 前端在已有成片的镜头卡片和右侧详情面板新增「截尾帧给下镜」按钮：一键截尾帧生成参考图卡，自动连到下一镜头（若无下一镜头则自动新建并继承模型参数与顺序线）。
- 验证结果：
  - `pytest backend/tests`：24/24 全部通过（含 Kling 首尾帧映射、真实 FFmpeg MP4 尾帧抽取幂等与首帧提交用例）。
  - `npm test`：18/18 全部通过。
  - `npm run build`：`tsc -b && vite build` 通过。
