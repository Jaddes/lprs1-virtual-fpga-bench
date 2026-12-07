from __future__ import annotations

import asyncio
import glob
import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="LPRS1 Virtual FPGA Bench")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:4173", "http://localhost:4173", "http://terminal.local:4173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


PIN_ENDPOINTS = {
    "H6": "i_clk", "F1": "i_pb_rst", "C1": "i_pb_down", "D1": "i_pb_left",
    "E3": "i_pb_right", "C2": "i_pb_center", "E1": "i_pb_up",
    "K1": "i_sw[7]", "K2": "i_sw[6]", "N2": "i_sw[5]", "N3": "i_sw[4]",
    "M1": "i_sw[3]", "M2": "i_sw[2]", "L3": "i_sw[1]", "M3": "i_sw[0]",
    "D8": "o_led[7]", "C10": "o_led[6]", "C9": "o_led[5]", "B10": "o_led[4]",
    "A10": "o_led[3]", "A11": "o_led[2]", "A9": "o_led[1]", "A8": "o_led[0]",
    "J13": "o_mux_row_or_digit[0]", "K11": "o_mux_row_or_digit[1]", "K12": "o_mux_row_or_digit[2]",
    "J10": "o_mux_sel_color_or_7segm[0]", "H10": "o_mux_sel_color_or_7segm[1]",
    "H8": "o_n_col_or_7segm[0]", "K10": "o_n_col_or_7segm[1]", "H5": "o_n_col_or_7segm[2]",
    "H4": "o_n_col_or_7segm[3]", "J1": "o_n_col_or_7segm[4]", "J2": "o_n_col_or_7segm[5]",
    "L12": "o_n_col_or_7segm[6]", "J12": "o_n_col_or_7segm[7]",
    "B1": "o_sem_g", "H13": "o_sem_r", "E4": "o_sem_y",
}

DIRECT_BASES = {
    "iclk": "i_clk", "clk": "i_clk", "clock": "i_clk", "clock50": "i_clk",
    "ipbrst": "i_pb_rst", "irst": "i_pb_rst", "rst": "i_pb_rst", "reset": "i_pb_rst",
    "ipbdown": "i_pb_down", "idown": "i_pb_down", "down": "i_pb_down",
    "ipbleft": "i_pb_left", "ileft": "i_pb_left", "left": "i_pb_left",
    "ipbright": "i_pb_right", "iright": "i_pb_right", "right": "i_pb_right",
    "ipbcenter": "i_pb_center", "icenter": "i_pb_center", "center": "i_pb_center",
    "ipbup": "i_pb_up", "iup": "i_pb_up", "up": "i_pb_up",
    "isw": "i_sw", "sw": "i_sw", "switches": "i_sw",
    "oled": "o_led", "odata": "o_led", "led": "o_led", "ledr": "o_led",
    "omuxrowordigit": "o_mux_row_or_digit", "omuxrow": "o_mux_row_or_digit",
    "omuxselcoloror7segm": "o_mux_sel_color_or_7segm", "omuxselcolor": "o_mux_sel_color_or_7segm",
    "oncolor7segm": "o_n_col_or_7segm", "oncolor7segment": "o_n_col_or_7segm",
    "osemr": "o_sem_r", "osemy": "o_sem_y", "osemg": "o_sem_g",
}


@dataclass
class Port:
    name: str
    direction: str
    type_text: str
    left: int | None = None
    right: int | None = None

    @property
    def width(self) -> int:
        return 1 if self.left is None or self.right is None else abs(self.left - self.right) + 1

    @property
    def indices(self) -> list[int]:
        if self.left is None or self.right is None:
            return []
        step = -1 if self.left > self.right else 1
        return list(range(self.left, self.right + step, step))


def norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def find_ghdl() -> str:
    direct = shutil.which("ghdl")
    if direct:
        return direct
    pattern = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\ghdl.ghdl.*\bin\ghdl.exe")
    matches = glob.glob(pattern)
    if matches:
        return matches[0]
    raise FileNotFoundError("GHDL nije pronađen. Instalirajte GHDL 6.x i ponovo pokrenite backend.")


