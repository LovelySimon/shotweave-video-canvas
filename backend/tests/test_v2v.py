import asyncio
import hashlib
import json
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import create_app
from backend.provider import render_demo
from backend.tests.test_p0 import graph, request_id


def sample_mp4_bytes(tmp_path: Path, seed: int = 42) -> bytes:
    path = tmp_path / f"sample-{seed}.mp4"
    render_demo(path, seed)
    return path.read_bytes()


def upload_video(client: TestClient, data: bytes, req_id: str | None = None, content_type: str = "video/mp4"):
    rid = req_id or request_id()
    return client.post(
        "/api/videos",
        content=data,
        headers={"Content-Type": content_type, "X-Request-Id": rid},
    )


def with_video(video_id: str, *, model: str = "minimax-h3-2K", resolution: str = "2K", duration: int = 5,
               role: str = "reference_video", keep_audio: bool = False, video_duration: float = 5.0):
    g = graph()
    g["nodes"][0]["model"] = model
    g["nodes"][0]["resolution"] = resolution
    g["nodes"][0]["duration"] = duration
    g["nodes"].append({
        "id": "v1",
        "kind": "video",
        "title": "Blender 白模运镜",
        "prompt": "严格沿用 Video 1 的推拉运镜与空间透视，替换为赛博雨夜质感",
        "x": 0,
        "y": -240,
        "videoId": video_id,
        "videoRole": role,
        "videoDuration": video_duration,
        "keepAudio": keep_audio,
    })
    g["edges"].append({
        "id": "ev1",
        "source": "v1",
        "target": "s1",
        "kind": "video",
        "order": 0,
    })
    return g


def test_video_upload_idempotency_serve_and_validation(tmp_path):
    mp4 = sample_mp4_bytes(tmp_path, 11)
    settings = Settings(directory=tmp_path / "data", mode="demo", worker_enabled=False)
    app = create_app(settings)
    with TestClient(app) as client:
        cfg = client.get("/api/config").json()
        assert cfg["referenceVideos"]["liveReady"] is True
        assert cfg["referenceVideos"]["maxCount"] == 3

        # Unsupported content type rejected
        bad_mime = upload_video(client, mp4, content_type="image/png")
        assert bad_mime.status_code == 415

        # Invalid bytes rejected
        bad_bytes = upload_video(client, b"not-a-valid-mp4-stream")
        assert bad_bytes.status_code == 422

        # Valid MP4 upload + idempotent replay
        rid = request_id()
        first = upload_video(client, mp4, req_id=rid)
        assert first.status_code == 200
        meta = first.json()
        assert meta["id"] == hashlib.sha256(mp4).hexdigest()
        assert meta["mime"] == "video/mp4"
        assert meta["ext"] == ".mp4"
        assert meta["width"] >= 64 and meta["height"] >= 64
        assert 1.0 <= meta["duration"] <= 10.0

        replay = upload_video(client, mp4, req_id=rid)
        assert replay.status_code == 200
        assert replay.json() == meta

        # Same requestId with different content -> 409 conflict
        mp4_other = sample_mp4_bytes(tmp_path, 99)
        conflict = upload_video(client, mp4_other, req_id=rid)
        assert conflict.status_code == 409

        # Serve video and poster
        vid_resp = client.get(meta["url"])
        assert vid_resp.status_code == 200
        assert vid_resp.headers["content-type"].startswith("video/mp4")
        assert vid_resp.content == mp4

        poster_resp = client.get(meta["posterUrl"])
        assert poster_resp.status_code == 200
        assert poster_resp.headers["content-type"].startswith("image/png")
        assert poster_resp.content.startswith(b"\x89PNG\r\n\x1a\n")


