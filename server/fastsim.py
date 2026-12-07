"""Fast cycle-based engine: GHDL synthesis netlist -> JavaScript.

`ghdl --synth --out=verilog` turns the user's VHDL into a flat structural Verilog netlist
(muxes, adders, comparators and `always @(posedge ...)` registers). This module parses that
netlist, flattens the module hierarchy and generates a self-contained JavaScript factory that
evaluates the design one clock cycle at a time. The browser runs it in a Web Worker, which is
what makes 12 MHz designs with real 0.5 s / 1 s dividers usable in (close to) real time.

Values up to 32 bits are plain JS numbers. Wider values are split into 32-bit chunks at
compile time, so concatenations, slices, muxes and equality on wide buses cost nothing extra;
rare wide arithmetic falls back to BigInt helpers.

Semantics follow the synthesized hardware (what Quartus/the FPGA would do), not the VHDL
event model: registers power up at their declared initial value (or 0), combinational logic
settles instantly, and a register block fires on the edges listed in its sensitivity list.
"""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .board import endpoint_for
from .vhdl import Port, blank_comments

OUT_ENDPOINTS = (
    [f"o_led[{i}]" for i in range(8)]
    + [f"o_mux_row_or_digit[{i}]" for i in range(3)]
    + [f"o_mux_sel_color_or_7segm[{i}]" for i in range(2)]
    + [f"o_n_col_or_7segm[{i}]" for i in range(8)]
    + ["o_sem_r", "o_sem_y", "o_sem_g"]
)
IN_ENDPOINTS = [f"i_sw[{i}]" for i in range(8)] + [
    "i_pb_rst", "i_pb_up", "i_pb_down", "i_pb_left", "i_pb_right", "i_pb_center", "i_user_btn",
]
MAX_WAVE_WIDTH = 64
MAX_NETLIST_BYTES = 8_000_000
COMB_PART_LINES = 400
# Designs with more combinational nodes than this use activity-driven evaluation: a node is
# recomputed only when one of its inputs changed, a register block only when its inputs changed.
ACTIVITY_NODES = 300
ACTIVITY_PART_GROUPS = 48  # groups per comb part; a part with no dirty group is skipped with one check


class FastSimError(Exception):
    """The design cannot be run by the fast engine (the GHDL engine still works)."""


# =========================================================================== lexer

_TOKEN = re.compile(
    r"""
    (?P<ws>\s+)
  | (?P<comment>//[^\n]*|/\*.*?\*/)
  | (?P<esc>\\\S+)
  | (?P<num>\d*'[sS]?[bBdDhHoO][0-9a-fA-FxXzZ?_]+|\d[\d_]*)
  | (?P<id>[A-Za-z_][A-Za-z0-9_$]*|\$[A-Za-z_]+)
  | (?P<op>\+:|-:|<<<|>>>|===|!==|==|!=|<=|>=|&&|\|\||<<|>>|~&|~\||~\^|\^~|[-+*/%&|^~!<>?:=;,.(){}\[\]@\#])
    """,
    re.X | re.S,
)


@dataclass
class Tok:
    kind: str
    text: str


def tokenize(text: str) -> list[Tok]:
    tokens: list[Tok] = []
    pos = 0
    while pos < len(text):
        match = _TOKEN.match(text, pos)
        if not match:
            raise FastSimError(f"Netlista: neočekivan znak '{text[pos]}'.")
        pos = match.end()
        kind = match.lastgroup or ""
        if kind in ("ws", "comment"):
            continue
        value = match.group()
        if kind == "esc":
            kind, value = "id", value[1:]
        tokens.append(Tok(kind, value))
    tokens.append(Tok("eof", ""))
    return tokens


def parse_number(text: str) -> tuple[int | None, int, bool, int]:
    """Return (width, value, signed, xz_mask). x/z/? bits read as 0 and are reported in xz_mask."""
    text = text.replace("_", "")
    if "'" not in text:
        return None, int(text), True, 0
    size, rest = text.split("'", 1)
    signed = rest[:1] in "sS"
    if signed:
        rest = rest[1:]
    base = {"b": 2, "d": 10, "h": 16, "o": 8}[rest[0].lower()]
    digits = rest[1:]
    width = int(size) if size else None
    if base == 10:
        value = int(digits.replace("x", "0").replace("X", "0").replace("z", "0").replace("Z", "0").replace("?", "0"))
        return width, value, signed, 0
    bits_per = {2: 1, 8: 3, 16: 4}[base]
    value = 0
    xz = 0
    for char in digits:
        value <<= bits_per
        xz <<= bits_per
        if char in "xXzZ?":
            xz |= (1 << bits_per) - 1
        else:
            value |= int(char, base)
    if width is not None:
        value &= (1 << width) - 1
        xz &= (1 << width) - 1
    return width, value, signed, xz


# =========================================================================== AST

Expr = tuple  # ('id', name) | ('const', w, v, signed, xz) | ('idx', e, i) | ('part', e, hi, lo)
#               ('ipart', e, base, width) | ('concat', [e]) | ('repl', n, [e]) | ('un', op, e)
#               ('bin', op, a, b) | ('tern', c, a, b) | ('call', name, e)


@dataclass
class Module:
    name: str
    ports: list[tuple[str, str, int]] = field(default_factory=list)  # (dir, name, width)
    nets: dict[str, int] = field(default_factory=dict)
    assigns: list[tuple[Expr, Expr]] = field(default_factory=list)
    comb: list[Any] = field(default_factory=list)  # statements
    seq: list[tuple[list[tuple[str, Expr]], Any]] = field(default_factory=list)
    initial: list[Any] = field(default_factory=list)
    instances: list[tuple[str, str, dict[str, Expr | None]]] = field(default_factory=list)
    params: dict[str, Expr] = field(default_factory=dict)
    memories: dict[str, tuple[int, int, int]] = field(default_factory=dict)  # name -> (width, low, depth)


