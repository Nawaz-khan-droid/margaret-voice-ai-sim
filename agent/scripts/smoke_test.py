"""End-to-end smoke test: join a room as a student and expect Margaret's greeting.

Run the worker in one terminal, then from the agent directory:
    .\\.venv\\Scripts\\python.exe scripts\\smoke_test.py

Exits 0 once a transcript event with role=assistant arrives over the DataChannel.
"""

from __future__ import annotations

import asyncio
import datetime
import json
import os
import sys
import uuid
from pathlib import Path

from dotenv import dotenv_values
from livekit import api, rtc

AGENT_DIR = Path(__file__).resolve().parent.parent
TIMEOUT_SECONDS = 30.0
TRANSCRIPT_TOPIC = "margaret.transcript"
AGENT_NAME = "margaret"


def read_config() -> dict[str, str]:
    """Prefer process environment (cloud runners) then fall back to agent/.env."""
    file_values = dotenv_values(AGENT_DIR / ".env")
    values: dict[str, str] = {}
    for name in ("LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"):
        value = (os.environ.get(name) or file_values.get(name) or "").strip()
        if not value:
            raise SystemExit(
                f"Missing {name}. Set it in agent/.env or the current environment before running the smoke test."
            )
        values[name] = value
    return values


async def run_smoke_test() -> int:
    cfg = read_config()
    room_name = f"margaret-smoke-{uuid.uuid4().hex[:8]}"

    # Mint a short-lived student token; metadata requests the default voice.
    token = (
        api.AccessToken(cfg["LIVEKIT_API_KEY"], cfg["LIVEKIT_API_SECRET"])
        .with_identity(f"smoke-student-{uuid.uuid4().hex[:6]}")
        .with_name("Smoke Test")
        .with_metadata(json.dumps({"voice": "cartesia"}))
        .with_room_config(
            api.RoomConfiguration(
                agents=[api.RoomAgentDispatch(agent_name=AGENT_NAME)]
            )
        )
        .with_grants(
            api.VideoGrants(
                room_join=True,
                room=room_name,
                can_publish=True,
                can_subscribe=True,
                can_publish_data=True,
            )
        )
        .with_ttl(datetime.timedelta(seconds=120))
        .to_jwt()
    )

    room = rtc.Room()
    greeting_received = asyncio.Event()

    @room.on("data_received")
    def _on_data(packet: rtc.DataPacket) -> None:
        if packet.topic not in (None, TRANSCRIPT_TOPIC):
            return
        try:
            event = json.loads(packet.data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return
        if not isinstance(event, dict) or event.get("type") != "transcript":
            return
        text = str(event.get("text", "")).strip()
        role = str(event.get("role", ""))
        if text:
            print(f"[{role}] {text}", flush=True)
        if role == "assistant" and text:
            greeting_received.set()

    print(f"Connecting to room {room_name} ...", flush=True)
    await room.connect(cfg["LIVEKIT_URL"], token)
    try:
        await asyncio.wait_for(greeting_received.wait(), timeout=TIMEOUT_SECONDS)
        print("PASS: Margaret joined and her greeting arrived over the DataChannel.", flush=True)
        return 0
    except asyncio.TimeoutError:
        print(
            f"FAIL: no assistant transcript within {TIMEOUT_SECONDS:.0f}s. "
            "Check that the worker is running and see its logs.",
            file=sys.stderr,
            flush=True,
        )
        return 1
    finally:
        await room.disconnect()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run_smoke_test()))
