# Three.js 代码渲染视频路径：`perspective-illusion` 工作流指南

> 整理日期：2026-12-12
>
> **技能来源与本地路径**：
> - 仓库：<https://github.com/dotslashsimran/simcraft/tree/main/skills/video/perspective-illusion>
> - 推荐本地安装路径：`~/.agents/skills/perspective-illusion/`（共 23 个文件，含 `SKILL.md`、`reference.md`、`scripts/blink_map.py` 与 `templates/`）
> - 本工作流作为 **镜织 ShotWeave** 的**第二条视频生成路径**：不依赖上游 AI 视频模型接口与额度，而是通过 **Three.js 3D 场景代码 + Playwright 无头截图 + FFmpeg 编码** 直接生成确定性、可控机位与线稿插画风格的本地 MP4。

---

## 1. 两条视频生成路径对比

| 维度 | 路径一：MiniMax-H3（AI 生成） | 路径二：Three.js + `perspective-illusion`（代码渲染） |
| --- | --- | --- |
| 适用场景 | 真人/角色表演、口型台词、写实光影、自然动作 | 城市/校园/街道地标、建筑透视错觉、一镜到底飞行、精准卡点 |
| 一致性与可控性 | 依赖参考图与提示词描述，存在随机性 | **100% 确定性**：几何尺寸、机位参数、文字招牌、节拍落点精确到帧 |
| 文本/招牌准确性 | 模型可能出现错字 | 代码用真实字体在 Canvas 贴图绘制，零错字 |
| 费用与环境 | 消耗幻灵AI 余额 | **零模型费用**；需本机 Node + Three.js + Playwright + FFmpeg |
| 文档与 Skill | `docs/MINIMAX_H3_GUIDE.md` + `h3-prompt-writing` | 本文档 + `perspective-illusion` |

---

## 2. 核心视觉与镜头原理（来自 `perspective-illusion`）

### 2.1 透视错觉与推拉变焦（Dolly Zoom）

1. **长焦压平**：用极小视场角（`fov ≈ 2°`，约 400 m 远）将纵深街景压成近似平面插画；重复物体（路灯、电线杆、立柱、窗格）在长焦下叠合为同一立面。
2. **一拍内推拉变焦**：保持焦点平面处的取景宽度 `W` 不变，同时拉近相机并迅速放大 `fov`（`25° → 90°`），使主体大小不变而街道/背景瞬间炸开或猛压上来。
3. **垂直建筑竖直约束**：相机始终保持水平（**不做俯仰倾斜**），高低视角与地平线位置通过镜头偏移 `H`（`-1` 到底部、`0` 居中、`1` 到顶部）和高度 `y` 实现，保证建筑边缘竖直如建筑制图。
4. **转角揭示（Corner View）**：围绕焦点偏航 `yaw`（`±18°～35°`），先以 `fov ≈ 4°` 压平呈现，再瞬间拉广至 `25°～45°` 展开侧面建筑、地面接触阴影与隐藏布局。
5. **时间曲线与循环**：所有机位参数 `{ x, y, zf, W, fov, H, el, yaw, lay, cs }` 通过单调三次曲线（Fritsch-Carlson）插值，其中 `W` 与 `fov` 在**对数空间**插值；仅在长焦平视阶段切换物体排布 `lay` 实现“无察觉错位”。

### 2.2 线稿插画四通道渲染管线

页面通过 4 个渲染通道组合出日本插画风格：
1. **Color**：两阶平涂明暗（`MeshToonMaterial` + 2×1 `NearestFilter` 色阶贴图，方向光强度 `2*PI` 抵消 Lambert 的 $\pi$ 除数，避免表面发灰）。
2. **Normals + Depth**：法线与二阶深度差分检测轮廓，近处线条更粗，远处路面线淡出防噪点。
3. **Flat Colour**：无光照纯色 ID 通道，辅助补全结构交界墨线（发光屏幕/招牌 `NOINK` 不走此通道，防字体变黑）。
4. **Sun-only Shadow Mask**：世界空间斜线排线阴影（禁止屏幕空间锚定，并用 `fwidth` 抗锯齿，防止长焦下阴影闪烁）。

### 2.3 夜景 / 雨夜扩展（对应模板 `templates/scramble_night.html`）

- 蓝调月光 + 霓虹点光源 + 建筑窗户发光贴图（`emissiveMap`）
- 世界噪声湿滑路面屏幕空间反射（48 步递增采样 + 菲涅尔）与网格涟漪
- 高于 `0.8` 阈值的局部辉光（Bloom）、以场景中心为原点的雾效（避免相机距离雾把长焦镜头洗白）
- 2,600 条实例化雨丝（`NOINK`，按整周期下落）