def parse_ports(source: str, top: str) -> list[Port]:
    entity = re.search(rf"entity\s+{re.escape(top)}\s+is\b", source, re.I)
    if not entity:
        raise ValueError(f"Nije pronađen entity '{top}' sa port deklaracijom.")
    port_start = re.search(r"\bport\s*\(", source[entity.end():], re.I)
    if not port_start:
        raise ValueError(f"Entity '{top}' nema port deklaraciju.")
    opening = entity.end() + port_start.end() - 1
    depth = 0
    closing = None
    for position in range(opening, len(source)):
        if source[position] == "(":
            depth += 1
        elif source[position] == ")":
            depth -= 1
            if depth == 0:
                closing = position
                break
    if closing is None:
        raise ValueError(f"Port deklaracija entity-ja '{top}' nije zatvorena.")
    port_block = source[opening + 1:closing]
    ports: list[Port] = []
    for declaration in port_block.split(";"):
        clean = re.sub(r"--.*", "", declaration).strip()
        if not clean:
            continue
        match = re.match(r"([\w\s,]+):\s*(in|out|inout|buffer)\s+(.+)", clean, re.I | re.S)
        if not match:
            continue
        names, direction, type_text = match.groups()
        type_text = " ".join(type_text.split())
        vector = re.search(r"\(\s*(\d+)\s+(downto|to)\s+(\d+)\s*\)", type_text, re.I)
        left = int(vector.group(1)) if vector else None
        right = int(vector.group(3)) if vector else None
        for name in names.split(","):
            ports.append(Port(name.strip(), direction.lower(), type_text, left, right))
    if not ports:
        raise ValueError(f"Entity '{top}' nema podržane portove.")
    return ports


def parse_qsf(text: str) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for line in text.splitlines():
        match = re.search(r"set_location_assignment\s+PIN_([A-Z0-9]+)\s+-to\s+(.+?)\s*$", line, re.I)
        if not match:
            continue
        pin, target = match.groups()
        target = target.strip().strip('"{}').replace("(", "[").replace(")", "]")
        endpoint = PIN_ENDPOINTS.get(pin.upper())
        if endpoint:
            mapping[target.lower()] = endpoint
    return mapping


def endpoint_for(port: Port, qsf: dict[str, str], index: int | None = None) -> str | None:
    candidates = [port.name.lower()]
    if index is not None:
        candidates = [f"{port.name.lower()}[{index}]", f"{port.name.lower()}({index})"]
    for candidate in candidates:
        if candidate in qsf:
            return qsf[candidate]
    base = DIRECT_BASES.get(norm(port.name))
    if not base:
        return None
    return f"{base}[{index}]" if index is not None and base in {"i_sw", "o_led", "o_mux_row_or_digit", "o_mux_sel_color_or_7segm", "o_n_col_or_7segm"} else base


def input_bit(endpoint: str | None, state: dict[str, Any]) -> str:
    if not endpoint:
        return "0"
    if endpoint.startswith("i_sw["):
        bit = int(re.search(r"\d+", endpoint).group())
        switches = state.get("switches", [False] * 8)
        position = 7 - bit
        return "1" if position < len(switches) and switches[position] else "0"
    button_names = {
        "i_pb_rst": "reset", "i_pb_up": "up", "i_pb_down": "down",
        "i_pb_left": "left", "i_pb_right": "right", "i_pb_center": "center",
    }
    if endpoint in button_names:
        return "1" if state.get("buttons", {}).get(button_names[endpoint], False) else "0"
    return "0"


def zero_literal(port: Port) -> str:
    return "'0'" if port.width == 1 else f'"{"0" * port.width}"'


def port_literal(port: Port, state: dict[str, Any], qsf: dict[str, str]) -> str:
    if port.width == 1:
        return f"'{input_bit(endpoint_for(port, qsf), state)}'"
    bits = "".join(input_bit(endpoint_for(port, qsf, index), state) for index in port.indices)
    return f'"{bits}"'


def output_expr(port: Port) -> str:
    kind = norm(port.type_text.split("(")[0])
    if port.width == 1:
        return f"sl_to_string({port.name})"
    if kind in {"unsigned", "signed"}:
        return f"slv_to_string(std_logic_vector({port.name}))"
    return f"slv_to_string({port.name})"


