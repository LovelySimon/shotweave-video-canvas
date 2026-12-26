# 镜织 ShotWeave 项目约定

继承上级 AGENTS.md 的全部约定。

## 用户指定的工作方式

- 按用户最新要求，由主 Agent 全权负责需求分析、计划、编码、测试、修复与结果说明。
- 撤销此前强制由 Grok 子 Agent 编写代码的分工，不再分派子 Agent。
- 计划与验证证据由主 Agent 维护在 docs/PLAN.md 和 docs/VALIDATION.md。
- 验收约定（2026-12-26）：日常项目改动使用**独立浏览器入口**验证，不要启用或依赖 DSH 插件做验收。DSH 插件是可选集成且默认保持停用；只有用户明确要求验证 DSH 插件本身时才临时启用，完成后恢复停用。
- 控制或读写画布前，优先查阅 `docs/CANVAS_CONTROL_API.md`（接口、数据结构、防重与同步规范）；调用 MiniMax-H3 与编写提示词规范见 `docs/MINIMAX_H3_GUIDE.md` 与 `h3-prompt-writing` skill；幻灵 AI「视频分组」多模型统一接入（Seedance / Kling / HappyWan 等）见 `docs/COMMON_VIDEO_GUIDE.md`。
- AI 画布助手的 Pi 工具边界、模型配置与限制见 `docs/CANVAS_ASSISTANT.md`；它只通过受控画布 API 管理当前项目，不自动提交视频生成。
- 代码渲染 3D 透视错觉短视频（Three.js + Playwright + FFmpeg）作为第二条视频生成路径，工作流规范见 `docs/PERSPECTIVE_ILLUSION_WORKFLOW.md` 与 `perspective-illusion` skill。
- 用户之后明确更改工作方式时，遵循最新指示。