class Parser:
    def __init__(self, tokens: list[Tok]) -> None:
        self.t = tokens
        self.i = 0

    # ------------------------------------------------------------------ helpers
    def peek(self, offset: int = 0) -> Tok:
        return self.t[min(self.i + offset, len(self.t) - 1)]

    def next(self) -> Tok:
        tok = self.t[self.i]
        self.i += 1
        return tok

    def accept(self, text: str) -> bool:
        if self.peek().text == text and self.peek().kind != "eof":
            self.i += 1
            return True
        return False

    def expect(self, text: str) -> None:
        tok = self.next()
        if tok.text != text:
            raise FastSimError(f"Netlista: očekivano '{text}', nađeno '{tok.text}'.")

    def ident(self) -> str:
        tok = self.next()
        if tok.kind != "id":
            raise FastSimError(f"Netlista: očekivan identifikator, nađeno '{tok.text}'.")
        return tok.text

    def const_int(self) -> int:
        expr = self.expr()
        if expr[0] != "const":
            raise FastSimError("Netlista: očekivana konstanta.")
        return expr[2]

    def range_(self) -> int:
        if self.peek().text != "[":
            return 1
        self.expect("[")
        hi = self.const_int()
        self.expect(":")
        lo = self.const_int()
        self.expect("]")
        if lo != 0 and hi < lo:
            raise FastSimError("Netlista: neočekivan opseg vektora.")
        return abs(hi - lo) + 1

    # ------------------------------------------------------------------ modules
    def modules(self) -> dict[str, Module]:
        result: dict[str, Module] = {}
        while self.peek().kind != "eof":
            if self.peek().text != "module":
                raise FastSimError(f"Netlista: očekivan 'module', nađeno '{self.peek().text}'.")
            module = self.module()
            result[module.name] = module
        return result

    def module(self) -> Module:
        self.expect("module")
        mod = Module(self.ident())
        if self.accept("("):
            while not self.accept(")"):
                direction = self.next().text
                if direction not in ("input", "output", "inout"):
                    raise FastSimError(f"Netlista: nepodržan port '{direction}'.")
                if direction == "inout":
                    raise FastSimError("Dvosmerni (inout) portovi nisu podržani u brzom režimu.")
                self.accept("wire")
                self.accept("reg")
                width = self.range_()
                name = self.ident()
                mod.ports.append((direction, name, width))
                mod.nets[name] = width
                self.accept(",")
        self.expect(";")
        while not self.accept("endmodule"):
            self.item(mod)
        return mod

    def item(self, mod: Module) -> None:
        tok = self.peek()
        word = tok.text
        if word in ("wire", "reg"):
            self.next()
            self.accept("signed")
            width = self.range_()
            while True:
                name = self.ident()
                if self.peek().text == "[":
                    self.expect("[")
                    first = self.const_int()
                    self.expect(":")
                    second = self.const_int()
                    self.expect("]")
                    if word != "reg" or width > 32 * 64:
                        raise FastSimError("Nepodržan memorijski niz u netlisti.")
                    mod.memories[name] = (width, min(first, second), abs(first - second) + 1)
                    if not self.accept(","):
                        break
                    continue
                mod.nets[name] = width
                if self.accept("="):
                    value = self.expr()
                    if word == "wire":
                        mod.assigns.append((("id", name), value))
                    else:
                        mod.initial.append(("assign", ("id", name), value))
                if not self.accept(","):
                    break
            self.expect(";")
        elif word == "localparam":
            self.next()
            width = self.range_() if self.peek().text == "[" else None
            name = self.ident()
            self.expect("=")
            value = self.expr()
            self.expect(";")
            if value[0] == "const" and width is not None:
                value = ("const", width, value[2] & ((1 << width) - 1), value[3], value[4] & ((1 << width) - 1))
            mod.params[name] = value
            mod.nets[name] = width or (value[1] if value[0] == "const" and value[1] else 32)
        elif word == "assign":
            self.next()
            lhs = self.lvalue()
            self.expect("=")
            rhs = self.expr()
            self.expect(";")
            mod.assigns.append((lhs, rhs))
        elif word == "always":
            self.next()
            self.expect("@")
            if self.accept("*"):
                mod.comb.append(self.statement())
                return
            self.expect("(")
            if self.accept("*"):
                self.expect(")")
                mod.comb.append(self.statement())
                return
            events: list[tuple[str, Expr]] = []
            while True:
                edge = self.peek().text
                if edge in ("posedge", "negedge"):
                    self.next()
                    events.append((edge, self.expr()))
                else:
                    raise FastSimError("Nivo-osetljivi 'always' blokovi (latch) nisu podržani u brzom režimu.")
                if not (self.accept("or") or self.accept(",")):
                    break
            self.expect(")")
            mod.seq.append((events, self.statement()))
        elif word == "initial":
            self.next()
            mod.initial.append(self.statement())
        elif tok.kind == "id" and self.peek(1).kind == "id" and self.peek(2).text == "(":
            module_name = self.ident()
            inst = self.ident()
            self.expect("(")
            conns: dict[str, Expr | None] = {}
            while not self.accept(")"):
                self.expect(".")
                port = self.ident()
                self.expect("(")
                conns[port] = None if self.peek().text == ")" else self.expr()
                self.expect(")")
                self.accept(",")
            self.expect(";")
            mod.instances.append((module_name, inst, conns))
        else:
            raise FastSimError(f"Netlista: nepodržana konstrukcija '{word}'.")

    # ------------------------------------------------------------------ statements
    def statement(self) -> Any:
        word = self.peek().text
        if word == "begin":
            self.next()
            body = []
            while not self.accept("end"):
                body.append(self.statement())
            return ("block", body)
        if word == "if":
            self.next()
            self.expect("(")
            cond = self.expr()
            self.expect(")")
            then = self.statement()
            other = self.statement() if self.accept("else") else None
            return ("if", cond, then, other)
        if word in ("case", "casez", "casex"):
            self.next()
            self.expect("(")
            sel = self.expr()
            self.expect(")")
            items: list[tuple[list[Expr] | None, Any]] = []
            while not self.accept("endcase"):
                if self.accept("default"):
                    self.accept(":")
                    items.append((None, self.statement()))
                    continue
                labels = [self.expr()]
                while self.accept(","):
                    labels.append(self.expr())
                self.expect(":")
                items.append((labels, self.statement()))
            return ("case", word, sel, items)
        if word == ";":
            self.next()
            return ("block", [])
        lhs = self.lvalue()
        if not (self.accept("=") or self.accept("<=")):
            raise FastSimError(f"Netlista: očekivana dodela, nađeno '{self.peek().text}'.")
        rhs = self.expr()
        self.expect(";")
        return ("assign", lhs, rhs)

    def lvalue(self) -> Expr:
        if self.peek().text == "{":
            return self.primary()
        name = self.ident()
        expr: Expr = ("id", name)
        while self.peek().text == "[":
            expr = self.select(expr)
        return expr

    # ------------------------------------------------------------------ expressions
    BINARY = [
        ["||"], ["&&"], ["|"], ["^", "~^", "^~"], ["&"],
        ["==", "!=", "===", "!=="], ["<", "<=", ">", ">="],
        ["<<", ">>", "<<<", ">>>"], ["+", "-"], ["*", "/", "%"],
    ]

    def expr(self) -> Expr:
        cond = self.binary(0)
        if self.accept("?"):
            a = self.expr()
            self.expect(":")
            b = self.expr()
            return ("tern", cond, a, b)
        return cond

    def binary(self, level: int) -> Expr:
        if level == len(self.BINARY):
            return self.unary()
        left = self.binary(level + 1)
        while self.peek().kind == "op" and self.peek().text in self.BINARY[level]:
            op = self.next().text
            right = self.binary(level + 1)
            left = ("bin", {"===": "==", "!==": "!=", "^~": "~^"}.get(op, op), left, right)
        return left

    def unary(self) -> Expr:
        tok = self.peek()
        if tok.kind == "op" and tok.text in ("~", "!", "-", "+", "&", "|", "^", "~&", "~|", "~^"):
            self.next()
            inner = self.unary()
            return inner if tok.text == "+" else ("un", tok.text, inner)
        return self.postfix(self.primary())

    def postfix(self, expr: Expr) -> Expr:
        while self.peek().text == "[":
            expr = self.select(expr)
        return expr

    def select(self, expr: Expr) -> Expr:
        self.expect("[")
        first = self.expr()
        if self.accept(":"):
            second = self.expr()
            self.expect("]")
            if first[0] != "const" or second[0] != "const":
                raise FastSimError("Netlista: promenljiv opseg [a:b] nije podržan.")
            return ("part", expr, first[2], second[2])
        if self.accept("+:"):
            width = self.const_int()
            self.expect("]")
            return ("ipart", expr, first, width)
        if self.accept("-:"):
            width = self.const_int()
            self.expect("]")
            return ("ipart", expr, ("bin", "-", first, ("const", 32, width - 1, False, 0)), width)
        self.expect("]")
        return ("idx", expr, first)

    def primary(self) -> Expr:
        tok = self.next()
        if tok.kind == "num":
            width, value, signed, xz = parse_number(tok.text)
            return ("const", width, value, signed, xz)
        if tok.text == "(":
            inner = self.expr()
            self.expect(")")
            return inner
        if tok.text == "{":
            first = self.expr()
            if self.accept("{"):
                if first[0] != "const":
                    raise FastSimError("Netlista: broj ponavljanja mora biti konstanta.")
                items = [self.expr()]
                while self.accept(","):
                    items.append(self.expr())
                self.expect("}")
                self.expect("}")
                return ("repl", first[2], items)
            items = [first]
            while self.accept(","):
                items.append(self.expr())
            self.expect("}")
            return ("concat", items)
        if tok.kind == "id" and tok.text.startswith("$"):
            name = tok.text
            if name not in ("$signed", "$unsigned"):
                raise FastSimError(f"Netlista: funkcija {name} nije podržana.")
            self.expect("(")
            inner = self.expr()
            self.expect(")")
            return ("call", name, inner)
        if tok.kind == "id":
            return ("id", tok.text)
        raise FastSimError(f"Netlista: neočekivano '{tok.text}' u izrazu.")


# =========================================================================== flattening


@dataclass
class Design:
    top: str
    nets: dict[str, int] = field(default_factory=dict)
    inputs: list[str] = field(default_factory=list)
    outputs: list[str] = field(default_factory=list)
    assigns: list[tuple[Expr, Expr]] = field(default_factory=list)
    comb: list[Any] = field(default_factory=list)
    seq: list[tuple[list[tuple[str, Expr]], Any]] = field(default_factory=list)
    initial: dict[str, int] = field(default_factory=dict)
    named: list[tuple[str, str]] = field(default_factory=list)  # (net, display name)
    alias: dict[str, str] = field(default_factory=dict)  # removed net -> equivalent net
    memories: dict[str, tuple[int, int, int]] = field(default_factory=dict)
    mem_init: dict[str, dict[int, int]] = field(default_factory=dict)


def _rename(node: Any, mapping: dict[str, str], params: dict[str, Expr]) -> Any:
    if isinstance(node, tuple):
        if node and node[0] == "id":
            name = node[1]
            if name in params:
                return params[name]
            return ("id", mapping.get(name, name))
        return tuple(_rename(item, mapping, params) for item in node)
    if isinstance(node, list):
        return [_rename(item, mapping, params) for item in node]
    return node


_INTERNAL = re.compile(r"^n\d+$")


def flatten(modules: dict[str, Module], top: str) -> Design:
    if top not in modules:
        matches = [name for name in modules if name.lower() == top.lower()]
        if not matches:
            raise FastSimError(f"Netlista nema modul '{top}'.")
        top = matches[0]
    design = Design(top)
    root = modules[top]
    design.inputs = [name for direction, name, _w in root.ports if direction == "input"]
    design.outputs = [name for direction, name, _w in root.ports if direction == "output"]

    def visit(mod: Module, prefix: str, depth: int) -> None:
        if depth > 32:
            raise FastSimError("Hijerarhija je preduboka.")
        mapping = {name: prefix + name for name in [*mod.nets, *mod.memories]}
        for name, spec in mod.memories.items():
            design.memories[prefix + name] = spec
        port_names = {name for _d, name, _w in mod.ports}
        for name, width in mod.nets.items():
            if name not in mod.params:
                design.nets[prefix + name] = width
                if not _INTERNAL.match(name) and "." not in name and (not prefix or name not in port_names):
                    if prefix or name not in port_names:
                        design.named.append((prefix + name, prefix + name))
        params = {name: value for name, value in mod.params.items()}
        for lhs, rhs in mod.assigns:
            design.assigns.append((_rename(lhs, mapping, params), _rename(rhs, mapping, params)))
        for stmt in mod.comb:
            design.comb.append(_rename(stmt, mapping, params))
        for events, stmt in mod.seq:
            design.seq.append((_rename(events, mapping, params), _rename(stmt, mapping, params)))
        for stmt in mod.initial:
            _collect_initial(_rename(stmt, mapping, params), design.initial, design.mem_init)
        for module_name, inst, conns in mod.instances:
            child = modules.get(module_name)
            if child is None:
                raise FastSimError(f"Netlista: modul '{module_name}' nije definisan (možda IP blok / primitiva).")
            child_prefix = f"{prefix}{inst}."
            for direction, port, width in child.ports:
                conn = conns.get(port)
                target = child_prefix + port
                if direction == "input":
                    value = _rename(conn, mapping, params) if conn is not None else ("const", width, 0, False, 0)
                    design.assigns.append((("id", target), value))
                elif conn is not None:
                    lhs = _rename(conn, mapping, params)
                    # GHDL names the parent wire `\inst.port`, which flattens to the same net.
                    if lhs != ("id", target):
                        design.assigns.append((lhs, ("id", target)))
            visit(child, child_prefix, depth + 1)

    visit(root, "", 0)
    _collapse_aliases(design)
    return design