---

## 3. 「实景照片 + 地图 + 卡点」扩展制作工作流

结合用户提供的城市/校园一镜到底实景创作模式，完整 6 步工作流如下：

1. **素材与空间数据收集**
   - 以用户提供的实景照片为核心依据，记录构图、地标立面比例、门头文字与夜景灯光颜色。
   - 结合网络近两年公开实景照片补全侧面、背面、屋顶与周围细节（转角视角会暴露背面）。
   - 查询 OpenStreetMap（OSM）获取多地标之间的真实方位、道路走向与大致间距，规划一镜到底连续飞行路径（按顺序从地标 A → B → C，每个地标先远后近，不硬切、不静止）。
2. **工程脚手架初始化**
   - 在独立渲染目录（如 `render-work/<date>-<name>/`）初始化：
     - 复制 `~/.agents/skills/perspective-illusion/templates/*` 到工作目录；
     - 安装渲染依赖：`three@0.170.0` 与 `playwright@1.60.0`（注意：`scramble_night.html` 通过 importmap 读取 `./node_modules/three/...`）。
3. **3D 场景代码构建（以 `scramble_night.html` 为底座）**
   - 保留模板的相机 rig、曲线插值器、四通道后处理与 `window.*` 渲染契约，只替换 `// ---------- kit` 至 `// ---------- cameras` 之间的场景建模与关键帧数组。
   - 按真实尺度（米）沿轴向搭建地标主体、路灯/栏杆/树木/行道树等重复纵深锚点、可微调排布对象，以及招牌文字的 Canvas 贴图。
   - 静态网格按材质合并（`BufferGeometryUtils.mergeGeometries`），可大幅减少 draw call；发光面、动态物体和雨丝标记 `NOINK` / `noMerge`。
4. **机位编排与配乐节拍对齐**
   - 确定配乐 BPM 与各段节拍时间戳；将每个地标的「长焦压平 → 一拍内推拉变焦炸开纵深 / 背景压迫 → 转角揭示 → 飞往下一地标」的关键帧时间严格对齐到配乐节拍点。
   - 全部动画必须是 `ms` 的纯函数。
5. **分阶段截图预览与防闪烁核验**
   - **关键帧静帧检查**：使用 `render.mjs scene.html x --stills=...` 导出各关键时刻静帧，检查平视是否足够“平”、转角背面是否穿帮、文字是否清晰、两阶明暗是否明确。
   - **半分辨率预览**：使用 `render_fast.mjs scene.html preview.mp4 --preview`（`?scale=.5`、30fps、JPEG 帧）快速检查飞行流畅度与卡点节奏。
   - **全质量成片**：确认预览无误后导出 `1920×1080` 60fps 最终成片（`render_fast.mjs` 在 GPU 内通过 `window.renderMany` 做亚像素抖动抗锯齿与自适应运动模糊，每次只传 1 张图出浏览器）。
   - 若需要配乐音轨，使用 `ffmpeg` 将配乐混入最终 MP4。
6. **回流到镜织 ShotWeave 画布**
   - 渲染完成的 MP4 可作为对应镜头的成品版本导入项目 `data/assets/`，与 MiniMax-H3 生成的其余镜头在底部「镜头序列」中混编连续预览。

---

## 4. 本机 Windows 环境适配注意事项

实际在本机（Windows 11 + Node `v24.13.0` + `.venv`）核实了以下必须注意的差异：

1. **Chromium 启动参数**：
   - `templates/render.mjs`、`render_fast.mjs`、`render_smooth.mjs` 中写死了 `args: ["--use-angle=metal"]`（`metal` 是 macOS 后端）。
   - 在 Windows 上运行复制出来的渲染脚本时，需将 `--use-angle=metal` 改为 `--use-angle=d3d11`（或移除该参数使用默认 ANGLE），否则 WebGL 初始化可能异常。
2. **FFmpeg 路径**：
   - 本机系统 `PATH` 未安装全局 `ffmpeg`，但项目 `.venv` 已内置 `imageio-ffmpeg`。运行渲染脚本前设置环境变量即可复用，无需额外下载：
     ```powershell
     $env:FFMPEG = ".\.venv\Lib\site-packages\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v7.1.exe"
     ```
3. **可选依赖**：
   - 如需在某次独立渲染目录运行 `render_fast.mjs`，需在该工作目录执行 `npm install three@0.170.0 playwright@1.60.0`（及确保 Playwright Chromium 已下载）。
   - 如需运行 `scripts/blink_map.py` 检查像素闪烁热力图，`.venv` 目前未装 `numpy`，需先补充安装 `numpy`。
