# 验证记录

## 2026-12-30：原生 V2V 参考视频工作流（Blender 白模 → 视频模型重绘）

- 变更：
  - 后端新增 [backend/videos.py](backend/videos.py)（MP4/MOV 校验、50 MB / 1–60s 限制、`ffmpeg` 探测宽高/时长/音轨与首帧 PNG 封面）、`reference_videos` SQLite 表、`POST /api/videos`（二进制流 + `X-Request-Id` 幂等重放）、`GET /api/videos/{id}`（支持 Range 206）、`GET /api/videos/{id}/poster` 与 `POST /api/runs/{run_id}/as-reference-video`；删除项目同步清理无引用参考视频与封面。
  - [backend/provider.py](backend/provider.py) 解析 `/v1/videos/models` 的 `reference_video` / `motion_video` 能力上限；通用视频协议 `_submit_common` 走 `/v1/video-uploads` 分块上传并在 `media[]` 中提交 `role: "reference_video"`（带 `duration`）；MiniMax-H3 `_submit_legacy_h3` 走 `/v2/video_uploads` 上传并在 `content[]` 中提交 `video_url`、`has_audio` 及顶层 `use_original_audio`。
  - 前端新增琥珀色「参考视频卡」（内联 MP4/MOV 预览、用途选择、保留原声开关、白模说明）、镜头顶部 `video` 端口与参考视频条、「添加参考」弹窗双选图片与视频、右侧检查器 V2V 上下文与「作为参考视频（V2V）→ 衔接下一镜头」、生成确认弹窗 V2V 预览及按 `refVideo` 档位计价（Seedance 按输出秒数、HappyWan 按输出+输入秒数）；同步更新 AI 画布助手 [backend/agent/canvas-tools.mjs](backend/agent/canvas-tools.mjs)。
- 自动测试：
  - 后端 `pytest backend/tests -q`：**40 项全部通过**（新增 `backend/tests/test_v2v.py` 4 项：二进制上传/幂等/冲突/415/422/Range 与封面、通用协议分块上传与不支持模型拦截、MiniMax-H3 `video_url` 与 `use_original_audio: false`、归档成片一键设为参考视频及删项目清理）。
  - 前端与桥接 `npm test`：**41 项全部通过**（新增 `video` 端口校验、`Video N` 提示词顺序、`appendVideoReferences` 上限及 Seedance/HappyWan V2V 估价测试）。
  - 生产构建 `npm run build`（`tsc -b && vite build`）：通过。
- 独立后端实机冒烟（临时目录 `demo` 模式，端口 `127.0.0.1:8019`，未启用 DSH 插件，未消耗真实额度）：
  - 验证生产构建页面 `/` HTTP 200、`POST /api/videos` 上传 `960×540 / 5.0s` MP4、视频 Range `206` 与 PNG 封面 `200`、创建 `video → scene` 画布并跑通后台演示任务归档、调用 `/api/runs/{id}/as-reference-video` 转参考视频；结束后已停止临时进程并清理临时目录。

## 2026-12-27：参考图分块上传 ConnectTimeout

- 失败记录：模型 `seedance-2.6-flash-official-a`、720p、5 秒、16:9，包含 1 张人物参考图（约 2.1 MB）。任务在创建后约 15.29 秒失败，错误为“参考图分块上传未能完成（ConnectTimeout），未创建视频生成任务”，没有 `taskId`，因此没有进入生成任务，也没有证据表明产生该次视频生成费用。
- 原因：项目配置为 `VIDEO_TRUST_ENV=false`，绕过了环境变量中的本机系统代理。直连 `api.huanling.icu` 当前在 TLS 握手阶段超时；相同只读请求经系统代理 0.39 秒返回上游 HTTP 认证响应。
- 修复：将项目 `.env` 恢复为 `VIDEO_TRUST_ENV=true`，并修正 README 与 `.env.example` 的示例说明。重启本地服务后，后端 `GET /api/models?refresh=true` 返回 `source=live`、13 个模型且无错误，确认代理配置已由真实后端加载生效；助手仍为已配置的 DeepSeek 官方端点。未自动重试或新建视频任务。

