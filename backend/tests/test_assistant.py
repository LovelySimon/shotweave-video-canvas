import asyncio
import json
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


def test_assistant_history_keeps_recent_turns_and_a_bounded_summary(tmp_path):
    settings = Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key="")
    app = create_app(settings)
    with TestClient(app) as client:
        project = _project(client)
        thread = str(uuid.uuid4())
        message_ids = []
        for index in range(25):
            message_ids.append(assistant.add_message(
                app.state.store, thread, project["id"],
                "user" if index % 2 == 0 else "assistant",
                f"记录{index:02d} " + ("这是一段较长的历史内容。" * 40),
            ))

        context = assistant.history_context(
            app.state.store, project["id"], thread, exclude_message_id=message_ids[-1],
        )

    assert [item["content"].split()[0] for item in context["messages"]] == [
        f"记录{index:02d}" for index in range(18, 24)
    ]
    assert all(len(item["content"]) <= assistant.HISTORY_ASSISTANT_CHARS for item in context["messages"])
    assert context["summary"].startswith("用户：记录00")
    assert "中间省略" in context["summary"]
    assert len(context["summary"]) <= assistant.HISTORY_SUMMARY_MAX_CHARS


def test_assistant_usage_is_persisted_with_the_reply(tmp_path):
    settings = Settings(directory=tmp_path, mode="demo", api_key="", worker_enabled=False, agent_api_key="")
    app = create_app(settings)
    with TestClient(app) as client:
        project = _project(client)
        thread = str(uuid.uuid4())
        message_id = assistant.add_message(app.state.store, thread, project["id"], "assistant", "完成")
        usage = assistant.attach_usage(app.state.store, message_id, thread, project["id"], {
            **{field: 0 for field in assistant.USAGE_FIELDS},
            "promptTokens": 900, "outputTokens": 120, "totalTokens": 1020,
            "piFixedEstimate": 180, "canvasEstimate": 300, "conversationEstimate": 420,
            "modelRequests": 3, "modelResponses": 3, "toolCalls": 2,
            "unexpected": 999,
        })
        saved = client.get("/api/assistant/messages", params={"projectId": project["id"], "threadId": thread}).json()

    assert usage is not None and usage["totalTokens"] == 1020
    assert saved[0]["usage"]["piFixedEstimate"] == 180
    assert saved[0]["usage"]["canvasEstimate"] == 300
    assert saved[0]["usage"]["conversationEstimate"] == 420
    assert "unexpected" not in saved[0]["usage"]


class _SilentStream:
    async def readline(self):
        await asyncio.Future()

    async def read(self, _size=-1):
        await asyncio.Future()


class _InputBuffer:
    def __init__(self):
        self.data = bytearray()

    def write(self, data):
        self.data.extend(data)

    async def drain(self):
        return None

    def close(self):
        return None


class _SilentProcess:
    def __init__(self):
        self.returncode = None
        self.stdin = _InputBuffer()
        self.stdout = _SilentStream()
        self.stderr = _SilentStream()
        self.terminated = False

    def terminate(self):
        self.terminated = True
        self.returncode = -15

    async def wait(self):
        return self.returncode


def test_assistant_stream_reports_waiting_and_stops_at_deadline(tmp_path, monkeypatch):
    settings = Settings(
        directory=tmp_path, mode="demo", api_key="", worker_enabled=False,
        agent_api_key="unit-test-secret", agent_provider="deepseek", agent_model="deepseek-flash",
        agent_api_base="", agent_timeout=0.04, agent_node="node",
    )
    app = create_app(settings)
    fake_process = _SilentProcess()

    async def launch(*_args, **_kwargs):
        return fake_process

    monkeypatch.setattr(assistant, "WAIT_STATUS_INTERVAL", 0.005)
    monkeypatch.setattr(assistant.asyncio, "create_subprocess_exec", launch)

    with TestClient(app) as client:
        project = _project(client)
        thread = str(uuid.uuid4())

        async def collect():
            return [
                event async for event in assistant.stream_assistant(
                    settings=settings, store=app.state.store, project_id=project["id"], thread_id=thread,
                    message="检查镜头顺序", api_base_url="http://testserver",
                )
            ]

        events = asyncio.run(collect())
        request = json.loads(fake_process.stdin.data.decode("utf-8"))

    assert request["model"]["provider"] == "deepseek"
    assert request["model"]["model"] == "deepseek-flash"
    assert request["model"]["baseUrl"] == ""
    assert any(event["type"] == "status" and "正在等待模型响应" in event["text"] for event in events)
    assert any(event["type"] == "status" and "模型仍在处理" in event["text"] for event in events)
    assert events[-1]["type"] == "error" and "超时" in events[-1]["message"]
    assert fake_process.terminated is True
    assert "unit-test-secret" not in json.dumps(events, ensure_ascii=False)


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
