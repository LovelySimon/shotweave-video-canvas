from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import math
import os
import re
import socket
import subprocess
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from .config import Settings
from .pricing import display_name_for_model, pricing_for_model

LEGACY_H3_MODELS = {"minimax-h3-2K", "H3-768P", "MiniMax-H3"}
LEGACY_H3_RESOLUTIONS = {"minimax-h3-2K": "2K", "H3-768P": "768P", "MiniMax-H3": "768P"}


def model_protocol(model_id: str) -> str:
    return "minimax_h3" if model_id in LEGACY_H3_MODELS else "common"


def default_model_options(settings: Settings) -> list[dict]:
    options = [
        {
            "model": "minimax-h3-2K",
            "displayName": display_name_for_model("minimax-h3-2K"),
            "label": "minimax-h3-2K · 2K",
            "protocol": "minimax_h3",
            "resolution": "2K",
            "resolutions": ["2K"],
            "sizes": [],
            "durations": list(range(5, 16)),
            "aspectRatios": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
            "generateAudio": [],
            "draft": False,
            "textToVideo": True,
            "maxReferenceImages": 9,
            "supportsReferenceVideo": True,
            "maxReferenceVideos": 3,
            "supportsMotionVideo": False,
            "taskTypes": [],
            "rules": [],
            "pricing": pricing_for_model("minimax-h3-2K"),
            "capabilitiesKnown": True,
        },
        {
            "model": "H3-768P",
            "displayName": display_name_for_model("H3-768P"),
            "label": "H3-768P · 768P",
            "protocol": "minimax_h3",
            "resolution": "768P",
            "resolutions": ["768P"],
            "sizes": [],
            "durations": list(range(5, 16)),
            "aspectRatios": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
            "generateAudio": [],
            "draft": False,
            "textToVideo": True,
            "maxReferenceImages": 9,
            "supportsReferenceVideo": True,
            "maxReferenceVideos": 3,
            "supportsMotionVideo": False,
            "taskTypes": [],
            "rules": [],
            "pricing": pricing_for_model("H3-768P"),
            "capabilitiesKnown": True,
        },
    ]
    if all(item["model"] != settings.model for item in options):
        proto = model_protocol(settings.model)
        pricing = pricing_for_model(settings.model)
        has_ref_video_price = bool(pricing and any(isinstance(t, dict) and t.get("refVideo") is not None for t in (pricing.get("tiers") or {}).values()))
        supports_ref_video = proto == "minimax_h3" or has_ref_video_price
        options.append({
            "model": settings.model,
            "displayName": display_name_for_model(settings.model),
            "label": f"{settings.model} · {settings.resolution}",
            "protocol": proto,
            "resolution": settings.resolution,
            "resolutions": [settings.resolution],
            "sizes": [],
            "durations": list(range(5, 16)),
            "aspectRatios": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
            "generateAudio": [],
            "draft": False,
            "textToVideo": True,
            "maxReferenceImages": 9,
            "supportsReferenceVideo": supports_ref_video,
            "maxReferenceVideos": 3 if supports_ref_video else 0,
            "supportsMotionVideo": False,
            "taskTypes": [],
            "rules": [],
            "pricing": pricing,
            "capabilitiesKnown": False,
        })
    return options