## 2026-12-27：助手 Token 统计、有界上下文与紧凑画布工具

- 变更：Pi 在 `onPayload` 记录每次请求的系统提示、工具定义、画布工具上下文和对话文本估算，在 `message_end` 读取模型实际 usage；后端按实际输入 token 比例分配三类估算，并把结果与助手回复一起保存到 `assistant_usage`。回复下方显示输入、输出、缓存命中、模型请求次数和三段拆分，并明确标注估算。
- 上下文：每轮由后端重建最近 6 条消息（约 3 轮）和较早消息的本地摘要；摘要最多 2400 字符，单条最近消息也会限制长度。Pi 改为单轮内存会话，不再把完整历史会话文件持续带入下一轮；旧会话文件仍由项目删除流程清理。
- 工具：`canvas_read` 默认返回节点索引、提示词预览和紧凑连线；完整提示词、坐标和连线 ID 仅在 `detail=full` 时返回，并可用 `nodeIds` 限定节点。新增、修改、连接、断开和项目设定回执不再重复回传整段提示词或项目 brief。
- 自动测试：后端 `pytest backend/tests -q` 共 **36 项通过**，覆盖历史窗口/摘要长度、usage 白名单持久化、超时进程终止及删除项目时清理 usage。前端、组件、桥接与真实 Pi 模拟模型定向套件共 **34 项通过**；新增 usage 分配、紧凑画布工具返回及界面拆分显示用例。真实 Pi 链路验证第二轮能读到受限历史，5 次模拟模型调用的 usage 正确累计为输入 100、输出 50、模型请求 5、工具调用 4。`npm run build` 与 `npm run build:dsh` 均通过。
- 真实模型：使用 DeepSeek 官方配置建立临时只读项目。无工具请求返回 `promptTokens=926`、`outputTokens=1`，估算 Pi 固定 892、画布 0、对话 34；随后一次要求读取画布的请求实际执行 `canvas_read` 后完成，2 次模型请求累计 `promptTokens=2241`（缓存命中 896）、`outputTokens=54`，估算 Pi 固定 1702、画布 433、对话 106。两次均未修改画布，临时项目已删除，未调用视频生成或导出接口。最终已把 `127.0.0.1:8000` 重启到已完成代码（监听 PID `3604`）。

## 2026-12-27：AI 助手等待反馈与 DeepSeek 官方配置

- 变更：助手启动 Pi 后显示“正在等待模型响应”，模型无首条事件的等待期间每 10 秒更新已等待秒数；`CANVAS_AGENT_TIMEOUT_SECONDS` 使用绝对截止时间，超时会停止当轮 Pi 子进程并返回“不会自动重试”的中文提示。修复前的真实记录显示，一条请求 120 秒内未收到 Pi 首条事件，随后写入超时错误。
- 配置：将本机 `.env` 从 `127.0.0.1:3425` 的 Magpie 网关切换到 Pi 内置 DeepSeek 官方 provider。核对 `@earendil-works/pi-coding-agent` 1.12.0 的模型目录后使用其支持的 `deepseek-flash`，`CANVAS_AGENT_BASE_URL` 保持为空，由 Pi 使用官方 `https://api.deepseek.com`。原本地网关占位 Key 已清空。
- 自动测试：后端 `pytest backend/tests -q` 共 **34 项通过**。新增用例使用不输出的假 Pi 进程验证：请求携带 `provider=deepseek`、`model=deepseek-flash`、空 `baseUrl`；流中先出现等待状态和心跳；到达截止时间后进程被终止并返回超时错误；事件不包含测试 Key。
- 运行状态：已重启 `127.0.0.1:8000`（新监听 PID `11824`）。公开接口返回 `provider=deepseek`、`model=deepseek-flash`、`endpoint=builtin`、`thinkingLevel=off`、`piVersion=1.12.0`。由于没有 DeepSeek 官方 API Key，`configured=false` 并明确提示填写 `CANVAS_AGENT_API_KEY`；未伪造或复用视频接口 Key，也未发起模型或付费视频请求。

