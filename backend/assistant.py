from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from .config import Settings
from .store import Conflict, Store

ROOT = Path(__file__).resolve().parent.parent
RUNNER = Path(__file__).resolve().parent / "agent" / "pi-run.mjs"
PI_PACKAGE = ROOT / "node_modules" / "@earendil-works" / "pi-coding-agent" / "package.json"
WAIT_STATUS_INTERVAL = 10.0
HISTORY_RECENT_MESSAGES = 6
HISTORY_USER_CHARS = 1200
HISTORY_ASSISTANT_CHARS = 3000
HISTORY_SUMMARY_ITEM_CHARS = 320
HISTORY_SUMMARY_MAX_CHARS = 2400


def _node(settings: Settings) -> str | None:
    configured = settings.agent_node
    found = shutil.which(configured)
    if found:
        return found
    path = Path(configured)
    return str(path) if path.is_file() else None


def _valid_base_url(base: str) -> bool:
    if not base:
        return True
    parsed = urlsplit(base)
    return parsed.scheme in {"http", "https"} and bool(parsed.hostname) and not parsed.username and not parsed.password and not parsed.query and not parsed.fragment


def public_status(settings: Settings) -> dict:
    reason = None
    pi_version = None
    if PI_PACKAGE.is_file():
        try:
            pi_version = json.loads(PI_PACKAGE.read_text(encoding="utf-8")).get("version")
        except (OSError, ValueError):
            pass
    if not settings.agent_api_key:
        reason = "未配置 CANVAS_AGENT_API_KEY，请在项目 .env 中填写模型 API 密钥并重启后端。"
    elif not settings.agent_provider and not settings.agent_api_base:
        reason = "未配置 CANVAS_AGENT_PROVIDER 或 CANVAS_AGENT_BASE_URL。"
    elif not settings.agent_model:
        reason = "未配置 CANVAS_AGENT_MODEL。"
    elif not _valid_base_url(settings.agent_api_base):
        reason = "CANVAS_AGENT_BASE_URL 必须是无凭据、查询或片段的 http(s) 地址。"
    elif not _node(settings):
        reason = "找不到 Node.js（CANVAS_AGENT_NODE），画布助手需要 Node 20.6+。"
    elif not RUNNER.is_file():
        reason = "缺少 Pi 运行入口 backend/agent/pi-run.mjs。"
    elif not pi_version:
        reason = "未安装 Pi coding agent 依赖，请在项目目录运行 npm install。"
    custom = bool(settings.agent_api_base)
    return {
        "configured": reason is None,
        "reason": reason,
        "provider": "shotweave" if custom else (settings.agent_provider or "deepseek"),
        "model": settings.agent_model,
        "endpoint": "custom" if custom else "builtin",
        "thinkingLevel": settings.agent_thinking,
        "piVersion": pi_version,
    }


def ensure_thread(store: Store, project_id: str, thread_id: str) -> dict:
    now = time.time()
    with store.transaction() as db:
        row = db.execute("SELECT * FROM assistant_threads WHERE id=?", (thread_id,)).fetchone()
        if row:
            if row["project_id"] != project_id:
                raise Conflict("该对话线程不属于当前项目")
            return dict(row)
        db.execute("INSERT INTO assistant_threads(id,project_id,session_file,created_at,updated_at) VALUES(?,?,?,?,?)",
                   (thread_id, project_id, None, now, now))
    return {"id": thread_id, "project_id": project_id, "session_file": None, "created_at": now, "updated_at": now}


def add_message(store: Store, thread_id: str, project_id: str, role: str, content: str) -> str:
    message_id, now = str(uuid.uuid4()), time.time()
    with store.transaction() as db:
        db.execute("INSERT INTO assistant_messages(id,thread_id,project_id,role,content,created_at) VALUES(?,?,?,?,?,?)",
                   (message_id, thread_id, project_id, role, content, now))
        db.execute("UPDATE assistant_threads SET updated_at=? WHERE id=?", (now, thread_id))
    return message_id


