#!/usr/bin/env python3
"""Optional LLM storm briefing: BOI + PIH AFDs + HRRR freezing levels -> 3-bullet call.

Reads public/data/forecast.json, writes the `briefing` field in place.
Falls back gracefully (leaves briefing null) when no API key is configured.

Supported providers (first key found wins):
  GEMINI_API_KEY  -> gemini-2.5-flash REST call (no extra deps)
  OPENAI_API_KEY  -> gpt-4o-mini chat completions
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import requests

DATA_PATH = Path(__file__).resolve().parent.parent / "public" / "data" / "forecast.json"

SYSTEM = (
    "You are a ski-weather forecaster for southern Idaho. Using the NWS Area "
    "Forecast Discussions and model freezing levels provided, output a "
    "'Weekend Corridor Call': exactly 3 bullets comparing Bogus Basin vs "
    "Soldier Mountain vs Sun Valley. Each bullet: mountain name, expected new "
    "snow, snow levels in feet, wind-hold risk, and one line on why it wins or "
    "loses this storm. Keep it under 120 words total. Plain text, no markdown headers."
)


def build_prompt(payload: dict) -> str:
    parts = []
    for office in ("BOI", "PIH"):
        afd = payload.get("afds", {}).get(office, {})
        text = (afd.get("text") or "")[:4000]
        parts.append(f"--- {office} AFD (issued {afd.get('issued')}) ---\n{text}")
    for r in payload.get("resorts", []):
        h = r.get("hrrr", {})
        parts.append(
            f"--- {r['name']} HRRR: 48h snow {(h.get('snow_48h_in'))} in, "
            f"freeze {h.get('freeze_48h_min_ft')}-{h.get('freeze_48h_max_ft')} ft "
            f"(base {r['base_ft']} / summit {r['summit_ft']}), "
            f"flag: {r.get('precip_flag', {}).get('level')} ---"
        )
    return "\n\n".join(parts)


def via_gemini(prompt: str, key: str) -> str:
    url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    resp = requests.post(
        url,
        params={"key": key},
        json={"system_instruction": {"parts": [{"text": SYSTEM}]},
               "contents": [{"parts": [{"text": prompt}]}]},
        timeout=60,
    )
    resp.raise_for_status()
    data = resp.json()
    return data["candidates"][0]["content"]["parts"][0]["text"].strip()


def via_openai(prompt: str, key: str) -> str:
    resp = requests.post(
        "https://api.openai.com/v1/chat/completions",
        headers={"Authorization": f"Bearer {key}"},
        json={"model": "gpt-4o-mini",
              "messages": [{"role": "system", "content": SYSTEM},
                           {"role": "user", "content": prompt}],
              "max_tokens": 400},
        timeout=60,
    )
    resp.raise_for_status()
    return resp.json()["choices"][0]["message"]["content"].strip()


def main() -> int:
    payload = json.loads(DATA_PATH.read_text())
    prompt = build_prompt(payload)
    key_gemini = os.environ.get("GEMINI_API_KEY", "")
    key_openai = os.environ.get("OPENAI_API_KEY", "")
    try:
        if key_gemini:
            text, provider = via_gemini(prompt, key_gemini), "gemini-2.5-flash"
        elif key_openai:
            text, provider = via_openai(prompt, key_openai), "gpt-4o-mini"
        else:
            print("no LLM key configured; leaving briefing null (frontend shows raw AFDs)")
            return 0
    except Exception as exc:  # noqa: BLE001 - briefing must never break the build
        print(f"briefing failed, leaving null: {exc}")
        return 0
    payload["briefing"] = {"provider": provider, "text": text}
    DATA_PATH.write_text(json.dumps(payload, indent=2))
    print(f"briefing written via {provider}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
