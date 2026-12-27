import uuid

import pytest
from fastapi.testclient import TestClient

from backend import assistant
from backend.config import Settings
from backend.main import create_app
from backend.store import Conflict


def _project(client, graph=None):
    graph = graph or {"title": "助手测试", "nodes": [], "edges": [], "selectedVersions": {}, "sequenceStart": None}
    response = client.post("/api/projects", json={
        "requestId": str(uuid.uuid4()),
        "graph": graph,
    })
    assert response.status_code == 200
    return response.json()


def test_assistant_status_reports_missing_model_key_without_leaking(tmp_path):
    settings = Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False,
                        agent_api_key="", agent_provider="deepseek", agent_model="deepseek-flash", agent_node="node")
    status = assistant.public_status(settings)
    assert status["configured"] is False
    assert "CANVAS_AGENT_API_KEY" in status["reason"]
    assert "apiKey" not in status


def test_assistant_chat_requires_configuration_and_messages_are_scoped(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key=""))
    with TestClient(app) as client:
        project = _project(client)
        thread = str(uuid.uuid4())
        assert client.post("/api/assistant/chat", json={
            "requestId": str(uuid.uuid4()), "projectId": project["id"], "threadId": thread, "message": "帮我加一个镜头",
        }).status_code == 503
        assert client.get("/api/assistant/messages", params={"projectId": project["id"], "threadId": thread}).json() == []
        assistant.ensure_thread(app.state.store, project["id"], thread)
        assistant.add_message(app.state.store, thread, project["id"], "user", "你好")
        assistant.add_message(app.state.store, thread, project["id"], "assistant", "你好，我可以帮你管理画布。")
        messages = client.get("/api/assistant/messages", params={"projectId": project["id"], "threadId": thread}).json()
        assert [message["role"] for message in messages] == ["user", "assistant"]
        other = _project(client)
        assert client.get("/api/assistant/messages", params={"projectId": other["id"], "threadId": thread}).json() == []
        with pytest.raises(Conflict):
            assistant.ensure_thread(app.state.store, other["id"], thread)
        assert client.get("/api/assistant/status").status_code == 200


def _delete_graph():
    return {
        "title": "删除审批", "nodes": [
            {"id": "scene_a", "kind": "scene", "title": "镜头 A", "prompt": "A", "x": 0, "y": 0},
            {"id": "scene_b", "kind": "scene", "title": "镜头 B", "prompt": "B", "x": 400, "y": 0},
        ],
        "edges": [{"id": "edge_ab", "source": "scene_a", "target": "scene_b", "kind": "sequence", "order": 0}],
        "selectedVersions": {}, "sequenceStart": "scene_a",
    }


def test_delete_request_only_stages_and_user_decision_is_idempotent(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key=""))
    with TestClient(app) as client:
        project = _project(client, _delete_graph())
        store = app.state.store
        first_id = str(uuid.uuid4())
        proposal = assistant.request_node_deletion(
            store, project_id=project["id"], thread_id="thread-delete-0001", node_id="scene_a", request_id=first_id,
        )
        same = assistant.request_node_deletion(
            store, project_id=project["id"], thread_id="thread-delete-0001", node_id="scene_a", request_id=first_id,
        )
        assert proposal["approval"]["status"] == "pending"
        assert same["approval"]["id"] == proposal["approval"]["id"]
        assert proposal["approval"]["edgeCount"] == 1
        assert client.get(f"/api/projects/{project['id']}").json()["revision"] == 1

        decision_id = str(uuid.uuid4())
        approved = assistant.decide_approval(store, proposal["approval"]["id"], "approve", decision_id)
        replayed = assistant.decide_approval(store, proposal["approval"]["id"], "approve", decision_id)
        assert approved == replayed
        assert approved["changed"] is True and approved["revision"] == 2
        assert approved["removedEdgeIds"] == ["edge_ab"]
        saved = client.get(f"/api/projects/{project['id']}").json()
        assert [node["id"] for node in saved["graph"]["nodes"]] == ["scene_b"]
        assert saved["graph"]["edges"] == [] and saved["graph"]["sequenceStart"] == "scene_b"
        with pytest.raises(Conflict):
            assistant.decide_approval(store, proposal["approval"]["id"], "reject", str(uuid.uuid4()))
        assert client.get(f"/api/projects/{project['id']}").json()["revision"] == 2


def test_delete_approval_becomes_stale_when_canvas_changes(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key=""))
    with TestClient(app) as client:
        project = _project(client, _delete_graph())
        proposal = assistant.request_node_deletion(
            app.state.store, project_id=project["id"], thread_id="thread-delete-0002",
            node_id="scene_a", request_id=str(uuid.uuid4()),
        )
        graph = project["graph"]
        graph["nodes"][0]["title"] = "在同一申请之后手动修改"
        saved = client.put(f"/api/projects/{project['id']}", json={
            "requestId": str(uuid.uuid4()), "revision": 1, "graph": graph,
        })
        assert saved.status_code == 200
        decision = assistant.decide_approval(
            app.state.store, proposal["approval"]["id"], "approve", str(uuid.uuid4()),
        )
        assert decision["approval"]["status"] == "stale"
        assert decision["changed"] is False
        assert client.get(f"/api/projects/{project['id']}").json()["revision"] == 2
        assert len(client.get(f"/api/projects/{project['id']}").json()["graph"]["nodes"]) == 2


def test_page_responses_include_a_restrictive_content_security_policy(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key=""))
    with TestClient(app) as client:
        response = client.get("/")
        assert response.status_code == 200
        policy = response.headers["content-security-policy"]
        assert "default-src 'self'" in policy
        assert "script-src 'self'" in policy
        assert "img-src 'self' data: blob:" in policy
        assert "object-src 'none'" in policy
        assert "frame-ancestors 'none'" in policy
        assert "https:" not in policy
