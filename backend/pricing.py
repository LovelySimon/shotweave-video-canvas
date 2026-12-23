from __future__ import annotations

"""
Verified Huanling AI video model pricing registry (standard period ×1 multiplier).
Source: https://api.huanling.icu/model-plaza (recorded 2026-12-21).
"""

PRICING_UPDATED_AT = "2026-12-21"

MODEL_PRICING: dict[str, dict] = {
    "seedance-2.6-official-a": {
        "displayName": "Seedance 2.6 · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "720p": {"standard": 0.55, "refVideo": 0.65},
            "1080p": {"standard": 1.60, "refVideo": 3.00},
            "4k": {"standard": 3.00, "refVideo": 5.00},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.6-flash-official-a": {
        "displayName": "Seedance 2.6 Flash · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "720p": {"standard": 0.12, "refVideo": 0.22},
            "1080p": {"standard": 0.55, "refVideo": 1.00},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.5-sec-a": {
        "displayName": "Seedance 2.5 · A 线",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "720p": {"standard": 0.32},
        },
    },
    "seedance-2.5-official-a": {
        "displayName": "Seedance 2.5 · A 官方",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.31, "refVideo": 0.30},
            "720p": {"standard": 0.55, "refVideo": 0.55},
            "1080p": {"standard": 1.60, "refVideo": 2.10},
            "4k": {"standard": 3.50, "refVideo": 4.65},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.5-job-w": {
        "displayName": "Seedance 2.5 · W 线",
        "currency": "¥",
        "unit": "job",
        "tiers": {
            "720p": {"standard": 6.00},
        },
    },
    "seedance-2.5-flash-official-a": {
        "displayName": "Seedance 2.5 Flash · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.25, "refVideo": 0.25},
            "720p": {"standard": 0.38, "refVideo": 0.35},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.0-official-a": {
        "displayName": "Seedance 2.0 · A 官方",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.25, "refVideo": 0.25},
            "720p": {"standard": 0.30, "refVideo": 0.30},
            "1080p": {"standard": 0.80, "refVideo": 1.30},
            "4k": {"standard": 1.90, "refVideo": 2.90},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.0-fast-job-h": {
        "displayName": "Seedance 2.0 Fast · H 线",
        "currency": "¥",
        "unit": "job",
        "tiers": {
            "720p": {"standard": 1.20},
        },
    },
    "seedance-2.0-fast-official-a": {
        "displayName": "Seedance 2.0 Fast · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.18, "refVideo": 0.15},
            "720p": {"standard": 0.26, "refVideo": 0.25},
        },
        "refVideoFormula": "per_output_second",
    },
    "seedance-2.0-mini-official-a": {
        "displayName": "Seedance 2.0 Mini · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.13, "refVideo": 0.10},
            "720p": {"standard": 0.18, "refVideo": 0.15},
        },
        "refVideoFormula": "per_output_second",
    },
    "muse-video-2.0-sec-a": {
        "displayName": "Muse Video 2.0 · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "720p": {"standard": 0.10},
        },
    },
    "minimax-h3-job-a": {
        "displayName": "MiniMax H3 · A",
        "currency": "¥",
        "unit": "job",
        "tiers": {
            "768p": {"standard": 0.60, "note": "2–15 秒"},
            "672p": {"standard": 0.60, "note": "20 / 30 秒"},
        },
    },
    "kling-4.5-preview-official-a": {
        "displayName": "Kling 4.5 Preview · A",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.28, "note": "样片档 · 可转正 1080p"},
            "1080p": {"standard": 0.70, "note": "正片档"},
        },
    },
    "happywan-official-a": {
        "displayName": "HappyWan · A 官方",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "480p": {"standard": 0.15, "refVideo": 0.15},
            "720p": {"standard": 0.30, "refVideo": 0.30},
            "1080p": {"standard": 0.60, "refVideo": 0.60},
        },
        "refVideoFormula": "output_plus_input_seconds",
    },
    "minimax-h3-2K": {
        "displayName": "MiniMax H3-2K",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "2K": {"standard": 0.10},
        },
    },
    "H3-768P": {
        "displayName": "MiniMax H3-768P",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "768P": {"standard": 0.06},
        },
    },
    "MiniMax-H3": {
        "displayName": "MiniMax H3",
        "currency": "¥",
        "unit": "second",
        "tiers": {
            "768P": {"standard": 0.06},
        },
    },
}


def pricing_for_model(model_id: str) -> dict | None:
    entry = MODEL_PRICING.get(model_id)
    if not entry:
        return None
    return {
        "currency": entry["currency"],
        "unit": entry["unit"],
        "updatedAt": PRICING_UPDATED_AT,
        "tiers": entry["tiers"],
        **({"refVideoFormula": entry["refVideoFormula"]} if entry.get("refVideoFormula") else {}),
    }


def display_name_for_model(model_id: str) -> str:
    entry = MODEL_PRICING.get(model_id)
    return entry["displayName"] if entry else model_id
