import asyncio
import base64
import io
import json
import threading
import time
import uuid

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from backend import assistant
from backend.config import Settings
from backend.main import create_app
from backend.store import ACTIVE_EXPORT_STATUSES, ACTIVE_RUN_STATUSES


def request_id():
    return str(uuid.uuid4())


def picture(color):
    output = io.BytesIO()
    Image.new("RGB", (16, 16), color).save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()


def upload(client, color):
    response = client.post("/api/images", json={"requestId": request_id(), "dataUrl": picture(color)})
    assert response.status_code == 200, response.text
    return response.json()


def project_graph(title, images=()):
    nodes = [{"id": "s1", "kind": "scene", "title": "镜头一", "prompt": "主体在光里回头", "x": 0, "y": 0}]
    edges = []
    for index, (node_id, image) in enumerate(images):
        nodes.append({
            "id": node_id, "kind": "image", "title": node_id, "prompt": "保持形象",
            "x": index * 220.0, "y": -200.0, "imageId": image["id"], "imageRole": "character",
        })
        edges.append({"id": f"edge-{node_id}", "source": node_id, "target": "s1", "kind": "image", "order": index})
    return {
        "title": title, "brief": "", "nodes": nodes, "edges": edges,
        "viewport": {"x": 0, "y": 0, "zoom": 1}, "selectedVersions": {}, "sequenceStart": "s1",
    }


def create_project(client, title, images=()):
    response = client.post("/api/projects", json={"requestId": request_id(), "graph": project_graph(title, images)})
    assert response.status_code == 200, response.text
    return response.json()


def generate(client, project, scene_ids=("s1",)):
    response = client.post("/api/runs", json={
        "requestId": request_id(), "projectId": project["id"], "revision": project["revision"], "sceneIds": list(scene_ids),
    })
    assert response.status_code == 200, response.text
    return response.json()


def save_graph(client, project, graph):
    response = client.put(f"/api/projects/{project['id']}", json={
        "requestId": request_id(), "revision": project["revision"], "graph": graph,
    })
    assert response.status_code == 200, response.text
    return {**project, "revision": response.json()["revision"], "graph": graph}


def insert_export(store, project_id, status="ready"):
    export_id, now = str(uuid.uuid4()), time.time()
    with store.transaction() as db:
        db.execute(
            "INSERT INTO exports(id,project_id,title,clips,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (export_id, project_id, "整片导出", "[]", status, None, now, now),
        )
    path = store.exports / f"{export_id}.mp4"
    path.write_bytes(b"export-bytes")
    return export_id, path


