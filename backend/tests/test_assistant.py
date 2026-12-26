import uuid

import pytest
from fastapi.testclient import TestClient

from backend import assistant
from backend.config import Settings
from backend.main import create_app
from backend.store import Conflict


def _project(client):
    response = client.post("/api/projects", json={
        "requestId": str(uuid.uuid4()),
        "graph": {"title": "助手测试", "nodes": [], "edges": [], "selectedVersions": {}, "sequenceStart": None},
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
