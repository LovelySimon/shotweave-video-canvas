"""Local, immutable raster references. No external upload or guessed API schema."""
import base64
import hashlib
import io
import os
import subprocess
import tempfile
import warnings
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000


def _normalize_pil_image(source: Image.Image) -> tuple[str, bytes, int, int]:
    if source.width * source.height > MAX_IMAGE_PIXELS:
        raise ValueError("图片超过 1600 万像素限制")
    image = ImageOps.exif_transpose(source).convert("RGBA" if "A" in source.getbands() else "RGB")
    clean = Image.new(image.mode, image.size)
    clean.paste(image)
    output = io.BytesIO()
    clean.save(output, format="PNG")
    content = output.getvalue()
    return hashlib.sha256(content).hexdigest(), content, clean.width, clean.height


def decode_reference(data_url: str):
    try:
        prefix, encoded = data_url.split(",", 1)
        if prefix not in {"data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"}:
            raise ValueError("仅支持 PNG、JPEG、WebP 图片")
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_IMAGE_BYTES:
            raise ValueError("单张图片不能超过 2 MB")
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as source:
                if source.format not in {"PNG", "JPEG", "WEBP"} or source.width * source.height > MAX_IMAGE_PIXELS:
                    raise ValueError("图片格式无效或超过 1600 万像素")
                if getattr(source, "is_animated", False):
                    raise ValueError("请上传静态图片")
                return _normalize_pil_image(source)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ValueError("无法读取图片，请使用有效的 PNG、JPEG、WebP 静态图片") from exc


def extract_last_frame_png(video_path: Path) -> tuple[str, bytes, int, int]:
    """Extract the exact last decoded frame of a local MP4 video as a clean content-addressed PNG."""
    if not video_path.is_file():
        raise ValueError("视频文件缺失，无法截取尾帧")
    executable = imageio_ffmpeg.get_ffmpeg_exe()
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with tempfile.TemporaryDirectory(prefix="lastframe-") as tmpdir:
        out_png = Path(tmpdir) / "last.png"
        # Try fast seek near EOF first (-sseof -1); overwrite out_png for each frame so the final frame wins.
        commands = [
            [executable, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-sseof", "-1", "-i", str(video_path), "-vsync", "0", "-f", "image2", "-update", "1", str(out_png)],
            [executable, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", str(video_path), "-vsync", "0", "-f", "image2", "-update", "1", str(out_png)],
        ]
        extracted = False
        for cmd in commands:
            out_png.unlink(missing_ok=True)
            proc = subprocess.run(cmd, capture_output=True, timeout=45, creationflags=creationflags)
            if proc.returncode == 0 and out_png.is_file() and out_png.stat().st_size > 0:
                extracted = True
                break
        if not extracted:
            raise ValueError("无法从该视频解码尾帧，请确认视频文件完整")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(out_png) as source:
                    return _normalize_pil_image(source)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
            raise ValueError("截取的尾帧图像无效") from exc


def public_image(row):
    return {"id": row["id"], "url": f"/api/images/{row['id']}", "width": row["width"], "height": row["height"], "bytes": row["bytes"]}
