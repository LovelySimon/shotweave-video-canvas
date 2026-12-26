import asyncio
import json
import socket
import time
import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import create_app
from backend.provider import Provider
from backend.worker import Worker


def request_id():
    return str(uuid.uuid4())


def graph():
    return {"title": "测试短片", "brief": "通用设定", "nodes": [
        {"id": "s1", "kind": "scene", "title": "镜头一", "prompt": "主体奔跑", "x": 0, "y": 0},
        {"id": "s2", "kind": "scene", "title": "镜头二", "prompt": "主体停下", "x": 400, "y": 0},
        {"id": "t1", "kind": "text", "title": "角色", "prompt": "金毛犬", "x": 0, "y": -200},
        {"id": "t2", "kind": "text", "title": "风格", "prompt": "电影光线", "x": 400, "y": -200},
        {"id": "note", "kind": "note", "title": "笔记", "prompt": "不许提交的笔记", "x": 0, "y": -500}],
        "edges": [{"id": "e1", "source": "t1", "target": "s1", "kind": "text", "order": 1},
                  {"id": "e2", "source": "t2", "target": "s1", "kind": "text", "order": 0},
                  {"id": "e3", "source": "s1", "target": "s2", "kind": "sequence", "order": 0}],
        "viewport": {"x": 20, "y": 30, "zoom": 0.8}, "selectedVersions": {}, "sequenceStart": "s1"}


@pytest.fixture
def app(tmp_path):
    return create_app(Settings(directory=tmp_path, mode="live", api_key="test-secret-never-public", worker_enabled=False, poll_seconds=1))


def create(client):
    response = client.post("/api/projects", json={"requestId": request_id(), "graph": graph()})
    assert response.status_code == 200
    return response.json()


def generate(client, project, scene_ids=None, request=None):
    response = client.post("/api/runs", json={"requestId": request or request_id(), "projectId": project["id"], "revision": project["revision"], "sceneIds": scene_ids or ["s1"]})
    assert response.status_code == 200, response.text
    return response.json()


def test_request_id_replays_same_generation_and_rejects_changed_payload(app):
    with TestClient(app) as client:
        project = create(client)
        key = request_id()
        first = generate(client, project, request=key)
        assert generate(client, project, request=key) == first
        assert len(client.get("/api/runs", params={"projectId": project["id"]}).json()) == 1
        conflict = client.post("/api/runs", json={"requestId": key, "projectId": project["id"], "revision": 1, "sceneIds": ["s2"]})
        assert conflict.status_code == 409
        config = client.get("/api/config")
        assert "test-secret" not in config.text
        assert config.headers["x-shotweave-api"] == "1"


def test_snapshot_order_and_immutability_after_edit(app):
    with TestClient(app) as client:
        project = create(client)
        run = generate(client, project)[0]
        assert run["snapshot"]["finalPrompt"] == "通用设定\n\n电影光线\n\n金毛犬\n\n主体奔跑"
        project["graph"]["nodes"][0]["prompt"] = "修改后的新输入"
        response = client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "graph": project["graph"], "revision": 1})
        assert response.status_code == 200
        runs = client.get("/api/runs", params={"projectId": project["id"]}).json()
        assert len(runs) == 1 and runs[0]["snapshot"] == run["snapshot"]


def test_save_cas_idempotency_and_cycle_rejection(app):
    with TestClient(app) as client:
        project = create(client)
        body = {"requestId": request_id(), "graph": project["graph"], "revision": 1}
        first = client.put(f"/api/projects/{project['id']}", json=body)
        assert first.status_code == 200
        assert client.put(f"/api/projects/{project['id']}", json=body).json() == first.json()
        assert client.put(f"/api/projects/{project['id']}", json={**body, "requestId": request_id()}).status_code == 409
        invalid = graph()
        invalid["edges"].append({"id": "cycle", "source": "s2", "target": "s1", "kind": "sequence", "order": 0})
        assert client.post("/api/projects", json={"requestId": request_id(), "graph": invalid}).status_code == 422


