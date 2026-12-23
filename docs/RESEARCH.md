# 画布产品调研记录

调研日期：2026-11-12（北京时间）。方法：浏览器检索发现产品，并阅读公开官方页面/文档；未登录、未购买、未实测付费生成能力。以下区分页面展示能力与针对本项目的建议，未将竞品能力等同于 huanling 接口能力。

## 官方来源与可核实内容

| 来源 | 页面明确展示的能力 | 对本项目的启发 |
| --- | --- | --- |
| [FLORA Canvas](https://flora.ai/product-canvas) | Text/Image/Video/Audio 节点；Elements 可复用参考；Batch Node 批量变体；Action 提及 grading/trimming/masking；PDF 导入导出与 Layer Editor | 用卡片承载输入和结果；共享设定、批量变体、局部后处理可逐步扩展 |
| [FLORA 首页](https://flora.ai/) | 画布探索多种方案、团队实时迭代、可复用 Techniques/workflows | 将验证过的三镜头流程保存为模板；协作后置 |
| [Spaces](https://www.magnific.com/spaces)（Freepik 入口访问后跳转至此） | 节点画布连接图像和视频模型，实时协作、模板、反馈；FAQ 明确 Upload/Text/Assistant/Image Generator/Video Generator/Image Upscaler 类型 | 支持共享文本、备注、上传素材和生成器；先围绕少量节点建立易用闭环 |
| [Figma Weave](https://weave.figma.com/)（检索中原 Weavy 产品） | 节点工作流组合 AI 模型与编辑工具；裁切、遮罩、放大、重光照等；将工作流转换为简化操作界面 | 默认界面收敛为镜头卡；高级用户再拆分专业节点 |
| [Krea Node Editor](https://www.krea.ai/nodes) | “Connect every tool and model into complex automated pipelines”；Projects、Apps、Examples、Templates 入口 | 工作流需要保存、示例和模板入口；仅公开页面可核实到的能力纳入结论 |
| [LTX Studio](https://ltx.io/studio)（访问 ltx.studio 后跳转） | 文本/图像/视频生成、camera/keyframes/references；跨场景 Characters/Objects/Locations；Dynamic Storyboard、Timeline Editor、Sound Design；脚本输入生成 scenes/storyboards | 创作画布之外，需要镜头编号、版本选择、最终播放顺序及导出流程；一致性能力需专门支持 |
| [ComfyUI Interface Overview](https://docs.comfy.org/interface/overview) | 左侧素材和节点库；右侧参数、说明及错误；画布、小地图、缩放/fit；运行和队列；历史；Partial Execution、Subgraph、Templates、App Mode | 状态与错误要可见；允许只重跑选中部分、保留历史；基础画布不是仅能拖动几张卡 |
| [React Flow](https://reactflow.dev/) | MIT；内建 dragging/zooming/panning/multi-select/adding-removing；自定义 React 节点；Background/Minimap/Controls/Panel/NodeToolbar/NodeResizer | 可作为基础画布库；不应误认为自带生成后端、持久化历史或成片剪辑 |

## 证据摘录

- FLORA Canvas：“Generate & edit videos from an image or text”；Elements：“Reusable references that lock a subject, style, or asset…”；Batch Node：“Run one setup across dozens of variations at once”。这是 FLORA 产品声明，并非本项目上游兼容性承诺。
- Spaces FAQ：“Text Node: write prompts, notes, or team comments”；“Video Generator: create videos from prompts or images”。
- Figma Weave：“Turn your creative vision into scalable workflows”；“automatically generating a simplified UI”。
- LTX Studio：“Maintain consistency across scenes … AI Characters, Objects, Locations…”；“Script, storyboard, and edit in one workspace”。
- ComfyUI：“Parameters, node info, settings, and errors for the current selection”；“Run only part of a workflow”；“Collapse graphs into reusable subgraph nodes”。
- React Flow：“dragging nodes, zooming, panning, selecting multiple nodes, and adding/removing elements are all built-in”。

## 功能分类归纳

1. 画布操作：节点、连线、拖拽、缩放、平移、多选、小地图、分组、折叠及导航。
2. 创作输入：prompt、全局设定、角色/场景参考、备注、素材上传、参数配置。
3. 工作流组织：多路复用、分支变体、模板、子流程及局部执行。
4. 运行反馈：运行范围、批量数、队列、任务进度、错误及历史。
5. 结果管理：预览、重用、版本选择、下载、素材来源追踪。
6. 视频制作：分镜、镜头顺序、时间线、后处理及成片导出。
7. 团队扩展：分享、评论、实时协作、权限。

这是一组跨产品的归纳，不意味着每个产品均具备全部功能；优先级与具体交互由本项目 PLAN.md 单独定义。

## 研究边界

- 本机 Tavily 可执行文件依赖的 Python 环境缺失，未能使用其检索；改用浏览器进行公开网页研究。
- 搜索摘要只用于发现产品；功能结论基于上述实际访问的官方页面。
- 部分页面存在营销性质；没有验证生成质量、性能、价格、全部快捷键或订阅权限。
- FLORA Canvas、Weave 帮助中心导航曾超时；前者随后成功读取。Weave 帮助中心未用于结论。
- 用户所给视频服务示例的能力边界单独列在 PLAN.md，不因竞品支持参考图或 AI 拆镜而推断此服务也支持。