def messages(store: Store, project_id: str, thread_id: str) -> list[dict]:
    rows = store.read(
        "SELECT m.id, m.role, m.content, m.created_at AS createdAt, u.usage AS usage_json "
        "FROM assistant_messages m LEFT JOIN assistant_usage u ON u.message_id=m.id "
        "WHERE m.thread_id=? AND m.project_id=? ORDER BY m.created_at, m.id",
        (thread_id, project_id),
    )
    result = []
    for row in rows:
        raw_usage = row.pop("usage_json")
        if raw_usage:
            try:
                usage = json.loads(raw_usage)
            except (TypeError, ValueError):
                usage = None
            if isinstance(usage, dict):
                row["usage"] = usage
        result.append(row)
    return result


USAGE_FIELDS = (
    "promptTokens", "uncachedInputTokens", "cachedInputTokens", "cacheWriteTokens",
    "outputTokens", "totalTokens", "piFixedEstimate", "canvasEstimate", "conversationEstimate",
    "modelRequests", "modelResponses", "toolCalls",
)


def normalize_usage(value) -> dict | None:
    if not isinstance(value, dict):
        return None
    normalized = {}
    for field in USAGE_FIELDS:
        item = value.get(field)
        if type(item) is not int or item < 0 or item > 1_000_000_000_000:
            normalized[field] = 0
        else:
            normalized[field] = item
    return normalized


def attach_usage(store: Store, message_id: str, thread_id: str, project_id: str, usage: dict | None) -> dict | None:
    normalized = normalize_usage(usage)
    if normalized is None:
        return None
    with store.transaction() as db:
        db.execute(
            "INSERT OR REPLACE INTO assistant_usage(message_id,thread_id,project_id,usage,created_at) VALUES(?,?,?,?,?)",
            (message_id, thread_id, project_id, json.dumps(normalized, ensure_ascii=False), time.time()),
        )
    return normalized


def _history_excerpt(text: str, limit: int) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    return value if len(value) <= limit else value[:limit - 1].rstrip() + "…"


def _history_summary(items: list[str]) -> str:
    """Keep early goals and the latest older turns within a fixed character budget."""
    if not items:
        return ""
    marker_template = "（中间省略 {} 条较早消息）"
    head_count = min(2, len(items))
    head = items[:head_count]
    tail: list[str] = []
    reserve = len(marker_template.format(9999)) + 1
    used = sum(len(item) for item in head) + max(0, len(head) - 1)
    for item in reversed(items[head_count:]):
        needed = len(item) + 1 + (reserve if not tail else 0)
        if used + needed > HISTORY_SUMMARY_MAX_CHARS:
            break
        tail.insert(0, item)
        used += len(item) + 1
    omitted = len(items) - len(head) - len(tail)
    lines = [*head]
    if omitted:
        lines.append(marker_template.format(omitted))
    lines.extend(tail)
    return "\n".join(lines)[:HISTORY_SUMMARY_MAX_CHARS]


def history_context(
    store: Store, project_id: str, thread_id: str, *, exclude_message_id: str | None = None,
) -> dict:
    rows = [row for row in messages(store, project_id, thread_id)
            if row["id"] != exclude_message_id and row.get("role") in {"user", "assistant"}]
    if not rows:
        return {"summary": "", "messages": [], "omittedMessages": 0}
    split = max(0, len(rows) - HISTORY_RECENT_MESSAGES)
    older, recent = rows[:split], rows[split:]
    speakers = {"user": "用户", "assistant": "助手"}
    summary_items = [
        f"{speakers[row['role']]}：{_history_excerpt(row.get('content', ''), HISTORY_SUMMARY_ITEM_CHARS)}"
        for row in older
    ]
    return {
        "summary": _history_summary(summary_items),
        "messages": [
            {
                "role": row["role"],
                "content": _history_excerpt(
                    row.get("content", ""),
                    HISTORY_USER_CHARS if row["role"] == "user" else HISTORY_ASSISTANT_CHARS,
                ),
            }
            for row in recent
        ],
        "omittedMessages": len(older),
    }


def _public_approval(row: dict) -> dict:
    return {
        "id": row["id"], "projectId": row["project_id"], "threadId": row["thread_id"],
        "nodeId": row["node_id"], "nodeTitle": row["node_title"], "nodeKind": row["node_kind"],
        "expectedRevision": row["expected_revision"], "edgeCount": row["edge_count"],
        "status": row["status"], "createdAt": row["created_at"], "decidedAt": row["decided_at"],
    }