def test_batch_is_atomic_and_version_cannot_reference_other_scene(app):
    with TestClient(app) as client:
        project = create(client)
        response = client.post("/api/runs", json={"requestId": request_id(), "projectId": project["id"], "revision": 1, "sceneIds": ["s1", "missing"]})
        assert response.status_code == 422
        assert client.get("/api/runs", params={"projectId": project["id"]}).json() == []
        run = generate(client, project)[0]
        app.state.store.update_run(run["id"], status="saved")
        project["graph"]["selectedVersions"] = {"s2": run["id"]}
        assert client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1, "graph": project["graph"]}).status_code == 422


def test_post_response_loss_never_resubmits_and_manual_task_recovery(app):
    calls = []
    def handler(request):
        calls.append(request.method)
        if request.method == "POST":
            raise httpx.ReadTimeout("lost response", request=request)
        return httpx.Response(200, json={"task": {"status": "running", "progress": 27}})

    with TestClient(app) as client:
        project = create(client)
        run = generate(client, project)[0]
        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, http))
                await worker.step(run["id"])
                await worker.step(run["id"])
                assert calls == ["POST"]
        asyncio.run(exercise())
        row = client.get("/api/runs", params={"projectId": project["id"]}).json()[0]
        assert row["status"] == "uncertain"
        assert client.post(f"/api/runs/{run['id']}/retry", json={"requestId": request_id()}).status_code == 409
        result = client.post(f"/api/runs/{run['id']}/recover", json={"requestId": request_id(), "taskId": "existing-task-123"})
        assert result.status_code == 200 and result.json()["taskId"] == "existing-task-123"


def test_query_and_download_failures_never_create_new_task(app, monkeypatch):
    calls, downloads = [], 0
    mp4 = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 40
    def handler(request):
        nonlocal downloads
        calls.append((request.method, request.url.path))
        assert request.headers.get("authorization") == "Bearer test-secret-never-public"
        if request.method == "POST":
            return httpx.Response(200, json={"task_id": "stable-task"})
        if "/query/" in request.url.path:
            return httpx.Response(200, json={"task": {"status": "succeeded", "content": {"url": "https://api.huanling.icu/video.mp4"}}})
        downloads += 1
        if downloads == 1:
            raise httpx.ReadTimeout("download lost", request=request)
        return httpx.Response(200, content=mp4)
    monkeypatch.setattr(socket, "getaddrinfo", lambda *args, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))])
    with TestClient(app) as client:
        project = create(client)
        run = generate(client, project)[0]
        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, http))
                await worker.step(run["id"])
                app.state.store.update_run(run["id"], next_at=0)
                await worker.step(run["id"])
                await worker.step(run["id"])
                assert app.state.store.read("SELECT status FROM runs WHERE id=?", (run["id"],))[0]["status"] == "download_wait"
                app.state.store.update_run(run["id"], next_at=0)
                await worker.step(run["id"])
        asyncio.run(exercise())
        assert [method for method, _ in calls].count("POST") == 1
        assert downloads == 2
        saved = client.get("/api/runs", params={"projectId": project["id"]}).json()[0]
        assert saved["status"] == "saved"
        assert "remote_url" not in saved
        response = client.get(saved["assetUrl"], headers={"Range": "bytes=0-11"})
        assert response.status_code == 206 and response.content == mp4[:12]


def test_query_failure_and_restart_recovery_are_non_destructive(app):
    def handler(request):
        assert request.method == "GET"
        return httpx.Response(503)
    with TestClient(app) as client:
        project = create(client)
        run = generate(client, project)[0]
        store = app.state.store
        store.update_run(run["id"], status="querying", task_id="known-task")
        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
                worker = Worker(store, app.state.settings, Provider(app.state.settings, http))
                worker.recover()
                await worker.step(run["id"])
                row = store.read("SELECT * FROM runs WHERE id=?", (run["id"],))[0]
                assert row["status"] == "poll_wait" and row["task_id"] == "known-task"
                store.update_run(run["id"], status="submitting", task_id=None)
                worker.recover()
                assert store.read("SELECT status FROM runs WHERE id=?", (run["id"],))[0]["status"] == "uncertain"
        asyncio.run(exercise())