def test_delete_project_removes_owned_records_files_and_only_exclusive_references(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", worker_enabled=False))
    store = app.state.store
    with TestClient(app) as client:
        exclusive = upload(client, "red")
        snapshot_only = upload(client, "green")
        shared_graph = upload(client, "blue")
        shared_history = upload(client, "yellow")

        project_a = create_project(client, "要删除的项目", [
            ("img-exclusive", exclusive), ("img-snapshot", snapshot_only),
            ("img-shared-graph", shared_graph), ("img-shared-history", shared_history),
        ])
        run_a = generate(client, project_a)[0]
        store.update_run(run_a["id"], status="saved")
        a_draft_graph = project_graph("要删除的项目", [
            ("img-exclusive", exclusive), ("img-shared-graph", shared_graph), ("img-shared-history", shared_history),
        ])
        project_a = save_graph(client, project_a, a_draft_graph)

        project_b = create_project(client, "保留的项目", [
            ("img-shared-graph", shared_graph), ("img-shared-history", shared_history),
        ])
        run_b = generate(client, project_b)[0]
        store.update_run(run_b["id"], status="saved")
        b_draft_graph = project_graph("保留的项目", [("img-shared-graph", shared_graph)])
        project_b = save_graph(client, project_b, b_draft_graph)

        run_a_mp4, run_a_png = store.assets / f"{run_a['id']}.mp4", store.assets / f"{run_a['id']}.png"
        run_a_mp4.write_bytes(b"video-a")
        run_a_png.write_bytes(b"poster-a")
        run_b_mp4 = store.assets / f"{run_b['id']}.mp4"
        run_b_mp4.write_bytes(b"video-b")
        _, export_a_file = insert_export(store, project_a["id"], "ready")

        thread_id, outside_thread_id = str(uuid.uuid4()), str(uuid.uuid4())
        assistant.ensure_thread(store, project_a["id"], thread_id)
        message_id = assistant.add_message(store, thread_id, project_a["id"], "user", "帮我改一下镜头")
        assistant.attach_usage(store, message_id, thread_id, project_a["id"], {
            **{field: 0 for field in assistant.USAGE_FIELDS}, "promptTokens": 100, "totalTokens": 100,
        })
        assistant.request_node_deletion(
            store, project_id=project_a["id"], thread_id=thread_id, node_id="s1", request_id=request_id(),
        )
        sessions = store.directory / "assistant" / "sessions"
        sessions.mkdir(parents=True)
        session_file = sessions / f"{thread_id}.jsonl"
        session_file.write_text('{"message":"session"}\n', encoding="utf-8")
        outside_file = tmp_path / "outside-session.txt"
        outside_file.write_text("must survive", encoding="utf-8")
        with store.transaction() as db:
            db.execute("UPDATE assistant_threads SET session_file=? WHERE id=?", (str(session_file), thread_id))
        assistant.ensure_thread(store, project_a["id"], outside_thread_id)
        with store.transaction() as db:
            db.execute("UPDATE assistant_threads SET session_file=? WHERE id=?", (str(outside_file), outside_thread_id))

        summaries = {item["id"]: item for item in client.get("/api/projects").json()}
        summary_a = summaries[project_a["id"]]
        assert summary_a["title"] == "要删除的项目" and summary_a["sceneCount"] == 1
        assert summary_a["revision"] == project_a["revision"] == 2
        assert summary_a["runCount"] == 1 and summary_a["activeRunCount"] == 0
        assert summary_a["exportCount"] == 1 and summary_a["activeExportCount"] == 0
        assert summaries[project_b["id"]]["runCount"] == 1 and summaries[project_b["id"]]["revision"] == 2

        delete_body = {"requestId": request_id(), "revision": project_a["revision"]}
        response = client.request("DELETE", f"/api/projects/{project_a['id']}", json=delete_body)
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["id"] == project_a["id"] and result["deleted"] is True
        assert result["removed"] == {
            "runs": 1, "exports": 1, "threads": 2, "messages": 1, "approvals": 1, "images": 2, "videos": 0, "files": 6,
        }

        assert client.get(f"/api/projects/{project_a['id']}").status_code == 404
        assert client.get("/api/runs", params={"projectId": project_a["id"]}).status_code == 404
        assert client.get("/api/exports", params={"projectId": project_a["id"]}).status_code == 404
        for table in ("projects", "runs", "exports", "assistant_threads", "assistant_messages", "assistant_usage", "assistant_approvals"):
            column = "id" if table == "projects" else "project_id"
            assert store.read(f"SELECT 1 FROM {table} WHERE {column}=?", (project_a["id"],)) == []
        assert assistant.messages(store, project_a["id"], thread_id) == []

        for path in (run_a_mp4, run_a_png, export_a_file, session_file):
            assert not path.exists(), path
        assert outside_file.read_text(encoding="utf-8") == "must survive"
        assert run_b_mp4.read_bytes() == b"video-b"
        assert client.get(exclusive["url"]).status_code == 404
        assert client.get(snapshot_only["url"]).status_code == 404
        assert not (store.images / f"{exclusive['id']}.png").exists()
        assert not (store.images / f"{snapshot_only['id']}.png").exists()
        for kept in (shared_graph, shared_history):
            assert client.get(kept["url"]).status_code == 200
            assert (store.images / f"{kept['id']}.png").is_file()
        assert store.read("SELECT id FROM reference_images ORDER BY id") == sorted(
            [{"id": shared_graph["id"]}, {"id": shared_history["id"]}], key=lambda item: item["id"],
        )

        remaining = client.get("/api/projects").json()
        assert [item["id"] for item in remaining] == [project_b["id"]]
        assert remaining[0]["runCount"] == 1 and remaining[0]["revision"] == 2
        assert client.get(f"/api/projects/{project_b['id']}").status_code == 200

        assert client.request("DELETE", f"/api/projects/{project_a['id']}", json=delete_body).json() == result
        changed = client.request("DELETE", f"/api/projects/{project_a['id']}", json={**delete_body, "revision": 1})
        assert changed.status_code == 409
        missing = client.request("DELETE", f"/api/projects/{project_a['id']}", json={"requestId": request_id(), "revision": 2})
        assert missing.status_code == 404


def test_delete_project_rejects_stale_revision_without_touching_data(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", worker_enabled=False))
    store = app.state.store
    with TestClient(app) as client:
        image = upload(client, "purple")
        project = create_project(client, "有后续修改", [("img", image)])
        run = generate(client, project)[0]
        store.update_run(run["id"], status="saved")
        asset = store.assets / f"{run['id']}.mp4"
        asset.write_bytes(b"keep-me")
        project = save_graph(client, project, project_graph("有后续修改", [("img", image)]))

        stale = client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1})
        assert stale.status_code == 409 and "刷新" in stale.json()["detail"]
        assert client.get(f"/api/projects/{project['id']}").status_code == 200
        assert asset.read_bytes() == b"keep-me"
        assert client.get(image["url"]).status_code == 200
        assert len(client.get("/api/runs", params={"projectId": project["id"]}).json()) == 1

        invalid = client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": "short", "revision": 2})
        assert invalid.status_code == 422
        accepted = client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 2})
        assert accepted.status_code == 200
        assert not asset.exists() and client.get(image["url"]).status_code == 404