def build_testbench(top: str, ports: list[Port], qsf: dict[str, str], history: list[dict[str, Any]], period_ns: float) -> str:
    clock_port = next((p for p in ports if p.direction in {"in", "inout"} and endpoint_for(p, qsf) == "i_clk"), None)
    declarations = "\n".join(f"  signal {p.name} : {p.type_text} := {zero_literal(p)};" for p in ports)
    associations = ",\n".join(f"      {p.name} => {p.name}" for p in ports)
    lines: list[str] = []
    half = max(.001, period_ns / 2)
    for cycle, state in enumerate(history, 1):
        for port in ports:
            if port.direction not in {"in", "inout"} or port is clock_port:
                continue
            lines.append(f"    {port.name} <= {port_literal(port, state, qsf)};")
        if clock_port:
            lines.extend([
                f"    {clock_port.name} <= '0'; wait for {half:.6f} ns;",
                f"    {clock_port.name} <= '1'; wait for {half:.6f} ns;",
            ])
        else:
            lines.append(f"    wait for {period_ns:.6f} ns;")
        lines.append("    wait for 0 ns;")
        for port in ports:
            if port.direction in {"out", "buffer", "inout"}:
                lines.append(f'    report "LPRS_OUT|{cycle}|{port.name}|" & {output_expr(port)} severity note;')
    body = "\n".join(lines)
    return f"""library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

entity lprs1_generated_tb is end entity;

architecture bench of lprs1_generated_tb is
  function sl_to_string(s : std_logic) return string is
  begin
    case s is
      when '0' => return "0";
      when '1' => return "1";
      when 'Z' => return "Z";
      when others => return "X";
    end case;
  end;
  function slv_to_string(v : std_logic_vector) return string is
    variable result : string(1 to v'length);
    variable j : integer := 1;
  begin
    for i in v'range loop
      result(j) := sl_to_string(v(i))(1);
      j := j + 1;
    end loop;
    return result;
  end;
{declarations}
begin
  dut : entity work.{top}
    port map (
{associations}
    );

  stimulus : process
  begin
{body}
    wait;
  end process;
end architecture;
"""


def run_command(command: list[str], cwd: Path, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, cwd=cwd, text=True, capture_output=True, timeout=timeout, encoding="utf-8", errors="replace")


def parse_reports(text: str) -> list[tuple[int, str, str]]:
    results = []
    for line in text.splitlines():
        match = re.search(r"LPRS_OUT\|(\d+)\|([^|]+)\|([01XZ]+)", line)
        if match:
            results.append((int(match.group(1)), match.group(2), match.group(3)))
    return results


def values_to_endpoints(ports: list[Port], qsf: dict[str, str], values: dict[str, str]) -> dict[str, str]:
    raw: dict[str, str] = {}
    by_name = {p.name.lower(): p for p in ports}
    for name, value in values.items():
        port = by_name.get(name.lower())
        if not port:
            continue
        if port.width == 1:
            endpoint = endpoint_for(port, qsf)
            if endpoint:
                raw[endpoint] = value[-1]
        else:
            for position, index in enumerate(port.indices):
                endpoint = endpoint_for(port, qsf, index)
                if endpoint and position < len(value):
                    raw[endpoint] = value[position]
    return raw


def binary(raw: dict[str, str], base: str, high: int, low: int = 0) -> int:
    return int("".join(raw.get(f"{base}[{i}]", "0") if raw.get(f"{base}[{i}]", "0") in "01" else "0" for i in range(high, low - 1, -1)), 2)


def decode_board(samples: list[dict[str, str]], cycle: int, period_ns: float) -> dict[str, Any]:
    matrix = [["#26352f" for _ in range(8)] for _ in range(8)]
    digits = [[False for _ in range(8)] for _ in range(4)]
    colors = ["#45f1b2", "#ff6547", "#52d6ff", "#fff1c6"]
    for raw in samples:
        row = binary(raw, "o_mux_row_or_digit", 2)
        color = binary(raw, "o_mux_sel_color_or_7segm", 1)
        if 0 <= row < 8:
            for col in range(8):
                if raw.get(f"o_n_col_or_7segm[{col}]", "1") == "0":
                    matrix[row][col] = colors[color]
        if 0 <= row < 4:
            digits[row] = [raw.get(f"o_n_col_or_7segm[{segment}]", "1") == "0" for segment in range(8)]
    final = samples[-1] if samples else {}
    leds = [final.get(f"o_led[{bit}]", "0") == "1" for bit in range(7, -1, -1)]
    return {
        "leds": leds,
        "matrix": matrix,
        "sevenSegment": digits,
        "traffic": {
            "red": final.get("o_sem_r", "0") == "1",
            "yellow": final.get("o_sem_y", "0") == "1",
            "green": final.get("o_sem_g", "0") == "1",
        },
        "raw": final,
        "cycle": cycle,
        "timeNs": cycle * period_ns,
    }