def approvals(store: Store, project_id: str, thread_id: str) -> list[dict]:
    rows = store.read(
        "SELECT * FROM assistant_approvals WHERE project_id=? AND thread_id=? "
        "ORDER BY created_at, id",
        (project_id, thread_id),
    )
    return [_public_approval(row) for row in rows]


def request_node_deletion(store: Store, *, project_id: str, thread_id: str, node_id: str, request_id: str) -> dict:
    """Snapshot a deletion proposal without changing the project."""
    payload = {"op": "assistant-delete-request", "projectId": project_id, "threadId": thread_id, "nodeId": node_id}
    with store.transaction() as db:
        fingerprint, previous = store.replay(db, request_id, payload)
        if previous is not None:
            approval_id = previous["approval"]["id"]
            current = db.execute("SELECT * FROM assistant_approvals WHERE id=?", (approval_id,)).fetchone()
            return {"approval": _public_approval(dict(current)), "changed": False}
        project = db.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
        if not project:
            raise LookupError("项目不存在")
        graph = json.loads(project["graph"])
        node = next((item for item in graph["nodes"] if item["id"] == node_id), None)
        if not node:
            raise ValueError(f"找不到节点 {node_id}；请先读取最新画布")
        edge_count = sum(edge["source"] == node_id or edge["target"] == node_id for edge in graph["edges"])
        now = time.time()
        row = {
            "id": str(uuid.uuid4()), "request_id": request_id, "project_id": project_id,
            "thread_id": thread_id, "node_id": node_id, "node_title": node["title"],
            "node_kind": node["kind"], "expected_revision": project["revision"],
            "edge_count": edge_count, "status": "pending", "created_at": now,
            "updated_at": now, "decided_at": None, "result": None,
        }
        db.execute(
            "INSERT INTO assistant_approvals(id,request_id,project_id,thread_id,node_id,node_title,node_kind,"
            "expected_revision,edge_count,status,created_at,updated_at,decided_at,result) "
            "VALUES(:id,:request_id,:project_id,:thread_id,:node_id,:node_title,:node_kind,"
            ":expected_revision,:edge_count,:status,:created_at,:updated_at,:decided_at,:result)",
            row,
        )
        result = {"approval": _public_approval(row), "changed": False}
        store.remember(db, request_id, fingerprint, result)
        return result


def decide_approval(store: Store, approval_id: str, decision: str, request_id: str) -> dict:
    """Apply or reject an exact, previously snapshotted deletion outside the model turn."""
    payload = {"op": "assistant-approval-decision", "approvalId": approval_id, "decision": decision}
    with store.transaction() as db:
        fingerprint, previous = store.replay(db, request_id, payload)
        if previous is not None:
            return previous
        row = db.execute("SELECT * FROM assistant_approvals WHERE id=?", (approval_id,)).fetchone()
        if not row:
            raise LookupError("待确认操作不存在")
        if row["status"] != "pending":
            raise Conflict("这项操作已经处理过；请让助手重新生成删除申请")
        now = time.time()
        current = dict(row)
        if decision == "reject":
            current.update(status="rejected", updated_at=now, decided_at=now)
            db.execute("UPDATE assistant_approvals SET status=?,updated_at=?,decided_at=? WHERE id=?",
                       ("rejected", now, now, approval_id))
            result = {"approval": _public_approval(current), "changed": False}
            store.remember(db, request_id, fingerprint, result)
            return result

        project = db.execute("SELECT * FROM projects WHERE id=?", (row["project_id"],)).fetchone()
        graph = json.loads(project["graph"]) if project else None
        node_present = bool(graph and any(node["id"] == row["node_id"] for node in graph["nodes"]))
        if not project or project["revision"] != row["expected_revision"] or not node_present:
            current.update(status="stale", updated_at=now, decided_at=now)
            db.execute("UPDATE assistant_approvals SET status=?,updated_at=?,decided_at=? WHERE id=?",
                       ("stale", now, now, approval_id))
            result = {"approval": _public_approval(current), "changed": False}
            store.remember(db, request_id, fingerprint, result)
            return result

        removed_edges = [edge for edge in graph["edges"] if edge["source"] == row["node_id"] or edge["target"] == row["node_id"]]
        graph["nodes"] = [node for node in graph["nodes"] if node["id"] != row["node_id"]]
        graph["edges"] = [edge for edge in graph["edges"] if edge["source"] != row["node_id"] and edge["target"] != row["node_id"]]
        graph.get("selectedVersions", {}).pop(row["node_id"], None)
        if graph.get("sequenceStart") == row["node_id"]:
            graph["sequenceStart"] = next((node["id"] for node in graph["nodes"] if node["kind"] == "scene"), None)
        revision = project["revision"] + 1
        db.execute("UPDATE projects SET graph=?,revision=?,updated_at=? WHERE id=?",
                   (json.dumps(graph, ensure_ascii=False), revision, now, row["project_id"]))
        current.update(status="approved", updated_at=now, decided_at=now)
        db.execute("UPDATE assistant_approvals SET status=?,updated_at=?,decided_at=? WHERE id=?",
                   ("approved", now, now, approval_id))
        result = {
            "approval": _public_approval(current), "changed": True, "revision": revision,
            "updatedAt": now, "removedEdgeIds": [edge["id"] for edge in removed_edges],
        }
        store.remember(db, request_id, fingerprint, result)
        return result