def _collapse_aliases(design: Design) -> None:
    """Merge nets connected by plain `a = b` wires (port connections, signal aliases).

    Flattening creates one wire per child port; collapsing them makes child clocks resolve to
    the top-level clock input (enabling the fast single-clock path) and removes copy work.
    """
    # bare comb blocks `always @* a = b;` are plain assignments
    rest = []
    for stmt in design.comb:
        if stmt[0] == "assign":
            design.assigns.append((stmt[1], stmt[2]))
        else:
            rest.append(stmt)
    design.comb = rest
    drivers: dict[str, int] = {}
    for lhs, _rhs in design.assigns:
        found: set[str] = set()
        _lhs_base(lhs, found)
        for name in found:
            drivers[name] = drivers.get(name, 0) + 1
    for stmt in design.comb:
        found = set()
        _stmt_targets(stmt, found, set())
        for name in found:
            drivers[name] = drivers.get(name, 0) + 1
    for _events, stmt in design.seq:
        found = set()
        _stmt_targets(stmt, found, set())
        for name in found:
            drivers[name] = drivers.get(name, 0) + 1
    alias: dict[str, str] = {}
    keep: list[tuple[Expr, Expr]] = []
    for lhs, rhs in design.assigns:
        if (
            lhs[0] == "id" and rhs[0] == "id" and lhs[1] != rhs[1]
            and drivers.get(lhs[1]) == 1 and lhs[1] not in design.inputs
            and design.nets.get(lhs[1]) == design.nets.get(rhs[1])
        ):
            alias[lhs[1]] = rhs[1]
        else:
            keep.append((lhs, rhs))

    def root(name: str) -> str:
        seen = set()
        while name in alias and name not in seen:
            seen.add(name)
            name = alias[name]
        return name

    mapping = {name: root(name) for name in alias}
    # a cycle of aliases (a = b; b = a) has no driver: keep one assignment out of it
    for name, target in list(mapping.items()):
        if target == name:
            del mapping[name]
    design.assigns = [(_rename(l, mapping, {}), _rename(r, mapping, {})) for l, r in keep]
    design.comb = [_rename(stmt, mapping, {}) for stmt in design.comb]
    design.seq = [(_rename(ev, mapping, {}), _rename(stmt, mapping, {})) for ev, stmt in design.seq]
    for name, target in mapping.items():
        if name in design.initial and target not in design.initial:
            design.initial[target] = design.initial[name]
        design.nets.pop(name, None)
    design.named = [(mapping.get(net, net), display) for net, display in design.named]
    design.alias = mapping


def _collect_initial(stmt: Any, into: dict[str, int], memories: dict[str, dict[int, int]]) -> None:
    kind = stmt[0]
    if kind == "block":
        for item in stmt[1]:
            _collect_initial(item, into, memories)
    elif kind == "assign" and stmt[1][0] == "id" and stmt[2][0] == "const":
        into[stmt[1][1]] = stmt[2][2]
    elif kind == "assign" and stmt[1][0] == "idx" and stmt[1][1][0] == "id" and stmt[1][2][0] == "const" and stmt[2][0] == "const":
        memories.setdefault(stmt[1][1][1], {})[stmt[1][2][2]] = stmt[2][2]


# =========================================================================== code generation