def parse_vcd(path: Path, limit: int = 18) -> list[dict[str, Any]]:
    if not path.exists() or path.stat().st_size > 50_000_000:
        return []
    identifiers: dict[str, dict[str, Any]] = {}
    scopes: list[str] = []
    selected: list[str] = []
    events: dict[str, list[dict[str, Any]]] = {}
    scale = 1e-6
    current_time = 0
    in_header = True
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    for line in lines:
        stripped = line.strip()
        if in_header:
            if stripped.startswith("$timescale"):
                joined = stripped
                unit = re.search(r"(fs|ps|ns|us|ms)", joined)
                scale = {"fs": 1e-6, "ps": 1e-3, "ns": 1, "us": 1e3, "ms": 1e6}.get(unit.group(1), 1) if unit else 1
            elif stripped.startswith("$scope"):
                parts = stripped.split()
                if len(parts) >= 3: scopes.append(parts[2])
            elif stripped.startswith("$upscope") and scopes:
                scopes.pop()
            elif stripped.startswith("$var"):
                parts = stripped.split()
                if len(parts) >= 5:
                    width, code, name = int(parts[2]), parts[3], parts[4]
                    full_name = ".".join(scopes + [name])
                    identifiers[code] = {"name": full_name, "width": width}
                    if len(selected) < limit and not any(x in full_name.lower() for x in ("std_standard", "numeric_std")):
                        selected.append(code); events[code] = []
            elif stripped.startswith("$enddefinitions"):
                in_header = False
            continue
        if stripped.startswith("#"):
            try: current_time = int(stripped[1:])
            except ValueError: pass
        elif stripped and stripped[0] in "01xXzZ":
            code = stripped[1:]
            if code in events:
                value = stripped[0].upper()
                if not events[code] or events[code][-1]["v"] != value:
                    events[code].append({"t": round(current_time * scale, 3), "v": value})
        elif stripped.startswith("b"):
            parts = stripped.split()
            if len(parts) == 2 and parts[1] in events:
                value = parts[0][1:].upper()
                if not events[parts[1]] or events[parts[1]][-1]["v"] != value:
                    events[parts[1]].append({"t": round(current_time * scale, 3), "v": value})
    return [{**identifiers[code], "events": events[code][-512:]} for code in selected if events.get(code)]


