"""Incremental VCD reader for a file that GHDL is still writing."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

HIDDEN_PREFIXES = ("standard", "textio", "std_logic_1164", "numeric_std", "std_logic_arith", "std_logic_unsigned", "std_logic_signed", "env")
TB_NAME = "lprs1_generated_tb"
FLUSH_SIGNAL = "lprs_vcd_flush"


class IncrementalVcd:
    def __init__(self, path: Path, top: str, enum_meta: dict[str, dict[str, Any]] | None = None, ports: list[str] | None = None) -> None:
        self.path = path
        self.top = top
        self.ports = {p.lower() for p in (ports or [])}
        self.enum_meta = enum_meta or {}
        self.offset = 0
        self.partial = ""
        self.in_header = True
        self.header_lines: list[str] = []
        self.scale_fs = 1
        self.time_fs = 0
        self.signals: dict[str, dict[str, Any]] = {}  # code -> definition
        self.order: list[str] = []
        self.last: dict[str, str] = {}

    # ------------------------------------------------------------------ header
    def _display_name(self, scopes: list[str], name: str) -> tuple[str, str] | None:
        """Names relative to the design under test; testbench-level copies of the ports are skipped."""
        path = list(scopes)
        if not path or path[0].lower() != TB_NAME:
            return None
        if len(path) < 2 or path[1].lower() != "dut":
            return None  # testbench signals duplicate the DUT ports
        path = [p for p in path[2:] if not p.lower().startswith("lprs_fsm_")]
        group = "port" if not path and name.lower() in self.ports else "internal"
        return ".".join(path + [name]), group

    def _parse_header(self) -> None:
        scopes: list[str] = []
        joined = " ".join(self.header_lines)
        unit = re.search(r"\$timescale\s+(\d+)\s*(fs|ps|ns|us|ms|s)\s+\$end", joined)
        if unit:
            self.scale_fs = int(unit.group(1)) * {"fs": 1, "ps": 10**3, "ns": 10**6, "us": 10**9, "ms": 10**12, "s": 10**15}[unit.group(2)]
        for token_line in re.findall(r"\$(?:scope|upscope|var)[^$]*\$end", joined):
            parts = token_line.split()
            if parts[0] == "$scope" and len(parts) >= 3:
                scopes.append(parts[2])
            elif parts[0] == "$upscope" and scopes:
                scopes.pop()
            elif parts[0] == "$var" and len(parts) >= 5:
                kind, width, code, name = parts[1], int(parts[2]), parts[3], parts[4]
                if scopes and scopes[0].lower() in HIDDEN_PREFIXES:
                    continue
                base = re.sub(r"\[.*$", "", name)
                if base.lower() == FLUSH_SIGNAL or code in self.signals:
                    continue
                named = self._display_name(scopes, base)
                if named is None:
                    continue
                display, group = named
                definition: dict[str, Any] = {"id": code, "name": display, "width": width, "kind": kind, "group": group}
                meta = self.enum_meta.get(base.lower())
                if meta:
                    definition["name"] = (self._display_name(scopes, str(meta["signal"])) or (str(meta["signal"]), ""))[0]
                    definition["enum"] = meta["literals"]
                    definition["group"] = "fsm"
                    definition["width"] = 1 if width == 1 else width
                self.signals[code] = definition
                self.order.append(code)

    def definitions(self) -> list[dict[str, Any]]:
        return [self.signals[code] for code in self.order]

    # ------------------------------------------------------------------ body
    def read(self) -> dict[str, list[list[Any]]]:
        """Return new value changes since the previous call: id -> [[t_fs, value], ...]."""
        if not self.path.exists():
            return {}
        with self.path.open("rb") as handle:
            handle.seek(self.offset)
            chunk = handle.read()
        if not chunk:
            return {}
        self.offset += len(chunk)
        text = self.partial + chunk.decode("utf-8", errors="replace")
        lines = text.split("\n")
        self.partial = lines.pop()  # incomplete tail
        delta: dict[str, list[list[Any]]] = {}
        for line in lines:
            line = line.strip()
            if not line:
                continue
            if self.in_header:
                self.header_lines.append(line)
                if line.startswith("$enddefinitions"):
                    self.in_header = False
                    self._parse_header()
                continue
            head = line[0]
            if head == "#":
                try:
                    self.time_fs = int(line[1:]) * self.scale_fs
                except ValueError:
                    pass
                continue
            if head in "01xXzZuU-":
                code, value = line[1:], head.upper()
            elif head in "bB":
                parts = line.split()
                if len(parts) != 2:
                    continue
                code, value = parts[1], parts[0][1:].upper()
            elif head in "rR":
                parts = line.split()
                if len(parts) != 2:
                    continue
                code, value = parts[1], parts[0][1:]
            else:
                continue  # $dumpvars etc.
            definition = self.signals.get(code)
            if definition is None:
                continue
            if definition.get("kind") == "integer" or definition.get("enum"):
                value = str(int(value, 2)) if re.fullmatch(r"[01]+", value) else value
                if definition.get("kind") == "integer" and len(line) and value.isdigit() and definition["width"] == 32:
                    number = int(value)
                    value = str(number - (1 << 32)) if number >= 1 << 31 else value
            elif definition["width"] > 1 and re.fullmatch(r"[01]+", value):
                value = value.rjust(definition["width"], "0")
            if self.last.get(code) == value:
                continue
            self.last[code] = value
            delta.setdefault(code, []).append([self.time_fs, value])
        return delta
