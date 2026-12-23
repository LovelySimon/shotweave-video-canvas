import asyncio
import hashlib
import json
import socket

import httpx
from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import create_app
from backend.provider import Provider
from backend.worker import Worker
from backend.tests.test_images import upload, with_images
from backend.tests.test_p0 import graph, request_id


def test_models_endpoint_fetches_caches_and_refreshes_live_catalog(tmp_path):
    calls = []

    def handler(request: httpx.Request):
        calls.append(request.url.path)
        assert request.headers.get("authorization") == "Bearer secret-key-123"
        if request.url.path == "/v1/videos/models":
            return httpx.Response(200, json={
                "data": [
                    {
                        "id": "seedance-2.6-official-a",
                        "resolutions": ["720p", "1080p", "4k"],
                        "durations": [4, 5, 10, 30],
                        "aspect_ratios": ["16:9", "9:16", "1:1"],
                        "generate_audio": [True, False],
                        "media": {"reference_image": {"min": 0, "max": 30}},
                        "rules": ["必须显式设置duration和resolution"],
                        "text_to_video": True,
                    },
                    {
                        "id": "kling-4.5-preview-official-a",
                        "resolutions": ["480p", "1080p"],
                        "durations": [4, 10, 45],
                        "aspect_ratios": ["16:9", "9:16"],
                        "generate_audio": [True, False],
                        "draft": {"resolution": "480p", "upgrade_resolution": "1080p", "valid_days": 7, "max_upgrades": 1},
                        "rules": ["支持样片转正"],
                    },
                ]
            })
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={
                "data": [
                    {"id": "seedance-2.6-official-a"},
                    {"id": "extra-video-model"},
                ]
            })
        return httpx.Response(404)

    settings = Settings(directory=tmp_path, mode="live", api_key="secret-key-123", worker_enabled=False)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        resp = client.get("/api/models")
        assert resp.status_code == 200
        assert "secret-key-123" not in resp.text
        data = resp.json()
        assert data["source"] == "live"
        ids = [m["model"] for m in data["models"]]
        assert ids == ["seedance-2.6-official-a", "kling-4.5-preview-official-a", "extra-video-model"]
        sd = data["models"][0]
        assert sd["protocol"] == "common"
        assert sd["resolutions"] == ["720p", "1080p", "4k"]
        assert sd["durations"] == [4, 5, 10, 30]
        assert sd["maxReferenceImages"] == 30
        assert sd["pricing"]["unit"] == "second"
        assert sd["pricing"]["tiers"]["720p"]["standard"] == 0.55
        assert sd["pricing"]["tiers"]["1080p"]["standard"] == 1.60
        assert sd["pricing"]["tiers"]["4k"]["standard"] == 3.00
        assert data["models"][1]["draft"] is True
        assert data["models"][1]["pricing"]["tiers"]["480p"]["standard"] == 0.28

        # Cached on second call without refresh=1
        first_count = len(calls)
        assert client.get("/api/models").status_code == 200
        assert len(calls) == first_count

        # Forced refresh queries upstream again
        assert client.get("/api/models?refresh=1").status_code == 200
        assert len(calls) == first_count + 2

        # /api/config reflects cached live models
        cfg = client.get("/api/config").json()
        assert cfg["modelsSource"] == "live"
        assert [m["model"] for m in cfg["modelOptions"]] == ids


