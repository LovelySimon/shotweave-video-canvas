from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

import imageio_ffmpeg

from .store import Store


def public_export(row):
    return {
        "id": row["id"], "projectId": row["project_id"], "title": row["title"],
        "clips": json.loads(row["clips"]), "status": row["status"], "error": row["error"],
        "createdAt": row["created_at"],
        "assetUrl": f"/api/exports/{row['id']}/video" if row["status"] == "ready" else None,
    }


async def ffmpeg(executable: str, *args: str, cwd: Path, probe: bool = False) -> str:
    process = await asyncio.create_subprocess_exec(
        executable, "-hide_banner", "-nostdin", *args, cwd=cwd,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    try:
        _, stderr = await asyncio.wait_for(process.communicate(), timeout=180)
    except (asyncio.CancelledError, TimeoutError):
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await process.communicate()
        raise
    if process.returncode and not probe:
        raise ValueError("视频读取或编码失败")
    return stderr.decode("utf-8", errors="replace")


async def render_export(store: Store, clips: list[dict], destination: Path):
    executable = imageio_ffmpeg.get_ffmpeg_exe()
    with tempfile.TemporaryDirectory(prefix="render-", dir=store.exports) as directory:
        work = Path(directory)
        video_segments, audio_segments = [], []
        for index, clip in enumerate(clips):
            source = store.assets / f"{clip['runId']}.mp4"
            title = clip["title"] or f"镜头 {index + 1}"
            if not source.is_file():
                raise ValueError(f"「{title}」的本地视频已缺失")
            video_segment = f"clip-{index:03}.mp4"
            audio_segment = f"clip-{index:03}.wav"
            media_input = ("-protocol_whitelist", "file", "-f", "mov", "-i", str(source))
            try:
                details = await ffmpeg(executable, *media_input, cwd=work, probe=True)
                has_audio = re.search(r"Stream #0:\d+[^\r\n]*: Audio:", details) is not None
                audio_input = media_input if has_audio else ("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo")
                # Normalize the video first so audio timestamps cannot trim the last video frame.
                await ffmpeg(
                    executable, "-loglevel", "error", *media_input, "-map", "0:v:0", "-an",
                    "-vf", "fps=30,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,"
                           "pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1",
                    "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p",
                    "-map_metadata", "-1", "-map_chapters", "-1", video_segment, cwd=work,
                )
                video = await ffmpeg(executable, "-i", video_segment, cwd=work, probe=True)
                duration = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", video)
                if not duration:
                    raise ValueError("无法确定片段时长")
                frames = round((int(duration[1]) * 3600 + int(duration[2]) * 60 + float(duration[3])) * 30)
                samples = frames * 1600  # 48 kHz / 30 fps
                await ffmpeg(
                    executable, "-loglevel", "error", *audio_input, "-map", "0:a:0",
                    "-af", f"aresample=48000:async=1:first_pts=0,apad=whole_len={samples},atrim=end_sample={samples}",
                    "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
                    "-map_metadata", "-1", audio_segment, cwd=work,
                )
            except (ValueError, TimeoutError) as exc:
                raise ValueError(f"「{title}」的视频无法处理，请检查所选版本或选用其他版本") from exc
            video_segments.append(video_segment)
            audio_segments.append(audio_segment)
        for name, segments in (("video.txt", video_segments), ("audio.txt", audio_segments)):
            (work / name).write_text("".join(f"file '{segment}'\n" for segment in segments), encoding="ascii")
        await ffmpeg(executable, "-loglevel", "error", "-f", "concat", "-safe", "1", "-i", "video.txt",
                     "-f", "concat", "-safe", "1", "-i", "audio.txt", "-map", "0:v:0", "-map", "1:a:0",
                     "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "result.mp4", cwd=work)
        (work / "result.mp4").replace(destination)


class ExportWorker:
    def __init__(self, store: Store):
        self.store = store

    async def run(self):
        with self.store.transaction() as db:
            db.execute("UPDATE exports SET status='queued' WHERE status='rendering'")
        while True:
            try:
                await self.step()
            except Exception:
                logging.getLogger(__name__).exception("整片导出队列暂时不可用")
            await asyncio.sleep(0.5)

    async def step(self):
        with self.store.transaction() as db:
            row = db.execute("SELECT * FROM exports WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
            if not row:
                return
            db.execute("UPDATE exports SET status='rendering',updated_at=? WHERE id=?", (time.time(), row["id"]))
        destination = self.store.exports / f"{row['id']}.mp4"
        status, error = "ready", None
        try:
            if not destination.is_file():
                await render_export(self.store, json.loads(row["clips"]), destination)
        except ValueError as exc:
            status, error = "failed", str(exc)
        except (OSError, RuntimeError, TimeoutError):
            status, error = "failed", "本地导出未完成，请检查 FFmpeg 或本地存储后重新导出"
        with self.store.transaction() as db:
            db.execute("UPDATE exports SET status=?,error=?,updated_at=? WHERE id=?",
                       (status, error, time.time(), row["id"]))