def test_download_redirect_does_not_leak_bearer_token(app, tmp_path, monkeypatch):
    calls = []
    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(302, headers={"location": "https://untrusted.example/steal"})
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))])
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            provider = Provider(app.state.settings, client)
            with pytest.raises(ValueError, match="受信任"):
                await provider.download("https://api.huanling.icu/video", tmp_path / "test.mp4")
            assert len(calls) == 1
            monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))])
            with pytest.raises(ValueError, match="非公网"):
                await provider.download("https://api.huanling.icu/private", tmp_path / "test.mp4")
            assert len(calls) == 1
    asyncio.run(exercise())


def test_public_media_download_strips_auth_and_blocks_private_ips(app, tmp_path, monkeypatch):
    mp4 = b"\x00\x00\x00\x14ftypqt  " + b"\x00" * 40
    seen_headers = []
    def handler(request):
        seen_headers.append((str(request.url), request.headers.get("authorization")))
        if request.url.host == "api.huanling.icu":
            return httpx.Response(302, headers={"location": "http://183.136.133.18:4710/api/download?id=t1"})
        return httpx.Response(200, content=mp4)

    monkeypatch.setattr(socket, "getaddrinfo", lambda host, *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1" if host == "127.0.0.1" else "183.136.133.18", 4710))])
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            provider = Provider(app.state.settings, client)
            dest = tmp_path / "public.mp4"
            await provider.download("https://api.huanling.icu/v2/video_generation/t1/content", dest, allow_public_cdn=True)
            assert dest.read_bytes() == mp4
            assert seen_headers == [
                ("https://api.huanling.icu/v2/video_generation/t1/content", "Bearer test-secret-never-public"),
                ("http://183.136.133.18:4710/api/download?id=t1", None),
            ]
            with pytest.raises(ValueError, match="非公网"):
                await provider.download("http://127.0.0.1:4710/api/download?id=t1", tmp_path / "lan.mp4", allow_public_cdn=True)
    asyncio.run(exercise())


def test_local_origin_guard_and_deleting_scene_keeps_run(app):
    with TestClient(app) as client:
        assert client.post("/api/projects", json={"requestId": request_id(), "graph": graph()}, headers={"Origin": "https://evil.example"}).status_code == 403
        project = create(client)
        run = generate(client, project)[0]
        project["graph"]["nodes"] = [n for n in project["graph"]["nodes"] if n["id"] != "s1"]
        project["graph"]["edges"] = []
        project["graph"]["sequenceStart"] = "s2"
        assert client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1, "graph": project["graph"]}).status_code == 200
        assert client.get("/api/runs", params={"projectId": project["id"]}).json()[0]["id"] == run["id"]


def test_demo_creates_playable_archived_video_and_persists(tmp_path):
    settings = Settings(directory=tmp_path, mode="demo", worker_enabled=False)
    app = create_app(settings)
    with TestClient(app) as client:
        project = create(client)
        run = generate(client, project)[0]
        store = app.state.store
        with store.transaction() as db:
            db.execute("UPDATE runs SET created_at=? WHERE id=?", (time.time() - 10, run["id"]))
        async def exercise():
            async with httpx.AsyncClient() as http:
                worker = Worker(store, settings, Provider(settings, http))
                await worker.step(run["id"])
                store.update_run(run["id"], next_at=0)
                await worker.step(run["id"])
                await worker.step(run["id"])
        asyncio.run(exercise())
        saved = client.get("/api/runs", params={"projectId": project["id"]}).json()[0]
        assert saved["status"] == "saved"
        video = client.get(saved["assetUrl"])
        assert video.status_code == 200 and video.content[4:8] == b"ftyp" and len(video.content) > 1000
        assert client.get(saved["posterUrl"]).headers["content-type"] == "image/png"
    with TestClient(create_app(settings)) as client:
        assert client.get(f"/api/projects/{project['id']}").json()["graph"]["title"] == "测试短片"
        assert client.get("/api/runs", params={"projectId": project["id"]}).json()[0]["assetUrl"]


