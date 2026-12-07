"""Lightweight VHDL source analysis used by the bench.

This is not a VHDL parser. It extracts just enough structure (entities, ports,
enumeration types, architecture boundaries) to generate a testbench and to
instrument FSM state signals. GHDL remains the authority on correctness.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

SUPPORTED_SCALARS = {"std_logic", "std_ulogic", "bit", "boolean"}
SUPPORTED_VECTORS = {"std_logic_vector", "std_ulogic_vector", "unsigned", "signed", "bit_vector"}


@dataclass
class Port:
    name: str
    direction: str
    type_text: str
    left: int | None = None
    right: int | None = None

    @property
    def base_type(self) -> str:
        return re.split(r"[\s(]", self.type_text.strip(), maxsplit=1)[0].lower().split(".")[-1]

    @property
    def is_vector(self) -> bool:
        return self.left is not None and self.right is not None

    @property
    def supported(self) -> bool:
        if self.is_vector:
            return self.base_type in SUPPORTED_VECTORS
        return self.base_type in SUPPORTED_SCALARS

    @property
    def width(self) -> int:
        return abs(self.left - self.right) + 1 if self.is_vector else 1  # type: ignore[operator]

    @property
    def indices(self) -> list[int]:
        if not self.is_vector:
            return []
        step = -1 if self.left > self.right else 1  # type: ignore[operator]
        return list(range(self.left, self.right + step, step))  # type: ignore[arg-type]

    @property
    def is_input(self) -> bool:
        return self.direction == "in"

    @property
    def is_output(self) -> bool:
        return self.direction in {"out", "buffer", "inout"}


@dataclass
class Entity:
    name: str
    file: str
    ports: list[Port] = field(default_factory=list)
    generics: dict[str, str] = field(default_factory=dict)


@dataclass
class Diagnostic:
    file: str
    line: int | None
    column: int | None
    severity: str
    message: str

    def as_dict(self) -> dict[str, object]:
        return {"file": self.file, "line": self.line, "column": self.column, "severity": self.severity, "message": self.message}


def blank_comments(text: str) -> str:
    """Replace `-- comments` by spaces while preserving offsets and newlines."""
    def repl(match: re.Match[str]) -> str:
        return " " * len(match.group(0))
    return re.sub(r"--[^\n\r]*", repl, text)


def _matching_paren(text: str, opening: int) -> int | None:
    depth = 0
    for position in range(opening, len(text)):
        char = text[position]
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return position
    return None


def _eval_int(expr: str, constants: dict[str, str]) -> int | None:
    expr = expr.strip()
    for _ in range(4):
        replaced = re.sub(r"\b([A-Za-z_]\w*)\b", lambda m: constants.get(m.group(1).lower(), m.group(1)), expr)
        if replaced == expr:
            break
        expr = replaced
    if not re.fullmatch(r"[\d\s+\-*/()]+", expr):
        return None
    try:
        return int(eval(expr.replace("/", "//"), {"__builtins__": {}}, {}))  # noqa: S307 - digits/operators only
    except Exception:
        return None


def _parse_interface(block: str) -> list[tuple[str, str, str]]:
    items = []
    for declaration in block.split(";"):
        clean = " ".join(declaration.split())
        if clean:
            items.append(clean)
    result = []
    for item in items:
        match = re.match(r"(?:signal\s+|constant\s+)?([\w\s,]+?)\s*:\s*(?:(in|out|inout|buffer)\s+)?(.+)", item, re.I | re.S)
        if match:
            result.append((match.group(1), (match.group(2) or "in").lower(), match.group(3).strip()))
    return result


def parse_entities(files: dict[str, str]) -> dict[str, Entity]:
    entities: dict[str, Entity] = {}
    for file_name, raw in files.items():
        text = blank_comments(raw)
        for match in re.finditer(r"\bentity\s+(\w+)\s+is\b", text, re.I):
            name = match.group(1)
            end = re.search(rf"\bend\b(\s+entity)?(\s+{re.escape(name)})?\s*;", text[match.end():], re.I)
            body = text[match.end(): match.end() + end.start()] if end else text[match.end():]
            entity = Entity(name=name, file=file_name)
            generic = re.search(r"\bgeneric\s*\(", body, re.I)
            if generic:
                closing = _matching_paren(body, generic.end() - 1)
                if closing:
                    for names, _direction, rest in _parse_interface(body[generic.end():closing]):
                        default = rest.split(":=", 1)[1].strip() if ":=" in rest else ""
                        for item in names.split(","):
                            entity.generics[item.strip().lower()] = default
            port = re.search(r"\bport\s*\(", body, re.I)
            if port:
                closing = _matching_paren(body, port.end() - 1)
                if closing:
                    for names, direction, type_text in _parse_interface(body[port.end():closing]):
                        type_text = type_text.split(":=", 1)[0].strip()
                        left = right = None
                        vector = re.search(r"\(\s*(.+?)\s+(downto|to)\s+(.+?)\s*\)\s*$", type_text, re.I)
                        if vector:
                            left = _eval_int(vector.group(1), entity.generics)
                            right = _eval_int(vector.group(3), entity.generics)
                        for item in names.split(","):
                            if item.strip():
                                entity.ports.append(Port(item.strip(), direction, type_text, left, right))
            entities[name.lower()] = entity
    return entities


def instantiated_entities(files: dict[str, str]) -> set[str]:
    used: set[str] = set()
    for raw in files.values():
        text = blank_comments(raw)
        used.update(m.group(1).lower() for m in re.finditer(r"\bentity\s+\w+\s*\.\s*(\w+)", text, re.I))
        used.update(m.group(1).lower() for m in re.finditer(r"\bcomponent\s+(\w+)", text, re.I))
        used.update(m.group(1).lower() for m in re.finditer(r"\w+\s*:\s*(?:component\s+)?(\w+)\s+(?:generic|port)\s+map", text, re.I))
    return used


def guess_top(files: dict[str, str], entities: dict[str, Entity], qsf_top: str | None = None) -> str | None:
    if qsf_top and qsf_top.lower() in entities:
        return entities[qsf_top.lower()].name
    used = instantiated_entities(files)
    candidates = [e for key, e in entities.items() if key not in used and e.ports]
    candidates.sort(key=lambda e: (e.name.lower().endswith("_tb"), -len(e.ports)))
    return candidates[0].name if candidates else None


# --------------------------------------------------------------------------- FSM instrumentation

def enum_types(files: dict[str, str]) -> dict[str, list[str]]:
    types: dict[str, list[str]] = {}
    for raw in files.values():
        text = blank_comments(raw)
        for match in re.finditer(r"\btype\s+(\w+)\s+is\s*\(([^()]*?)\)\s*;", text, re.I | re.S):
            literals = [item.strip() for item in match.group(2).split(",") if item.strip()]
            if literals and all(re.fullmatch(r"\w+", item) for item in literals):
                types[match.group(1).lower()] = literals
    return types


def instrument_enums(text: str, types: dict[str, list[str]]) -> tuple[str, dict[str, dict[str, object]]]:
    """Add a block exposing `'pos` of enum-typed signals so GHDL VCD can record them.

    Returns the instrumented text and a map `debug_signal -> {signal, type, literals, architecture}`.
    Insertions happen only at the end of each architecture, so line numbers of user code are
    unchanged.
    """
    if not types:
        return text, {}
    blank = blank_comments(text)
    archs = list(re.finditer(r"\barchitecture\s+(\w+)\s+of\s+(\w+)\s+is\b", blank, re.I))
    inserts: list[tuple[int, str]] = []
    meta: dict[str, dict[str, object]] = {}
    for index, arch in enumerate(archs):
        start = arch.end()
        stop = archs[index + 1].start() if index + 1 < len(archs) else len(blank)
        region = blank[start:stop]
        ends = list(re.finditer(rf"\bend\b(\s+architecture)?(\s+{re.escape(arch.group(1))})?\s*;", region, re.I))
        if not ends:
            continue
        closing = start + ends[-1].start()
        signals = []
        for decl in re.finditer(r"\bsignal\s+([\w\s,]+?)\s*:\s*(\w+)\s*(?::=[^;]*)?;", region, re.I):
            type_name = decl.group(2).lower()
            if type_name in types:
                for name in decl.group(1).split(","):
                    signals.append((name.strip(), type_name))
        if not signals:
            continue
        lines = [f"  lprs_fsm_{index} : block", "  begin"]
        decls = []
        for name, type_name in signals:
            debug = f"lprs_pos_{name}"
            decls.append(f"    signal {debug} : integer;")
            lines.append(f"    {debug} <= {type_name}'pos({name});")
            meta[debug.lower()] = {"signal": name, "type": type_name, "literals": types[type_name], "architecture": arch.group(1)}
        block = "\n" + "\n".join([lines[0], *decls, *lines[1:], "  end block;", ""])
        inserts.append((closing, block))
    for position, block in sorted(inserts, reverse=True):
        text = text[:position] + block + text[position:]
    return text, meta


# --------------------------------------------------------------------------- diagnostics

_DIAG = re.compile(r"^(?P<file>[^:\n]+?\.(?:vhdl?|VHDL?)):(?P<line>\d+):(?P<col>\d+):\s*(?:(?P<sev>error|warning|note)\s*:)?\s*(?P<msg>.*)$")


def parse_diagnostics(output: str) -> list[Diagnostic]:
    diagnostics: list[Diagnostic] = []
    for raw in output.splitlines():
        line = raw.strip()
        if not line:
            continue
        match = _DIAG.match(line)
        if match:
            diagnostics.append(Diagnostic(
                file=match.group("file").replace("\\", "/"),
                line=int(match.group("line")),
                column=int(match.group("col")),
                severity=(match.group("sev") or "error").lower(),
                message=match.group("msg").strip(),
            ))
        elif re.search(r"error|cannot|not found|unknown", line, re.I) and not line.startswith("ghdl: compilation error"):
            text = re.sub(r"^.*?ghdl(\.exe)?:\s*", "", line)
            diagnostics.append(Diagnostic(file="", line=None, column=None, severity="error", message=text))
    return diagnostics
