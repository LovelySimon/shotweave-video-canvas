from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Conflict(Exception):
    pass


# Include the worker's transient claim stages (submitting/querying/downloading),
# otherwise a project could be removed while the worker still owns a run.
ACTIVE_RUN_STATUSES = (
    "queued", "submitting", "generating", "querying", "upstream_queued", "poll_wait",
    "download_pending", "downloading", "download_wait",
)
ACTIVE_EXPORT_STATUSES = ("queued", "rendering")


class Store:
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.assets = directory / "assets"
        self.assets.mkdir(exist_ok=True)
        self.images = directory / "images"
        self.images.mkdir(exist_ok=True)
        self.videos = directory / "videos"
        self.videos.mkdir(exist_ok=True)
        self.exports = directory / "exports"
        self.exports.mkdir(exist_ok=True)
        self.path = directory / "canvas.sqlite3"
        with self.transaction() as db:
            db.executescript("""
              CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY, graph TEXT NOT NULL, revision INTEGER NOT NULL, updated_at REAL NOT NULL);
              CREATE TABLE IF NOT EXISTS operations (
                request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS runs (
                id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL,
                scene_id TEXT NOT NULL, version INTEGER NOT NULL, mode TEXT NOT NULL,
                snapshot TEXT NOT NULL, status TEXT NOT NULL, task_id TEXT,
                progress REAL, error TEXT, remote_url TEXT, attempts INTEGER NOT NULL DEFAULT 0,
                next_at REAL NOT NULL DEFAULT 0, created_at REAL NOT NULL, updated_at REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, created_at DESC);
              CREATE TABLE IF NOT EXISTS reference_images (
                id TEXT PRIMARY KEY, width INTEGER NOT NULL, height INTEGER NOT NULL,
                bytes INTEGER NOT NULL, created_at REAL NOT NULL);
              CREATE TABLE IF NOT EXISTS reference_videos (
                id TEXT PRIMARY KEY, ext TEXT NOT NULL, mime TEXT NOT NULL,
                width INTEGER NOT NULL, height INTEGER NOT NULL,
                duration REAL NOT NULL, has_audio INTEGER NOT NULL,
                bytes INTEGER NOT NULL, created_at REAL NOT NULL);
              CREATE TABLE IF NOT EXISTS exports (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
                clips TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
                created_at REAL NOT NULL, updated_at REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS exports_project ON exports(project_id, created_at DESC);
              CREATE TABLE IF NOT EXISTS assistant_threads (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_file TEXT,
                created_at REAL NOT NULL, updated_at REAL NOT NULL);
              CREATE TABLE IF NOT EXISTS assistant_messages (
                id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT NOT NULL,
                role TEXT NOT NULL, content TEXT NOT NULL, created_at REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS assistant_messages_thread ON assistant_messages(thread_id, created_at);
              CREATE TABLE IF NOT EXISTS assistant_approvals (
                id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL,
                thread_id TEXT NOT NULL, node_id TEXT NOT NULL, node_title TEXT NOT NULL,
                node_kind TEXT NOT NULL, expected_revision INTEGER NOT NULL, edge_count INTEGER NOT NULL,
                status TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL,
                decided_at REAL, result TEXT);
              CREATE INDEX IF NOT EXISTS assistant_approvals_thread
                ON assistant_approvals(project_id, thread_id, created_at);
              CREATE TABLE IF NOT EXISTS assistant_usage (
                message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT NOT NULL,
                usage TEXT NOT NULL, created_at REAL NOT NULL);
              CREATE INDEX IF NOT EXISTS assistant_usage_thread
                ON assistant_usage(project_id, thread_id, created_at);
            """)

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=FULL")
        db.execute("BEGIN IMMEDIATE")
        try:
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def read(self, sql, args=()):
        with sqlite3.connect(self.path, timeout=15) as db:
            db.row_factory = sqlite3.Row
            return [dict(row) for row in db.execute(sql, args)]

    @staticmethod
    def replay(db, request_id, payload):
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        previous = db.execute("SELECT * FROM operations WHERE request_id=?", (request_id,)).fetchone()
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise Conflict("同一个 requestId 不能用于不同操作或参数")
            return fingerprint, json.loads(previous["result"])
        return fingerprint, None

    @staticmethod
    def remember(db, request_id, fingerprint, result):
        db.execute("INSERT INTO operations VALUES(?,?,?)", (request_id, fingerprint, json.dumps(result, ensure_ascii=False)))

    @staticmethod
    def project(row):
        return {"id": row["id"], "graph": json.loads(row["graph"]), "revision": row["revision"], "updatedAt": row["updated_at"]}

    @staticmethod
    def _private_file(directory: Path, name: str) -> Path | None:
        root = directory.resolve()
        path = (directory / name).resolve()
        return path if path.parent == root else None

    @staticmethod
    def _unlink_private(path: Path | None) -> None:
        if path is None:
            return
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # The database no longer exposes the deleted project. A file still
            # held by another process can be cleaned up after that handle closes.
            pass

    def delete_project(self, project_id: str, request_id: str, expected_revision: int) -> dict:
        payload = {"op": "delete-project", "id": project_id, "revision": expected_revision}
        asset_files: list[Path] = []
        export_files: list[Path] = []
        session_files: list[Path] = []
        image_files: list[tuple[str, Path | None]] = []
        video_files: list[tuple[str, Path | None, Path | None]] = []
        with self.transaction() as db:
            fingerprint, previous = self.replay(db, request_id, payload)
            if previous is not None:
                return previous
            row = db.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
            if not row:
                raise LookupError("项目不存在或已经删除")
            if row["revision"] != expected_revision:
                raise Conflict("项目内容已经更新，请刷新项目列表后重新确认删除")

            run_marks = ",".join("?" for _ in ACTIVE_RUN_STATUSES)
            active_runs = db.execute(
                f"SELECT COUNT(*) FROM runs WHERE project_id=? AND status IN ({run_marks})",
                (project_id, *ACTIVE_RUN_STATUSES),
            ).fetchone()[0]
            export_marks = ",".join("?" for _ in ACTIVE_EXPORT_STATUSES)
            active_exports = db.execute(
                f"SELECT COUNT(*) FROM exports WHERE project_id=? AND status IN ({export_marks})",
                (project_id, *ACTIVE_EXPORT_STATUSES),
            ).fetchone()[0]
            if active_runs or active_exports:
                raise Conflict("项目仍有正在处理或等待重试的生成/导出任务，请等待任务结束后再删除")

            graph = json.loads(row["graph"])
            image_ids = {node["imageId"] for node in graph["nodes"] if node.get("imageId")}
            video_ids = {node["videoId"] for node in graph["nodes"] if node.get("videoId")}
            run_rows = db.execute("SELECT id,snapshot FROM runs WHERE project_id=?", (project_id,)).fetchall()
            for run in run_rows:
                try:
                    snap = json.loads(run["snapshot"])
                    references = snap.get("references") or []
                    video_references = snap.get("videoReferences") or []
                except (TypeError, ValueError, AttributeError):
                    references = []
                    video_references = []
                image_ids.update(
                    reference["id"] for reference in references
                    if isinstance(reference, dict) and isinstance(reference.get("id"), str)
                )
                video_ids.update(
                    reference["id"] for reference in video_references
                    if isinstance(reference, dict) and isinstance(reference.get("id"), str)
                )
            export_rows = db.execute("SELECT id FROM exports WHERE project_id=?", (project_id,)).fetchall()
            thread_rows = db.execute("SELECT id,session_file FROM assistant_threads WHERE project_id=?", (project_id,)).fetchall()

            for run in run_rows:
                for suffix in (".mp4", ".png"):
                    path = self._private_file(self.assets, f"{run['id']}{suffix}")
                    if path and path.is_file():
                        asset_files.append(path)
            for export in export_rows:
                path = self._private_file(self.exports, f"{export['id']}.mp4")
                if path and path.is_file():
                    export_files.append(path)
            sessions_root = (self.directory / "assistant" / "sessions").resolve()
            for thread in thread_rows:
                if not thread["session_file"]:
                    continue
                path = Path(thread["session_file"]).resolve()
                if path.is_relative_to(sessions_root) and path.is_file():
                    session_files.append(path)

            db.execute("DELETE FROM assistant_usage WHERE project_id=?", (project_id,))
            removed_messages = db.execute("DELETE FROM assistant_messages WHERE project_id=?", (project_id,)).rowcount
            removed_approvals = db.execute("DELETE FROM assistant_approvals WHERE project_id=?", (project_id,)).rowcount
            removed_threads = db.execute("DELETE FROM assistant_threads WHERE project_id=?", (project_id,)).rowcount
            db.execute("DELETE FROM exports WHERE project_id=?", (project_id,))
            db.execute("DELETE FROM runs WHERE project_id=?", (project_id,))
            db.execute("DELETE FROM projects WHERE id=?", (project_id,))

            remaining_text = [item["graph"] for item in db.execute("SELECT graph FROM projects").fetchall()]
            remaining_text.extend(item["snapshot"] for item in db.execute("SELECT snapshot FROM runs").fetchall())
            removed_images = 0
            for image_id in sorted(image_ids):
                if any(image_id in text for text in remaining_text):
                    continue
                if db.execute("SELECT 1 FROM reference_images WHERE id=?", (image_id,)).fetchone():
                    db.execute("DELETE FROM reference_images WHERE id=?", (image_id,))
                    removed_images += 1
                    image_files.append((image_id, self._private_file(self.images, f"{image_id}.png")))

            removed_videos = 0
            for video_id in sorted(video_ids):
                if any(video_id in text for text in remaining_text):
                    continue
                vrow = db.execute("SELECT ext FROM reference_videos WHERE id=?", (video_id,)).fetchone()
                if vrow:
                    db.execute("DELETE FROM reference_videos WHERE id=?", (video_id,))
                    removed_videos += 1
                    video_files.append((
                        video_id,
                        self._private_file(self.videos, f"{video_id}{vrow['ext']}"),
                        self._private_file(self.videos, f"{video_id}.png"),
                    ))

            now = time.time()
            result = {
                "id": project_id, "deleted": True, "deletedAt": now,
                "removed": {
                    "runs": len(run_rows), "exports": len(export_rows), "threads": removed_threads,
                    "messages": removed_messages, "approvals": removed_approvals, "images": removed_images,
                    "videos": removed_videos,
                    "files": len(asset_files) + len(export_files) + len(session_files)
                    + sum(path is not None and path.is_file() for _, path in image_files)
                    + sum((p1 is not None and p1.is_file()) + (p2 is not None and p2.is_file()) for _, p1, p2 in video_files),
                },
            }
            self.remember(db, request_id, fingerprint, result)

        for path in asset_files + export_files + session_files:
            self._unlink_private(path)
        if image_files or video_files:
            # Keep the database write lock while checking again so a concurrent
            # upload of identical bytes cannot insert a row and then lose its file.
            with self.transaction() as db:
                for image_id, path in image_files:
                    if db.execute("SELECT 1 FROM reference_images WHERE id=?", (image_id,)).fetchone():
                        continue
                    self._unlink_private(path)
                for video_id, media_path, poster_path in video_files:
                    if db.execute("SELECT 1 FROM reference_videos WHERE id=?", (video_id,)).fetchone():
                        continue
                    self._unlink_private(media_path)
                    self._unlink_private(poster_path)
        return result

    def update_run(self, run_id, **fields):
        allowed = {"status", "task_id", "progress", "error", "remote_url", "attempts", "next_at"}
        if not fields.keys() <= allowed:
            raise ValueError("Invalid run field")
        fields["updated_at"] = time.time()
        with self.transaction() as db:
            db.execute(f"UPDATE runs SET {','.join(f'{key}=?' for key in fields)} WHERE id=?", (*fields.values(), run_id))

    def public_run(self, row):
        return {"id": row["id"], "projectId": row["project_id"], "sceneId": row["scene_id"],
                "version": row["version"], "mode": row["mode"], "snapshot": json.loads(row["snapshot"]),
                "status": row["status"], "taskId": row["task_id"], "progress": row["progress"],
                "error": row["error"], "createdAt": row["created_at"], "updatedAt": row["updated_at"],
                "assetUrl": f"/api/assets/{row['id']}" if row["status"] == "saved" else None,
                "posterUrl": f"/api/assets/{row['id']}/poster" if row["status"] == "saved" and (self.assets / f"{row['id']}.png").is_file() else None}
