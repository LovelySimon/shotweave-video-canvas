# AI 画布助手（Pi coding agent）

画布右上角「AI 助手」会在右侧打开对话栏。助手由本机后端启动的 Pi coding agent 运行，使用可配置的模型 API，可以读取和编辑**当前项目**的节点、文本、连线、镜头参数与项目通用设定。它在独立网页和 DSH 插件中都能使用，不需要把整个项目限制在某个界面里。

> 助手只改画布，不会提交视频生成、上传图片、删除历史成片、运行 Shell 或读写文件。模型 API 与视频生成 API 分开计费。

## 配置

Pi 依赖已包含在项目的 `package.json`；安装或更新依赖后重启后端。模型配置写在项目 `.env`（不进入 Git 或画布备份）。DSH 托管后端时，启动前把 `CANVAS_AGENT_*` 一并传入后端；独立的 `start.ps1` 也会读取这些变量。

```env
# 默认使用 Pi 内置 DeepSeek 模型。
CANVAS_AGENT_PROVIDER=deepseek
CANVAS_AGENT_MODEL=deepseek-flash
CANVAS_AGENT_API_KEY=你的模型 API Key

# 可选：调用其他 OpenAI-compatible /v1 端点。填写后改用自定义 provider。
# CANVAS_AGENT_BASE_URL=https://example.com/v1
# CANVAS_AGENT_MODEL=模型 ID
# CANVAS_AGENT_API_KEY=该端点的 Key

# 可选：off / low / high 等，默认 off；单轮超时默认 120 秒。
CANVAS_AGENT_THINKING_LEVEL=off
# CANVAS_AGENT_TIMEOUT_SECONDS=120
# 可选：显式指定 Node 20.6+ 可执行文件。
# CANVAS_AGENT_NODE=C:\Program Files\nodejs\node.exe
```

本机的模型网关若提供 OpenAI-compatible 的 `/v1`（例如 DSH 使用的本机 Magpie 网关），可配置为：

```env
CANVAS_AGENT_BASE_URL=http://127.0.0.1:3425/v1
CANVAS_AGENT_MODEL=deepseek/deepseek-v4.1-flash
CANVAS_AGENT_API_KEY=local-magpie
```

本地网关接受无 Key 请求时，`local-magpie` 只是满足 Pi 对非空 Key 的要求；网关是否要求认证由它自己的配置决定。该网关必须已经启动。若希望独立启动后端时也能使用，请直接配置一个始终可用的 DeepSeek 或其他 OpenAI-compatible API。

保存 `.env` 后，**重启后端**使配置生效：独立运行时重新执行 `start.ps1`；DSH 中停用再启用「镜织 ShotWeave」，或重启 DSH。画布中的助手配置提示不会显示 Key；`/api/assistant/status` 只返回 provider、模型名、是否已配置和失败原因。

## 使用

1. 打开项目，点击顶部的「AI 助手」。
2. 输入目标，例如「把故事拆成三个镜头并连好播放顺序」「检查镜头提示词是否一致」。有未保存修改时，发送前会先保存画布。发送区默认是「只读」；需要助手改写、新增或连接时，明确选择「允许修改本轮」，发送后权限自动恢复为只读。
3. 助手会调用画布工具。右侧会显示进行到哪一步；每次写入工具成功后，画布会自动读取最新版本并刷新，不需要手动按 F5。
4. 删除节点时，助手只能提交待确认申请。确认卡会显示节点标题、ID 和将移除的连线数；点击「确认删除」前画布不会变化。申请之后画布若被改动，申请会失效，需要按最新画布重新申请。
5. 点击「停止」可中止当前模型调用；助手进程会被终止，不会自动重试。

助手的回复按 Markdown 渲染：标题、加粗、列表、引用、表格、行内代码、代码块和链接都可读；模型返回的原始 HTML 不会插入页面或执行。只有绝对 `http` / `https` 链接可点击并在新窗口打开；Markdown 图片和原始 `<img>` 都不会创建图片元素或自动请求。页面响应使用 CSP 把图片限制在同源、`data:` 和 `blob:`。

对话线程按项目保存。刷新页面或重新打开后，在同一个浏览器中仍可继续未完成的历史对话。默认的「新对话」会生成新的线程；旧线程数据仍在本机数据目录中。

## 工具与边界

Pi 运行在独立的 Node 子进程中，使用隔离的 `ResourceLoader`，不加载用户级 Pi 扩展、技能、项目文件或 Shell/文件工具；显式白名单仅有以下画布工具。工具直接访问本机镜织 HTTP API，遵循画布的校验与乐观锁版本号。

| 工具 | 作用 |
| --- | --- |
| `canvas_read` | 读取当前项目的完整画布、节点 ID、连线、revision |
| `canvas_options` | 查看可用视频模型、分辨率、时长和画幅参数 |
| `canvas_add_node` | 新建镜头、共享文本、参考图卡或备注 |
| `canvas_update_node` | 改写标题、提示词、位置或镜头参数 |
| `canvas_request_delete_node` | 只提交节点删除申请，不改动画布；必须由用户在独立确认卡确认 |
| `canvas_connect` | 建立播放顺序、共享文本引用或图片引用 |
| `canvas_disconnect` | 按连线 ID 或端点断开连线 |
| `canvas_set_project` | 修改项目名称或通用设定 `brief` |

只读轮只注册 `canvas_read` 与 `canvas_options`。编辑轮才注册新增、更新、连接和提交删除申请等工具；后端还会核对每轮随机权限及项目范围，写入后的画布接口使用该权限校验。模型无法确认自己的删除申请：确认走独立的用户接口，按 `requestId` 幂等执行，并校验申请时的 `revision`。历史生成版本、成片和任务不会随节点删除。

当前版本不会调用生成、导出、重试、上传或删除成片接口，也不能操作其他项目。需要生成视频时，请用户自己在画布中确认并点击「生成」。

## 持久化与故障排查

- 对话摘要保存在 `data/canvas.sqlite3` 的 `assistant_threads` / `assistant_messages` 表中，删除申请及结果保存在 `assistant_approvals` 表中；Pi 会话文件在 `data/assistant/sessions/`，单轮临时运行目录在每次请求结束后清理。这些运行数据都不进入项目备份 JSON。
- 模型未配置时，画布助手显示需要填写的变量，不会启动模型请求；`POST /api/assistant/chat` 返回 503。
- 网络失败或模型错误会以中文错误条显示。若模型调用已经产生部分写入，工具成功时的画布修改已保存；可用画布备份回退。刷新后请以最新保存画布为准。
- 助手写入后，画布会采用服务端新版本并清空本地撤销栈。若同一时间手动改了画布，本地保存会检测到版本冲突，不会静默覆盖两边内容。
- 发送前请等待画布显示「已保存」。如果模型网关或 API 不可用，助手不会自动换模型或重试提交，重新发送即可。