def test_v2v_submit_common_protocol_uploads_chunked_and_sends_reference_video(tmp_path):
    mp4 = sample_mp4_bytes(tmp_path, 21)
    submitted_payloads = []
    upload_metas = []

    def handler(request: httpx.Request):
        if request.url.path == "/v1/videos/models":
            return httpx.Response(200, json={
                "data": [
                    {
                        "id": "seedance-2.6-official-a",
                        "resolutions": ["720p", "1080p"],
                        "durations": [5, 10],
                        "aspect_ratios": ["16:9", "9:16"],
                        "media": {
                            "reference_image": {"min": 0, "max": 9},
                            "reference_video": {"min": 0, "max": 3},
                        },
                    },
                    {
                        "id": "kling-no-v2v",
                        "resolutions": ["1080p"],
                        "durations": [5],
                        "aspect_ratios": ["16:9"],
                        "media": {"first_frame": {"min": 0, "max": 1}},
                    },
                ]
            })
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": []})
        if request.url.path == "/v1/video-uploads" and request.method == "POST":
            meta = json.loads(request.content)
            upload_metas.append(meta)
            return httpx.Response(200, json={"id": "up_vid_1", "offset": 0, "chunk_bytes": len(mp4)})
        if request.url.path == "/v1/video-uploads/up_vid_1/0" and request.method == "PUT":
            assert request.content == mp4
            return httpx.Response(200, json={"url": "https://cdn.huanling.icu/signed-greybox.mp4?sig=ok"})
        if request.url.path.startswith("/v1/videos/requests/") and request.method == "POST":
            submitted_payloads.append(json.loads(request.content))
            return httpx.Response(200, json={"state": "accepted", "remote_id": "uv_v2v_123"})
        return httpx.Response(404)

    settings = Settings(directory=tmp_path / "data", mode="live", api_key="test-key", worker_enabled=False)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        models_resp = client.get("/api/models")
        assert models_resp.status_code == 200
        models_by_id = {m["model"]: m for m in models_resp.json()["models"]}
        assert models_by_id["seedance-2.6-official-a"]["supportsReferenceVideo"] is True
        assert models_by_id["seedance-2.6-official-a"]["maxReferenceVideos"] == 3
        assert models_by_id["kling-no-v2v"]["supportsReferenceVideo"] is False

        vmeta = upload_video(client, mp4).json()

        # Unsupported model rejects V2V cleanly with 422
        bad_proj = client.post("/api/projects", json={
            "requestId": request_id(),
            "graph": with_video(vmeta["id"], model="kling-no-v2v", resolution="1080p", video_duration=vmeta["duration"]),
        }).json()
        bad_gen = client.post("/api/runs", json={
            "requestId": request_id(), "projectId": bad_proj["id"], "revision": bad_proj["revision"], "sceneIds": ["s1"],
        })
        assert bad_gen.status_code == 422
        assert "不支持参考视频" in bad_gen.json()["detail"]

        # Supported common model accepts and submits reference_video
        proj = client.post("/api/projects", json={
            "requestId": request_id(),
            "graph": with_video(vmeta["id"], model="seedance-2.6-official-a", resolution="720p", video_duration=vmeta["duration"]),
        }).json()
        gen = client.post("/api/runs", json={
            "requestId": request_id(), "projectId": proj["id"], "revision": proj["revision"], "sceneIds": ["s1"],
        })
        assert gen.status_code == 200
        run = gen.json()[0]
        assert "[Video 1 / 参考视频 1 · 参考视频：Blender 白模运镜]" in run["snapshot"]["finalPrompt"]
        assert len(run["snapshot"]["videoReferences"]) == 1
        assert run["snapshot"]["referenceTransport"] == "video_uploads_chunked"

        asyncio.run(app.state.worker.step(run["id"]))
        assert len(upload_metas) == 1
        assert upload_metas[0]["mime"] == "video/mp4"
        assert upload_metas[0]["bytes"] == len(mp4)
        assert len(submitted_payloads) == 1
        payload = submitted_payloads[0]
        assert payload["model"] == "seedance-2.6-official-a"
        assert payload["media"] == [{
            "role": "reference_video",
            "url": "https://cdn.huanling.icu/signed-greybox.mp4?sig=ok",
            "duration": vmeta["duration"],
        }]
        updated = client.get(f"/api/runs?projectId={proj['id']}").json()[0]
        assert updated["taskId"] == "uv_v2v_123"
        assert updated["status"] == "generating"


