# 参考图上下文

## 已实现的本地行为

参考图节点拥有图片、用途（人物/场景/风格）、标题及说明。通过 image 连线引用镜头；线的 order 决定参考图编号。镜头顺序线、共享文字线与图片线相互独立。

最终文字上下文顺序为：项目设定 → 共享文本 → 按序编号的图片用途/说明 → 镜头 prompt。图片像素独立于这段文字保存，图片说明不等于图片已传给模型。

`POST /api/images` 接受本应用内部格式 `{requestId, dataUrl}`，不是服务商格式。它校验静态 PNG/JPEG/WebP、2 MB 和 1600 万像素限制；按 EXIF 方向重编码为无元数据 PNG，以内容 SHA-256 保存到 `data/images/`。同 requestId 重放得到原结果；同 ID 不同内容拒绝。图片不可原地覆盖，更换图片得到新的内容 ID。删除画布节点保留文件，以支持撤销和历史快照。

生成时保存 references 数组，包含图片 ID/URL、用途、说明、节点 ID、尺寸与顺序。旧版本不跟随当前节点更换图片。缺图不能生成。示意视频仍使用本地风景图，不表达 AI 参考图效果。

画布 JSON 仅保存图片 ID，不携带图片文件。相同数据目录内可复用；跨机器导入后需重新上传，完整迁移应停服务复制整个 data 目录。

## 真实接入状态（2026-12-11 已接通适配）

已依据幻灵AI 指南与 MiniMax 官方 V2 文档完成适配，`/api/config` 返回 `referenceImages.liveReady=true`、`maxCount=9`：

1. **上传与传输方式**：`Worker` 在真实模式提交任务前，将本机 `data/images/{id}.png` 通过 `POST /v2/video_uploads`（`multipart/form-data`，字段 `file`）逐张上传至幻灵AI 获取约 24 小时有效的签名 HTTPS URL；若上传失败则直接标为 `failed`，不调用 `POST /v2/video_generation`，不触发视频生成计费。
2. **生成请求体结构**：`POST /v2/video_generation` 在 `content[]` 中保留唯一非空 `type="text"` 项（≤ 7000 字符），随后按顺序附加 `{"type": "image_url", "role": "reference_image", "image_url": {"url": "..."}}`（最多 9 张），并在 `finalPrompt` 中同时标注 `[Picture N / 参考图 N · 用途：标题]`。
3. **尚未开放的能力**：参考视频（`reference_video`）、参考音频（`reference_audio`）与新档位不支持的 `last_frame` / `callback_url` 暂未开放；真实付费端到端实测待用户提交含图任务验证。
