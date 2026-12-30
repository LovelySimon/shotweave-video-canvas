"""Local, immutable video references for V2V workflows (MP4 / MOV)."""
from __future__ import annotations

import hashlib
import io
import os
import re
import subprocess
import tempfile
import warnings
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, UnidentifiedImageError

MAX_VIDEO_BYTES = 50 * 1024 * 1024
MIN_VIDEO_DURATION = 1.0
MAX_VIDEO_DURATION = 60.0

ALLOWED_VIDEO_MIMES = {
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
}

_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_VIDEO_STREAM_RE = re.compile(r"Stream\s+#\d+:\d+[^\n]*Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})(?:\D|$)")
_AUDIO_STREAM_RE = re.compile(r"Stream\s+#\d+:\d+[^\n]*Audio:")


def normalize_video_mime(content_type: str | None) -> tuple[str, str]:
    raw = (content_type or "").split(";", 1)[0].strip().lower()
    if raw in ALLOWED_VIDEO_MIMES:
        return raw, ALLOWED_VIDEO_MIMES[raw]
    raise ValueError("仅支持 MP4 或 MOV 格式的参考视频")


def inspect_video_bytes(raw: bytes, mime: str) -> tuple[str, str, str, bytes, bytes, int, int, float, bool]:
    """Validate raw MP4/MOV bytes via ffmpeg, extract metadata and a clean PNG poster."""
    mime, ext = normalize_video_mime(mime)
    if not raw:
        raise ValueError("视频文件为空，请重新选择 MP4 或 MOV 文件")
    if len(raw) > MAX_VIDEO_BYTES:
        raise ValueError("单个参考视频不能超过 50 MB")

    executable = imageio_ffmpeg.get_ffmpeg_exe()
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with tempfile.TemporaryDirectory(prefix="refvideo-") as tmpdir:
        tmp_video = Path(tmpdir) / f"input{ext}"
        tmp_poster = Path(tmpdir) / "poster.png"
        tmp_video.write_bytes(raw)

        probe = subprocess.run(
            [executable, "-hide_banner", "-nostdin", "-i", str(tmp_video)],
            capture_output=True,
            timeout=30,
            creationflags=creationflags,
        )
        stderr = probe.stderr.decode("utf-8", errors="ignore")
        dur_match = _DURATION_RE.search(stderr)
        vid_match = _VIDEO_STREAM_RE.search(stderr)
        if not dur_match or not vid_match:
            raise ValueError("无法解析视频流信息，请使用有效的 MP4 或 MOV 视频文件")

        hours, minutes, seconds = int(dur_match.group(1)), int(dur_match.group(2)), float(dur_match.group(3))
        duration = round(hours * 3600 + minutes * 60 + seconds, 2)
        width, height = int(vid_match.group(1)), int(vid_match.group(2))
        has_audio = bool(_AUDIO_STREAM_RE.search(stderr))

        if duration < MIN_VIDEO_DURATION or duration > MAX_VIDEO_DURATION:
            raise ValueError("参考视频时长需在 1 到 60 秒之间")
        if width < 64 or height < 64 or width * height > 16_777_216:
            raise ValueError("参考视频分辨率超出支持范围")

        poster_proc = subprocess.run(
            [
                executable,
                "-hide_banner",
                "-nostdin",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(tmp_video),
                "-frames:v",
                "1",
                "-vf",
                "scale='min(960,iw)':-2",
                str(tmp_poster),
            ],
            capture_output=True,
            timeout=45,
            creationflags=creationflags,
        )
        if poster_proc.returncode != 0 or not tmp_poster.is_file() or tmp_poster.stat().st_size == 0:
            raise ValueError("无法从参考视频解码封面帧，请确认视频文件完整")

        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(tmp_poster) as img:
                    clean = img.convert("RGB")
                    out = io.BytesIO()
                    clean.save(out, format="PNG")
                    poster_bytes = out.getvalue()
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
            raise ValueError("参考视频封面帧无效") from exc

    video_id = hashlib.sha256(raw).hexdigest()
    return video_id, ext, mime, raw, poster_bytes, width, height, duration, has_audio


def inspect_local_video_file(video_path: Path, mime: str = "video/mp4"):
    if not video_path.is_file():
        raise ValueError("视频文件缺失，无法转为参考视频")
    raw = video_path.read_bytes()
    return inspect_video_bytes(raw, mime)


def public_video(row: dict) -> dict:
    return {
        "id": row["id"],
        "url": f"/api/videos/{row['id']}",
        "posterUrl": f"/api/videos/{row['id']}/poster",
        "mime": row["mime"],
        "ext": row["ext"],
        "width": row["width"],
        "height": row["height"],
        "duration": row["duration"],
        "hasAudio": bool(row["has_audio"]),
        "bytes": row["bytes"],
    }