def test_common_video_chunked_upload_idempotent_submit_receipt_and_keyless_download(tmp_path, monkeypatch):
    fake_mp4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64
    monkeypatch.setattr(socket, "getaddrinfo", lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))])

    seen = {"uploads_init": 0, "uploads_put": 0, "submit_reqs": [], "receipt_gets": 0, "video_gets": 0, "download_auth": []}

    def handler(request: httpx.Request):
        path = request.url.path
        if str(request.url).startswith("https://cdn.example.com/"):
            seen["download_auth"].append(request.headers.get("authorization"))
            return httpx.Response(200, content=fake_mp4, headers={"content-length": str(len(fake_mp4))})
        assert request.headers.get("authorization") == "Bearer secret-key-123"
        if path == "/v1/videos/models":
            return httpx.Response(200, json={"data": [{
                "id": "seedance-2.6-official-a",
                "resolutions": ["720p", "1080p", "4k"],
                "durations": [4, 5, 10, 20, 30],
                "aspect_ratios": ["16:9", "9:16"],
                "media": {"reference_image": {"min": 0, "max": 30}},
            }]})
        if path == "/v1/models":
            return httpx.Response(200, json={"data": []})
        if path == "/v1/video-uploads" and request.method == "POST":
            seen["uploads_init"] += 1
            meta = json.loads(request.content)
            assert set(meta.keys()) == {"sha256", "bytes", "mime"}
            return httpx.Response(200, json={"id": f"vu_{seen['uploads_init']}", "offset": 0, "chunk_bytes": 4194304})
        if path.startswith("/v1/video-uploads/") and request.method == "PUT":
            seen["uploads_put"] += 1
            assert request.headers.get("content-type") == "application/octet-stream"
            return httpx.Response(200, json={
                "id": f"vu_{seen['uploads_put']}",
                "offset": len(request.content),
                "chunk_bytes": 4194304,
                "url": f"https://assets.example.com/ref-{seen['uploads_put']}.png",
            })
        if path.startswith("/v1/videos/requests/") and request.method == "POST":
            seen["submit_reqs"].append((path, json.loads(request.content)))
            # Simulate initial dispatching state without remote_id
            return httpx.Response(202, json={"request_id": path.rsplit("/", 1)[-1], "state": "dispatching", "remote_id": ""})
        if path.startswith("/v1/videos/requests/") and request.method == "GET":
            seen["receipt_gets"] += 1
            return httpx.Response(200, json={"request_id": path.rsplit("/", 1)[-1], "state": "accepted", "remote_id": "uv_common_001"})
        if path == "/v1/videos/uv_common_001" and request.method == "GET":
            seen["video_gets"] += 1
            if seen["video_gets"] == 1:
                # Completed but video_url not yet published
                return httpx.Response(200, json={"id": "uv_common_001", "status": "completed", "progress": 100, "video_url": "", "delivery_error": "proxy_publication_pending"})
            return httpx.Response(200, json={"id": "uv_common_001", "status": "completed", "progress": 100, "video_url": "https://cdn.example.com/final.mp4"})
        return httpx.Response(404)

    settings = Settings(directory=tmp_path, mode="live", api_key="secret-key-123", worker_enabled=False, poll_seconds=1)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        assert client.get("/api/models").status_code == 200
        person, room = upload(client), upload(client, "blue")
        g = with_images(person, room)
        g["nodes"][0]["model"] = "seedance-2.6-official-a"
        g["nodes"][0]["resolution"] = "1080p"
        g["nodes"][0]["duration"] = 20
        g["nodes"][0]["aspectRatio"] = "9:16"
        project = client.post("/api/projects", json={"requestId": request_id(), "graph": g}).json()
        run = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 1, "sceneIds": ["s1"]}).json()[0]
        assert run["snapshot"]["protocol"] == "common"
        assert run["snapshot"]["referenceTransport"] == "video_uploads_chunked"
        assert run["snapshot"]["payload"] == {
            "model": "seedance-2.6-official-a",
            "prompt": run["snapshot"]["finalPrompt"],
            "duration": 20,
            "resolution": "1080p",
            "aspect_ratio": "9:16",
        }

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as remote:
                worker = Worker(app.state.store, settings, Provider(settings, remote))
                # Step 1: upload 2 images chunked + submit idempotently -> dispatching (req:...)
                await worker.step(run["id"])
                app.state.store.update_run(run["id"], next_at=0)
                # Step 2: query receipt -> resolves remote_id uv_common_001
                await worker.step(run["id"])
                app.state.store.update_run(run["id"], next_at=0)
                # Step 3: query video -> completed with empty url (stays generating)
                await worker.step(run["id"])
                app.state.store.update_run(run["id"], next_at=0)
                # Step 4: query video -> completed with video_url -> download_pending
                await worker.step(run["id"])
                # Step 5: download without Authorization header -> saved
                await worker.step(run["id"])

        asyncio.run(exercise())

        assert seen["uploads_init"] == 2
        assert seen["uploads_put"] == 2
        assert len(seen["submit_reqs"]) == 1
        req_path, req_body = seen["submit_reqs"][0]
        assert req_path == f"/v1/videos/requests/{run['id']}"
        assert req_body["media"] == [
            {"role": "reference_image", "url": "https://assets.example.com/ref-1.png"},
            {"role": "reference_image", "url": "https://assets.example.com/ref-2.png"},
        ]
        assert seen["receipt_gets"] == 1
        assert seen["video_gets"] == 2
        # Critical security rule: never send API Key to video_url!
        assert seen["download_auth"] == [None]

        final_run = client.get("/api/runs", params={"projectId": project["id"]}).json()[0]
        assert final_run["status"] == "saved"
        assert final_run["taskId"] == "uv_common_001"


