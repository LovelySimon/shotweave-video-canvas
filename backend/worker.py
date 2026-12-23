from __future__ import annotations

import asyncio
import json
import os
import time

from .config import Settings
from .provider import Provider, Rejected, SubmissionUnknown, render_demo
from .store import Store


class Worker:
    def __init__(self, store: Store, settings: Settings, provider: Provider):
        self.store, self.settings, self.provider = store, settings, provider
        self.task = None
        self.lock = None

    def recover(self):
        with self.store.transaction() as db:
            db.execute("UPDATE runs SET status='uncertain',error=? WHERE status='submitting' AND task_id IS NULL",
                       ("服务中断前已开始提交，结果待确认；不会自动重新创建任务。请核对服务商 task_id。",))
            db.execute("UPDATE runs SET status='generating',next_at=0 WHERE status IN ('querying','submitting') AND task_id IS NOT NULL")
            db.execute("UPDATE runs SET status='download_pending',next_at=0 WHERE status='downloading'")

    def start(self):
        self.lock = (self.store.directory / "worker.lock").open("a+b")
        self.lock.seek(0)
        if not self.lock.read(1):
            self.lock.write(b"0")
            self.lock.flush()
        self.lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(self.lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            self.lock.close()
            raise RuntimeError("此数据目录已有后台任务进程，请使用单个服务进程") from exc
        self.recover()
        self.task = asyncio.create_task(self.loop())

    async def stop(self):
        if self.task:
            self.task.cancel()
            try:
                await self.task
            except asyncio.CancelledError:
                pass
        if self.lock:
            self.lock.close()

    async def loop(self):
        while True:
            try:
                rows = self.store.read("SELECT id FROM runs WHERE mode=? AND status IN ('queued','generating','upstream_queued','poll_wait','download_pending','download_wait') AND next_at<=? ORDER BY created_at LIMIT 30",
                                       (self.settings.mode, time.time()))
                for row in rows:
                    if self.settings.mode == "live" and not self.settings.api_key:
                        break
                    await self.step(row["id"])
            except Exception:
                # Keep worker alive on temporary storage errors without logging credentials or upstream URLs.
                import logging
                logging.getLogger(__name__).error("后台任务暂时不可用，将继续检查；请检查本地存储")
            await asyncio.sleep(0.5)

    async def step(self, run_id):
        with self.store.transaction() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row or row["next_at"] > time.time() or row["mode"] != self.settings.mode:
                return
            row = dict(row)
            stage = {"queued": "submitting", "generating": "querying", "upstream_queued": "querying", "poll_wait": "querying",
                     "download_pending": "downloading", "download_wait": "downloading"}.get(row["status"])
            if not stage:
                return
            db.execute("UPDATE runs SET status=?,updated_at=? WHERE id=?", (stage, time.time(), run_id))
        snapshot = json.loads(row["snapshot"])
        protocol = snapshot.get("protocol") or ("common" if str(row.get("task_id") or "").startswith(("uv_", "req:")) else "minimax_h3")
        if stage == "submitting":
            try:
                task_id = f"demo-{run_id}" if row["mode"] == "demo" else await self.provider.submit(snapshot, request_id=run_id)
                self.store.update_run(run_id, status="generating", task_id=task_id, error=None,
                                      next_at=time.time() + (1 if row["mode"] == "demo" else self.settings.poll_seconds))
            except Rejected as exc:
                self.store.update_run(run_id, status="failed", error=str(exc))
            except SubmissionUnknown as exc:
                self.store.update_run(run_id, status="uncertain", error=str(exc))
            except Exception:
                self.store.update_run(run_id, status="uncertain", error="创建结果未能持久化，停止重提；请核对上游任务。")
        elif stage == "querying":
            try:
                if row["mode"] == "demo":
                    elapsed = time.time() - row["created_at"]
                    result = {"status": "succeeded" if elapsed >= 3 else "running", "progress": min(100, int(elapsed / 3 * 100)), "url": None}
                else:
                    result = await self.provider.query(row["task_id"], protocol=protocol)
                status = result["status"]
                if result.get("resolved_task_id"):
                    self.store.update_run(run_id, status="generating", task_id=result["resolved_task_id"], progress=result["progress"], error=None, attempts=0, next_at=time.time() + 2)
                elif status in {"failed", "cancelled", "canceled"}:
                    normalized = "cancelled" if status == "canceled" else status
                    err_msg = result.get("error") or ("上游任务已失败" if normalized == "failed" else "上游任务已取消")
                    self.store.update_run(run_id, status=normalized, error=err_msg)
                elif status == "succeeded":
                    self.store.update_run(run_id, status="download_pending", remote_url=result["url"], progress=result["progress"], attempts=0, next_at=0, error=None)
                else:
                    poll_wait = result.get("poll_after") or (1 if row["mode"] == "demo" else self.settings.poll_seconds)
                    self.store.update_run(run_id, status="upstream_queued" if status in {"queued", "pending"} else "generating",
                                          progress=result["progress"], error=None, attempts=0,
                                          next_at=time.time() + poll_wait)
            except SubmissionUnknown as exc:
                self.store.update_run(run_id, status="uncertain", error=str(exc))
            except Exception:
                attempts = row["attempts"] + 1
                self.store.update_run(run_id, status="poll_wait", attempts=attempts, next_at=time.time() + min(120, self.settings.poll_seconds * 2 ** min(attempts, 4)),
                                      error="查询暂未成功，将继续查询同一任务，不会重新生成。")
        elif stage == "downloading":
            try:
                destination = self.store.assets / f"{run_id}.mp4"
                if row["mode"] == "demo":
                    await asyncio.to_thread(render_demo, destination, int(run_id.replace("-", "")[:6], 16))
                else:
                    await self.provider.download(row["remote_url"], destination, allow_public_cdn=True, send_auth=(protocol != "common"))
                self.store.update_run(run_id, status="saved", error=None, attempts=0)
            except Exception as exc:
                attempts = row["attempts"] + 1
                permanent = isinstance(exc, ValueError)
                self.store.update_run(run_id, status="download_failed" if permanent or attempts >= 5 else "download_wait", attempts=attempts,
                                      next_at=time.time() + min(120, 5 * 2 ** attempts),
                                      error=str(exc) if permanent else "视频归档暂未成功；只重试下载，不会重新生成。上游地址可能有有效期。")