def _sanitize(text: str, key: str, limit: int = 1200) -> str:
    value = str(text or "")
    if key:
        value = value.replace(key, "***")
    value = re.sub(r"\x1b\[[0-9;]*m", "", value)
    return value[:limit]


async def _read_stderr(stream) -> str:
    tail = ""
    try:
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            tail = (tail + chunk.decode("utf-8", "replace"))[-4000:]
    except (asyncio.CancelledError, ConnectionError):
        pass
    return tail


async def _stop_process(proc) -> None:
    if proc is None:
        return
    if proc.returncode is None:
        try:
            proc.terminate()
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=3)
        except (asyncio.TimeoutError, ProcessLookupError):
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=3)
            except asyncio.TimeoutError:
                pass


async def stream_assistant(
    *, settings: Settings, store: Store, project_id: str, thread_id: str, message: str, api_base_url: str,
    write_mode: str = "read_only", policy_token: str = "", current_message_id: str | None = None,
):
    """Yield JSON-serialisable UI events for one user turn, persisting the completed reply."""
    key = settings.agent_api_key
    base = settings.directory / "assistant"
    work, runtime = base / "work", base / "runs"
    for folder in (work, runtime):
        folder.mkdir(parents=True, exist_ok=True)
    node = _node(settings)
    pi_version = public_status(settings)
    if not pi_version["configured"] or not node:
        yield {"type": "error", "message": pi_version["reason"] or "画布助手未配置"}
        return

    ensure_thread(store, project_id, thread_id)
    proc = None
    stderr_task = None
    read_task = None
    completed = False
    error_saved = False
    buffered_error = None
    latest_usage = None
    try:
        yield {"type": "status", "text": "正在启动 Pi…"}
        proc = await asyncio.create_subprocess_exec(
            node, str(RUNNER), cwd=str(ROOT),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            limit=1024 * 1024,
        )
        stderr_task = asyncio.create_task(_read_stderr(proc.stderr))
        request = {
            "projectId": project_id, "prompt": message, "apiBaseUrl": api_base_url.rstrip("/"),
            "workDir": str(work), "runtimeDir": str(runtime),
            "history": history_context(store, project_id, thread_id, exclude_message_id=current_message_id),
            "policy": {"mode": write_mode, "token": policy_token},
            "model": {
                "provider": settings.agent_provider, "model": settings.agent_model,
                "baseUrl": settings.agent_api_base, "apiKey": key, "thinkingLevel": settings.agent_thinking,
            },
        }
        proc.stdin.write(json.dumps(request, ensure_ascii=False).encode("utf-8"))
        await proc.stdin.drain()
        proc.stdin.close()

        yield {"type": "status", "text": "正在等待模型响应…"}
        saw_error = False
        started = time.monotonic()
        deadline = started + settings.agent_timeout
        next_notice = started + WAIT_STATUS_INTERVAL
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise asyncio.TimeoutError
            if read_task is None:
                read_task = asyncio.create_task(proc.stdout.readline())
            finished, _ = await asyncio.wait({read_task}, timeout=min(WAIT_STATUS_INTERVAL, remaining))
            if not finished:
                now = time.monotonic()
                if now >= next_notice:
                    elapsed = int(now - started)
                    yield {"type": "status", "text": f"模型仍在处理，已等待 {elapsed} 秒…"}
                    next_notice = now + WAIT_STATUS_INTERVAL
                continue
            raw = read_task.result()
            read_task = None
            if not raw:
                break
            try:
                event = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                continue
            kind = event.get("type") if isinstance(event, dict) else None
            if kind == "delta":
                text = event.get("text")
                if isinstance(text, str) and text:
                    yield {"type": "delta", "text": _sanitize(text, key, 12000)}
            elif kind in {"tool_start", "tool_end"}:
                allowed = {"name", "label", "ok", "changed", "revision"}
                yield {"type": kind, **{key: value for key, value in event.items() if key in allowed}}
            elif kind == "approval":
                approval = event.get("approval")
                if isinstance(approval, dict):
                    allowed = {"id", "projectId", "threadId", "nodeId", "nodeTitle", "nodeKind",
                               "expectedRevision", "edgeCount", "status", "createdAt", "decidedAt"}
                    yield {"type": "approval", "approval": {key: value for key, value in approval.items() if key in allowed}}
            elif kind == "status":
                yield {"type": "status", "text": _sanitize(str(event.get("text", "")), key, 300)}
            elif kind == "usage":
                latest_usage = normalize_usage(event.get("usage"))
            elif kind == "done":
                text = _sanitize(str(event.get("text", "")).strip(), key, 40000)
                if not text:
                    continue
                latest_usage = normalize_usage(event.get("usage")) or latest_usage
                message_id = add_message(store, thread_id, project_id, "assistant", text)
                stored_usage = attach_usage(store, message_id, thread_id, project_id, latest_usage)
                completed = True
                yield {"type": "done", "text": text, "usage": stored_usage}
            elif kind == "error":
                error = _sanitize(str(event.get("message", "模型请求失败")), key)
                latest_usage = normalize_usage(event.get("usage")) or latest_usage
                saw_error = True
                message_id = add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + error)
                stored_usage = attach_usage(store, message_id, thread_id, project_id, latest_usage)
                error_saved = True
                yield {"type": "error", "message": error, "usage": stored_usage}
            elif kind == "stopped":
                return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise asyncio.TimeoutError
        await asyncio.wait_for(proc.wait(), timeout=min(5, remaining))
        if not completed and not saw_error:
            detail = _sanitize(await stderr_task if stderr_task else "", key)
            message_out = "助手进程结束但没有返回结果。" + (detail.strip()[-500:] if detail.strip() else "")
            if not error_saved:
                message_id = add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
                stored_usage = attach_usage(store, message_id, thread_id, project_id, latest_usage)
                yield {"type": "error", "message": message_out, "usage": stored_usage}
            else:
                yield {"type": "error", "message": message_out, "usage": latest_usage}
    except asyncio.TimeoutError:
        message_out = f"助手处理超时（{settings.agent_timeout:g} 秒）：模型服务未在时限内完成响应，已停止本次请求，不会自动重试。"
        if not error_saved:
            message_id = add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
            stored_usage = attach_usage(store, message_id, thread_id, project_id, latest_usage)
            yield {"type": "error", "message": message_out, "usage": stored_usage}
        else:
            yield {"type": "error", "message": message_out, "usage": latest_usage}
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # The SSE stream is already open; surface the failure to the UI.
        message_out = _sanitize(f"{type(exc).__name__}: {exc}", key)
        if not error_saved:
            message_id = add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
            stored_usage = attach_usage(store, message_id, thread_id, project_id, latest_usage)
            yield {"type": "error", "message": message_out, "usage": stored_usage}
        else:
            yield {"type": "error", "message": message_out, "usage": latest_usage}
    finally:
        if read_task and not read_task.done():
            read_task.cancel()
            try:
                await read_task
            except (asyncio.CancelledError, Exception):
                pass
        await _stop_process(proc)
        if stderr_task:
            stderr_task.cancel()
            try:
                await stderr_task
            except (asyncio.CancelledError, Exception):
                pass