## 2026-12-27：项目删除、影响确认与活动任务保护

- 变更：新增 `DELETE /api/projects/{project_id}`（`{requestId, revision}` 幂等删除）与项目摘要计数；删除项目画布、生成任务与文件、整片导出与文件、助手线程/消息/审批与 Pi 会话文件，以及不再被其他项目画布或剩余任务快照引用的参考图。活动生成任务（包含 `submitting` / `querying` / `downloading` 瞬时阶段）、活动导出任务或运行中的助手对话会阻止删除并返回 `409`。前端新增项目列表删除按钮、影响摘要与二次确认弹窗、活动任务禁用提示、本地草稿/outbox 清理与断线同请求恢复；DSH 桥接同步放行项目级 `DELETE`。
- 自动测试：`pytest backend/tests -q` 共 **33 项通过**，其中新增 4 项覆盖独占/共享/仅快照参考图清理、数据库与文件清理、同 `requestId` 重放与换参数冲突、过期 `revision`、404、全部活动生成/导出状态阻塞、`uncertain` 允许删除、运行中助手对话阻塞及结束后删除。前端与桥接定向套件共 **32 项通过**（`api`、`assistant-ui`、`domain`、`dsh-assistant`、`dsh-bridge`、`ime` 与新增 `delete-project-ui`），新增覆盖 `discardProject` 仅清理目标项目草稿/outbox、删除弹窗影响说明、取消/Escape/确认、活动任务禁用、冲突错误和删除中锁定，以及桥接 `DELETE` 的路由、owner、JSON 与请求体透传。`npm run build` 与 `npm run build:dsh` 均通过（仅既有 Vite 体积提示）。
- 运行实例：在临时数据目录以 `demo` 模式启动 `127.0.0.1:8017`，用无头 Chrome 1440×900 打开构建产物并实测：首页 3 个项目的删除按钮为 32×32 且与项目主按钮无重叠；点击删除打开影响确认弹窗；点击「保留项目」后返回项目列表，目标仍在服务端且本地草稿保留；再次确认删除后弹窗关闭、出现「已删除项目…」提示、首页仅剩 2 个项目、目标项目草稿已移除而另一项目草稿保留、服务端项目详情返回 404，浏览器日志无异常。临时服务、浏览器进程与临时目录已清理，未对真实项目执行删除，也未提交任何视频生成或导出任务。随后将 `127.0.0.1:8000` 本机服务重启到新代码（监听进程 PID `28972`）：原有 6 个项目全部保留，摘要已返回 `revision` 与各类计数，当前活动生成/导出任务为 0，`mode=live`、`configured=true`、AI 助手保持已配置。
- 说明：数据库删除先于磁盘清理提交，单个文件删除失败不会恢复项目或影响其他项目引用，极端情况下可能留下无法通过 API 访问的孤立文件。原有 Windows DSH 子进程监督测试仍不纳入稳定定向命令（临时目录 `EBUSY` 限制同前）。

## 2026-12-27：AI 助手只读门禁、删除审批与 CSP

