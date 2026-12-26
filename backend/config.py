import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


@dataclass
class Settings:
    directory: Path = field(default_factory=lambda: Path(os.getenv("VIDEO_DATA_DIR", "data")).resolve())
    mode: str = field(default_factory=lambda: os.getenv("VIDEO_MODE", "demo"))
    api_base: str = field(default_factory=lambda: os.getenv("VIDEO_API_BASE", "https://api.huanling.icu").rstrip("/"))
    api_key: str = field(default_factory=lambda: os.getenv("VIDEO_API_KEY", ""))
    model: str = field(default_factory=lambda: os.getenv("VIDEO_MODEL", "minimax-h3-2K"))
    resolution: str = field(default_factory=lambda: os.getenv("VIDEO_RESOLUTION", ""))
    duration: int = field(default_factory=lambda: int((os.getenv("VIDEO_DURATION") or "10").strip()))
    download_hosts: set[str] = field(default_factory=lambda: set(filter(None, (h.strip().lower() for h in os.getenv("VIDEO_DOWNLOAD_HOSTS", "api.huanling.icu").split(",")))))
    poll_seconds: float = field(default_factory=lambda: max(1, float(os.getenv("VIDEO_POLL_SECONDS", "15"))))
    trust_env: bool = field(default_factory=lambda: os.getenv("VIDEO_TRUST_ENV", "true").strip().lower() not in {"0", "false", "no"})
    agent_provider: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_PROVIDER") or "deepseek").strip())
    agent_model: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_MODEL") or "deepseek-flash").strip())
    agent_api_base: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_BASE_URL") or "").strip().rstrip("/"))
    agent_api_key: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_API_KEY") or os.getenv("DEEPSEEK_API_KEY") or "").strip(), repr=False)
    agent_thinking: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_THINKING_LEVEL") or "off").strip().lower())
    agent_timeout: float = field(default_factory=lambda: max(10.0, float(os.getenv("CANVAS_AGENT_TIMEOUT_SECONDS", "120"))))
    agent_node: str = field(default_factory=lambda: (os.getenv("CANVAS_AGENT_NODE") or "node").strip())
    worker_enabled: bool = True

    def __post_init__(self):
        parsed = urlsplit(self.api_base)
        if self.mode not in {"demo", "live"}:
            raise ValueError("VIDEO_MODE 必须为 demo 或 live")
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("VIDEO_API_BASE 必须是 HTTPS 地址，不能包含凭据、查询或片段")
        self.model = self.model.strip() or "minimax-h3-2K"
        if any(ch.isspace() for ch in self.model) or len(self.model) > 120:
            raise ValueError("VIDEO_MODEL 不能包含空白字符且长度不能超过 120")
        legacy_h3 = self.model in {"minimax-h3-2K", "H3-768P", "MiniMax-H3"}
        if not self.resolution.strip():
            self.resolution = ("2K" if "2k" in self.model.lower() else "768P") if legacy_h3 else "720p"
        else:
            self.resolution = self.resolution.strip()
        max_dur = 15 if legacy_h3 else 60
        min_dur = 5 if legacy_h3 else 1
        if not isinstance(self.duration, int) or isinstance(self.duration, bool) or not (min_dur <= self.duration <= max_dur):
            raise ValueError(f"VIDEO_DURATION 必须为 {min_dur} 到 {max_dur} 之间的整数秒")
        if self.agent_thinking not in {"off", "minimal", "low", "medium", "high", "xhigh", "max"}:
            raise ValueError("CANVAS_AGENT_THINKING_LEVEL 必须为 off/minimal/low/medium/high/xhigh/max")

    @property
    def parameters(self) -> dict[str, str | int]:
        return {"model": self.model, "resolution": self.resolution, "duration": self.duration, "ratio": "16:9"}