def test_v2v_submit_legacy_minimax_h3_sends_video_url_and_audio_flag(tmp_path):
    mp4 = sample_mp4_bytes(tmp_path, 33)
    h3_payloads = []

    def handler(request: httpx.Request):
        if request.url.path == "/v2/video_uploads" and request.method == "POST":
            assert b"video/mp4" in request.content
            return httpx.Response(200, json={"url": "https://cdn.huanling.icu/h3-greybox.mp4?sig=h3"})
        if request.url.path == "/v2/video_generation" and request.method == "POST":
            h3_payloads.append(json.loads(request.content))
            return httpx.Response(200, json={"task_id": "h3_v2v_task_01"})
        return httpx.Response(404)

    settings = Settings(directory=tmp_path / "data", mode="live", api_key="test-key", worker_enabled=False)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        vmeta = upload_video(client, mp4).json()
        proj = client.post("/api/projects", json={
            "requestId": request_id(),
            "graph": with_video(vmeta["id"], model="minimax-h3-2K", resolution="2K", duration=5, keep_audio=False, video_duration=vmeta["duration"]),
        }).json()
        gen = client.post("/api/runs", json={
            "requestId": request_id(), "projectId": proj["id"], "revision": proj["revision"], "sceneIds": ["s1"],
        })
        assert gen.status_code == 200
        run = gen.json()[0]
        assert run["snapshot"]["referenceTransport"] == "video_uploads"

        asyncio.run(app.state.worker.step(run["id"]))
        assert len(h3_payloads) == 1
        payload = h3_payloads[0]
        assert payload["model"] == "minimax-h3-2K"
        assert payload["use_original_audio"] is False
        video_items = [item for item in payload["content"] if item["type"] == "video_url"]
        assert video_items == [{
            "type": "video_url",
            "role": "reference_video",
            "video_url": {"url": "https://cdn.huanling.icu/h3-greybox.mp4?sig=h3"},
            "has_audio": False,
        }]


def test_promote_archived_run_and_project_delete_cleans_unreferenced_videos(tmp_path):
    mp4 = sample_mp4_bytes(tmp_path, 77)
    settings = Settings(directory=tmp_path / "data", mode="demo", worker_enabled=False)
    app = create_app(settings)
    with TestClient(app) as client:
        vmeta = upload_video(client, mp4).json()
        proj1 = client.post("/api/projects", json={
            "requestId": request_id(),
            "graph": with_video(vmeta["id"], video_duration=vmeta["duration"]),
        }).json()
        # Generate & finish a demo run, then promote it as reference video
        run = client.post("/api/runs", json={
            "requestId": request_id(), "projectId": proj1["id"], "revision": proj1["revision"], "sceneIds": ["s1"],
        }).json()[0]
        # Advance demo run to saved
        app.state.store.update_run(run["id"], status="download_pending", next_at=0)
        asyncio.run(app.state.worker.step(run["id"]))
        promoted_rid = request_id()
        promoted = client.post(f"/api/runs/{run['id']}/as-reference-video", json={"requestId": promoted_rid})
        assert promoted.status_code == 200
        promoted_meta = promoted.json()
        assert promoted_meta["mime"] == "video/mp4"
        assert client.post(f"/api/runs/{run['id']}/as-reference-video", json={"requestId": promoted_rid}).json() == promoted_meta

        # Delete project -> vmeta is no longer referenced anywhere and should be cleaned up
        deleted = client.request("DELETE", f"/api/projects/{proj1['id']}", json={
            "requestId": request_id(), "revision": proj1["revision"],
        })
        assert deleted.status_code == 200
        assert deleted.json()["removed"]["videos"] == 1
        assert client.get(vmeta["url"]).status_code == 404
        assert not (app.state.store.videos / f"{vmeta['id']}.mp4").exists()
        assert not (app.state.store.videos / f"{vmeta['id']}.png").exists()