def normalize_video_model(item: dict) -> dict | None:
    model_id = item.get("id")
    if not isinstance(model_id, str) or not model_id.strip():
        return None
    model_id = model_id.strip()
    protocol = model_protocol(model_id)
    raw_res = [str(r).strip() for r in (item.get("resolutions") or []) if isinstance(r, str) and r.strip()]
    if not raw_res:
        raw_res = [LEGACY_H3_RESOLUTIONS.get(model_id, "720p")]
    default_res = "720p" if "720p" in raw_res else ("1080p" if "1080p" in raw_res else raw_res[0])
    raw_sizes = [str(s).strip() for s in (item.get("sizes") or []) if isinstance(s, str) and s.strip()]
    raw_durs = sorted({
        int(d) for d in (item.get("durations") or [])
        if isinstance(d, int) and not isinstance(d, bool) and 1 <= d <= 60
    })
    if not raw_durs:
        raw_durs = list(range(5, 16))
    raw_ar = [str(a).strip() for a in (item.get("aspect_ratios") or []) if isinstance(a, str) and a.strip()]
    gen_audio = [bool(v) for v in (item.get("generate_audio") or []) if isinstance(v, bool)]
    media_spec = item.get("media") if isinstance(item.get("media"), dict) else {}
    ref_img = media_spec.get("reference_image") if isinstance(media_spec.get("reference_image"), dict) else None
    ref_vid = media_spec.get("reference_video") if isinstance(media_spec.get("reference_video"), dict) else None
    motion_vid = media_spec.get("motion_video") if isinstance(media_spec.get("motion_video"), dict) else None
    supports_first = bool(media_spec.get("first_frame"))
    supports_last = bool(media_spec.get("last_frame"))
    if ref_img and isinstance(ref_img.get("max"), int) and ref_img["max"] > 0:
        image_input_mode = "reference"
        max_ref_images = int(ref_img["max"])
    elif supports_first:
        image_input_mode = "first_last_frame"
        max_ref_images = 2 if supports_last else 1
    else:
        image_input_mode = "reference"
        max_ref_images = 9
    pricing = pricing_for_model(model_id)
    has_ref_video_price = bool(pricing and any(isinstance(t, dict) and t.get("refVideo") is not None for t in (pricing.get("tiers") or {}).values()))
    capabilities_known = item.get("capabilities_known") is not False
    if protocol == "minimax_h3":
        supports_ref_video = True
        max_ref_videos = 3
    elif ref_vid and isinstance(ref_vid.get("max"), int) and ref_vid["max"] > 0:
        supports_ref_video = True
        max_ref_videos = int(ref_vid["max"])
    elif ref_vid is True:
        supports_ref_video = True
        max_ref_videos = 3
    elif not capabilities_known and has_ref_video_price:
        supports_ref_video = True
        max_ref_videos = 3
    else:
        supports_ref_video = False
        max_ref_videos = 0
    supports_motion_video = bool(motion_vid)
    task_types = [str(t).strip() for t in (item.get("task_types") or []) if isinstance(t, str) and t.strip()]
    rules = [str(r).strip() for r in (item.get("rules") or []) if isinstance(r, str) and r.strip()]
    draft_spec = item.get("draft") if isinstance(item.get("draft"), dict) else None
    return {
        "model": model_id,
        "displayName": display_name_for_model(model_id),
        "label": f"{model_id} · {default_res}",
        "protocol": protocol,
        "resolution": default_res,
        "resolutions": raw_res,
        "sizes": raw_sizes,
        "durations": raw_durs,
        "aspectRatios": raw_ar,
        "generateAudio": gen_audio,
        "draft": bool(draft_spec),
        "textToVideo": item.get("text_to_video") is not False,
        "imageInputMode": image_input_mode,
        "supportsFirstFrame": supports_first and model_id != "minimax-h3-job-a",
        "supportsLastFrame": supports_last,
        "maxReferenceImages": max_ref_images,
        "supportsReferenceVideo": supports_ref_video,
        "maxReferenceVideos": max_ref_videos,
        "supportsMotionVideo": supports_motion_video,
        "taskTypes": task_types,
        "rules": rules,
        "pricing": pricing,
        "capabilitiesKnown": capabilities_known,
    }


def _safe_error_detail(response: httpx.Response) -> str:
    try:
        data = response.json()
    except Exception:
        return ""
    if not isinstance(data, dict):
        return ""
    err = data.get("error")
    msg = err.get("message") if isinstance(err, dict) else data.get("message") or data.get("detail")
    if not isinstance(msg, str) or not msg.strip():
        return ""
    cleaned = re.sub(r"https?://\S+|sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+", "[redacted]", msg.strip(), flags=re.I)
    return " ".join(cleaned.split())[:160]


class SubmissionUnknown(Exception):
    pass


class Rejected(Exception):
    pass