- 变更：每轮权限由浏览器显式选择、后端签发短时随机能力并绑定项目/线程；只读轮不向 Pi 注册写工具，画布写接口校验能力。删除工具改为待确认申请，用户通过独立决策接口确认后才执行；申请绑定 revision，冲突会失效，决策请求按稳定 `requestId` 幂等。
- 前端：发送区默认「只读」，选择「允许修改本轮」只对该条消息生效；删除确认卡单独展示节点和连线影响。Markdown 图片只显示“图片未自动加载”，危险协议和相对链接不可点击。移除 Google Fonts 外链，后端所有响应加入 `Content-Security-Policy`，图片只允许同源、`data:`、`blob:`。
- 自动测试：`backend/tests` 29 项通过，覆盖仅登记申请不改画布、确认后删除、同 `requestId` 重放、画布变化后申请失效、页面 CSP。除既有 DSH 监管测试外的前端/桥接测试 28 项通过；其中真实 FastAPI→Pi→模拟模型链路在只读轮要求模型主动调用 `canvas_add_node`，工具执行失败且画布与 revision 完全不变；编辑轮删除只出现 `approval`，用户确认后才移除节点和连线。`npm run build` 与 `npm run build:dsh` 均通过。
- 运行实例：已重启 `127.0.0.1:8000`（新进程 PID `19044`）。实测首页 HTTP 200 带完整 CSP，`Referrer-Policy: no-referrer`，构建页面不含 `fonts.googleapis.com`；助手状态 `configured=true`，模型 `deepseek/deepseek-v4.1-flash`，Pi `1.12.0`。未提交视频生成或导出任务。
- 回归范围限制：仓库原有 DSH 子进程监督测试在这台 Windows 环境会因临时目录 `EBUSY`/受管进程停止检测失败并残留句柄，导致默认并行 `npm test` 不能自行退出；本次未修改或依赖该可选集成。助手 UI、Markdown、真实 Pi 工具链路、桥接与独立后端测试均单独通过。

## 2026-12-26：验收方式约定

- 按用户最新要求，之后项目改动使用独立浏览器入口验证，不启用或依赖 DSH 插件；插件保持默认停用，只有需要验证 DSH 集成本身时才临时启用并在完成后停用。
- 核对本机 DSH desktop profile：`@shotweave/dsh-canvas` 仍在依赖中但不在 `dsh.profile.bundles` 启用列表，端口 `8000` 无监听。现有独立网页与后端代码不受影响。

## 2026-12-26：AI 助手 Markdown 渲染

- 变更：新增 `src/AssistantMarkdown.tsx`，引入固定版本 `react-markdown@10.1.0`、`remark-gfm@4.0.1`、`remark-breaks@4.0.0`；助手消息通过 React 元素渲染，用户消息仍按原样显示。表格包在可横向滚动容器内，外链使用新窗口打开；原始 HTML 不进入 DOM。插件版本更新为 0.3.1 并重新安装/重载。
- `npm test` 32/32 通过。新增组件测试确认二级标题、加粗、行内代码、列表、GFM 表格、代码块和链接分别渲染为正确元素，且 `<script>` 标签只作为文字出现、不会生成脚本节点；原有的聊天保存、SSE 进度和画布刷新测试仍通过。
- 使用真实本地 Magpie 模型再次在临时后端和无头 Chrome 中以 Markdown 格式请求「画布检查」报告：DOM 出现 `h2`「画布检查」、3 个列表项、6 个表格单元格、`pre code` 中的 `{"shots": 3}`、加粗「阅读提示」，回复文本不含原始 `##` 或 `**`；模型调用 `canvas_read` 后未修改画布，页面无异常。截图：[Markdown 助手回复](screenshots/canvas-assistant-markdown.png)。
- `npm run build` 与 `npm run build:dsh` 均通过（Vite 对较大的单文件 bundle 给出体积提示，不影响构建或加载）。后端代码本轮未变，沿用上一阶段的 26 项 `pytest` 通过结果。
- DSH 插件 0.3.1 已重新启用，当前端口 `8000` 的后端 `GET /api/assistant/status` 仍返回 `configured=true`，模型为 `deepseek/deepseek-v4.1-flash`。

## 2026-12-26：Pi AI 画布助手