def test_delete_project_is_blocked_by_active_generation_and_export_tasks(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", worker_enabled=False))
    store = app.state.store
    with TestClient(app) as client:
        project = create_project(client, "活跃生成任务")
        run = generate(client, project)[0]
        for status in ACTIVE_RUN_STATUSES:
            store.update_run(run["id"], status=status)
            summary = next(item for item in client.get("/api/projects").json() if item["id"] == project["id"])
            assert summary["activeRunCount"] == 1, status
            response = client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1})
            assert response.status_code == 409, status
            assert "生成/导出任务" in response.json()["detail"]
            assert client.get(f"/api/projects/{project['id']}").status_code == 200
            assert len(client.get("/api/runs", params={"projectId": project["id"]}).json()) == 1
        store.update_run(run["id"], status="uncertain")
        assert client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1}).status_code == 200

        exporting = create_project(client, "活跃导出任务")
        export_id, export_file = insert_export(store, exporting["id"], "queued")
        for status in ACTIVE_EXPORT_STATUSES:
            with store.transaction() as db:
                db.execute("UPDATE exports SET status=? WHERE id=?", (status, export_id))
            summary = next(item for item in client.get("/api/projects").json() if item["id"] == exporting["id"])
            assert summary["activeExportCount"] == 1, status
            response = client.request("DELETE", f"/api/projects/{exporting['id']}", json={"requestId": request_id(), "revision": 1})
            assert response.status_code == 409, status
            assert export_file.is_file()
        with store.transaction() as db:
            db.execute("UPDATE exports SET status='ready' WHERE id=?", (export_id,))
        accepted = client.request("DELETE", f"/api/projects/{exporting['id']}", json={"requestId": request_id(), "revision": 1})
        assert accepted.status_code == 200 and accepted.json()["removed"]["exports"] == 1
        assert not export_file.exists()


def test_delete_project_is_blocked_while_assistant_turn_is_running(tmp_path, monkeypatch):
    app = create_app(Settings(directory=tmp_path, mode="demo", worker_enabled=False))
    started, release = threading.Event(), threading.Event()

    async def fake_stream(**kwargs):
        assert kwargs["project_id"]
        started.set()
        await asyncio.to_thread(release.wait, 5)
        yield {"type": "done", "text": "完成"}

    monkeypatch.setattr(assistant, "public_status", lambda settings: {"configured": True, "reason": None})
    monkeypatch.setattr(assistant, "stream_assistant", fake_stream)

    with TestClient(app) as client:
        project = create_project(client, "助手对话中")
        thread_id = str(uuid.uuid4())

        async def exercise():
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
                async def chat():
                    async with client.stream("POST", "/api/assistant/chat", json={
                        "requestId": request_id(), "projectId": project["id"], "threadId": thread_id,
                        "message": "检查画布", "writeMode": "read_only",
                    }) as response:
                        assert response.status_code == 200
                        return (await response.aread()).decode("utf-8")

                task = asyncio.create_task(chat())
                assert await asyncio.to_thread(started.wait, 5)
                assert not task.done()
                blocked = await client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1})
                assert blocked.status_code == 409 and "AI 助手" in blocked.json()["detail"]
                release.set()
                assert "完成" in await task
                accepted = await client.request("DELETE", f"/api/projects/{project['id']}", json={"requestId": request_id(), "revision": 1})
                assert accepted.status_code == 200

        asyncio.run(exercise())
        assert client.get(f"/api/projects/{project['id']}").status_code == 404
        assert assistant.messages(app.state.store, project["id"], thread_id) == []
