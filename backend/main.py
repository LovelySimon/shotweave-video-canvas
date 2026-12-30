from __future__ import annotations

import asyncio
import json
import secrets
import threading
import time
import uuid
import re
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import Settings
from . import assistant
from .exports import ExportWorker, public_export
from .models import (
    AssistantApprovalDecision, AssistantChat, AssistantDeleteRequest, CreateExport, CreateProject,
    DeleteProject, Generate, Graph, Mutation, RecoverTask, SaveProject, UploadImage,
)
from .images import decode_reference, extract_last_frame_png, public_image
from .videos import MAX_VIDEO_BYTES, ALLOWED_VIDEO_MIMES, inspect_local_video_file, inspect_video_bytes, normalize_video_mime, public_video
from .provider import LEGACY_H3_MODELS, LEGACY_H3_RESOLUTIONS, Provider, default_model_options, model_protocol
from .store import ACTIVE_EXPORT_STATUSES, ACTIVE_RUN_STATUSES, Conflict, Store
from .worker import Worker


def create_app(settings: Settings | None = None, transport=None):
    settings = settings or Settings()
    store = Store(settings.directory)

    @asynccontextmanager
    async def lifespan(app):
        async with httpx.AsyncClient(transport=transport, trust_env=settings.trust_env) as client:
            provider = Provider(settings, client)
            worker = Worker(store, settings, provider)
            app.state.provider = provider
            app.state.worker = worker
            app.state.model_catalog = {"models": default_model_options(settings), "source": "demo" if settings.mode == "demo" else "fallback", "updatedAt": 0.0, "error": None}
            export_task = None
            if settings.worker_enabled:
                worker.start()
                export_task = asyncio.create_task(ExportWorker(store).run())
            try:
                yield
            finally:
                if export_task:
                    export_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await export_task
                if settings.worker_enabled:
                    await worker.stop()

    app = FastAPI(title="镜织 ShotWeave · 视频画布", lifespan=lifespan)
    app.state.store, app.state.settings = store, settings
    assistant_in_flight: dict[str, str] = {}
    # Serialises starting an assistant turn with project deletion so a deleted
    # project cannot receive new assistant messages or a live Pi session.
    assistant_lock = threading.Lock()
    assistant_policies: dict[str, dict] = {}
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])

    def assistant_policy(request: Request, *, project_id: str, edit: bool = False) -> dict:
        token = request.headers.get("x-shotweave-assistant-policy", "")
        policy = assistant_policies.get(token)
        if not token or not policy or time.time() >= policy["expiresAt"]:
            if token:
                assistant_policies.pop(token, None)
            raise HTTPException(403, "助手本轮权限已失效，请重新发送请求")
        if policy["projectId"] != project_id or (edit and policy["writeMode"] != "edit"):
            raise HTTPException(403, "助手本轮权限不允许执行此画布操作")
        return policy

    @app.middleware("http")
    async def local_requests(request: Request, call_next):
        if request.url.path.startswith("/api") and request.method not in {"GET", "HEAD", "OPTIONS"}:
            origin = request.headers.get("origin")
            expected = f"{request.url.scheme}://{request.headers.get('host')}"
            if origin and origin not in {expected, "http://localhost:5173", "http://127.0.0.1:5173"}:
                return JSONResponse({"detail": "拒绝跨站写入"}, status_code=403)
            content_type = request.headers.get("content-type", "")
            base_ct = content_type.split(";", 1)[0].strip().lower()
            is_video_upload = request.url.path == "/api/videos" and request.method == "POST"
            if is_video_upload:
                if base_ct not in ALLOWED_VIDEO_MIMES:
                    return JSONResponse({"detail": "参考视频上传仅支持 video/mp4 或 video/quicktime"}, status_code=415)
                limit = MAX_VIDEO_BYTES
            else:
                if not content_type.startswith("application/json"):
                    return JSONResponse({"detail": "写入请求必须使用 JSON"}, status_code=415)
                limit = 3 * 1024 * 1024 if request.url.path == "/api/images" else 2 * 1024 * 1024
            raw = bytearray()
            async for chunk in request.stream():
                raw.extend(chunk)
                if len(raw) > limit:
                    return JSONResponse({"detail": "请求数据超过大小限制"}, status_code=413)
            request._body = bytes(raw)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; "
            "connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; "
            "form-action 'self'; worker-src 'self' blob:"
        )
        if request.url.path.startswith("/api"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-ShotWeave-API"] = "1"
        return response

    @app.exception_handler(Conflict)
    async def conflict_handler(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    def project_or_404(project_id):
        rows = store.read("SELECT * FROM projects WHERE id=?", (project_id,))
        if not rows:
            raise HTTPException(404, "项目不存在")
        return Store.project(rows[0])

    @app.get("/api/config")
    def config():
        catalog = getattr(app.state, "model_catalog", None) or {"models": default_model_options(settings), "source": "demo" if settings.mode == "demo" else "fallback", "error": None}
        return {"mode": settings.mode, "configured": settings.mode == "demo" or bool(settings.api_key),
                "referenceImages": {"liveReady": True, "maxBytes": 2 * 1024 * 1024, "maxCount": 9},
                "referenceVideos": {"liveReady": True, "maxBytes": MAX_VIDEO_BYTES, "maxCount": 3, "minDuration": 1, "maxDuration": 60},
                "durationRange": {"min": 5, "max": 15},
                "modelOptions": catalog["models"],
                "modelsSource": catalog["source"],
                "modelsError": catalog.get("error"),
                "parameters": settings.parameters}

    @app.get("/api/assistant/status")
    def assistant_status():
        return assistant.public_status(settings)

    @app.get("/api/assistant/messages")
    def assistant_messages(projectId: str, threadId: str):
        project_or_404(projectId)
        if not re.fullmatch(r"[a-zA-Z0-9_-]{16,80}", threadId):
            raise HTTPException(422, "对话标识无效")
        return assistant.messages(store, projectId, threadId)

    @app.post("/api/assistant/chat")
    async def assistant_chat(body: AssistantChat, request: Request):
        with assistant_lock:
            project_or_404(body.projectId)
            status = assistant.public_status(settings)
            if not status["configured"]:
                raise HTTPException(503, status["reason"] or "画布助手未配置")
            if body.threadId in assistant_in_flight:
                raise HTTPException(409, "此对话正在处理上一条请求，请等待完成或先停止。")
            assistant.ensure_thread(store, body.projectId, body.threadId)
            assistant_in_flight[body.threadId] = body.projectId
            now = time.time()
            for token in [key for key, value in assistant_policies.items() if now >= value["expiresAt"]]:
                assistant_policies.pop(token, None)
            policy_token = secrets.token_urlsafe(32)
            assistant_policies[policy_token] = {
                "projectId": body.projectId, "threadId": body.threadId, "writeMode": body.writeMode,
                "expiresAt": now + settings.agent_timeout + 30,
            }
            try:
                user_message_id = assistant.add_message(store, body.threadId, body.projectId, "user", body.message)
            except BaseException:
                assistant_in_flight.pop(body.threadId, None)
                assistant_policies.pop(policy_token, None)
                raise
        api_base_url = str(request.base_url).rstrip("/")

        async def events():
            try:
                async for event in assistant.stream_assistant(
                    settings=settings, store=store, project_id=body.projectId, thread_id=body.threadId,
                    message=body.message, api_base_url=api_base_url, write_mode=body.writeMode,
                    policy_token=policy_token, current_message_id=user_message_id,
                ):
                    yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            finally:
                with assistant_lock:
                    assistant_in_flight.pop(body.threadId, None)
                    assistant_policies.pop(policy_token, None)

        return StreamingResponse(events(), media_type="text/event-stream", headers={
            "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
        })

    @app.post("/api/assistant/tool/delete-requests")
    def assistant_request_deletion(body: AssistantDeleteRequest, request: Request):
        policy = assistant_policy(request, project_id=body.projectId, edit=True)
        try:
            return assistant.request_node_deletion(
                store, project_id=body.projectId, thread_id=policy["threadId"],
                node_id=body.nodeId, request_id=body.requestId,
            )
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/assistant/approvals")
    def assistant_approvals(projectId: str, threadId: str):
        project_or_404(projectId)
        if not re.fullmatch(r"[a-zA-Z0-9_-]{16,80}", threadId):
            raise HTTPException(422, "对话标识无效")
        return assistant.approvals(store, projectId, threadId)

    @app.post("/api/assistant/approvals/{approval_id}/decision")
    def assistant_approval_decision(approval_id: str, body: AssistantApprovalDecision):
        try:
            return assistant.decide_approval(store, approval_id, body.decision, body.requestId)
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

    @app.get("/api/models")
    async def list_models(refresh: bool = False):
        catalog = getattr(app.state, "model_catalog", None) or {"models": default_model_options(settings), "source": "demo" if settings.mode == "demo" else "fallback", "updatedAt": 0.0, "error": None}
        if not settings.api_key:
            return {"source": "demo" if settings.mode == "demo" else "fallback", "updatedAt": catalog["updatedAt"], "error": None, "models": default_model_options(settings)}
        now = time.time()
        if not refresh and catalog.get("source") == "live" and now - float(catalog.get("updatedAt") or 0) < 60:
            return catalog
        try:
            fetched = await app.state.provider.fetch_models()
            if fetched:
                catalog = {"source": "live", "updatedAt": now, "error": None, "models": fetched}
                app.state.model_catalog = catalog
                return catalog
            catalog = {"source": "fallback", "updatedAt": now, "error": "上游未返回可用视频模型", "models": default_model_options(settings)}
            app.state.model_catalog = catalog
            return catalog
        except Exception as exc:
            err = str(exc) if len(str(exc)) <= 160 else f"拉取模型列表失败（{type(exc).__name__}）"
            fallback_models = catalog["models"] if catalog.get("models") else default_model_options(settings)
            return {"source": catalog.get("source", "fallback"), "updatedAt": catalog.get("updatedAt", 0.0), "error": err, "models": fallback_models}

    @app.post("/api/images")
    def upload_image(body: UploadImage):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "upload-image", **body.model_dump()})
            if previous is not None:
                return previous
            try:
                image_id, content, width, height = decode_reference(body.dataUrl)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            path = store.images / f"{image_id}.png"
            if not path.exists():
                partial = store.images / f"{body.requestId}.part"
                try:
                    partial.write_bytes(content)
                    partial.replace(path)
                finally:
                    partial.unlink(missing_ok=True)
            db.execute("INSERT OR IGNORE INTO reference_images VALUES(?,?,?,?,?)", (image_id, width, height, len(content), time.time()))
            result = public_image(dict(db.execute("SELECT * FROM reference_images WHERE id=?", (image_id,)).fetchone()))
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.get("/api/images/{image_id}")
    def reference_image(image_id: str):
        import re
        if not re.fullmatch(r"[a-f0-9]{64}", image_id):
            raise HTTPException(404, "图片不存在")
        path = store.images / f"{image_id}.png"
        if not path.is_file() or not store.read("SELECT id FROM reference_images WHERE id=?", (image_id,)):
            raise HTTPException(404, "图片不存在，请重新上传")
        return FileResponse(path, media_type="image/png")

    def _save_reference_video(db, request_id: str, video_id: str, ext: str, mime: str, raw: bytes, poster: bytes, width: int, height: int, duration: float, has_audio: bool) -> dict:
        media_path = store.videos / f"{video_id}{ext}"
        poster_path = store.videos / f"{video_id}.png"
        if not media_path.exists():
            partial = store.videos / f"{request_id}.media.part"
            try:
                partial.write_bytes(raw)
                partial.replace(media_path)
            finally:
                partial.unlink(missing_ok=True)
        if not poster_path.exists():
            partial_p = store.videos / f"{request_id}.poster.part"
            try:
                partial_p.write_bytes(poster)
                partial_p.replace(poster_path)
            finally:
                partial_p.unlink(missing_ok=True)
        db.execute(
            "INSERT OR IGNORE INTO reference_videos VALUES(?,?,?,?,?,?,?,?,?)",
            (video_id, ext, mime, width, height, duration, 1 if has_audio else 0, len(raw), time.time()),
        )
        return public_video(dict(db.execute("SELECT * FROM reference_videos WHERE id=?", (video_id,)).fetchone()))

    @app.post("/api/videos")
    async def upload_video(request: Request):
        import hashlib
        request_id = request.headers.get("x-request-id", "").strip()
        if not re.fullmatch(r"^[a-zA-Z0-9_-]{16,100}$", request_id):
            raise HTTPException(422, "缺少有效的 X-Request-Id 请求标识")
        raw = await request.body()
        try:
            mime, _ = normalize_video_mime(request.headers.get("content-type"))
        except ValueError as exc:
            raise HTTPException(415, str(exc)) from exc
        raw_hash = hashlib.sha256(raw).hexdigest()
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, request_id, {"op": "upload-video", "mime": mime, "sha256": raw_hash, "bytes": len(raw)})
            if previous is not None:
                return previous
            try:
                video_id, ext, mime, content, poster, width, height, duration, has_audio = inspect_video_bytes(raw, mime)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            result = _save_reference_video(db, request_id, video_id, ext, mime, content, poster, width, height, duration, has_audio)
            store.remember(db, request_id, fingerprint, result)
            return result

    @app.get("/api/videos/{video_id}")
    def reference_video(video_id: str):
        if not re.fullmatch(r"[a-f0-9]{64}", video_id):
            raise HTTPException(404, "参考视频不存在")
        rows = store.read("SELECT ext,mime FROM reference_videos WHERE id=?", (video_id,))
        if not rows:
            raise HTTPException(404, "参考视频不存在，请重新上传")
        path = store.videos / f"{video_id}{rows[0]['ext']}"
        if not path.is_file():
            raise HTTPException(404, "参考视频文件缺失，请重新上传")
        return FileResponse(path, media_type=rows[0]["mime"])

    @app.get("/api/videos/{video_id}/poster")
    def reference_video_poster(video_id: str):
        if not re.fullmatch(r"[a-f0-9]{64}", video_id):
            raise HTTPException(404, "参考视频封面不存在")
        path = store.videos / f"{video_id}.png"
        if not path.is_file() or not store.read("SELECT id FROM reference_videos WHERE id=?", (video_id,)):
            raise HTTPException(404, "参考视频封面不存在")
        return FileResponse(path, media_type="image/png")

    @app.get("/api/projects")
    def projects():
        run_marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
        export_marks = ",".join("?" for _ in ACTIVE_EXPORT_STATUSES)
        rows = store.read(
            f"SELECT p.*, "
            f"(SELECT COUNT(*) FROM runs r WHERE r.project_id=p.id) AS run_count, "
            f"(SELECT COUNT(*) FROM runs r WHERE r.project_id=p.id AND r.status IN ({run_marks})) AS active_run_count, "
            f"(SELECT COUNT(*) FROM exports e WHERE e.project_id=p.id) AS export_count, "
            f"(SELECT COUNT(*) FROM exports e WHERE e.project_id=p.id AND e.status IN ({export_marks})) AS active_export_count "
            f"FROM projects p ORDER BY p.updated_at DESC",
            (*ACTIVE_RUN_STATUSES, *ACTIVE_EXPORT_STATUSES),
        )
        result = []
        for row in rows:
            graph = json.loads(row["graph"])
            result.append({
                "id": row["id"], "title": graph["title"], "updatedAt": row["updated_at"],
                "sceneCount": sum(node["kind"] == "scene" for node in graph["nodes"]),
                "revision": row["revision"], "runCount": row["run_count"],
                "activeRunCount": row["active_run_count"], "exportCount": row["export_count"],
                "activeExportCount": row["active_export_count"],
            })
        return result

    @app.post("/api/projects")
    def create(body: CreateProject):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "create", **body.model_dump()})
            if previous is not None:
                return previous
            if body.graph.selectedVersions:
                raise HTTPException(422, "新项目不能引用其他项目版本")
            project_id, now = str(uuid.uuid4()), time.time()
            db.execute("INSERT INTO projects VALUES(?,?,1,?)", (project_id, body.graph.model_dump_json(), now))
            result = {"id": project_id, "graph": body.graph.model_dump(), "revision": 1, "updatedAt": now}
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.get("/api/projects/{project_id}")
    def get_project(project_id: str):
        return project_or_404(project_id)

    @app.put("/api/projects/{project_id}")
    def save(project_id: str, body: SaveProject, request: Request):
        if request.headers.get("x-shotweave-assistant-policy"):
            assistant_policy(request, project_id=project_id, edit=True)
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "save", "id": project_id, **body.model_dump()})
            if previous is not None:
                return previous
            row = db.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
            if not row:
                raise HTTPException(404, "项目不存在")
            if row["revision"] != body.revision:
                raise Conflict("项目已被其他页面修改；本地草稿已保留，请导出备份后重新打开项目")
            for scene_id, run_id in body.graph.selectedVersions.items():
                if not db.execute("SELECT 1 FROM runs WHERE id=? AND project_id=? AND scene_id=? AND status='saved'", (run_id, project_id, scene_id)).fetchone():
                    raise HTTPException(422, "选用版本不属于此镜头或尚未归档")
            now, revision = time.time(), body.revision + 1
            db.execute("UPDATE projects SET graph=?,revision=?,updated_at=? WHERE id=?", (body.graph.model_dump_json(), revision, now, project_id))
            result = {"id": project_id, "revision": revision, "updatedAt": now}
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.delete("/api/projects/{project_id}")
    def delete_project(project_id: str, body: DeleteProject):
        with assistant_lock:
            if project_id in assistant_in_flight.values():
                raise HTTPException(409, "此项目有正在运行的 AI 助手对话，请等待完成或停止后再删除")
            try:
                return store.delete_project(project_id, body.requestId, body.revision)
            except LookupError as exc:
                raise HTTPException(404, str(exc)) from exc

    @app.get("/api/runs")
    def runs(projectId: str):
        project_or_404(projectId)
        return [store.public_run(row) for row in store.read("SELECT * FROM runs WHERE project_id=? ORDER BY created_at DESC,version DESC", (projectId,))]

    @app.post("/api/runs")
    def generate(body: Generate):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "generate", **body.model_dump()})
            if previous is not None:
                return previous
            if settings.mode == "live" and not settings.api_key:
                raise HTTPException(503, "服务端尚未配置 VIDEO_API_KEY")
            row = db.execute("SELECT * FROM projects WHERE id=?", (body.projectId,)).fetchone()
            if not row:
                raise HTTPException(404, "项目不存在")
            if row["revision"] != body.revision:
                raise Conflict("项目版本已变化，请保存最新输入后再生成")
            graph = Graph.model_validate_json(row["graph"])
            ids = list(dict.fromkeys(body.sceneIds))
            snapshots = []
            for scene_id in ids:
                try:
                    prompt = graph.final_prompt(scene_id)
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
                node = next(n for n in graph.nodes if n.id == scene_id)
                references = []
                for image in graph.image_references(scene_id):
                    rows = db.execute("SELECT * FROM reference_images WHERE id=?", (image.imageId,)).fetchone()
                    if not rows or not (store.images / f"{image.imageId}.png").is_file():
                        raise HTTPException(422, f"参考图「{image.title}」尚未上传或已缺失，请重新上传")
                    references.append({**public_image(dict(rows)), "nodeId": image.id, "title": image.title,
                                       "role": image.imageRole or "character", "description": image.prompt})
                video_references = []
                for video in graph.video_references(scene_id):
                    vrow = db.execute("SELECT * FROM reference_videos WHERE id=?", (video.videoId,)).fetchone()
                    if not vrow or not (store.videos / f"{video.videoId}{vrow['ext']}").is_file():
                        raise HTTPException(422, f"参考视频「{video.title}」尚未上传或已缺失，请重新上传")
                    video_references.append({**public_video(dict(vrow)), "nodeId": video.id, "title": video.title,
                                             "role": video.videoRole or "reference_video",
                                             "keepAudio": bool(video.keepAudio),
                                             "description": video.prompt})
                catalog_models = {m["model"]: m for m in (getattr(app.state, "model_catalog", None) or {}).get("models", [])}
                model = node.model if node.model is not None else settings.model
                spec = catalog_models.get(model)
                protocol = spec["protocol"] if spec else model_protocol(model)
                image_input_mode = spec.get("imageInputMode", "reference") if spec else "reference"
                max_refs = spec["maxReferenceImages"] if spec else 9
                if protocol == "common":
                    if len(references) > max_refs:
                        if image_input_mode == "first_last_frame":
                            raise HTTPException(422, f"模型 {model} 仅支持首帧/尾帧（最多 {max_refs} 张图片），请减少参考图数量")
                        raise HTTPException(422, f"单个镜头最多引用 {max_refs} 张参考图")
                    frame_roles = [r["role"] for r in references if r.get("role") in {"first_frame", "last_frame"}]
                    if frame_roles:
                        if len(frame_roles) != len(references):
                            raise HTTPException(422, "同一个镜头不能混用「首帧/尾帧」和「人物/场景/风格」参考图，请统一用途后再生成")
                        if frame_roles.count("first_frame") > 1 or frame_roles.count("last_frame") > 1:
                            raise HTTPException(422, "首帧和尾帧各最多只能连接 1 张图片")
                        if spec and not spec.get("supportsFirstFrame", True) and "first_frame" in frame_roles:
                            raise HTTPException(422, f"模型 {model} 不支持单独使用「首帧」，请将尾帧图卡用途切换为「人物」或「场景」，或更换支持首帧的模型")
                    if video_references:
                        if spec and spec.get("capabilitiesKnown", True) and not spec.get("supportsReferenceVideo") and not spec.get("supportsMotionVideo"):
                            raise HTTPException(422, f"模型 {model} 不支持参考视频（V2V），请切换为 Seedance / HappyWan / MiniMax-H3 等支持参考视频的模型")
                        max_ref_videos = spec.get("maxReferenceVideos", 3) if spec else 3
                        ref_vid_count = sum(1 for v in video_references if v["role"] == "reference_video")
                        if max_ref_videos > 0 and ref_vid_count > max_ref_videos:
                            raise HTTPException(422, f"模型 {model} 单个镜头最多引用 {max_ref_videos} 段参考视频")
                        motion_count = sum(1 for v in video_references if v["role"] == "motion_video")
                        if motion_count > 1:
                            raise HTTPException(422, "单个镜头最多连接 1 段动作视频（motion_video）")
                        if motion_count and spec and spec.get("capabilitiesKnown", True) and not spec.get("supportsMotionVideo"):
                            raise HTTPException(422, f"模型 {model} 不支持动作控制视频（motion_video），请将视频用途切换为「参考视频」")
                else:
                    if len(references) > 9:
                        raise HTTPException(422, "单个镜头最多引用 9 张参考图")
                    if len(video_references) > 3:
                        raise HTTPException(422, "MiniMax-H3 单个镜头最多引用 3 段参考视频")
                    if len(references) + len(video_references) > 12:
                        raise HTTPException(422, "MiniMax-H3 单个镜头参考图与参考视频总数不能超过 12 个")
                    if video_references:
                        for vref in video_references:
                            if vref["duration"] < 2.0 or vref["duration"] > 15.0:
                                raise HTTPException(422, f"MiniMax-H3 要求每段参考视频时长为 2–15 秒，当前「{vref['title']}」为 {vref['duration']} 秒")
                        total_video_dur = sum(float(vref["duration"]) for vref in video_references)
                        if total_video_dur > 15.0:
                            raise HTTPException(422, f"MiniMax-H3 单个镜头参考视频总时长不能超过 15 秒（当前合计 {total_video_dur:.1f} 秒）")
                        total_bytes = sum(int(r["bytes"]) for r in references) + sum(int(v["bytes"]) for v in video_references)
                        if total_bytes > 128 * 1024 * 1024:
                            raise HTTPException(422, "MiniMax-H3 单个镜头所有参考素材总大小不能超过 128 MB")
                if settings.mode == "live" and len(prompt) > 7000:
                    raise HTTPException(422, "最终提示词不能超过 7000 字符")
                duration = node.duration if node.duration is not None else settings.duration
                has_media = bool(references or video_references)
                if protocol == "minimax_h3":
                    transport_kind = ("demo-only" if settings.mode == "demo" else "video_uploads") if has_media else "none"
                    resolution = LEGACY_H3_RESOLUTIONS[node.model] if node.model in LEGACY_H3_RESOLUTIONS else settings.resolution
                    payload = {**settings.parameters, "model": model, "resolution": resolution, "duration": duration,
                               "content": [{"type": "text", "text": prompt}]}
                    snapshots.append((scene_id, {"title": node.title, "scenePrompt": node.prompt, "finalPrompt": prompt,
                                               "references": references, "videoReferences": video_references,
                                               "referenceTransport": transport_kind, "payload": payload}))
                else:
                    transport_kind = ("demo-only" if settings.mode == "demo" else "video_uploads_chunked") if has_media else "none"
                    resolution = node.resolution or (spec["resolution"] if spec else settings.resolution)
                    aspect_ratio = node.aspectRatio or (
                        ("16:9" if "16:9" in spec["aspectRatios"] else spec["aspectRatios"][0])
                        if spec and spec.get("aspectRatios")
                        else None
                    )
                    payload = {"model": model, "prompt": prompt, "duration": duration, "resolution": resolution}
                    if aspect_ratio:
                        payload["aspect_ratio"] = aspect_ratio
                    snapshots.append((scene_id, {"title": node.title, "scenePrompt": node.prompt, "finalPrompt": prompt,
                                               "protocol": "common", "imageInputMode": image_input_mode,
                                               "references": references, "videoReferences": video_references,
                                               "referenceTransport": transport_kind, "payload": payload}))
            result, now = [], time.time()
            for scene_id, snapshot in snapshots:
                run_id = str(uuid.uuid4())
                version = db.execute("SELECT COALESCE(MAX(version),0)+1 FROM runs WHERE project_id=? AND scene_id=?", (body.projectId, scene_id)).fetchone()[0]
                db.execute("INSERT INTO runs(id,request_id,project_id,scene_id,version,mode,snapshot,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'queued',?,?)",
                           (run_id, f"{body.requestId}:{scene_id}", body.projectId, scene_id, version, settings.mode, json.dumps(snapshot, ensure_ascii=False), now, now))
                result.append(store.public_run(dict(db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone())))
            store.remember(db, body.requestId, fingerprint, result)
            return result

    def run_mutation(run_id, body, recover=False):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "recover" if recover else "retry", "id": run_id, **body.model_dump()})
            if previous is not None:
                return previous
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise HTTPException(404, "任务不存在")
            if recover:
                if row["status"] != "uncertain":
                    raise Conflict("只有结果待确认的任务可关联 task_id")
                if db.execute("SELECT 1 FROM runs WHERE task_id=? AND mode=? AND id<>?", (body.taskId, row["mode"], run_id)).fetchone():
                    raise Conflict("此 task_id 已关联其他任务")
                db.execute("UPDATE runs SET status='generating',task_id=?,next_at=0,error=NULL,attempts=0,updated_at=? WHERE id=?", (body.taskId, time.time(), run_id))
            else:
                if row["status"] not in {"download_failed", "download_wait", "poll_wait"}:
                    raise Conflict("此任务无需恢复；重新生成请明确创建新版本")
                status = "generating" if row["status"] == "poll_wait" else "download_pending"
                db.execute("UPDATE runs SET status=?,next_at=0,error=NULL,attempts=0,updated_at=? WHERE id=?", (status, time.time(), run_id))
            result = store.public_run(dict(db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()))
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.post("/api/runs/{run_id}/retry")
    def retry(run_id: str, body: Mutation):
        return run_mutation(run_id, body)

    @app.post("/api/runs/{run_id}/recover")
    def recover(run_id: str, body: RecoverTask):
        return run_mutation(run_id, body, True)

    @app.post("/api/runs/{run_id}/last-frame")
    def extract_run_last_frame(run_id: str, body: Mutation):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "extract-last-frame", "runId": run_id})
            if previous is not None:
                return previous
            row = db.execute("SELECT id,status FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise HTTPException(404, "任务不存在")
            if row["status"] != "saved":
                raise HTTPException(422, "该视频尚未归档完成，暂无法截取尾帧")
            video_path = store.assets / f"{run_id}.mp4"
            if not video_path.is_file():
                raise HTTPException(404, "归档视频文件缺失，无法截取尾帧")
            try:
                image_id, content, width, height = extract_last_frame_png(video_path)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            path = store.images / f"{image_id}.png"
            if not path.exists():
                partial = store.images / f"{body.requestId}.part"
                try:
                    partial.write_bytes(content)
                    partial.replace(path)
                finally:
                    partial.unlink(missing_ok=True)
            db.execute("INSERT OR IGNORE INTO reference_images VALUES(?,?,?,?,?)", (image_id, width, height, len(content), time.time()))
            result = public_image(dict(db.execute("SELECT * FROM reference_images WHERE id=?", (image_id,)).fetchone()))
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.post("/api/runs/{run_id}/as-reference-video")
    def promote_run_as_reference_video(run_id: str, body: Mutation):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "promote-reference-video", "runId": run_id})
            if previous is not None:
                return previous
            row = db.execute("SELECT id,status FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise HTTPException(404, "任务不存在")
            if row["status"] != "saved":
                raise HTTPException(422, "该视频尚未归档完成，暂无法设为参考视频")
            video_path = store.assets / f"{run_id}.mp4"
            if not video_path.is_file():
                raise HTTPException(404, "归档视频文件缺失，无法设为参考视频")
            try:
                video_id, ext, mime, content, poster, width, height, duration, has_audio = inspect_local_video_file(video_path, "video/mp4")
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            result = _save_reference_video(db, body.requestId, video_id, ext, mime, content, poster, width, height, duration, has_audio)
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.get("/api/exports")
    def exports(projectId: str):
        project_or_404(projectId)
        return [public_export(row) for row in store.read(
            "SELECT * FROM exports WHERE project_id=? ORDER BY created_at DESC LIMIT 30", (projectId,))]

    @app.post("/api/exports", status_code=202)
    def create_export(body: CreateExport):
        with store.transaction() as db:
            fingerprint, previous = store.replay(db, body.requestId, {"op": "export", **body.model_dump()})
            if previous is not None:
                return previous
            row = db.execute("SELECT * FROM projects WHERE id=?", (body.projectId,)).fetchone()
            if not row:
                raise HTTPException(404, "项目不存在")
            if row["revision"] != body.revision:
                raise Conflict("项目已变化，请核对镜头顺序和版本后再导出")
            graph = Graph.model_validate_json(row["graph"])
            try:
                sequence = graph.sequence(body.sequenceStart)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            selected = [graph.selectedVersions.get(node.id) for node in sequence]
            missing = [node.title or f"镜头 {index + 1}" for index, node in enumerate(sequence) if not selected[index]]
            if missing:
                raise HTTPException(422, f"未选用视频版本：{'、'.join(missing)}")
            if selected != body.runIds:
                raise Conflict("选用版本或镜头顺序已变化，请确认当前轨道后再导出")
            clips = []
            for index, (node, run_id) in enumerate(zip(sequence, selected), start=1):
                run = db.execute("SELECT id,version FROM runs WHERE id=? AND project_id=? AND scene_id=? AND status='saved'",
                                 (run_id, body.projectId, node.id)).fetchone()
                title = node.title or f"镜头 {index}"
                if not run or not (store.assets / f"{run['id']}.mp4").is_file():
                    raise HTTPException(422, f"「{title}」的选用视频已缺失，请选用其他版本")
                clips.append({"sceneId": node.id, "runId": run["id"], "title": title, "version": run["version"]})
            export_id, now = str(uuid.uuid4()), time.time()
            db.execute("INSERT INTO exports VALUES(?,?,?,?,'queued',NULL,?,?)",
                       (export_id, body.projectId, graph.title, json.dumps(clips, ensure_ascii=False), now, now))
            result = public_export(db.execute("SELECT * FROM exports WHERE id=?", (export_id,)).fetchone())
            store.remember(db, body.requestId, fingerprint, result)
            return result

    @app.get("/api/exports/{export_id}/video")
    def exported_video(export_id: str, download: bool = False):
        rows = store.read("SELECT id,title FROM exports WHERE id=? AND status='ready'", (export_id,))
        if not rows:
            raise HTTPException(404, "整片尚未导出")
        path = store.exports / f"{rows[0]['id']}.mp4"
        if not path.is_file():
            raise HTTPException(404, "整片文件缺失，请重新导出")
        filename = f"{rows[0]['title'][:72]}-整片.mp4" if download else None
        return FileResponse(path, media_type="video/mp4", filename=filename)

    @app.get("/api/assets/{run_id}")
    def asset(run_id: str, download: bool = False):
        rows = store.read("SELECT * FROM runs WHERE id=? AND status='saved'", (run_id,))
        if not rows:
            raise HTTPException(404, "视频尚未归档")
        path = store.assets / f"{rows[0]['id']}.mp4"
        if not path.is_file():
            raise HTTPException(404, "归档文件缺失，请检查数据目录；不会自动重新生成")
        filename = f"shotweave-{run_id}-v{rows[0]['version']}.mp4" if download else None
        return FileResponse(path, media_type="video/mp4", filename=filename)

    @app.get("/api/assets/{run_id}/poster")
    def poster(run_id: str):
        rows = store.read("SELECT id FROM runs WHERE id=? AND status='saved'", (run_id,))
        if not rows:
            raise HTTPException(404, "视频尚未归档")
        path = store.assets / f"{rows[0]['id']}.png"
        if not path.is_file():
            raise HTTPException(404, "此视频没有封面")
        return FileResponse(path, media_type="image/png")

    dist = Path(__file__).resolve().parents[1] / "dist"
    if dist.exists():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    return app


app = create_app()