- 依赖：从 npm 安装维护版 `@earendil-works/pi-coding-agent@1.12.0`（以及其 `typebox` 工具 schema），没有使用已停止维护的旧 `@mariozechner` 包。Pi 只在本机后端生成的临时目录读取模型设置，单轮结束后清理；项目 `.env` 不入库。
- 自动测试：`npm test` 共 31 项通过；其中 `tests/dsh-assistant.test.mjs` 用模拟 OpenAI-compatible 模型、真实 FastAPI 和真实 Pi 进程验证 4 次工具调用（新增镜头、改标题/提示词、新增共享文本、连接引用）及第二轮会话续写，模型请求的 Authorization 仅包含配置的测试 Key。`tests/assistant-ui.test.tsx` 验证未配置提示，以及保存→流式工具/文字→`onCanvasChanged`→清空输入的交互。`pytest backend/tests -q` 共 26 项通过（新增助手缺 Key、消息按项目/线程隔离等）。
- 实机模型：本机 DSH 的本地 Magpie 网关 `http://127.0.0.1:3425/v1` 可用 OpenAI-compatible `/chat/completions`，模型 `deepseek/deepseek-v4.1-flash` 可用。已在 `.env` 配置 `CANVAS_AGENT_BASE_URL/MODEL/API_KEY`（本机网关键为占位值）；该 Key/网关特定于本机，用户若要独立长期运行可换为 DeepSeek 或其他 API。
- 真实模型验收：临时数据目录启动独立后端，发送中文指令新增镜头；实际返回 `canvas_read`→`canvas_add_node` 工具步骤及流式总结，保存后节点标题和提示词正确。随后用无头 Chrome 对真实构建的前端运行完整界面流程：打开三镜头示例→AI 助手→查看已配置模型→发送“改项目标题和第一镜头标题”→工具步骤与回复渲染→两个标题同步出现在画布，无页面异常。截图：[助手就绪](screenshots/canvas-assistant-ready.png)、[助手修改后](screenshots/canvas-assistant-result.png)。模型在一次工具调用上曾失败后自行重读并成功，界面如实显示失败步骤，未隐藏。
- DSH 集成：构建后的插件 0.3.0 在当前 profile 启用，Host 侧从 DSH 子进程服务启动项目 `.venv` 后端；`GET /api/assistant/status` 返回 `configured=true`、`model=deepseek/deepseek-v4.1-flash`、`piVersion=1.12.0`，侧栏插槽仍激活。重载时 DSH 附带报告另一项 `dsh-remote` 导入警告，未修改该插件。DSH 窗口在本轮验证时处于最小化，未再次截取 DSH 内助手面板；界面流程在共享的同一前端构建中以独立入口验证。
- 未执行视频生成或导出；未使用真实用户项目改动进行助手验收。所有助手测试数据均在临时目录并在结束后清理。

## 2026-12-26：安装到本机 DSH

- 本机打包版 DSH 0.3.0-rc.4 的运行时目录为空，导致安装器找不到 `primary-runtime/dependencies/pnpm/bin/pnpm.mjs`。从 npm 取回 `pnpm@11.29.1` 并安装到该运行时目录后，`node ...\pnpm\bin\pnpm.mjs --version` 返回 `11.29.1`。
- 通过 DSH `plugin_manager.install_bundle` 安装本地目录 `integrations/dsh`：结果为 `version: 0.2.0`、`changed: true`、`application: applied`、`warnings: []`。当前桌面 profile 的依赖是指向项目插件目录的符号链接，凭据保持在项目 `.env`。
- 安装后实际验证：DSH 窗口的侧栏出现「镜织 ShotWeave」；后台 `sidebar.panellist` 与 `main` 两个实时插槽均显示 `shotweave-canvas` 激活。打开后完整渲染镜织首页、模式标记和已有项目列表，未改动任何项目；随后关回对话面板。截图：[插件主页](screenshots/dsh-installed-home.png)（由当前 DSH 窗口读取）。
- 自动启动证据：端口 `127.0.0.1:8000` 由 DSH 的 `subprocess-local` runner 启动的项目 `.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-use-colors` 监听；`GET /api/config` 返回 HTTP 200、识别标头 `1`、`mode=live`、`configured=true`。没有运行生成任务。
- 边界：为避免打断当前会话，本轮未在桌面界面实际点击停用/卸载或退出 DSH；该路径由自动测试和真实 `LocalSubprocessRuntime`/Cordis 生命周期复验覆盖。DSH 应用升级若重置 `resources\runtime`，需要重新提供 pnpm 入口。

