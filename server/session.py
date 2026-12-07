"""One interactive GHDL simulation per browser connection."""

from __future__ import annotations

import glob
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path, PurePosixPath
from typing import Any

from . import fastsim
from .board import ENDPOINT_PINS, PIN_PROFILE, BoardDecoder, endpoint_for, input_value, parse_qsf, port_bits
from .testbench import TB_NAME, interactive_testbench, layout, replay_testbench
from .vcd import IncrementalVcd
from .vhdl import Diagnostic, Entity, enum_types, guess_top, instrument_enums, parse_diagnostics, parse_entities

GHDL_FLAGS = ["--std=08", "-fsynopsys", "-frelaxed"]
MAX_CYCLES_PER_COMMAND = 2_000_000
SOURCE_SUFFIXES = (".vhd", ".vhdl", ".qsf", ".qpf", ".sdc")
NORMALISE = {"0": "0", "1": "1", "L": "0", "H": "1", "Z": "Z"}  # std_ulogic characters from to_string


def find_ghdl() -> str:
    direct = shutil.which("ghdl")
    if direct:
        return direct
    pattern = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\ghdl.ghdl.*\bin\ghdl.exe")
    matches = glob.glob(pattern)
    if matches:
        return matches[0]
    raise FileNotFoundError("GHDL nije pronađen. Instalirajte GHDL 6.x (winget install ghdl.ghdl.ucrt64.mcode) i ponovo pokrenite backend.")


def run_command(command: list[str], cwd: Path, timeout: int = 60) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, cwd=cwd, text=True, capture_output=True, timeout=timeout, encoding="utf-8", errors="replace")


def safe_relative(name: str) -> PurePosixPath | None:
    parts = [p for p in PurePosixPath(name.replace("\\", "/")).parts if p not in ("", ".", "/")]
    if not parts or any(p == ".." or ":" in p for p in parts):
        return None
    return PurePosixPath(*parts)


def merge_states(first: dict[str, Any], second: dict[str, Any]) -> dict[str, Any]:
    """Combine two consecutive `_run` responses so no waveform delta or log is lost."""
    merged = dict(first["waveDelta"])
    for key, events in second["waveDelta"].items():
        merged[key] = merged.get(key, []) + events
    result = {**second, "waveDelta": merged}
    if "waveSignals" in first:
        result["waveSignals"] = first["waveSignals"]
    logs = first.get("logs", []) + second.get("logs", [])
    if logs:
        result["logs"] = logs
    result["elapsedMs"] = round(first.get("elapsedMs", 0) + second.get("elapsedMs", 0), 2)
    return result


class CompileError(Exception):
    def __init__(self, diagnostics: list[Diagnostic], logs: list[str]) -> None:
        super().__init__("\n".join(logs))
        self.diagnostics = diagnostics
        self.logs = logs