def test_kling_first_last_frame_only_model_maps_roles_and_enforces_limit(tmp_path):
    submitted = []

    def handler(request: httpx.Request):
        if request.url.path == "/v1/videos/models":
            return httpx.Response(200, json={"data": [{
                "id": "kling-4.5-preview-official-a",
                "resolutions": ["480p", "1080p"],
                "durations": [4, 5, 10, 45],
                "aspect_ratios": ["16:9", "9:16"],
                "media": {"first_frame": True, "last_frame": True, "last_frame_alone": False},
            }]})
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": []})
        if request.url.path == "/v1/video-uploads" and request.method == "POST":
            return httpx.Response(200, json={"id": "vu_k", "offset": 0, "chunk_bytes": 4194304})
        if request.url.path.startswith("/v1/video-uploads/") and request.method == "PUT":
            return httpx.Response(200, json={"id": "vu_k", "offset": len(request.content), "chunk_bytes": 4194304, "url": f"https://assets.example.com/k{len(submitted)}.png"})
        if request.url.path.startswith("/v1/videos/requests/") and request.method == "POST":
            submitted.append(json.loads(request.content))
            return httpx.Response(200, json={"request_id": "r1", "state": "accepted", "remote_id": "uv_kling_1"})
        return httpx.Response(404)

    settings = Settings(directory=tmp_path, mode="live", api_key="secret-key-123", worker_enabled=False, poll_seconds=1)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        catalog = client.get("/api/models").json()
        assert catalog["models"][0]["imageInputMode"] == "first_last_frame"
        assert catalog["models"][0]["maxReferenceImages"] == 2

        img1, img2, img3 = upload(client, "red"), upload(client, "blue"), upload(client, "green")
        g = with_images(img1, img2)
        g["nodes"][0]["model"] = "kling-4.5-preview-official-a"
        g["nodes"][0]["resolution"] = "480p"
        g["nodes"][0]["duration"] = 5
        project = client.post("/api/projects", json={"requestId": request_id(), "graph": g}).json()
        run = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 1, "sceneIds": ["s1"]}).json()[0]
        assert run["snapshot"]["imageInputMode"] == "first_last_frame"

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as remote:
                worker = Worker(app.state.store, settings, Provider(settings, remote))
                await worker.step(run["id"])

        asyncio.run(exercise())
        assert len(submitted) == 1
        assert [m["role"] for m in submitted[0]["media"]] == ["first_frame", "last_frame"]

        # Reject 3 images upfront on first_last_frame model
        g["nodes"].append({"id": "extra", "kind": "image", "title": "第三张", "prompt": "", "imageId": img3["id"], "imageRole": "style", "x": 800, "y": -200})
        g["edges"].append({"id": "extra-ref", "source": "extra", "target": "s1", "kind": "image", "order": 3})
        save = client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1, "graph": g})
        assert save.status_code == 200
        too_many = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 2, "sceneIds": ["s1"]})
        assert too_many.status_code == 422 and "首帧/尾帧" in too_many.text


