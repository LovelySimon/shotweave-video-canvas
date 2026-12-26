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
        "SELECT id, role, content, created_at AS createdAt FROM assistant_messages "
        "WHERE thread_id=? AND project_id=? ORDER BY created_at, id",
        (thread_id, project_id),
    )
    return rows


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
    *, settings: Settings, store: Store, project_id: str, thread_id: str, message: str, api_base_url: str
):
    """Yield JSON-serialisable UI events for one user turn, persisting the completed reply."""
    key = settings.agent_api_key
    base = settings.directory / "assistant"
    sessions, work, runtime = base / "sessions", base / "work", base / "runs"
    for folder in (sessions, work, runtime):
        folder.mkdir(parents=True, exist_ok=True)
    node = _node(settings)
    pi_version = public_status(settings)
    if not pi_version["configured"] or not node:
        yield {"type": "error", "message": pi_version["reason"] or "画布助手未配置"}
        return

    thread = ensure_thread(store, project_id, thread_id)
    session_file = thread["session_file"]
    proc = None
    stderr_task = None
    completed = False
    error_saved = False
    buffered_error = None
    try:
        proc = await asyncio.create_subprocess_exec(
            node, str(RUNNER), cwd=str(ROOT),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            limit=1024 * 1024,
        )
        stderr_task = asyncio.create_task(_read_stderr(proc.stderr))
        request = {
            "projectId": project_id, "prompt": message, "apiBaseUrl": api_base_url.rstrip("/"),
            "sessionFile": session_file, "sessionDir": str(sessions), "workDir": str(work), "runtimeDir": str(runtime),
            "model": {
                "provider": settings.agent_provider, "model": settings.agent_model,
                "baseUrl": settings.agent_api_base, "apiKey": key, "thinkingLevel": settings.agent_thinking,
            },
        }
        proc.stdin.write(json.dumps(request, ensure_ascii=False).encode("utf-8"))
        await proc.stdin.drain()
        proc.stdin.close()

        done = False
        saw_error = False
        async with asyncio.timeout(settings.agent_timeout):
            while True:
                raw = await proc.stdout.readline()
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
                elif kind == "status":
                    yield {"type": "status", "text": _sanitize(str(event.get("text", "")), key, 300)}
                elif kind == "done":
                    text = _sanitize(str(event.get("text", "")).strip(), key, 40000)
                    if not text:
                        continue
                    add_message(store, thread_id, project_id, "assistant", text)
                    emitted_session = event.get("sessionFile")
                    if isinstance(emitted_session, str) and emitted_session:
                        with store.transaction() as db:
                            db.execute("UPDATE assistant_threads SET session_file=?, updated_at=? WHERE id=?",
                                       (emitted_session, time.time(), thread_id))
                    completed = True
                    yield {"type": "done", "text": text}
                elif kind == "error":
                    error = _sanitize(str(event.get("message", "模型请求失败")), key)
                    saw_error = True
                    add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + error)
                    error_saved = True
                    yield {"type": "error", "message": error}
                elif kind == "stopped":
                    return
        await asyncio.wait_for(proc.wait(), timeout=5)
        if not completed and not saw_error:
            detail = _sanitize(await stderr_task if stderr_task else "", key)
            message_out = "助手进程结束但没有返回结果。" + (detail.strip()[-500:] if detail.strip() else "")
            if not error_saved:
                add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
            yield {"type": "error", "message": message_out}
    except asyncio.TimeoutError:
        message_out = f"助手处理超时（{settings.agent_timeout:g} 秒）。已停止，本次不会自动重试。"
        if not error_saved:
            add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
        yield {"type": "error", "message": message_out}
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # The SSE stream is already open; surface the failure to the UI.
        message_out = _sanitize(f"{type(exc).__name__}: {exc}", key)
        if not error_saved:
            add_message(store, thread_id, project_id, "assistant", "助手执行失败：" + message_out)
        yield {"type": "error", "message": message_out}
    finally:
        await _stop_process(proc)
        if stderr_task:
            stderr_task.cancel()
            try:
                await stderr_task
            except (asyncio.CancelledError, Exception):
                pass
