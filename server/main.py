from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse

from .board import PIN_PROFILE
from .session import SimulationSession, find_ghdl, run_command

__all__ = ["app", "SimulationSession"]

app = FastAPI(title="LPRS1 Virtual FPGA Bench")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:4173", "http://localhost:4173", "http://terminal.local:4173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SESSIONS: dict[str, SimulationSession] = {}


def ghdl_version(ghdl: str) -> str:
    result = run_command([ghdl, "--version"], Path.cwd())
    return (result.stdout.splitlines() or ["GHDL"])[0]


@app.get("/api/health")
def health() -> dict[str, Any]:
    ghdl = find_ghdl()
    return {"ok": True, "ghdl": ghdl, "version": ghdl_version(ghdl)}


@app.get("/api/profile")
def profile() -> list[dict[str, str]]:
    return [{"pin": pin, "endpoint": endpoint, "label": label} for pin, (endpoint, label) in PIN_PROFILE.items()]


def _session(session_id: str) -> SimulationSession:
    session = SESSIONS.get(session_id)
    if session is None or not session.compiled:
        raise HTTPException(404, "Sesija ne postoji ili projekat nije kompajliran.")
    return session


@app.get("/api/sessions/{session_id}/wave.vcd")
def download_vcd(session_id: str) -> FileResponse:
    session = _session(session_id)
    if not session.vcd_path.exists():
        raise HTTPException(404, "VCD još nije generisan.")
    return FileResponse(session.vcd_path, media_type="text/plain", filename=f"{session.top}.vcd")


@app.get("/api/sessions/{session_id}/testbench.vhd")
def download_testbench(session_id: str) -> PlainTextResponse:
    session = _session(session_id)
    return PlainTextResponse(
        session.replay_testbench(),
        headers={"Content-Disposition": f'attachment; filename="{session.top}_replay_tb.vhd"'},
    )


def handle(session: SimulationSession, payload: dict[str, Any]) -> dict[str, Any]:
    message_type = payload.get("type")
    inputs = payload.get("inputs") or {}
    if message_type == "health":
        return {"type": "health", "ok": True, "sessionId": session.id, "toolchain": {"ghdl": session.ghdl, "version": ghdl_version(session.ghdl)}}
    if message_type == "compile":
        return session.compile(payload)
    if message_type == "input":
        return session.simulate(1, inputs)
    if message_type in {"step", "run"}:
        return session.simulate(int(payload.get("cycles", 1)), inputs)
    if message_type == "reset":
        return session.reset(inputs)
    if message_type in {"stop", "restart"}:
        return session.restart(inputs)
    return {"type": "error", "errors": [f"Nepoznata poruka: {message_type}"]}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        session = SimulationSession()
    except Exception as exc:
        await websocket.send_json({"type": "error", "errors": [str(exc)]})
        await websocket.close()
        return
    SESSIONS[session.id] = session
    try:
        while True:
            payload = await websocket.receive_json()
            try:
                response = await asyncio.to_thread(handle, session, payload)
            except Exception as exc:
                response = {"type": "error", "ok": False, "errors": str(exc).splitlines()[-40:]}
            if "seq" in payload:
                response["seq"] = payload["seq"]
            response.setdefault("request", payload.get("type"))
            await websocket.send_json(response)
    except WebSocketDisconnect:
        pass
    finally:
        SESSIONS.pop(session.id, None)
        await asyncio.to_thread(session.close)