def test_extract_last_frame_from_saved_video_and_submit_as_first_frame(tmp_path):
    from backend.provider import render_demo

    submitted = []

    def handler(request: httpx.Request):
        if request.url.path == "/v1/videos/models":
            return httpx.Response(200, json={"data": [{
                "id": "seedance-2.6-official-a",
                "resolutions": ["720p", "1080p", "4k"],
                "durations": [4, 5, 10, 30],
                "aspect_ratios": ["16:9", "9:16"],
                "media": {"first_frame": True, "last_frame": True, "reference_image": {"min": 0, "max": 30}},
            }]})
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": []})
        if request.url.path == "/v1/video-uploads" and request.method == "POST":
            return httpx.Response(200, json={"id": "vu_lf", "offset": 0, "chunk_bytes": 4194304})
        if request.url.path.startswith("/v1/video-uploads/") and request.method == "PUT":
            return httpx.Response(200, json={"id": "vu_lf", "offset": len(request.content), "chunk_bytes": 4194304, "url": "https://assets.example.com/last-frame.png"})
        if request.url.path.startswith("/v1/videos/requests/") and request.method == "POST":
            submitted.append(json.loads(request.content))
            return httpx.Response(200, json={"request_id": "r-lf", "state": "accepted", "remote_id": "uv_lf_1"})
        return httpx.Response(404)

    settings = Settings(directory=tmp_path, mode="live", api_key="secret-key-123", worker_enabled=False, poll_seconds=1)
    app = create_app(settings, transport=httpx.MockTransport(handler))
    with TestClient(app) as client:
        assert client.get("/api/models").status_code == 200
        project = client.post("/api/projects", json={"requestId": request_id(), "graph": graph()}).json()
        run1 = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 1, "sceneIds": ["s1"]}).json()[0]
        # Render a real MP4 into assets and mark run1 saved
        render_demo(app.state.store.assets / f"{run1['id']}.mp4", seed=3)
        app.state.store.update_run(run1["id"], status="saved")

        # Extract last frame idempotently
        req_id = request_id()
        resp1 = client.post(f"/api/runs/{run1['id']}/last-frame", json={"requestId": req_id})
        assert resp1.status_code == 200, resp1.text
        img = resp1.json()
        assert img["width"] == 960 and img["height"] == 540 and img["bytes"] > 1000
        assert client.post(f"/api/runs/{run1['id']}/last-frame", json={"requestId": req_id}).json() == img
        png_resp = client.get(img["url"])
        assert png_resp.status_code == 200 and png_resp.headers["content-type"] == "image/png"

        # Wire extracted last frame into s2 as first_frame and submit via common protocol
        g = project["graph"]
        g["nodes"][1]["model"] = "seedance-2.6-official-a"
        g["nodes"][1]["resolution"] = "720p"
        g["nodes"][1]["duration"] = 5
        g["nodes"].append({"id": "lf1", "kind": "image", "title": "镜头一 · 尾帧", "prompt": "延续画面", "imageId": img["id"], "imageRole": "first_frame", "x": 200, "y": -200})
        g["edges"].append({"id": "e_lf1", "source": "lf1", "target": "s2", "kind": "image", "order": 0})
        save = client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1, "graph": g})
        assert save.status_code == 200, save.text
        run2 = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 2, "sceneIds": ["s2"]}).json()[0]

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as remote:
                worker = Worker(app.state.store, settings, Provider(settings, remote))
                await worker.step(run2["id"])

        asyncio.run(exercise())
        assert len(submitted) == 1
        assert submitted[0]["media"] == [{"role": "first_frame", "url": "https://assets.example.com/last-frame.png"}]

        # Reject mixing first_frame with character reference_image
        extra = upload(client, "red")
        g["nodes"].append({"id": "char1", "kind": "image", "title": "人物", "prompt": "", "imageId": extra["id"], "imageRole": "character", "x": 500, "y": -200})
        g["edges"].append({"id": "e_char1", "source": "char1", "target": "s2", "kind": "image", "order": 1})
        save2 = client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 2, "graph": g})
        assert save2.status_code == 200
        mixed = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 3, "sceneIds": ["s2"]})
        assert mixed.status_code == 422 and "混用" in mixed.text