## 2026-12-26：DSH 自动启动和停止后端

- Host 插件改为由 DSH `subprocess` 服务托管后端：`integrations/dsh/index.js` 注册路由和清理 effect，`backend.js` 负责就绪探测、启动、诊断和停止；`bridge.js` 在后端启动中/失败时返回可读的 503，不再把被占用端口透传成笼统的连接失败。
- 自动测试：`npm test` 28/28 通过。新增的 6 项监督器测试使用临时项目副本、随机端口、真实 FastAPI/uvicorn 演示模式和与 DSH 同接口的进程桩，覆盖：自动启动与停用停止、停用后端口关闭、重新激活读取同一数据、已有独立 ShotWeave 被复用且插件停止时不误杀、端口冲突不启动且返回错误、无效 `VIDEO_MODE` 的启动日志被识别且 API Key 不泄露、启动过程中卸载能取消进程。
- 真实 DSH 服务复验（本机 DSH 0.3.0-rc.4 的 Electron Node）：直接加载 `@deepseek-ai/dsh-subprocess-local` 的 `LocalSubprocessRuntime`，再以真实 Cordis `Context.plugin()` 加载本插件。确认插件激活后后端 `/api/config` 可用且带兼容标识，fiber dispose 后路由移除且端口关闭；直接监督器同样在 `ctx.subprocess` 下启动和退出成功。复验使用临时项目副本和随机端口，未读取用户 `.env`、未使用真实计费服务。
- 本轮未修改当前 DSH profile：安装器仍因缺少 `resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs` 无法安装。图形界面的实际启用/停用按钮、退出应用路径仍需修复运行时后验收；以上自动测试与 Cordis 复验覆盖了插件逻辑，不等同于 GUI 端到端验收。

## 2026-12-26：可选 DSH 插件兼容

- 构建：`npm run build` 与 `npm run build:dsh` 均通过，分别输出独立网页和 DSH Client。打包检查共 9 个条目，包含 Host、Client、清单/补丁、双语元数据、图标和许可证，无用户数据或配置。Host/Client JavaScript 语法检查通过。
- 自动回归：`npm test` 22/22，通过原有领域/中文输入用例，以及新增草稿隔离、待确认请求标识原样回放、认证路由注册/卸载、路径和请求大小限制、拒绝非所有者、视频 Range 与下载头转发等测试。`pytest backend/tests -q` 24/24，通过，环境报告既有 anyio 弃用及 pytest 缓存目录不可写警告。
- `node --test tests/dsh-smoke.mjs` 2/2：Client 产物可在无 Node 全局的环境内注册并加载共享 React；用随机端口和临时数据目录启动真实 FastAPI，确认独立网页入口及静态资源能加载、代理创建/保存后独立 API 能读到同一项目、同一个生成 `requestId` 重放只有一个任务、本地演示归档后通过代理取到 MP4 `206` 和 PNG 封面。结束后清理临时服务和数据。未使用用户项目、密钥或计费服务。
- 运行时核对：DSH 0.3.0-rc.4 提供 `sidebar.panellist`、`main` 和认证 HTTP 路由。主 Agent 从源码和构建结果检查了入口、返回对话、连接失败反馈、窄面板适配及样式作用域；未代替实际页面验证。安装调用返回 `application: failed`，因为当前 DSH 运行时缺少 `resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs`，并经运行时 Config 检查确认没有该插件条目。未修补安装器或手改 profile；侧栏渲染、语言/主题切换及桌面交互待安装后验收。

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