def _chunks(width: int) -> int:
    return max(1, (width + 31) // 32)


def _chunk_bits(width: int, index: int) -> int:
    return min(32, width - 32 * index) if width > 0 else 1


def _mask(bits: int) -> str:
    return str((1 << bits) - 1)


def _norm(expr: str, bits: int) -> str:
    """Normalise a JS number expression to an unsigned value of `bits` (1..32) bits."""
    if bits >= 32:
        return f"(({expr}) >>> 0)"
    return f"(({expr}) & {_mask(bits)})"


@dataclass
class Val:
    width: int
    chunks: list[str]
    signed: bool = False

    @property
    def narrow(self) -> bool:
        return self.width <= 32


def _dynamic_bases(node: Any, into: set[str]) -> None:
    if isinstance(node, tuple):
        if node and node[0] in ("idx", "ipart") and isinstance(node[1], tuple) and node[1][0] == "id":
            base = node[2]
            if not (isinstance(base, tuple) and base[0] == "const"):
                into.add(node[1][1])
        for item in node:
            _dynamic_bases(item, into)
    elif isinstance(node, list):
        for item in node:
            _dynamic_bases(item, into)


class CodeGen:
    """Translates the flattened design into JS statements over chunk variables."""

    def __init__(self, design: Design) -> None:
        self.d = design
        self.vars: dict[str, list[str]] = {}
        self.arrays: dict[str, str] = {}  # wide nets read with a variable index live in a Uint32Array
        self.counter = 0
        indexed: set[str] = set()
        _dynamic_bases((design.assigns, design.comb, design.seq), indexed)
        # Every scalar chunk lives in one Uint32Array: typed-array slots hold raw uint32 values,
        # while closure variables would box values >= 2^31 into heap numbers on every store.
        self.slots = 0
        for index, (name, width) in enumerate(sorted(design.nets.items())):
            if width > 32 and name in indexed:
                self.arrays[name] = f"A{index}"
                self.vars[name] = [f"A{index}[{k}]" for k in range(_chunks(width))]
            else:
                self.vars[name] = [f"S[{self.slots + k}]" for k in range(_chunks(width))]
                self.slots += _chunks(width)
        self.mems: dict[str, tuple[str, int, int, int]] = {}  # name -> (array, width, low, depth)
        for index, (name, (width, low, depth)) in enumerate(sorted(design.memories.items())):
            self.mems[name] = (f"M{index}", width, low, depth)
        self.mem_writes: set[str] = set()
        self.pre: list[str] = []  # temp statements emitted while compiling one expression

    def resolve(self, name: str) -> str:
        return self.d.alias.get(name, name)

    def temp(self) -> str:
        self.counter += 1
        return f"t{self.counter}"

    def width(self, name: str) -> int:
        if name not in self.d.nets:
            raise FastSimError(f"Netlista: nepoznat signal '{name}'.")
        return self.d.nets[name]

    # ------------------------------------------------------------------ value helpers
    def const(self, value: int, width: int) -> Val:
        value &= (1 << width) - 1
        return Val(width, [str((value >> (32 * k)) & 0xFFFFFFFF) for k in range(_chunks(width))])

    def hoist(self, val: Val) -> Val:
        """Store non-trivial chunk expressions in temps (so they are evaluated once)."""
        chunks = []
        for chunk in val.chunks:
            if re.fullmatch(r"[\w.]+|\w+\[\d+\]", chunk):
                chunks.append(chunk)
            else:
                name = self.temp()
                self.pre.append(f"const {name} = {chunk};")
                chunks.append(name)
        return Val(val.width, chunks, val.signed)

    def resize(self, val: Val, width: int, signed: bool | None = None) -> Val:
        signed = val.signed if signed is None else signed
        if width == val.width:
            return val
        if width < val.width:
            count = _chunks(width)
            chunks = val.chunks[:count]
            bits = _chunk_bits(width, count - 1)
            if bits < 32:
                chunks[-1] = _norm(chunks[-1], bits)
            return Val(width, chunks, val.signed)
        if not signed:
            chunks = list(val.chunks) + ["0"] * (_chunks(width) - len(val.chunks))
            return Val(width, chunks, val.signed)
        # sign extension
        val = self.hoist(val)
        top_bits = _chunk_bits(val.width, len(val.chunks) - 1)
        sign = f"(({val.chunks[-1]} >>> {top_bits - 1}) & 1)"
        fill_name = self.temp()
        self.pre.append(f"const {fill_name} = {sign} ? 4294967295 : 0;")
        chunks = list(val.chunks)
        if top_bits < 32:
            chunks[-1] = f"(({chunks[-1]} | ({fill_name} & {(~((1 << top_bits) - 1)) & 0xFFFFFFFF})) >>> 0)"
        while len(chunks) < _chunks(width):
            chunks.append(fill_name)
        bits = _chunk_bits(width, len(chunks) - 1)
        if bits < 32:
            chunks[-1] = _norm(chunks[-1], bits)
        return Val(width, chunks, True)

    def bits(self, val: Val, lo: int, count: int) -> list[tuple[str, int, int]]:
        """Pieces (chunk_expr, shift, length) covering val[lo +: count] (LSB first)."""
        pieces = []
        pos = lo
        end = lo + count
        while pos < end:
            chunk_index = pos // 32
            shift = pos % 32
            length = min(32 - shift, end - pos)
            if chunk_index >= len(val.chunks):
                pieces.append(("0", 0, length))
            else:
                pieces.append((val.chunks[chunk_index], shift, length))
            pos += length
        return pieces

    def route(self, pieces: list[tuple[str, int, int]], width: int) -> Val:
        """Assemble pieces (LSB first) into a value of `width` bits."""
        out: list[list[str]] = [[] for _ in range(_chunks(width))]
        dst = 0
        for expr, shift, length in pieces:
            src_shift = shift
            remaining = length
            while remaining > 0:
                ci = dst // 32
                dshift = dst % 32
                take = min(remaining, 32 - dshift)
                if expr != "0":
                    term = expr if src_shift == 0 else f"({expr} >>> {src_shift})"
                    if not (src_shift == 0 and take >= 32):
                        term = f"({term} & {_mask(take)})" if take < 32 else term
                    if dshift:
                        term = f"({term} << {dshift})"
                    out[ci].append(term)
                dst += take
                src_shift += take
                remaining -= take
        chunks = []
        for terms in out:
            if not terms:
                chunks.append("0")
            elif len(terms) == 1 and not terms[0].endswith(f"<< 31)") and "<<" not in terms[0]:
                chunks.append(terms[0])
            else:
                chunks.append(f"(({' | '.join(terms)}) >>> 0)")
        return Val(width, chunks)

    def truth(self, val: Val) -> str:
        if len(val.chunks) == 1:
            return f"({val.chunks[0]} !== 0)"
        return "(" + " || ".join(f"{c} !== 0" for c in val.chunks) + ")"

    def to_big(self, val: Val) -> str:
        terms = [f"(BigInt({c}) << {32 * k}n)" if k else f"BigInt({c})" for k, c in enumerate(val.chunks)]
        big = " | ".join(terms)
        if val.signed:
            big = f"BigInt.asIntN({val.width}, {big})"
        return f"({big})"

    def from_big(self, expr: str, width: int) -> Val:
        name = self.temp()
        self.pre.append(f"const {name} = BigInt.asUintN({width}, {expr});")
        return Val(width, [f"Number(({name} >> {32 * k}n) & 4294967295n)" for k in range(_chunks(width))])

    def signed_num(self, val: Val) -> str:
        """Signed JS number for a narrow value."""
        w = val.width
        if w >= 32:
            return f"({val.chunks[0]} | 0)"
        return f"(({val.chunks[0]} << {32 - w}) >> {32 - w})"

    # ------------------------------------------------------------------ expressions
    def expr(self, node: Expr) -> Val:
        kind = node[0]
        if kind == "id":
            name = node[1]
            return Val(self.width(name), list(self.vars[name]))
        if kind == "const":
            width = node[1] or 32  # unsized Verilog literals are 32 bits
            val = self.const(node[2], width)
            val.signed = bool(node[3]) and node[1] is None
            return val
        if kind == "call":
            inner = self.expr(node[2])
            return Val(inner.width, inner.chunks, node[1] == "$signed")
        if kind == "concat":
            parts = [self.expr(item) for item in node[1]]
            return self.concat(parts)
        if kind == "repl":
            parts = [self.expr(item) for item in node[2]]
            parts = [self.hoist(p) for p in parts]
            return self.concat(parts * node[1])
        if kind == "part":
            val = self.expr(node[1])
            hi, lo = node[2], node[3]
            if hi < lo:
                hi, lo = lo, hi
            return self.route(self.bits(val, lo, hi - lo + 1), hi - lo + 1)
        if kind == "idx" and node[1][0] == "id" and node[1][1] in self.mems:
            array, width, low, depth = self.mems[node[1][1]]
            index = self.expr(node[2])
            addr = self.temp()
            idx = index.chunks[0] if len(index.chunks) == 1 else f"({self.truth(Val(index.width - 32, index.chunks[1:]))} ? 4294967295 : {index.chunks[0]})"
            self.pre.append(f"const {addr} = {idx} - {low};")
            count = _chunks(width)
            return Val(width, [
                f"({addr} >= 0 && {addr} < {depth} ? {array}[{addr}{f' * {count} + {k}' if count > 1 else ''}] : 0)"
                for k in range(count)
            ])
        if kind == "idx":
            val = self.expr(node[1])
            if node[2][0] == "const":
                return self.route(self.bits(val, node[2][2], 1), 1)
            return self.dynamic_slice(val, self.expr(node[2]), 1)
        if kind == "ipart":
            val = self.expr(node[1])
            base = node[2]
            if base[0] == "const":
                return self.route(self.bits(val, base[2], node[3]), node[3])
            return self.dynamic_slice(val, self.expr(base), node[3])
        if kind == "un":
            return self.unary(node[1], self.expr(node[2]))
        if kind == "bin":
            return self.binary(node[1], self.expr(node[2]), self.expr(node[3]))
        if kind == "tern":
            cond = self.expr(node[1])
            a = self.expr(node[2])
            b = self.expr(node[3])
            width = max(a.width, b.width)
            a = self.resize(a, width)
            b = self.resize(b, width)
            test = self.truth(cond)
            if len(a.chunks) > 1 and not re.fullmatch(r"\(\w+ !== 0\)", test):
                name = self.temp()
                self.pre.append(f"const {name} = {test};")
                test = name
            return Val(width, [f"({test} ? {x} : {y})" for x, y in zip(a.chunks, b.chunks)], a.signed and b.signed)
        raise FastSimError(f"Netlista: nepodržan izraz {kind}.")

    def concat(self, parts: list[Val]) -> Val:
        pieces: list[tuple[str, int, int]] = []
        for part in reversed(parts):
            pieces.extend(self.bits(part, 0, part.width))
        return self.route(pieces, sum(p.width for p in parts))

    def dynamic_slice(self, val: Val, index: Val, width: int) -> Val:
        idx = index.chunks[0] if len(index.chunks) == 1 else f"({self.truth(Val(index.width - 32, index.chunks[1:]))} ? 4294967295 : {index.chunks[0]})"
        if val.narrow and width <= 32:
            name = self.temp()
            self.pre.append(f"const {name} = {idx};")
            return Val(width, [f"({name} < {val.width} ? {_norm(f'{val.chunks[0]} >>> {name}', width)} : 0)"])
        if width <= 32 and len(set(re.sub(r"\[\d+\]$", "", c) for c in val.chunks)) == 1 and val.chunks[0].startswith("A"):
            array = re.sub(r"\[\d+\]$", "", val.chunks[0])
            return Val(width, [f"__get({array}, {idx}, {width}, {val.width})"])
        # wide source: helper on an array of chunks
        arr = self.temp()
        self.pre.append(f"const {arr} = [{', '.join(val.chunks)}];")
        return self.from_big(f"__slice({arr}, {idx}, {width}, {val.width})", width)

    def unary(self, op: str, a: Val) -> Val:
        if op == "~":
            return Val(a.width, [_norm(f"~{c}", _chunk_bits(a.width, k)) for k, c in enumerate(a.chunks)], a.signed)
        if op == "!":
            return Val(1, [f"({self.truth(a)} ? 0 : 1)"])
        if op == "-":
            if a.narrow:
                return Val(a.width, [_norm(f"0 - {a.chunks[0]}", a.width)], a.signed)
            return self.from_big(f"-{self.to_big(a)}", a.width)
        if op in ("&", "~&"):
            full = " && ".join(f"{c} === {_mask(_chunk_bits(a.width, k))}" for k, c in enumerate(a.chunks))
            res = f"(({full}) ? 1 : 0)"
            return Val(1, [res if op == "&" else f"({res} ^ 1)"])
        if op in ("|", "~|"):
            res = f"({self.truth(a)} ? 1 : 0)"
            return Val(1, [res if op == "|" else f"({res} ^ 1)"])
        if op in ("^", "~^"):
            terms = " ^ ".join(a.chunks)
            res = f"__par({terms})"
            return Val(1, [res if op == "^" else f"({res} ^ 1)"])
        raise FastSimError(f"Netlista: nepodržan unarni operator {op}.")

    def binary(self, op: str, a: Val, b: Val) -> Val:
        if op in ("&&", "||"):
            js = "&&" if op == "&&" else "||"
            return Val(1, [f"(({self.truth(a)} {js} {self.truth(b)}) ? 1 : 0)"])
        if op in ("<<", ">>", "<<<", ">>>"):
            return self.shift(op, a, b)
        signed = a.signed and b.signed
        width = max(a.width, b.width)
        a = self.resize(a, width, signed)
        b = self.resize(b, width, signed)
        if op in ("&", "|", "^", "~^"):
            js = "^" if op == "~^" else op
            chunks = []
            for k, (x, y) in enumerate(zip(a.chunks, b.chunks)):
                expr = f"({x} {js} {y})"
                if op == "~^":
                    expr = f"~{expr}"
                bits = _chunk_bits(width, k)
                chunks.append(_norm(expr, bits) if (bits == 32 or op == "~^") else expr)
            return Val(width, chunks, signed)
        if op in ("==", "!="):
            eq = " && ".join(f"{x} === {y}" for x, y in zip(a.chunks, b.chunks))
            return Val(1, [f"(({eq}) ? {1 if op == '==' else 0} : {0 if op == '==' else 1})"])
        if op in ("<", "<=", ">", ">="):
            if a.narrow:
                x, y = (self.signed_num(a), self.signed_num(b)) if signed else (a.chunks[0], b.chunks[0])
                return Val(1, [f"(({x} {op} {y}) ? 1 : 0)"])
            return Val(1, [f"(({self.to_big(Val(width, a.chunks, signed))} {op} {self.to_big(Val(width, b.chunks, signed))}) ? 1 : 0)"])
        if op in ("+", "-"):
            if a.narrow:
                return Val(width, [_norm(f"{a.chunks[0]} {op} {b.chunks[0]}", width)], signed)
            return self.from_big(f"({self.to_big(a)} {op} {self.to_big(b)})", width)
        if op == "*":
            if a.narrow:
                return Val(width, [_norm(f"Math.imul({a.chunks[0]}, {b.chunks[0]})", width)], signed)
            return self.from_big(f"({self.to_big(a)} * {self.to_big(b)})", width)
        if op in ("/", "%"):
            if a.narrow:
                x, y = (self.signed_num(a), self.signed_num(b)) if signed else (a.chunks[0], b.chunks[0])
                expr = f"Math.trunc({x} / {y})" if op == "/" else f"({x} % {y})"
                return Val(width, [f"({y} === 0 ? 0 : {_norm(expr, width)})"], signed)
            bx = self.to_big(Val(width, a.chunks, signed))
            by = self.to_big(Val(width, b.chunks, signed))
            return self.from_big(f"({by} === 0n ? 0n : {bx} {op} {by})", width)
        raise FastSimError(f"Netlista: nepodržan operator {op}.")

    def shift(self, op: str, a: Val, b: Val) -> Val:
        amount = b.chunks[0] if len(b.chunks) == 1 else f"({self.truth(Val(b.width - 32, b.chunks[1:]))} ? 4294967295 : {b.chunks[0]})"
        name = self.temp()
        self.pre.append(f"const {name} = {amount};")
        w = a.width
        if a.narrow:
            x = a.chunks[0]
            if op in ("<<", "<<<"):
                return Val(w, [f"({name} >= {w} ? 0 : {_norm(f'{x} << {name}', w)})"], a.signed)
            if op == ">>" or not a.signed:
                return Val(w, [f"({name} >= {w} ? 0 : ({x} >>> {name}))"], a.signed)
            sx = self.signed_num(a)
            return Val(w, [_norm(f"{sx} >> ({name} > 31 ? 31 : {name})", w)], a.signed)
        big = self.to_big(a)
        if op in ("<<", "<<<"):
            return self.from_big(f"({big} << BigInt({name}))", w)
        return self.from_big(f"({big} >> BigInt({name}))", w)

    # ------------------------------------------------------------------ statements
    def assign(self, lhs: Expr, val: Val, targets: dict[str, list[str]] | None = None) -> list[str]:
        """Statements storing `val` into lhs. `targets` redirects nets (non-blocking temps)."""
        if lhs[0] == "concat":
            out = []
            val = self.hoist(val)
            offset = 0
            for item in reversed(lhs[1]):
                width = self._lhs_width(item)
                piece = self.route(self.bits(val, offset, width), width)
                out += self.assign(item, piece, targets)
                offset += width
            return out
        if lhs[0] == "idx" and lhs[1][0] == "id" and lhs[1][1] in self.mems:
            name = lhs[1][1]
            array, width, low, depth = self.mems[name]
            index = self.expr(lhs[2])
            val = self.resize(val, width)
            count = _chunks(width)
            self.mem_writes.add(name)
            idx = index.chunks[0] if len(index.chunks) == 1 else "4294967295"
            out = [f"if (mwN_{array} < 16) {{", f"  mwA_{array}[mwN_{array}] = {idx} - {low};"]
            out += [f"  mwV_{array}[mwN_{array} * {count} + {k}] = {c};" for k, c in enumerate(val.chunks)]
            out += [f"  mwN_{array}++;", "}"]
            return out
        base, lo, width = self._lhs_target(lhs)
        net_width = self.width(base)
        names = (targets or {}).get(base, self.vars[base])
        if lo == 0 and width == net_width:
            val = self.resize(val, net_width)
            return [f"{n} = {c};" for n, c in zip(names, val.chunks)]
        val = self.resize(val, width, False)
        out = []
        pieces = self.bits(val, 0, width)
        dst = lo
        for expr, shift, length in pieces:
            src = expr if not shift else f"({expr} >>> {shift})"
            remaining = length
            while remaining:
                ci = dst // 32
                dshift = dst % 32
                take = min(remaining, 32 - dshift)
                mask = ((1 << take) - 1) << dshift
                inv = (~mask) & 0xFFFFFFFF
                out.append(f"{names[ci]} = (({names[ci]} & {inv}) | ((({src}) & {_mask(take)}) << {dshift})) >>> 0;")
                src = f"({src} >>> {take})"
                dst += take
                remaining -= take
        return out

    def _lhs_target(self, lhs: Expr) -> tuple[str, int, int]:
        if lhs[0] == "id":
            return lhs[1], 0, self.width(lhs[1])
        if lhs[0] == "part" and lhs[1][0] == "id":
            hi, lo = max(lhs[2], lhs[3]), min(lhs[2], lhs[3])
            return lhs[1][1], lo, hi - lo + 1
        if lhs[0] == "idx" and lhs[1][0] == "id" and lhs[2][0] == "const":
            return lhs[1][1], lhs[2][2], 1
        if lhs[0] == "ipart" and lhs[1][0] == "id" and lhs[2][0] == "const":
            return lhs[1][1], lhs[2][2], lhs[3]
        raise FastSimError("Netlista: dodela sa promenljivim indeksom nije podržana u brzom režimu.")

    def _lhs_width(self, lhs: Expr) -> int:
        return self._lhs_target(lhs)[2]

    def stmt(self, node: Any, targets: dict[str, list[str]] | None, indent: str) -> list[str]:
        kind = node[0]
        if kind == "block":
            out = []
            for item in node[1]:
                out += self.stmt(item, targets, indent)
            return out
        if kind == "assign":
            self.pre = []
            val = self.expr(node[2])
            pre = self.pre
            self.pre = []
            body = self.assign(node[1], val, targets)
            body = self.pre + body
            self.pre = []
            return [indent + line for line in pre + body]
        if kind == "if":
            self.pre = []
            cond = self.truth(self.expr(node[1]))
            pre = [indent + line for line in self.pre]
            self.pre = []
            out = pre + [f"{indent}if ({cond}) {{"]
            out += self.stmt(node[2], targets, indent + "  ")
            if node[3] is not None:
                out.append(f"{indent}}} else {{")
                out += self.stmt(node[3], targets, indent + "  ")
            out.append(f"{indent}}}")
            return out
        if kind == "case":
            self.pre = []
            sel = self.hoist(self.expr(node[2]))
            pre = [indent + line for line in self.pre]
            self.pre = []
            out = list(pre)
            first = True
            default = None
            for labels, body in node[3]:
                if labels is None:
                    default = body
                    continue
                tests = []
                for label in labels:
                    if label[0] != "const":
                        lab = self.resize(self.expr(label), sel.width)
                        tests.append(" && ".join(f"{x} === {y}" for x, y in zip(sel.chunks, lab.chunks)))
                        continue
                    value, xz = label[2], label[4] if node[1] != "case" else 0
                    care = ((1 << sel.width) - 1) & ~xz
                    parts = []
                    for k, chunk in enumerate(sel.chunks):
                        cmask = (care >> (32 * k)) & 0xFFFFFFFF
                        cval = (value >> (32 * k)) & cmask
                        full = (1 << _chunk_bits(sel.width, k)) - 1
                        if cmask == 0:
                            continue
                        parts.append(f"{chunk} === {cval}" if cmask == full else f"({chunk} & {cmask}) === {cval}")
                    tests.append(" && ".join(parts) or "true")
                cond = " || ".join(f"({t})" for t in tests)
                out.append(f"{indent}{'if' if first else '} else if'} ({cond}) {{")
                out += self.stmt(body, targets, indent + "  ")
                first = False
            if default is not None:
                if first:
                    out += self.stmt(default, targets, indent)
                    return out
                out.append(f"{indent}}} else {{")
                out += self.stmt(default, targets, indent + "  ")
            if not first:
                out.append(f"{indent}}}")
            return out
        raise FastSimError(f"Netlista: nepodržana naredba {kind}.")


# =========================================================================== dependency analysis


def _reads(node: Any, into: set[str]) -> None:
    if isinstance(node, tuple):
        if node and node[0] == "id":
            into.add(node[1])
            return
        for item in node:
            _reads(item, into)
    elif isinstance(node, list):
        for item in node:
            _reads(item, into)


def _lhs_base(lhs: Expr, into: set[str]) -> None:
    if lhs[0] == "id":
        into.add(lhs[1])
    elif lhs[0] == "concat":
        for item in lhs[1]:
            _lhs_base(item, into)
    else:
        _lhs_base(lhs[1], into)


def _lhs_index_reads(lhs: Expr, into: set[str]) -> None:
    if lhs[0] in ("idx", "ipart"):
        _reads(lhs[2], into)
        _lhs_index_reads(lhs[1], into)
    elif lhs[0] == "part":
        _lhs_index_reads(lhs[1], into)
    elif lhs[0] == "concat":
        for item in lhs[1]:
            _lhs_index_reads(item, into)


def _stmt_targets(stmt: Any, targets: set[str], reads: set[str]) -> None:
    kind = stmt[0]
    if kind == "block":
        for item in stmt[1]:
            _stmt_targets(item, targets, reads)
    elif kind == "assign":
        _lhs_base(stmt[1], targets)
        _lhs_index_reads(stmt[1], reads)
        _reads(stmt[2], reads)
    elif kind == "if":
        _reads(stmt[1], reads)
        _stmt_targets(stmt[2], targets, reads)
        if stmt[3] is not None:
            _stmt_targets(stmt[3], targets, reads)
    elif kind == "case":
        _reads(stmt[2], reads)
        for labels, body in stmt[3]:
            if labels:
                _reads(labels, reads)
            _stmt_targets(body, targets, reads)


@dataclass
class CombNode:
    kind: str  # "assign" | "block"
    node: Any
    targets: set[str]
    reads: set[str]


def order_comb(design: Design) -> list[tuple[list[CombNode], bool]]:
    nodes: list[CombNode] = []
    for lhs, rhs in design.assigns:
        targets: set[str] = set()
        reads: set[str] = set()
        _lhs_base(lhs, targets)
        _lhs_index_reads(lhs, reads)
        _reads(rhs, reads)
        nodes.append(CombNode("assign", (lhs, rhs), targets, reads))
    for stmt in design.comb:
        targets = set()
        reads = set()
        _stmt_targets(stmt, targets, reads)
        nodes.append(CombNode("block", stmt, targets, reads))

    # Partial assigns to the same net (x[3:0] = ..; x[7:4] = ..) are merged into one node.
    owner: dict[str, int] = {}
    merged: list[CombNode] = []
    for node in nodes:
        hits = {owner[t] for t in node.targets if t in owner}
        if not hits:
            index = len(merged)
            merged.append(CombNode("multi", [node], set(node.targets), set(node.reads)))
        else:
            index = min(hits)
            target = merged[index]
            for other in sorted(hits - {index}, reverse=True):
                victim = merged[other]
                target.node += victim.node
                target.targets |= victim.targets
                target.reads |= victim.reads
                merged[other] = CombNode("multi", [], set(), set())
            target.node.append(node)
            target.targets |= node.targets
            target.reads |= node.reads
        for t in merged[index].targets:
            owner[t] = index
    merged = [m for m in merged if m.node]

    driver: dict[str, int] = {}
    for index, node in enumerate(merged):
        for target in node.targets:
            driver[target] = index
    # Strongly connected components (iterative Tarjan). Components come out sinks-first, so
    # reversing them gives evaluation order. A component with more than one node (or a node
    # reading its own output) is a combinational loop: it is iterated until it settles, like
    # VHDL delta cycles. Such loops occur in real designs that never activate them (e.g. a
    # memory address that could come from the memory's own output through a mux).
    users: list[list[int]] = [[] for _ in merged]
    self_loop = [False] * len(merged)
    for index, node in enumerate(merged):
        for read in node.reads:
            dep = driver.get(read)
            if dep is None:
                continue
            if dep == index:
                if read in node.targets and node.kind == "multi" and any(
                    read in item.reads and read in item.targets for item in node.node
                ):
                    self_loop[index] = True
                continue
            users[dep].append(index)
    counter = 0
    index_of = [-1] * len(merged)
    low = [0] * len(merged)
    on_stack = [False] * len(merged)
    stack: list[int] = []
    components: list[list[int]] = []
    for root in range(len(merged)):
        if index_of[root] != -1:
            continue
        work = [(root, 0)]
        while work:
            node_index, edge = work.pop()
            if edge == 0:
                index_of[node_index] = low[node_index] = counter
                counter += 1
                stack.append(node_index)
                on_stack[node_index] = True
            recurse = False
            edges = users[node_index]
            while edge < len(edges):
                nxt = edges[edge]
                edge += 1
                if index_of[nxt] == -1:
                    work.append((node_index, edge))
                    work.append((nxt, 0))
                    recurse = True
                    break
                if on_stack[nxt]:
                    low[node_index] = min(low[node_index], index_of[nxt])
            if recurse:
                continue
            if low[node_index] == index_of[node_index]:
                component = []
                while True:
                    member = stack.pop()
                    on_stack[member] = False
                    component.append(member)
                    if member == node_index:
                        break
                components.append(component)
            if work:
                parent = work[-1][0]
                low[parent] = min(low[parent], low[node_index])
    groups: list[tuple[list[CombNode], bool]] = []
    for component in reversed(components):
        loop = len(component) > 1 or self_loop[component[0]]
        if loop:
            # Inside a loop keep a dependency-friendly order: fewest in-loop inputs first.
            members = set(component)
            component.sort(key=lambda i: sum(1 for r in merged[i].reads if driver.get(r) in members))
        groups.append(([merged[i] for i in component], loop))
    return groups


# =========================================================================== generator


HELPERS = r"""
function __par(x) { x ^= x >>> 16; x ^= x >>> 8; x ^= x >>> 4; x ^= x >>> 2; x ^= x >>> 1; return x & 1; }
function __get(a, pos, width, total) {
  if (pos >= total) return 0;
  const q = pos >>> 5, r = pos & 31;
  let v = a[q] >>> r;
  if (r && r + width > 32 && q + 1 < a.length) v |= a[q + 1] << (32 - r);
  if (pos + width > total) width = total - pos;
  return width >= 32 ? v >>> 0 : v & ((1 << width) - 1);
}
function __slice(arr, pos, width, total) {
  if (pos >= total) return 0n;
  let big = 0n;
  for (let k = arr.length - 1; k >= 0; k--) big = (big << 32n) | BigInt(arr[k]);
  return (big >> BigInt(pos)) & ((1n << BigInt(width)) - 1n);
}
"""


@dataclass
class FastModel:
    code: str
    wave_signals: list[dict[str, Any]]
    info: dict[str, Any]


def _port_bit(port: Port, index: int | None) -> int:
    if index is None:
        return 0
    indices = list(port.indices)
    return len(indices) - 1 - indices.index(index)


def generate(design: Design, ports: list[Port], qsf: dict[str, str], clock_port: str | None,
             signal_types: dict[str, dict[str, Any]]) -> FastModel:
    gen = CodeGen(design)
    groups = order_comb(design)
    comb = [node for group, _loop in groups for node in group]
    lines: list[str] = ['"use strict";', HELPERS]

    # Registers driven from initial-valued aliases (`always @* sig = reg; initial sig = v;`)
    # get the alias' initial value so power-up state matches the VHDL default.
    reg_targets: set[str] = set()
    for _events, stmt in design.seq:
        reads: set[str] = set()
        _stmt_targets(stmt, reg_targets, reads)
    reg_targets -= set(design.memories)
    init_lines = []
    for node in comb:
        for item in node.node:
            if item.kind == "block" and item.node[0] == "assign" and item.node[1][0] == "id" and item.node[2][0] == "id":
                alias, source = item.node[1][1], item.node[2][1]
                if alias in design.initial and source in reg_targets and source not in design.initial:
                    design.initial[source] = design.initial[alias]
    # ---------------------------------------------------------------- state
    lines.append(f"const S = new Uint32Array({max(1, gen.slots)}), nx_S = new Uint32Array({max(1, gen.slots)});")
    for name, width in sorted(design.nets.items()):
        init = design.initial.get(name, 0)
        if name in gen.arrays:
            array = gen.arrays[name]
            lines.append(f"const {array} = new Uint32Array({_chunks(width)}), nx_{array} = new Uint32Array({_chunks(width)});")
        for k, var in enumerate(gen.vars[name]):
            if (init >> (32 * k)) & 0xFFFFFFFF:
                lines.append(f"{var} = {(init >> (32 * k)) & 0xFFFFFFFF};")

    for name in sorted(reg_targets):
        init = design.initial.get(name, 0)
        for k, var in enumerate(gen.vars[name]):
            init_lines.append(f"  {var} = {(init >> (32 * k)) & 0xFFFFFFFF};")

    # Memories (RAM/ROM inferred by GHDL): contents are restored at power-on like an FPGA.
    for name, (array, width, low, depth) in sorted(gen.mems.items()):
        count = _chunks(width)
        lines.append(f"const {array} = new Uint32Array({depth * count}), {array}_init = new Uint32Array({depth * count});")
        lines.append(f"const mwA_{array} = new Int32Array(16), mwV_{array} = new Uint32Array({16 * count}); let mwN_{array} = 0;")
        for address, value in sorted(design.mem_init.get(name, {}).items()):
            slot = address - low
            if 0 <= slot < depth:
                for k in range(count):
                    chunk = (value >> (32 * k)) & 0xFFFFFFFF
                    if chunk:
                        lines.append(f"{array}_init[{slot * count + k}] = {chunk};")
        init_lines.append(f"  {array}.set({array}_init); mwN_{array} = 0;")

    # ---------------------------------------------------------------- combinational logic
    def node_lines(node: CombNode, indent: str) -> list[str]:
        out: list[str] = []
        for item in node.node:
            if item.kind == "assign":
                out += gen.stmt(("assign", item.node[0], item.node[1]), None, indent)
            else:
                out += gen.stmt(item.node, None, indent)
        return out

    # ---------------------------------------------------------------- activity bookkeeping
    seq_info = []
    for _events, stmt in design.seq:
        targets_b: set[str] = set()
        reads_b: set[str] = set()
        _stmt_targets(stmt, targets_b, reads_b)
        seq_info.append(reads_b)
    activity = len(comb) > ACTIVITY_NODES
    group_targets = [set().union(*(n.targets for n in group)) for group, _loop in groups]
    group_reads = [set().union(*(n.reads for n in group)) for group, _loop in groups]
    readers_g: dict[str, list[int]] = {}
    for g, reads_g in enumerate(group_reads):
        for net in reads_g:
            if net not in group_targets[g]:
                readers_g.setdefault(net, []).append(g)
    readers_b: dict[str, list[int]] = {}
    for b, reads_b in enumerate(seq_info):
        for net in reads_b:
            readers_b.setdefault(net, []).append(b)

    def mark(net: str) -> str:
        groups_hit = readers_g.get(net, [])
        parts_hit = sorted({g // ACTIVITY_PART_GROUPS for g in groups_hit})
        return " ".join(
            [f"DG[{g}] = 1;" for g in groups_hit]
            + [f"DP[{part}] = 1;" for part in parts_hit]
            + [f"DB[{b}] = 1;" for b in readers_b.get(net, [])]
        )

    def changed_then_mark(net: str, before: list[str], indent: str) -> list[str]:
        marks = mark(net)
        if not marks:
            return []
        test = " || ".join(f"{v} !== {o}" for v, o in zip(gen.vars[net], before))
        return [f"{indent}if ({test}) {{ {marks} }}"]

    if activity:
        lines.append(f"const DG = new Uint8Array({max(1, len(groups))}).fill(1), DB = new Uint8Array({max(1, len(design.seq))}).fill(1);")
        lines.append(f"const DP = new Uint8Array({max(1, (len(groups) + ACTIVITY_PART_GROUPS - 1) // ACTIVITY_PART_GROUPS)}).fill(1);")

    # V8 only optimises functions up to a bytecode size limit, so long netlists are split into
    # several comb parts (a loop group always stays inside one part).
    parts: list[list[str]] = [[]]
    loops = 0
    for g, (group, loop) in enumerate(groups):
        block: list[str] = []
        ind = "    " if activity else "  "
        if not loop:
            for node in group:
                block += node_lines(node, ind)
        else:
            loops += 1
            watched = [v for node in group for t in sorted(node.targets) for v in gen.vars[t]]
            block.append(f"{ind}for (let it = 0; ; it++) {{")
            block += [f"{ind}  const o{i} = {v};" for i, v in enumerate(watched)]
            for node in group:
                block += node_lines(node, ind + "  ")
            same = " && ".join(f"{v} === o{i}" for i, v in enumerate(watched))
            block.append(f"{ind}  if ({same}) break;")
            block.append(f'{ind}  if (it > 64) throw new Error("Kombinaciona petlja osciluje.");')
            block.append(f"{ind}}}")
        if activity:
            outs = sorted(group_targets[g])
            saved: dict[str, list[str]] = {}
            pre: list[str] = []
            counter = 0
            for net in outs:
                if not mark(net):
                    continue
                names = []
                for v in gen.vars[net]:
                    names.append(f"q{counter}")
                    pre.append(f"    const q{counter} = {v};")
                    counter += 1
                saved[net] = names
            post: list[str] = []
            for net, names in saved.items():
                post += changed_then_mark(net, names, "    ")
            block = [f"  if (DG[{g}] !== 0) {{", f"    DG[{g}] = 0;", *pre, *block, *post, "  }"]
        if activity:
            while len(parts) <= g // ACTIVITY_PART_GROUPS:
                parts.append([])
        elif parts[-1] and len(parts[-1]) + len(block) > COMB_PART_LINES:
            parts.append([])
        parts[-1] += block
    for index, part in enumerate(parts):
        lines.append(f"function comb{index}() {{")
        lines += part
        lines.append("}")
    lines.append("function comb() {")
    if activity:
        lines += [f"  if (DP[{index}] !== 0) {{ DP[{index}] = 0; comb{index}(); }}" for index in range(len(parts))]
    else:
        lines += [f"  comb{index}();" for index in range(len(parts))]
    lines.append("}")

    # ---------------------------------------------------------------- sequential blocks
    edge_nets: list[str] = []
    blocks = []
    for events, stmt in design.seq:
        evs = []
        for edge, expr in events:
            if expr[0] != "id":
                raise FastSimError("Netlista: ivica takta mora biti signal.")
            net = expr[1]
            if net not in edge_nets:
                edge_nets.append(net)
            evs.append((edge, net))
        targets: set[str] = set()
        reads: set[str] = set()
        _stmt_targets(stmt, targets, reads)
        mem_targets = sorted(targets & set(design.memories))
        blocks.append((evs, stmt, sorted(targets - set(design.memories)), mem_targets))

    # Non-blocking temps
    nb: dict[str, list[str]] = {}
    for _evs, _stmt, targets, _mems in blocks:
        for target in targets:
            nb.setdefault(target, [f"nx_{v}" for v in gen.vars[target]])
    edge_prev = {net: f"pe{i}" for i, net in enumerate(edge_nets)}
    if edge_prev:
        lines.append("let " + ", ".join(f"{v} = 0" for v in edge_prev.values()) + ";")

    def bit0(net: str) -> str:
        return f"({gen.vars[net][0]} & 1)"

    def block_body(index: int) -> list[str]:
        _evs, stmt, targets, _mems = blocks[index]
        out = []
        for target in targets:
            out += [f"  {t} = {v};" for t, v in zip(nb[target], gen.vars[target])]
        out += gen.stmt(stmt, {t: nb[t] for t in targets}, "  ")
        return out

    def commit(index: int) -> list[str]:
        if activity:
            out = []
            for target in blocks[index][2]:
                pairs = list(zip(gen.vars[target], nb[target]))
                test = " || ".join(f"{v} !== {t}" for v, t in pairs)
                copy = " ".join(f"{v} = {t};" for v, t in pairs)
                out.append(f"  if ({test}) {{ {copy} {mark(target)} }}")
        else:
            out = [f"  {v} = {t};" for target in blocks[index][2] for v, t in zip(gen.vars[target], nb[target])]
        for name in blocks[index][3]:
            if activity and mark(name):
                out.append(f"  if (mwN_{gen.mems[name][0]} > 0) {{ {mark(name)} }}")
            array, width, _low, depth = gen.mems[name]
            count = _chunks(width)
            out.append(f"  for (let w = 0; w < mwN_{array}; w++) {{")
            out.append(f"    const a = mwA_{array}[w];")
            out.append(f"    if (a >= 0 && a < {depth}) {{ " + " ".join(
                f"{array}[a * {count} + {k}] = mwV_{array}[w * {count} + {k}];" for k in range(count)) + " }")
            out.append("  }")
            out.append(f"  mwN_{array} = 0;")
        return out

    for index in range(len(blocks)):
        lines.append(f"function seq{index}() {{")
        lines += block_body(index)
        lines.append("}")
        lines.append(f"function commit{index}() {{")
        lines += commit(index)
        lines.append("}")

    clock_net = clock_port if clock_port in design.nets else None
    clock_used_in_comb = bool(clock_net) and any(clock_net in node.reads for node in comb)
    fast_path = (
        clock_net is not None
        and not clock_used_in_comb
        and all(net in design.inputs for net in edge_nets)
        and all(not (net == clock_net and edge == "negedge") for evs, _s, _t, _m in blocks for edge, net in evs)
    )

    # settle(): fire every block whose sensitivity edge happened, repeat until stable.
    lines.append("function settle() {")
    lines.append("  for (let guard = 0; guard < 64; guard++) {")
    lines.append("    comb();")
    if edge_nets:
        for net, prev in edge_prev.items():
            lines.append(f"    const c_{prev} = {bit0(net)}; const r_{prev} = c_{prev} & ~{prev} & 1; const f_{prev} = {prev} & ~c_{prev} & 1; {prev} = c_{prev};")
        lines.append("    let fired = false;")
        for index, (evs, _stmt, _targets, _mems) in enumerate(blocks):
            cond = " || ".join(f"{'r' if edge == 'posedge' else 'f'}_{edge_prev[net]}" for edge, net in evs)
            if activity:
                lines.append(f"    const b{index} = ({cond}) && DB[{index}] !== 0;")
                lines.append(f"    if (b{index}) {{ DB[{index}] = 0; seq{index}(); fired = true; }}")
            else:
                lines.append(f"    const b{index} = {cond};")
                lines.append(f"    if (b{index}) {{ seq{index}(); fired = true; }}")
        lines.append("    if (!fired) return;")
        for index in range(len(blocks)):
            lines.append(f"    if (b{index}) commit{index}();")
    else:
        lines.append("    return;")
    lines.append("  }")
    lines.append('  throw new Error("Dizajn se ne smiruje (oscilacija preko izvedenih taktova).");')
    lines.append("}")

    # ---------------------------------------------------------------- inputs
    in_ports = {p.name.lower(): p for p in ports if p.is_input}
    input_lines = []
    clock_var = gen.vars[clock_net][0] if clock_net else None
    for name in design.inputs:
        port = in_ports.get(name.lower())
        width = design.nets[name]
        bits: list[str] = []
        if port is not None and port.name.lower() != (clock_port or "").lower():
            indices = list(port.indices) if port.is_vector else [None]
            for index in indices:
                endpoint = endpoint_for(port, qsf, index)
                if endpoint in IN_ENDPOINTS:
                    bits.append(f"(((w >>> {IN_ENDPOINTS.index(endpoint)}) & 1) << {_port_bit(port, index)})")
        if name == clock_net:
            continue
        for k, var in enumerate(gen.vars[name]):
            chunk_terms = [b for b in bits if k == 0] if width <= 32 else []
            if width > 32:
                raise FastSimError("Ulazni port širi od 32 bita nije podržan.")
            value = ('(' + ' | '.join(chunk_terms) + ') >>> 0') if chunk_terms else '0'
            if activity:
                input_lines.append(f"  {{ const v = {value}; if (v !== {var}) {{ {var} = v; {mark(name)} }} }}")
            else:
                input_lines.append(f"  {var} = {value};")
    lines.append("function setInputs(w) {")
    lines += input_lines
    lines.append("}")

    # ---------------------------------------------------------------- outputs
    out_ports = {p.name.lower(): p for p in ports if p.is_output}
    out_terms = []
    driven = 0
    for name in design.outputs:
        port = out_ports.get(name.lower())
        if port is None or not port.supported:
            continue
        indices = list(port.indices) if port.is_vector else [None]
        for index in indices:
            endpoint = endpoint_for(port, qsf, index)
            if endpoint not in OUT_ENDPOINTS:
                continue
            slot = OUT_ENDPOINTS.index(endpoint)
            bit = _port_bit(port, index)
            var = gen.vars[gen.resolve(name)][bit // 32]
            driven |= 1 << slot
            out_terms.append(f"(((({var} >>> {bit % 32}) & 1)) << {slot})")
    out_expr = f"(({' | '.join(out_terms)}) >>> 0)" if out_terms else "0"

    # ---------------------------------------------------------------- waves
    wave_defs: list[dict[str, Any]] = []
    watch: list[tuple[str, int]] = []
    port_names = {n for n in design.inputs + design.outputs}
    seen_display: set[str] = set()
    candidates = [(gen.resolve(n), n) for n in design.inputs + design.outputs] + design.named
    for net, display in candidates:
        width = design.nets.get(net)
        if net == clock_net:
            continue
        if width is None or width > MAX_WAVE_WIDTH or display in seen_display:
            continue
        seen_display.add(display)
        meta = signal_types.get(display.split(".")[-1].lower(), {})
        is_port = display in port_names
        definition: dict[str, Any] = {
            "id": f"f{len(wave_defs)}", "name": display, "width": width,
            "kind": "wire" if is_port else "signal", "group": "port" if is_port else "internal",
        }
        if meta.get("enum") and (1 << width) >= len(meta["enum"]):
            definition.update({"enum": meta["enum"], "group": "fsm"})
        elif meta.get("integer"):
            definition["kind"] = "integer"
            definition["signedInt"] = bool(meta.get("signed"))
        wave_defs.append(definition)
        watch.append((net, width))

    # ---------------------------------------------------------------- run loops
    def watch_lines(t_expr: str, indent: str) -> list[str]:
        out = []
        for i, (net, width) in enumerate(watch):
            vs = gen.vars[net]
            if len(vs) == 1:
                out.append(f"{indent}if ({vs[0]} !== WP[{2 * i}]) {{ WP[{2 * i}] = {vs[0]}; rec({i}, {t_expr}, {vs[0]}, 0); }}")
            else:
                out.append(f"{indent}if ({vs[0]} !== WP[{2 * i}] || {vs[1]} !== WP[{2 * i + 1}]) {{ WP[{2 * i}] = {vs[0]}; WP[{2 * i + 1}] = {vs[1]}; rec({i}, {t_expr}, {vs[0]}, {vs[1]}); }}")
        return out

    lines.append(f"const WP = new Float64Array({max(2, 2 * len(watch))}).fill(-1);")
    lines.append("let cyc = 0, lastOut = -1, ev = [], outs = [], budget = new Int32Array(" + str(max(1, len(watch))) + "), BUDGET = 256;")
    lines.append("function rec(i, t, lo, hi) {")
    lines.append("  const n = ++budget[i];")
    lines.append("  if (n <= BUDGET) ev.push(i, t, lo, hi);")
    lines.append("  else if (n === BUDGET + 1) ev.push(i, t, -1, 0);")
    lines.append("}")

    lines.append("function cycleGeneral() {")
    if clock_var and activity:
        clock_mark = mark(clock_net)
        lines.append(f"  if ({clock_var} !== 0) {{ {clock_var} = 0; {clock_mark} }} settle();")
        lines.append(f"  {clock_var} = 1; {clock_mark} settle();")
    elif clock_var:
        lines.append(f"  {clock_var} = 0; settle(); {clock_var} = 1; settle();")
    else:
        lines.append("  settle();")
    lines.append("}")

    clk_blocks = [i for i, (evs, _s, _t, _m) in enumerate(blocks) if any(net == clock_net and edge == "posedge" for edge, net in evs)]
    lines.append("function cycleFast() {")
    if activity:
        for index in clk_blocks:
            lines.append(f"  const r{index} = DB[{index}] !== 0;")
            lines.append(f"  if (r{index}) {{ DB[{index}] = 0; seq{index}(); }}")
        for index in clk_blocks:
            lines.append(f"  if (r{index}) commit{index}();")
    else:
        for index in clk_blocks:
            lines.append(f"  seq{index}();")
        for index in clk_blocks:
            lines.append(f"  commit{index}();")
    lines.append("  comb();")
    lines.append("}")
    cycle_fn = "cycleFast" if fast_path else "cycleGeneral"

    for name, record in (("runQuiet", False), ("runRec", True)):
        lines.append(f"function {name}(n) {{")
        lines.append("  for (let k = 0; k < n; k++) {")
        lines.append(f"    {cycle_fn}();")
        lines.append("    cyc++;")
        lines.append(f"    const o = {out_expr};")
        lines.append("    if (o !== lastOut) { lastOut = o; outs.push(cyc, o); }")
        if record:
            lines += watch_lines("cyc * 2 - 1", "    ")
        lines.append("  }")
        lines.append("}")

    lines.append("function powerOn() {")
    lines += init_lines
    lines.append("  cyc = 0; lastOut = -1; ev = []; outs = [];")
    if clock_var:
        lines.append(f"  {clock_var} = 0;")
    for prev in edge_prev.values():
        lines.append(f"  {prev} = 0;")
    if activity:
        lines.append("  DG.fill(1); DB.fill(1); DP.fill(1);")
    lines.append("  comb();")
    for net, prev in edge_prev.items():
        lines.append(f"  {prev} = {bit0(net)};")
    lines.append("  WP.fill(-1);")
    lines.append("}")

    lines.append("function applyInputs(w, record) {")
    lines.append("  setInputs(w);")
    lines.append("  settle();")
    lines.append("  if (record) {")
    lines += watch_lines("cyc * 2", "    ")
    lines.append("  }")
    lines.append(f"  const o = {out_expr};")
    lines.append("  if (o !== lastOut) { lastOut = o; outs.push(cyc, o); }")
    lines.append("}")

    lines.append("return {")
    lines.append("  powerOn, applyInputs,")
    lines.append("  run(n, record) { if (record) runRec(n); else runQuiet(n); return cyc; },")
    lines.append("  take() { const r = { ev, outs, cyc, busy: Array.from(budget, (b) => b > BUDGET) }; ev = []; outs = []; budget.fill(0); return r; },")
    lines.append("  snapshot() { return [" + ", ".join(
        (f"[{gen.vars[net][0]}, 0]" if len(gen.vars[net]) == 1 else f"[{gen.vars[net][0]}, {gen.vars[net][1]}]") for net, _w in watch
    ) + "]; },")
    lines.append("  get cycle() { return cyc; },")
    lines.append("};")

    code = "\n".join(lines)
    info = {
        "fastPath": fast_path,
        "outDriven": driven,
        "clock": clock_port,
        "nets": len(design.nets),
        "registers": sum(design.nets[t] for t in reg_targets),
        "combNodes": sum(len(n.node) for n in comb),
        "combLoops": loops,
        "activity": activity,
        "blocks": len(blocks),
    }
    return FastModel(code, wave_defs, info)


# =========================================================================== VHDL signal types


def signal_types(files: dict[str, str], enums: dict[str, list[str]]) -> dict[str, dict[str, Any]]:
    """Map lowercase signal names to display hints (enum literals / integer)."""
    result: dict[str, dict[str, Any]] = {}
    for raw in files.values():
        text = blank_comments(raw)
        for decl in re.finditer(r"\bsignal\s+([\w\s,]+?)\s*:\s*([^;:]+?)\s*(?::=[^;]*)?;", text, re.I):
            type_text = decl.group(2).strip().lower()
            type_name = type_text.split()[0] if type_text else ""
            hint: dict[str, Any] = {}
            if type_name in enums:
                hint = {"enum": enums[type_name]}
            elif type_name in ("integer", "natural", "positive"):
                low = re.search(r"range\s+(-?\s*\d[\d_]*)", type_text)
                signed = type_name == "integer" and (not low or low.group(1).replace(" ", "").startswith("-"))
                hint = {"integer": True, "signed": signed}
            for name in decl.group(1).split(","):
                if name.strip():
                    result[name.strip().lower()] = hint
    return result


# =========================================================================== entry point


def synthesize(ghdl: str, flags: list[str], cwd: Path, workdir: str, top: str) -> str:
    result = subprocess.run(
        [ghdl, "--synth", *flags, f"--workdir={workdir}", "--out=verilog", top],
        cwd=cwd, text=True, capture_output=True, timeout=120, encoding="utf-8", errors="replace",
    )
    if result.returncode:
        message = [line for line in (result.stderr or result.stdout).splitlines() if line.strip()][:6]
        raise FastSimError("GHDL sinteza nije uspela: " + " | ".join(message))
    if len(result.stdout) > MAX_NETLIST_BYTES:
        raise FastSimError("Netlista je prevelika za brzi režim.")
    return result.stdout


def build(verilog: str, top: str, ports: list[Port], qsf: dict[str, str], clock_port: str | None,
          types: dict[str, dict[str, Any]]) -> FastModel:
    modules = Parser(tokenize(verilog)).modules()
    design = flatten(modules, top)
    clock_net = None
    if clock_port:
        clock_net = next((n for n in design.inputs if n.lower() == clock_port.lower()), None)
    return generate(design, ports, qsf, clock_net, types)
