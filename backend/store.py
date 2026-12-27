from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Conflict(Exception):
    pass


class Store:
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.assets = directory / "assets"
        self.assets.mkdir(exist_ok=True)
        self.images = directory / "images"
        self.images.mkdir(exist_ok=True)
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