class Provider:
    def __init__(self, settings: Settings, client: httpx.AsyncClient):
        self.settings, self.client = settings, client

    @property
    def headers(self):
        return {"Authorization": f"Bearer {self.settings.api_key}"}

    async def fetch_models(self) -> list[dict]:
        """Fetch live video models and specs from Huanling /v1/videos/models (and merge /v1/models fallback)."""
        if not self.settings.api_key:
            return default_model_options(self.settings)
        response = None
        last_exc: Exception | None = None
        for attempt in range(2):
            try:
                response = await self.client.get(
                    f"{self.settings.api_base}/v1/videos/models",
                    headers=self.headers,
                    timeout=httpx.Timeout(15, connect=8),
                    follow_redirects=False,
                )
                break
            except httpx.TransportError as exc:
                last_exc = exc
                if attempt == 0:
                    await asyncio.sleep(0.4)
                    continue
                raise Rejected(f"拉取模型列表网络异常（{type(exc).__name__}）") from exc
        if response is None:
            raise Rejected(f"拉取模型列表失败（{type(last_exc).__name__ if last_exc else 'Error'}）")
        models: list[dict] = []
        seen: set[str] = set()
        if response.status_code == 200:
            payload = response.json()
            items = payload.get("data") if isinstance(payload, dict) else payload
            if isinstance(items, list):
                for item in items:
                    if isinstance(item, dict):
                        normalized = normalize_video_model(item)
                        if normalized and normalized["model"] not in seen:
                            seen.add(normalized["model"])
                            models.append(normalized)
        else:
            detail = _safe_error_detail(response)
            raise Rejected(f"拉取模型列表失败（HTTP {response.status_code}）" + (f"：{detail}" if detail else ""))

        # Best-effort check /v1/models to surface any additional model IDs bound to this key
        try:
            all_resp = await self.client.get(
                f"{self.settings.api_base}/v1/models",
                headers=self.headers,
                timeout=httpx.Timeout(10, connect=5),
                follow_redirects=False,
            )
            if all_resp.status_code == 200:
                all_payload = all_resp.json()
                all_items = all_payload.get("data") if isinstance(all_payload, dict) else all_payload
                if isinstance(all_items, list):
                    for item in all_items:
                        mid = item.get("id") if isinstance(item, dict) else None
                        if isinstance(mid, str) and mid.strip() and mid.strip() not in seen:
                            normalized = normalize_video_model({"id": mid.strip(), "capabilities_known": False})
                            if normalized:
                                seen.add(normalized["model"])
                                models.append(normalized)
        except Exception:
            pass
        return models

    async def upload_file_chunked(self, path: Path, mime: str = "image/png", label: str = "参考图") -> str:
        """Upload a local reference file (image or video) via Huanling common video chunked upload (/v1/video-uploads)."""
        content = await asyncio.to_thread(path.read_bytes)
        meta = {"sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content), "mime": mime}

        async def open_session() -> dict:
            resp = await self.client.post(
                f"{self.settings.api_base}/v1/video-uploads",
                headers=self.headers,
                json=meta,
                timeout=httpx.Timeout(60, connect=15),
                follow_redirects=False,
            )
            if resp.status_code not in {200, 201}:
                detail = _safe_error_detail(resp)
                suffix = f"：{detail}" if detail else "，未创建视频生成任务"
                raise Rejected(f"{label}分块会话创建失败（HTTP {resp.status_code}）{suffix}")
            return resp.json()

        try:
            session = await open_session()
            retries = 0
            while "url" not in session:
                upload_id = session.get("id")
                offset = int(session.get("offset", 0))
                chunk_bytes = int(session.get("chunk_bytes", 4 * 1024 * 1024))
                if not isinstance(upload_id, str) or not upload_id or offset >= len(content):
                    raise Rejected(f"{label}分块上传会话响应异常，未创建视频生成任务")
                chunk = content[offset : offset + chunk_bytes]
                try:
                    put_resp = await self.client.put(
                        f"{self.settings.api_base}/v1/video-uploads/{upload_id}/{offset}",
                        headers={**self.headers, "Content-Type": "application/octet-stream"},
                        content=chunk,
                        timeout=httpx.Timeout(120, connect=15),
                        follow_redirects=False,
                    )
                    if put_resp.status_code == 409 and retries < 2:
                        retries += 1
                        session = await open_session()
                        continue
                    if put_resp.status_code not in {200, 201}:
                        detail = _safe_error_detail(put_resp)
                        suffix = f"：{detail}" if detail else "，未创建视频生成任务"
                        raise Rejected(f"{label}分块上传失败（HTTP {put_resp.status_code}）{suffix}")
                    session = put_resp.json()
                except httpx.TransportError as exc:
                    if retries < 2:
                        retries += 1
                        await asyncio.sleep(0.5)
                        session = await open_session()
                        continue
                    raise Rejected(f"{label}分块上传中断（{type(exc).__name__}），未创建视频生成任务。") from exc
            url = session.get("url")
            parsed = urlsplit(url) if isinstance(url, str) else None
            if not parsed or parsed.scheme != "https" or not parsed.hostname or parsed.username is not None:
                raise Rejected(f"上游未返回有效的 HTTPS {label}地址，未创建视频生成任务")
            return url
        except Rejected:
            raise
        except httpx.TransportError as exc:
            raise Rejected(f"{label}分块上传未能完成（{type(exc).__name__}），未创建视频生成任务。") from exc
        except Exception as exc:
            raise Rejected(f"{label}分块上传响应异常（{type(exc).__name__}），未创建视频生成任务。") from exc

    async def upload_image_chunked(self, path: Path, mime: str = "image/png") -> str:
        return await self.upload_file_chunked(path, mime=mime, label="参考图")

    async def upload_media_v2(self, path: Path, filename: str, mime: str = "image/png", label: str = "参考图") -> str:
        """Upload a local reference image/video to Huanling /v2/video_uploads before task submission."""
        content = await asyncio.to_thread(path.read_bytes)
        last_exc: Exception | None = None
        for attempt in range(2):
            try:
                response = await self.client.post(
                    f"{self.settings.api_base}/v2/video_uploads",
                    headers=self.headers,
                    files={"file": (filename, content, mime)},
                    timeout=httpx.Timeout(180, connect=15),
                    follow_redirects=False,
                )
                if response.status_code != 200:
                    detail = _safe_error_detail(response)
                    suffix = f"：{detail}" if detail else "，未创建视频生成任务"
                    raise Rejected(f"{label}上传失败（HTTP {response.status_code}）{suffix}")
                url = response.json().get("url")
                parsed = urlsplit(url) if isinstance(url, str) else None
                if not parsed or parsed.scheme != "https" or not parsed.hostname:
                    raise Rejected(f"上游未返回有效的 HTTPS {label}地址，未创建视频生成任务")
                return url
            except Rejected:
                raise
            except httpx.TransportError as exc:
                last_exc = exc
                if attempt == 0:
                    await asyncio.sleep(0.5)
                    continue
                raise Rejected(f"{label}上传未能完成（{type(exc).__name__}），未创建视频生成任务；请检查网络或代理状态后重试。") from exc
            except Exception as exc:
                raise Rejected(f"{label}上传响应异常（{type(exc).__name__}），未创建视频生成任务。") from exc
        raise Rejected(f"{label}上传未能完成（{type(last_exc).__name__ if last_exc else 'Error'}），未创建视频生成任务。")

    async def upload_image(self, path: Path, filename: str) -> str:
        return await self.upload_media_v2(path, filename, mime="image/png", label="参考图")

    async def submit(self, snapshot, request_id: str | None = None):
        protocol = snapshot.get("protocol") or model_protocol(str(snapshot.get("payload", {}).get("model", "")))
        if protocol == "common":
            return await self._submit_common(snapshot, request_id=request_id)
        return await self._submit_legacy_h3(snapshot)

    async def _submit_common(self, snapshot: dict, request_id: str | None = None) -> str:
        payload = {k: v for k, v in snapshot["payload"].items() if v is not None}
        references = snapshot.get("references") or []
        video_references = snapshot.get("videoReferences") or []
        image_input_mode = snapshot.get("imageInputMode") or "reference"
        media: list[dict] = []
        if references:
            if image_input_mode == "first_last_frame" and len(references) > 2:
                raise Rejected("该模型仅支持首帧/尾帧（最多 2 张图片），未创建视频生成任务")
            images_dir = self.settings.directory / "images"
            local_files: list[Path] = []
            for ref in references:
                image_id = ref.get("id")
                if not isinstance(image_id, str) or not re.fullmatch(r"[a-f0-9]{64}", image_id):
                    raise Rejected("参考图标识无效，未创建视频生成任务")
                path = images_dir / f"{image_id}.png"
                if not path.is_file():
                    raise Rejected("参考图本地文件缺失，请重新上传后再生成")
                local_files.append(path)
            for idx, (ref, path) in enumerate(zip(references, local_files)):
                uploaded_url = await self.upload_image_chunked(path, mime="image/png")
                ref_role = ref.get("role")
                if image_input_mode == "first_last_frame":
                    role = ref_role if ref_role in {"first_frame", "last_frame"} else ("first_frame" if idx == 0 else "last_frame")
                elif ref_role in {"first_frame", "last_frame"}:
                    role = ref_role
                else:
                    role = "reference_image"
                media.append({"role": role, "url": uploaded_url})
        if video_references:
            videos_dir = self.settings.directory / "videos"
            local_videos: list[tuple[dict, Path, str]] = []
            for vref in video_references:
                video_id = vref.get("id")
                ext = vref.get("ext") if vref.get("ext") in {".mp4", ".mov"} else ".mp4"
                mime = vref.get("mime") if vref.get("mime") in {"video/mp4", "video/quicktime"} else ("video/quicktime" if ext == ".mov" else "video/mp4")
                if not isinstance(video_id, str) or not re.fullmatch(r"[a-f0-9]{64}", video_id):
                    raise Rejected("参考视频标识无效，未创建视频生成任务")
                path = videos_dir / f"{video_id}{ext}"
                if not path.is_file():
                    raise Rejected("参考视频本地文件缺失，请重新上传后再生成")
                local_videos.append((vref, path, mime))
            for vref, path, mime in local_videos:
                uploaded_url = await self.upload_file_chunked(path, mime=mime, label="参考视频")
                ref_role = vref.get("role") if vref.get("role") in {"reference_video", "motion_video"} else "reference_video"
                item: dict = {"role": ref_role, "url": uploaded_url}
                dur = vref.get("duration")
                if ref_role == "reference_video" and isinstance(dur, (int, float)) and not isinstance(dur, bool) and dur > 0:
                    item["duration"] = round(float(dur), 2)
                media.append(item)
        if media:
            payload["media"] = media

        req_id = re.sub(r"[^a-zA-Z0-9_-]", "-", (request_id or ""))[:100]
        if len(req_id) < 8:
            raise Rejected("缺少有效的任务幂等编号，未创建视频生成任务")

        try:
            response = await self.client.post(
                f"{self.settings.api_base}/v1/videos/requests/{req_id}",
                headers=self.headers,
                json=payload,
                timeout=httpx.Timeout(120, connect=15),
                follow_redirects=False,
            )
            if response.status_code == 402:
                detail = _safe_error_detail(response)
                raise Rejected(f"上游返回 HTTP 402（{detail or '账户或上游渠道额度受限'}），未创建视频生成任务")
            if response.status_code == 409:
                try:
                    err = response.json().get("error") or {}
                    if err.get("code") == "submission_unconfirmed" and isinstance(err.get("data"), dict):
                        tid = err["data"].get("task_id")
                        if isinstance(tid, str) and tid:
                            return tid
                except Exception:
                    pass
                detail = _safe_error_detail(response)
                raise Rejected(f"上游拒绝创建任务（HTTP 409）" + (f"：{detail}" if detail else ""))
            if response.status_code in {400, 401, 403, 404, 405, 413, 415, 422}:
                detail = _safe_error_detail(response)
                raise Rejected(f"上游拒绝创建任务（HTTP {response.status_code}）" + (f"：{detail}" if detail else "，请检查模型参数与规格"))
            if response.status_code in {408, 429, 500, 502, 503, 504}:
                # Idempotent request_id submitted: resume via receipt endpoint instead of resubmitting.
                return f"req:{req_id}"
            response.raise_for_status()
            receipt = response.json()
            state = receipt.get("state")
            if state == "rejected":
                err = receipt.get("error")
                msg = err.get("message") if isinstance(err, dict) else None
                raise Rejected(f"上游拒绝受理：{msg}" if isinstance(msg, str) and msg.strip() else "上游拒绝受理本次视频任务")
            remote_id = receipt.get("remote_id") or (receipt.get("id") if state == "pending_confirmation" else None)
            if isinstance(remote_id, str) and remote_id and re.fullmatch(r"[a-zA-Z0-9_.:-]+", remote_id):
                return remote_id
            return f"req:{req_id}"
        except Rejected:
            raise
        except (httpx.TransportError, TimeoutError):
            # Connection drop or timeout after sending to idempotent endpoint: poll the receipt.
            return f"req:{req_id}"
        except Exception as exc:
            raise SubmissionUnknown("创建结果未能确认，已停止自动重提。请核对原回执或 task_id 后恢复查询。") from exc

    async def _submit_legacy_h3(self, snapshot):
        payload = {**snapshot["payload"]}
        references = snapshot.get("references") or []
        video_references = snapshot.get("videoReferences") or []
        if len(references) > 9:
            raise Rejected("单个镜头最多引用 9 张参考图")
        if len(video_references) > 3:
            raise Rejected("MiniMax-H3 单个镜头最多引用 3 段参考视频")
        if len(references) + len(video_references) > 12:
            raise Rejected("MiniMax-H3 单个镜头参考图片和视频总数不能超过 12 个")
        content = [item for item in payload.get("content", []) if item.get("type") == "text"]
        if references:
            images_dir = self.settings.directory / "images"
            local_files: list[tuple[str, Path]] = []
            for ref in references:
                image_id = ref.get("id")
                if not isinstance(image_id, str) or not re.fullmatch(r"[a-f0-9]{64}", image_id):
                    raise Rejected("参考图标识无效，未创建视频生成任务")
                path = images_dir / f"{image_id}.png"
                if not path.is_file():
                    raise Rejected("参考图本地文件缺失，请重新上传后再生成")
                local_files.append((image_id, path))
            for image_id, path in local_files:
                uploaded_url = await self.upload_image(path, f"{image_id[:12]}.png")
                content.append({"type": "image_url", "role": "reference_image", "image_url": {"url": uploaded_url}})
        if video_references:
            videos_dir = self.settings.directory / "videos"
            local_videos: list[tuple[dict, str, Path, str, str]] = []
            for vref in video_references:
                video_id = vref.get("id")
                ext = vref.get("ext") if vref.get("ext") in {".mp4", ".mov"} else ".mp4"
                mime = vref.get("mime") if vref.get("mime") in {"video/mp4", "video/quicktime"} else ("video/quicktime" if ext == ".mov" else "video/mp4")
                if not isinstance(video_id, str) or not re.fullmatch(r"[a-f0-9]{64}", video_id):
                    raise Rejected("参考视频标识无效，未创建视频生成任务")
                path = videos_dir / f"{video_id}{ext}"
                if not path.is_file():
                    raise Rejected("参考视频本地文件缺失，请重新上传后再生成")
                local_videos.append((vref, video_id, path, ext, mime))
            any_keep_audio = False
            for vref, video_id, path, ext, mime in local_videos:
                uploaded_url = await self.upload_media_v2(path, f"{video_id[:12]}{ext}", mime=mime, label="参考视频")
                keep_audio = bool(vref.get("keepAudio", False))
                any_keep_audio = any_keep_audio or keep_audio
                content.append({
                    "type": "video_url",
                    "role": "reference_video",
                    "video_url": {"url": uploaded_url},
                    "has_audio": keep_audio,
                })
            if not any_keep_audio:
                payload["use_original_audio"] = False
        if references or video_references:
            payload["content"] = content
        try:
            response = await self.client.post(f"{self.settings.api_base}/v2/video_generation", headers=self.headers,
                                              json=payload, timeout=httpx.Timeout(300, connect=15), follow_redirects=False)
            if response.status_code == 402:
                detail = _safe_error_detail(response)
                raise Rejected(f"上游返回 HTTP 402（{detail or '账户或上游渠道额度受限'}），未创建视频生成任务")
            if response.status_code in {400, 401, 403, 404, 405, 413, 422}:
                detail = _safe_error_detail(response)
                raise Rejected(f"上游拒绝创建任务（HTTP {response.status_code}）" + (f"：{detail}" if detail else "，请检查配置与参数"))
            response.raise_for_status()
            task_id = response.json().get("task_id")
            if not isinstance(task_id, str) or not task_id or len(task_id) > 200:
                raise ValueError("missing task_id")
            # Only safe characters can be used in the subsequent query path.
            if not re.fullmatch(r"[a-zA-Z0-9_.:-]+", task_id):
                raise ValueError("invalid task_id")
            return task_id
        except Rejected:
            raise
        except Exception as exc:
            # A timeout, 5xx, malformed response or redirect may follow a successful billed POST.
            raise SubmissionUnknown("创建结果未能确认，已停止自动重提。请在服务商后台核对 task_id 后恢复查询。") from exc

    async def query(self, task_id: str, protocol: str = "minimax_h3"):
        if protocol == "common" or task_id.startswith(("uv_", "req:")):
            return await self._query_common(task_id)
        return await self._query_legacy_h3(task_id)

    async def _query_common(self, task_id: str):
        if task_id.startswith("req:"):
            req_id = task_id[4:]
            response = await self.client.get(
                f"{self.settings.api_base}/v1/videos/requests/{req_id}",
                headers=self.headers,
                timeout=httpx.Timeout(30, connect=15),
                follow_redirects=False,
            )
            if response.status_code == 404:
                raise SubmissionUnknown("未查到对应回执（404），请确认账号与原单状态，不会自动重提。")
            response.raise_for_status()
            receipt = response.json()
            state = receipt.get("state")
            if state == "rejected":
                err = receipt.get("error")
                msg = err.get("message") if isinstance(err, dict) else None
                return {"status": "failed", "progress": None, "url": None, "error": msg or "上游拒绝本次任务"}
            remote_id = receipt.get("remote_id") or (receipt.get("id") if state == "pending_confirmation" else None)
            if isinstance(remote_id, str) and remote_id and re.fullmatch(r"[a-zA-Z0-9_.:-]+", remote_id):
                return {"status": "queued", "progress": 0, "url": None, "resolved_task_id": remote_id}
            return {"status": "queued", "progress": 0, "url": None}

        response = await self.client.get(
            f"{self.settings.api_base}/v1/videos/{task_id}",
            headers=self.headers,
            timeout=httpx.Timeout(60, connect=15),
            follow_redirects=False,
        )
        response.raise_for_status()
        task = response.json()
        status = task.get("status")
        if status not in {"pending_confirmation", "queued", "in_progress", "completed", "failed", "unknown"}:
            raise ValueError("未知上游状态")
        progress = task.get("progress")
        progress = max(0, min(100, progress)) if isinstance(progress, (int, float)) and not isinstance(progress, bool) and math.isfinite(progress) else None
        poll_after = task.get("poll_interval_seconds")
        poll_after = float(poll_after) if isinstance(poll_after, (int, float)) and not isinstance(poll_after, bool) and poll_after > 0 else None
        if status == "completed":
            url = task.get("video_url") or task.get("content_url") or ""
            if isinstance(url, str) and url.strip():
                return {"status": "succeeded", "progress": 100, "url": url.strip(), "send_auth": False, "poll_after": poll_after}
            # Completed but delivery URL not published yet: keep polling same task.
            return {"status": "running", "progress": 100, "url": None, "poll_after": poll_after}
        if status == "failed":
            err = task.get("error")
            msg = err.get("message") if isinstance(err, dict) else None
            cleaned = re.sub(r"https?://\S+|sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+", "[redacted]", str(msg).strip(), flags=re.I)[:160] if isinstance(msg, str) and msg.strip() else "上游任务已失败"
            return {"status": "failed", "progress": progress, "url": None, "error": cleaned}
        mapped = "queued" if status in {"pending_confirmation", "queued"} else "running"
        return {"status": mapped, "progress": progress, "url": None, "poll_after": poll_after}

    async def _query_legacy_h3(self, task_id):
        response = await self.client.get(f"{self.settings.api_base}/v2/query/video_generation/{task_id}",
                                         headers=self.headers, timeout=httpx.Timeout(60, connect=15), follow_redirects=False)
        response.raise_for_status()
        task = response.json()["task"]
        status = task["status"]
        if status not in {"pending", "queued", "processing", "running", "generating", "succeeded", "failed", "cancelled", "canceled"}:
            raise ValueError("未知上游状态")
        progress = task.get("progress")
        progress = max(0, min(100, progress)) if isinstance(progress, (int, float)) and not isinstance(progress, bool) and math.isfinite(progress) else None
        url = task.get("content", {}).get("url") if isinstance(task.get("content"), dict) else None
        if status == "succeeded" and not isinstance(url, str):
            raise ValueError("上游成功响应缺少视频地址")
        # Do not include untrusted upstream bodies (potential secrets) in user-facing errors.
        return {"status": status, "progress": progress, "url": url, "send_auth": True}

    async def check_download_url(self, url, allow_public_cdn: bool = False) -> bool:
        parsed = urlsplit(url)
        trusted_https = (
            parsed.scheme == "https"
            and parsed.hostname in self.settings.download_hosts
            and parsed.port in (None, 443)
            and not parsed.username
            and not parsed.password
            and not parsed.fragment
        )
        public_media = (
            allow_public_cdn
            and parsed.scheme in {"http", "https"}
            and bool(parsed.hostname)
            and not parsed.username
            and not parsed.password
            and not parsed.fragment
        )
        if not trusted_https and not public_media:
            raise ValueError("视频地址不在受信任的 HTTPS 下载域名内，请核对 VIDEO_DOWNLOAD_HOSTS")
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        addresses = await asyncio.to_thread(socket.getaddrinfo, parsed.hostname, port, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
            raise ValueError("拒绝向非公网视频地址发送鉴权信息" if trusted_https else "拒绝访问非公网视频地址")
        return trusted_https

    async def download(self, url: str, destination: Path, allow_public_cdn: bool = False, send_auth: bool = True):
        partial = destination.with_suffix(".part")
        try:
            for _ in range(4):
                use_auth = await self.check_download_url(url, allow_public_cdn=allow_public_cdn)
                req_headers = self.headers if (use_auth and send_auth) else {}
                async with self.client.stream("GET", url, headers=req_headers, timeout=httpx.Timeout(300, connect=30), follow_redirects=False) as response:
                    if response.status_code in {301, 302, 303, 307, 308}:
                        location = response.headers.get("location")
                        if not location:
                            raise ValueError("视频重定向缺少地址")
                        url = urljoin(url, location)
                        continue
                    response.raise_for_status()
                    if response.status_code != 200:
                        raise ValueError("视频下载未返回完整文件")
                    size, prefix = 0, b""
                    with partial.open("wb") as output:
                        async for chunk in response.aiter_bytes():
                            size += len(chunk)
                            if size > 1024 * 1024 * 1024:
                                raise ValueError("视频文件超过首版 1 GB 限制")
                            prefix = (prefix + chunk)[:32]
                            output.write(chunk)
                        output.flush()
                        os.fsync(output.fileno())
                    expected = response.headers.get("content-length")
                    if size < 12 or prefix[4:8] != b"ftyp" or (expected and not response.headers.get("content-encoding") and size != int(expected)):
                        raise ValueError("下载内容不是完整 MP4 文件")
                    partial.replace(destination)
                    return
            raise ValueError("视频下载重定向次数过多")
        finally:
            partial.unlink(missing_ok=True)


def render_demo(destination: Path, seed: int):
    """A clearly labelled local illustration clip, never represented as AI output."""
    from PIL import Image, ImageDraw
    import imageio_ffmpeg

    image = Image.new("RGB", (960, 540))
    draw = ImageDraw.Draw(image)
    palettes = [("#b8cec7", "#e3c787", "#466354"), ("#c1ccbc", "#e9d5a9", "#6c7951"), ("#d6b29b", "#f2cb8f", "#526158")]
    sky, sun, field = palettes[seed % 3]
    draw.rectangle((0, 0, 960, 540), fill=sky)
    draw.ellipse((580, 65, 760, 245), fill=sun)
    draw.polygon([(0, 330), (240, 230), (490, 350), (730, 260), (960, 315), (960, 540), (0, 540)], fill=field)
    for i in range(35):
        x, y = (i * 137 + seed * 19) % 960, 370 + (i * 41) % 160
        draw.line((x, y, x - 6, y + 45), fill="#314c38", width=3)
        draw.ellipse((x - 10, y - 10, x + 10, y + 10), fill="#d7b052")
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill="#604d32")
    draw.rectangle((22, 22, 320, 52), fill="#20372d")
    draw.text((32, 30), "SHOTWEAVE / LOCAL DEMO - NOT AI VIDEO", fill="#f2ead2")
    png, poster, partial = destination.with_suffix(".part.png"), destination.with_suffix(".png"), destination.with_suffix(".part.mp4")
    try:
        image.save(png)
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-y", "-loglevel", "error", "-loop", "1", "-i", str(png),
                        "-t", "5", "-vf", "fade=t=in:st=0:d=0.5,fade=t=out:st=4.5:d=0.5", "-c:v", "libx264", "-preset", "ultrafast",
                        "-pix_fmt", "yuv420p", "-r", "24", "-movflags", "+faststart", str(partial)], check=True, timeout=45, capture_output=True,
                       creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        partial.replace(destination)
        png.replace(poster)
    finally:
        png.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)