class SimulationSession:
    def __init__(self) -> None:
        self.id = uuid.uuid4().hex
        self.ghdl = find_ghdl()
        self.temp = tempfile.TemporaryDirectory(prefix="lprs1-bench-")
        self.root = Path(self.temp.name)
        self.lock = threading.RLock()
        self.process: subprocess.Popen[str] | None = None
        self.lines: queue.Queue[str | None] = queue.Queue()
        self.top = ""
        self.entities: dict[str, Entity] = {}
        self.ports = []
        self.qsf: dict[str, str] = {}
        self.qsf_pins: dict[str, str] = {}
        self.enum_meta: dict[str, dict[str, Any]] = {}
        self.period_ns = 83.333
        self.compiled = False
        self.cycle = 0
        self.input_log: list[list[Any]] = []
        self.decoder = BoardDecoder(self.period_ns)
        self.vcd: IncrementalVcd | None = None
        self.sent_definitions = False
        self.fast: fastsim.FastModel | None = None

    # ------------------------------------------------------------------ lifecycle
    @property
    def period_fs(self) -> int:
        return max(2, round(self.period_ns * 1_000_000))

    @property
    def sim_dir(self) -> Path:
        return self.root / "sim"

    @property
    def vcd_path(self) -> Path:
        return self.sim_dir / "wave.vcd"

    def close(self) -> None:
        self._stop_process()
        self.temp.cleanup()

    def _stop_process(self) -> None:
        process, self.process = self.process, None
        if process is None:
            return
        try:
            if process.poll() is None and process.stdin:
                process.stdin.write("Q\n")
                process.stdin.flush()
                process.wait(timeout=2)
        except Exception:
            pass
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        for stream in (process.stdin, process.stdout):
            try:
                if stream:
                    stream.close()
            except Exception:
                pass

    # ------------------------------------------------------------------ compile
    def _ghdl(self, args: list[str], cwd: Path, workdir: str) -> subprocess.CompletedProcess[str]:
        return run_command([self.ghdl, *args[:1], *GHDL_FLAGS, f"--workdir={workdir}", *args[1:]], cwd, 120)

    def compile(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            try:
                return self._compile(payload)
            except CompileError as error:
                self.compiled = False
                return {
                    "type": "compiled", "ok": False,
                    "errors": error.logs or ["Kompajliranje nije uspelo."],
                    "diagnostics": [d.as_dict() for d in error.diagnostics],
                }

    def _compile(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._stop_process()
        self.compiled = False
        for item in self.root.iterdir():
            shutil.rmtree(item) if item.is_dir() else item.unlink()
        src_dir = self.root / "src"
        src_dir.mkdir()
        self.sim_dir.mkdir()
        (src_dir / "work").mkdir()
        (self.sim_dir / "work").mkdir()

        self.period_ns = float(payload.get("clockPeriodNs") or 83.333)
        if not (0.01 <= self.period_ns <= 1e9):
            raise CompileError([], [f"Period takta {self.period_ns} ns nije podržan."])

        vhdl: dict[str, str] = {}
        qsf_text = ""
        for item in payload.get("files", []):
            rel = safe_relative(str(item.get("name", "")))
            if rel is None or not rel.name.lower().endswith(SOURCE_SUFFIXES):
                continue
            content = str(item.get("content", ""))
            target = src_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
            if rel.suffix.lower() in {".vhd", ".vhdl"}:
                vhdl[rel.as_posix()] = content
            elif rel.suffix.lower() == ".qsf":
                qsf_text += content + "\n"
        if not vhdl:
            raise CompileError([], ["Projekat nema .vhd/.vhdl fajl."])

        self.qsf, self.qsf_pins, qsf_top = parse_qsf(qsf_text)
        self.entities = parse_entities(vhdl)
        requested = re.sub(r"\W", "", str(payload.get("top", "")))
        logs: list[str] = []
        if requested and requested.lower() in self.entities:
            self.top = self.entities[requested.lower()].name
        else:
            guessed = guess_top(vhdl, self.entities, qsf_top)
            if not guessed:
                raise CompileError([], ["Nije pronađen nijedan entitet sa portovima."])
            if requested:
                logs.append(f"Entitet '{requested}' ne postoji; koristim '{guessed}'.")
            self.top = guessed
        self.ports = self.entities[self.top.lower()].ports
        unsupported = [p.name for p in self.ports if not p.supported]
        if unsupported:
            logs.append("Portovi nepodržanog tipa ostaju na podrazumevanoj vrednosti: " + ", ".join(unsupported))

        # 1) Analyse the user's files exactly as written: diagnostics point at real lines.
        files = sorted(vhdl)
        result = self._ghdl(["-i", *files], src_dir, "work")
        output = result.stdout + result.stderr
        if result.returncode:
            raise CompileError(parse_diagnostics(output), logs + output.strip().splitlines())
        result = self._ghdl(["-m", self.top], src_dir, "work")
        output = result.stdout + result.stderr
        if result.returncode:
            raise CompileError(parse_diagnostics(output), logs + output.strip().splitlines())
        warnings = [d for d in parse_diagnostics(output) if d.severity == "warning"]
        logs.append(f"GHDL analiza uspešna: {len(files)} VHDL fajl(a), top-level '{self.top}'.")
        types = enum_types(vhdl)

        # 2) Fast engine: synthesize with GHDL and translate the netlist to JavaScript.
        self.fast = None
        lay = layout(self.ports, self.qsf)
        started = time.perf_counter()
        try:
            verilog = fastsim.synthesize(self.ghdl, GHDL_FLAGS, src_dir, "work", self.top)
            self.fast = fastsim.build(
                verilog, self.top, self.ports, self.qsf, lay.clock.name if lay.clock else None,
                fastsim.signal_types(vhdl, types),
            )
            info = self.fast.info
            logs.append(
                f"Brzi engine spreman ({round((time.perf_counter() - started) * 1000)} ms): sintetisano "
                f"{info['registers']} bitova registara, {info['combNodes']} kombinacionih čvorova"
                + (", izvedeni taktovi/asinhroni događaji" if not info["fastPath"] else "") + "."
            )
        except fastsim.FastSimError as error:
            logs.append(f"Brzi engine nije dostupan: {error} Simulacija ide kroz GHDL.")
        except (subprocess.TimeoutExpired, OSError) as error:
            logs.append(f"Brzi engine nije dostupan ({type(error).__name__}). Simulacija ide kroz GHDL.")

        # 3) Build the simulation copy with FSM instrumentation and the interactive testbench.
        for attempt in ("instrumented", "plain"):
            self.enum_meta = {}
            for name, text in vhdl.items():
                if attempt == "instrumented":
                    text, meta = instrument_enums(text, types)
                    self.enum_meta.update(meta)
                target = self.sim_dir / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            tb = interactive_testbench(self.top, self.ports, self.qsf, self.period_fs)
            (self.sim_dir / f"{TB_NAME}.vhd").write_text(tb, encoding="utf-8")
            shutil.rmtree(self.sim_dir / "work")
            (self.sim_dir / "work").mkdir()
            result = self._ghdl(["-i", *files, f"{TB_NAME}.vhd"], self.sim_dir, "work")
            if not result.returncode:
                result = self._ghdl(["-m", TB_NAME], self.sim_dir, "work")
            if not result.returncode:
                break
            if attempt == "plain":
                output = result.stdout + result.stderr
                raise CompileError(parse_diagnostics(output), logs + ["Generisani testbench nije prihvaćen:"] + output.strip().splitlines())
            logs.append("FSM instrumentacija preskočena (GHDL je nije prihvatio).")
        if self.enum_meta:
            logs.append("FSM stanja vidljiva u analizatoru: " + ", ".join(str(m["signal"]) for m in self.enum_meta.values()))

        self.compiled = True
        state = self.restart(payload.get("inputs") or {})
        lay = layout(self.ports, self.qsf)
        mapped = sum(1 for p, i in lay.inputs + lay.outputs if endpoint_for(p, self.qsf, i)) + (1 if lay.clock else 0)
        logs.append(f"Mapirano {mapped} bitova portova na LPRS1 pinove{' (prema QSF)' if self.qsf else ' (prema imenima portova)'}.")
        if not lay.clock:
            logs.append("Nema takt porta na pinu H6: dizajn se izvršava kao kombinaciona mreža (jedan korak = jedan period).")
        state.update({
            "type": "compiled", "ok": True, "top": self.top,
            "logs": logs + state.get("logs", []),
            "diagnostics": [d.as_dict() for d in warnings],
            "ports": [{"name": p.name, "direction": p.direction, "type": p.type_text, "supported": p.supported} for p in self.ports],
            "pinMap": self.pin_map(),
            "entities": sorted(e.name for e in self.entities.values()),
            "sessionId": self.id,
        })
        if self.fast is not None:
            state["fast"] = self.fast_payload()
        return state

    def fast_payload(self) -> dict[str, Any]:
        assert self.fast is not None
        lay = layout(self.ports, self.qsf)
        return {
            "code": self.fast.code,
            "waveSignals": self.fast.wave_signals,
            "info": self.fast.info,
            "periodNs": self.period_ns,
            "inEndpoints": fastsim.IN_ENDPOINTS,
            "outEndpoints": fastsim.OUT_ENDPOINTS,
            # endpoint of every input bit, in replay-testbench order (for testbench export)
            "tbInputs": lay.input_endpoints(self.qsf),
        }

    def pin_map(self) -> list[dict[str, Any]]:
        rows = []
        for port in self.ports:
            for index in port_bits(port):
                name = port.name if index is None else f"{port.name}[{index}]"
                endpoint = endpoint_for(port, self.qsf, index) if port.supported or port.is_input else None
                pin = self.qsf_pins.get(name.lower()) or (ENDPOINT_PINS.get(endpoint) if endpoint else None)
                rows.append({
                    "port": name, "direction": port.direction, "pin": pin, "endpoint": endpoint,
                    "component": PIN_PROFILE[pin][1] if pin in PIN_PROFILE else None,
                })
        return rows

    # ------------------------------------------------------------------ process I/O
    def _reader(self, process: subprocess.Popen[str]) -> None:
        assert process.stdout
        target = self.lines
        try:
            for line in process.stdout:
                target.put(line.rstrip("\r\n"))
        except (ValueError, OSError):
            pass  # stream closed by _stop_process
        target.put(None)

    def restart(self, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        """(Re)start at t = 0: reset held for 2 cycles, then released, with the switches where they are."""
        if not self.compiled:
            raise ValueError("Prvo kompajlirajte projekat.")
        with self.lock:
            self._stop_process()
            if self.vcd_path.exists():
                self.vcd_path.unlink()
            self.lines = queue.Queue()
            self.process = subprocess.Popen(
                [self.ghdl, "-r", *GHDL_FLAGS, "--workdir=work", TB_NAME, "--vcd=wave.vcd", "--ieee-asserts=disable-at-0"],
                cwd=self.sim_dir, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, bufsize=1, encoding="utf-8", errors="replace",
            )
            threading.Thread(target=self._reader, args=(self.process,), daemon=True).start()
            self.cycle = 0
            self.input_log = []
            self.decoder = BoardDecoder(self.period_ns)
            self.vcd = IncrementalVcd(self.vcd_path, self.top, self.enum_meta, [p.name for p in self.ports])
            self.sent_definitions = False
            switches = list((inputs or {}).get("switches") or [False] * 8)
            idle = {"switches": switches, "buttons": {}}
            first = self._run(2, {"switches": switches, "buttons": {"reset": True}})
            state = merge_states(first, self._run(1, idle))
            state["restarted"] = True
            state["logs"] = ["Simulacija pokrenuta od t = 0 (reset aktivan 2 takta)."] + state.get("logs", [])
            return state

    def _input_bits(self, inputs: dict[str, Any]) -> str:
        lay = layout(self.ports, self.qsf)
        return "".join(input_value(endpoint_for(p, self.qsf, i), inputs) for p, i in lay.inputs)

    def _run(self, cycles: int, inputs: dict[str, Any]) -> dict[str, Any]:
        process = self.process
        if process is None or process.poll() is not None or process.stdin is None:
            raise RuntimeError("GHDL simulacija nije aktivna. Pritisnite Stop/Reset ili ponovo kompajlirajte.")
        cycles = max(1, min(int(cycles), MAX_CYCLES_PER_COMMAND))
        bits = self._input_bits(inputs)
        started = time.perf_counter()
        process.stdin.write(f"C {cycles} #{bits}\n")
        process.stdin.flush()
        if self.input_log and self.input_log[-1][1] == bits:
            self.input_log[-1][0] += cycles
        else:
            self.input_log.append([cycles, bits])

        lay = layout(self.ports, self.qsf)
        endpoints = lay.output_endpoints(self.qsf)
        samples: list[tuple[int, dict[str, str]]] = []
        logs: list[str] = []
        deadline = time.monotonic() + 30 + cycles / 20_000
        while True:
            try:
                line = self.lines.get(timeout=max(0.1, deadline - time.monotonic()))
            except queue.Empty:
                self._stop_process()
                raise RuntimeError(f"GHDL nije odgovorio na vreme ({cycles} taktova). Simulacija je zaustavljena.")
            if line is None:
                self.process = None
                raise RuntimeError("\n".join(logs[-40:] + ["GHDL simulacija se završila (assert/failure ili greška u izvršavanju)."]))
            if line.startswith("O "):
                _, cyc, values = (line.split(" ", 2) + [""])[:3]
                raw = {ep: NORMALISE.get(values[k], "X") for k, ep in enumerate(endpoints) if ep and k < len(values)}
                samples.append((int(cyc), raw))
            elif line.startswith("D "):
                self.cycle = int(line[2:])
                break
            elif line.strip():
                if len(logs) < 200:
                    logs.append(line.strip())
        self.decoder.apply(samples, self.cycle)
        delta = self.vcd.read() if self.vcd else {}
        response: dict[str, Any] = {
            "type": "state", "ok": True,
            "board": self.decoder.state(self.cycle),
            "waveDelta": delta,
            "simTimeFs": self.cycle * self.period_fs,
            "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
        }
        if self.vcd and not self.vcd.in_header and not self.sent_definitions:
            response["waveSignals"] = self.vcd.definitions()
            self.sent_definitions = True
        if logs:
            response["logs"] = logs
        return response

    # ------------------------------------------------------------------ public API
    def simulate(self, cycles: int, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        if not self.compiled:
            raise ValueError("Prvo kompajlirajte projekat.")
        with self.lock:
            return self._run(max(1, cycles), inputs or {})

    def reset(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """Hold the reset button for two cycles, then release it."""
        with self.lock:
            pressed = {**inputs, "buttons": {**(inputs.get("buttons") or {}), "reset": True}}
            released = {**inputs, "buttons": {**(inputs.get("buttons") or {}), "reset": False}}
            return merge_states(self._run(2, pressed), self._run(1, released))

    def replay_testbench(self, log: list[tuple[int, str]] | None = None) -> str:
        entries = log if log is not None else [(c, b) for c, b in self.input_log]
        return replay_testbench(self.top, self.ports, self.qsf, self.period_fs, entries)