class SimulationSession:
    def __init__(self) -> None:
        self.ghdl = find_ghdl()
        self.temp = tempfile.TemporaryDirectory(prefix="lprs1-bench-")
        self.root = Path(self.temp.name)
        self.top = ""
        self.ports: list[Port] = []
        self.qsf: dict[str, str] = {}
        self.history: list[dict[str, Any]] = []
        self.period_ns = 83.333
        self.compiled = False

    def close(self) -> None:
        self.temp.cleanup()

    def compile(self, payload: dict[str, Any]) -> dict[str, Any]:
        for item in self.root.iterdir():
            if item.is_file(): item.unlink()
            elif item.is_dir(): shutil.rmtree(item)
        self.top = re.sub(r"\W", "", payload.get("top", ""))
        if not self.top:
            raise ValueError("Top-level entity nije zadat.")
        self.period_ns = float(payload.get("clockPeriodNs", 83.333))
        files = payload.get("files", [])
        vhdl_files: list[Path] = []
        source_text = "\n".join(item.get("content", "") for item in files if str(item.get("name", "")).lower().endswith((".vhd", ".vhdl")))
        qsf_text = "\n".join(item.get("content", "") for item in files if str(item.get("name", "")).lower().endswith(".qsf"))
        self.ports = parse_ports(source_text, self.top)
        self.qsf = parse_qsf(qsf_text)
        for item in files:
            name = Path(str(item.get("name", ""))).name
            if not re.search(r"\.(vhd|vhdl|qsf|qpf|sdc)$", name, re.I):
                continue
            target = self.root / name
            target.write_text(str(item.get("content", "")), encoding="utf-8")
            if target.suffix.lower() in {".vhd", ".vhdl"}:
                vhdl_files.append(target)
        if not vhdl_files:
            raise ValueError("Projekat nema .vhd/.vhdl fajl.")
        logs = []
        for source in vhdl_files:
            result = run_command([self.ghdl, "-a", "--std=08", "-fsynopsys", source.name], self.root)
            logs.extend((result.stdout + result.stderr).splitlines())
            if result.returncode:
                self.compiled = False
                return {"type": "compiled", "ok": False, "errors": logs or [f"GHDL nije prihvatio {source.name}."]}
        self.history = [
            {"switches": [False] * 8, "buttons": {"reset": True}},
            {"switches": [False] * 8, "buttons": {"reset": True}},
            {"switches": [False] * 8, "buttons": {"reset": False}},
        ]
        self.compiled = True
        state = self.simulate(0)
        state.update({
            "type": "compiled", "ok": True,
            "logs": [f"GHDL analiza uspešna: {len(vhdl_files)} VHDL fajl(a).", f"Top: {self.top}; mapirano {sum(1 for p in self.ports if endpoint_for(p, self.qsf) or p.width > 1)} portova."],
            "ports": [{"name": p.name, "direction": p.direction, "type": p.type_text} for p in self.ports],
        })
        return state

    def append_cycles(self, inputs: dict[str, Any], count: int) -> None:
        count = max(1, min(count, 64))
        self.history.extend(json.loads(json.dumps(inputs)) for _ in range(count))
        if len(self.history) > 256:
            self.history = self.history[-256:]

    def simulate(self, extra_cycles: int, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        if not self.compiled:
            raise ValueError("Prvo kompajlirajte projekat.")
        if extra_cycles and inputs is not None:
            self.append_cycles(inputs, extra_cycles)
        tb = build_testbench(self.top, self.ports, self.qsf, self.history, self.period_ns)
        (self.root / "lprs1_generated_tb.vhd").write_text(tb, encoding="utf-8")
        commands = [
            [self.ghdl, "-a", "--std=08", "-fsynopsys", "lprs1_generated_tb.vhd"],
            [self.ghdl, "-e", "--std=08", "-fsynopsys", "lprs1_generated_tb"],
            [self.ghdl, "-r", "--std=08", "-fsynopsys", "lprs1_generated_tb", "--assert-level=error", "--vcd=wave.vcd"],
        ]
        combined = ""
        for command in commands:
            result = run_command(command, self.root, 40)
            combined += result.stdout + result.stderr
            if result.returncode:
                raise RuntimeError(combined.strip() or "GHDL simulacija nije uspela.")
        reports = parse_reports(combined)
        per_cycle: dict[int, dict[str, str]] = {}
        for cycle, name, value in reports:
            per_cycle.setdefault(cycle, {})[name] = value
        samples = [values_to_endpoints(self.ports, self.qsf, per_cycle[key]) for key in sorted(per_cycle)]
        return {
            "type": "state", "ok": True,
            "board": decode_board(samples, len(self.history), self.period_ns),
            "waveforms": parse_vcd(self.root / "wave.vcd"),
        }


@app.get("/api/health")
def health() -> dict[str, Any]:
    ghdl = find_ghdl()
    result = run_command([ghdl, "--version"], Path.cwd())
    return {"ok": True, "ghdl": ghdl, "version": (result.stdout.splitlines() or ["GHDL"])[0]}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        session = SimulationSession()
    except Exception as exc:
        await websocket.send_json({"type": "error", "errors": [str(exc)]})
        await websocket.close()
        return
    try:
        while True:
            payload = await websocket.receive_json()
            message_type = payload.get("type")
            try:
                if message_type == "health":
                    result = await asyncio.to_thread(run_command, [session.ghdl, "--version"], session.root)
                    version = (result.stdout.splitlines() or ["GHDL"])[0]
                    response = {"type": "health", "ok": True, "toolchain": {"ghdl": session.ghdl, "version": version}}
                elif message_type == "compile":
                    response = await asyncio.to_thread(session.compile, payload)
                elif message_type in {"input", "step", "run"}:
                    cycles = 1 if message_type == "input" else int(payload.get("cycles", 1))
                    response = await asyncio.to_thread(session.simulate, cycles, payload.get("inputs", {}))
                elif message_type == "reset":
                    inputs = payload.get("inputs", {})
                    asserted = json.loads(json.dumps(inputs)); asserted.setdefault("buttons", {})["reset"] = True
                    released = json.loads(json.dumps(inputs)); released.setdefault("buttons", {})["reset"] = False
                    session.append_cycles(asserted, 2); session.append_cycles(released, 1)
                    response = await asyncio.to_thread(session.simulate, 0)
                elif message_type == "stop":
                    response = {"type": "state", "ok": True, "logs": ["Simulacija pauzirana."]}
                else:
                    response = {"type": "error", "errors": [f"Nepoznata poruka: {message_type}"]}
            except Exception as exc:
                response = {"type": "error", "ok": False, "errors": str(exc).splitlines()[-30:]}
            await websocket.send_json(response)
    except WebSocketDisconnect:
        pass
    finally:
        session.close()