def test_default_model_is_minimax_h3_2k_and_configurable(tmp_path, monkeypatch):
    monkeypatch.delenv("VIDEO_MODEL", raising=False)
    monkeypatch.delenv("VIDEO_RESOLUTION", raising=False)
    monkeypatch.delenv("VIDEO_DURATION", raising=False)
    default_settings = Settings(directory=tmp_path / "default", mode="live", api_key="test-secret-never-public", worker_enabled=False)
    assert default_settings.model == "minimax-h3-2K"
    assert default_settings.resolution == "2K"
    assert default_settings.duration == 10
    assert Settings(directory=tmp_path / "h3", model="H3-768P", worker_enabled=False).resolution == "768P"
    assert Settings(directory=tmp_path / "override", model="minimax-h3-2K", resolution="768P", duration=15, worker_enabled=False).parameters == {
        "model": "minimax-h3-2K", "resolution": "768P", "duration": 15, "ratio": "16:9"
    }
    with pytest.raises(ValueError):
        Settings(directory=tmp_path / "bad", model="bad model", worker_enabled=False)
    with pytest.raises(ValueError):
        Settings(directory=tmp_path / "bad_dur", duration=16, worker_enabled=False)

    posted = []
    def handler(request):
        if request.method == "POST":
            posted.append(json.loads(request.content))
            return httpx.Response(200, json={"task_id": "t-2k"})
        return httpx.Response(200, json={"task": {"status": "running", "progress": 10}})

    app = create_app(default_settings)
    with TestClient(app) as client:
        cfg = client.get("/api/config").json()
        assert cfg["parameters"] == {"model": "minimax-h3-2K", "resolution": "2K", "duration": 10, "ratio": "16:9"}
        project = create(client)
        run = generate(client, project)[0]
        assert run["snapshot"]["payload"] == {
            "model": "minimax-h3-2K",
            "resolution": "2K",
            "duration": 10,
            "ratio": "16:9",
            "content": [{"type": "text", "text": "通用设定\n\n电影光线\n\n金毛犬\n\n主体奔跑"}],
        }
        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, http))
                await worker.step(run["id"])
        asyncio.run(exercise())
        assert posted == [run["snapshot"]["payload"]]

        # Per-scene custom duration (13s) and model (H3-768P -> 768P) override defaults, and invalid values rejected
        project["graph"]["nodes"][0]["duration"] = 13
        project["graph"]["nodes"][0]["model"] = "H3-768P"
        save_resp = client.put(f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": project["revision"], "graph": project["graph"]})
        assert save_resp.status_code == 200
        runs_13 = generate(client, {**project, "revision": save_resp.json()["revision"]}, scene_ids=["s1", "s2"])
        assert runs_13[0]["snapshot"]["payload"]["duration"] == 13
        assert runs_13[0]["snapshot"]["payload"]["model"] == "H3-768P"
        assert runs_13[0]["snapshot"]["payload"]["resolution"] == "768P"
        assert runs_13[1]["snapshot"]["payload"]["duration"] == 10
        assert runs_13[1]["snapshot"]["payload"]["model"] == "minimax-h3-2K"
        assert runs_13[1]["snapshot"]["payload"]["resolution"] == "2K"

        bad_dur = graph()
        bad_dur["nodes"][0]["duration"] = 16
        assert client.post("/api/projects", json={"requestId": request_id(), "graph": bad_dur}).status_code == 422
        bad_kind = graph()
        bad_kind["nodes"][2]["duration"] = 8
        assert client.post("/api/projects", json={"requestId": request_id(), "graph": bad_kind}).status_code == 422
        bad_model_kind = graph()
        bad_model_kind["nodes"][2]["model"] = "H3-768P"
        assert client.post("/api/projects", json={"requestId": request_id(), "graph": bad_model_kind}).status_code == 422


def test_402_rejection_surfaces_sanitized_upstream_message(app):
    def handler(request):
        return httpx.Response(402, json={"error": {"message": "upstream channel quota exhausted sk-secret12345678"}})

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with pytest.raises(Exception) as exc_info:
                await Provider(app.state.settings, client).submit({"payload": {"model": "minimax-h3-2K", "content": [{"type": "text", "text": "hi"}]}})
            msg = str(exc_info.value)
            assert "HTTP 402" in msg and "upstream channel quota exhausted" in msg and "sk-secret" not in msg
    asyncio.run(exercise())
