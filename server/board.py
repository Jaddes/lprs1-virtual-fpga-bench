"""LPRS1 MAX1000 Shield v1.0 pin profile and output decoding.

Pin numbers come from `LPRS1-FPGA_pins.pdf` (official course table). The MAX1000
USER button (E6, active-low) is taken from the course CPU labs' QSF files.
"""

from __future__ import annotations

import math
import re
from typing import Any

from .vhdl import Port

# pin -> (endpoint, component label)
PIN_PROFILE: dict[str, tuple[str, str]] = {
    "H6": ("i_clk", "12 MHz takt"),
    "F1": ("i_pb_rst", "Taster RESET"),
    "C1": ("i_pb_down", "Taster DOWN"),
    "D1": ("i_pb_left", "Taster LEFT"),
    "E3": ("i_pb_right", "Taster RIGHT"),
    "C2": ("i_pb_center", "Taster CENTER"),
    "E1": ("i_pb_up", "Taster UP"),
    "E6": ("i_user_btn", "MAX1000 USER taster (aktivan na 0)"),
    "K1": ("i_sw[7]", "Prekidač SW7"), "K2": ("i_sw[6]", "Prekidač SW6"),
    "N2": ("i_sw[5]", "Prekidač SW5"), "N3": ("i_sw[4]", "Prekidač SW4"),
    "M1": ("i_sw[3]", "Prekidač SW3"), "M2": ("i_sw[2]", "Prekidač SW2"),
    "L3": ("i_sw[1]", "Prekidač SW1"), "M3": ("i_sw[0]", "Prekidač SW0"),
    "D8": ("o_led[7]", "LED7"), "C10": ("o_led[6]", "LED6"), "C9": ("o_led[5]", "LED5"),
    "B10": ("o_led[4]", "LED4"), "A10": ("o_led[3]", "LED3"), "A11": ("o_led[2]", "LED2"),
    "A9": ("o_led[1]", "LED1"), "A8": ("o_led[0]", "LED0"),
    "J13": ("o_mux_row_or_digit[0]", "Red matrice / cifra bit 0"),
    "K11": ("o_mux_row_or_digit[1]", "Red matrice / cifra bit 1"),
    "K12": ("o_mux_row_or_digit[2]", "Red matrice bit 2"),
    "J10": ("o_mux_sel_color_or_7segm[0]", "Izbor boje / 7-seg bit 0"),
    "H10": ("o_mux_sel_color_or_7segm[1]", "Izbor boje / 7-seg bit 1"),
    "H8": ("o_n_col_or_7segm[0]", "Kolona 0 / segment a (aktivan na 0)"),
    "K10": ("o_n_col_or_7segm[1]", "Kolona 1 / segment b (aktivan na 0)"),
    "H5": ("o_n_col_or_7segm[2]", "Kolona 2 / segment c (aktivan na 0)"),
    "H4": ("o_n_col_or_7segm[3]", "Kolona 3 / segment d (aktivan na 0)"),
    "J1": ("o_n_col_or_7segm[4]", "Kolona 4 / segment e (aktivan na 0)"),
    "J2": ("o_n_col_or_7segm[5]", "Kolona 5 / segment f (aktivan na 0)"),
    "L12": ("o_n_col_or_7segm[6]", "Kolona 6 / segment g (aktivan na 0)"),
    "J12": ("o_n_col_or_7segm[7]", "Kolona 7 / tačka dp (aktivan na 0)"),
    "H13": ("o_sem_r", "Semafor crvena"),
    "E4": ("o_sem_y", "Semafor žuta"),
    "B1": ("o_sem_g", "Semafor zelena"),
}

PIN_ENDPOINTS = {pin: endpoint for pin, (endpoint, _label) in PIN_PROFILE.items()}
ENDPOINT_PINS = {endpoint: pin for pin, endpoint in PIN_ENDPOINTS.items()}
VECTOR_BASES = {"i_sw", "o_led", "o_mux_row_or_digit", "o_mux_sel_color_or_7segm", "o_n_col_or_7segm"}

# Port names accepted without a QSF (normalised: lowercase, alphanumerics only).
DIRECT_BASES = {
    "iclk": "i_clk", "clk": "i_clk", "clock": "i_clk", "clock50": "i_clk",
    "ipbrst": "i_pb_rst", "irst": "i_pb_rst", "rst": "i_pb_rst", "reset": "i_pb_rst",
    "ipbdown": "i_pb_down", "idown": "i_pb_down", "down": "i_pb_down",
    "ipbleft": "i_pb_left", "ileft": "i_pb_left", "left": "i_pb_left",
    "ipbright": "i_pb_right", "iright": "i_pb_right", "right": "i_pb_right",
    "ipbcenter": "i_pb_center", "icenter": "i_pb_center", "center": "i_pb_center",
    "ipbup": "i_pb_up", "iup": "i_pb_up", "up": "i_pb_up",
    "isw": "i_sw", "sw": "i_sw", "switches": "i_sw",
    "oled": "o_led", "led": "o_led", "ledr": "o_led",
    "omuxrowordigit": "o_mux_row_or_digit", "omuxrow": "o_mux_row_or_digit",
    "omuxselcoloror7segm": "o_mux_sel_color_or_7segm", "omuxselcolor": "o_mux_sel_color_or_7segm",
    "oncolor7segm": "o_n_col_or_7segm", "oncolor7segment": "o_n_col_or_7segm",
    "osemr": "o_sem_r", "osemy": "o_sem_y", "osemg": "o_sem_g",
}

BUTTON_ENDPOINTS = {
    "i_pb_rst": "reset", "i_pb_up": "up", "i_pb_down": "down",
    "i_pb_left": "left", "i_pb_right": "right", "i_pb_center": "center", "i_user_btn": "user",
}

# Lines with pull-ups on the shield: when the design does not drive them they read as '1'.
# (Lab 5: "if the select lines are not set, display 3 is enabled by default".)
PULLED_UP_BASES = ("o_mux_row_or_digit", "o_mux_sel_color_or_7segm", "o_n_col_or_7segm")


def norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def parse_qsf(text: str) -> tuple[dict[str, str], dict[str, str], str | None]:
    """Return (target -> endpoint, target -> pin, TOP_LEVEL_ENTITY)."""
    mapping: dict[str, str] = {}
    pins: dict[str, str] = {}
    top = None
    for line in text.splitlines():
        line = line.split("#", 1)[0]
        top_match = re.search(r"set_global_assignment\s+-name\s+TOP_LEVEL_ENTITY\s+\"?([\w.]+)\"?", line, re.I)
        if top_match:
            top = top_match.group(1)
        match = re.search(r"set_location_assignment\s+PIN_([A-Z0-9]+)\s+-to\s+(\S+)", line, re.I)
        if not match:
            continue
        pin, target = match.groups()
        target = target.strip().strip('"{}').replace("(", "[").replace(")", "]").lower()
        pins[target] = pin.upper()
        endpoint = PIN_ENDPOINTS.get(pin.upper())
        if endpoint:
            mapping[target] = endpoint
    return mapping, pins, top


def endpoint_for(port: Port, qsf: dict[str, str], index: int | None = None) -> str | None:
    name = port.name.lower()
    if qsf:
        candidates = [name] if index is None else [f"{name}[{index}]"]
        for candidate in candidates:
            if candidate in qsf:
                return qsf[candidate]
        # A QSF with pin assignments is authoritative: unmapped ports stay unconnected,
        # exactly as on the physical board.
        return None
    base = DIRECT_BASES.get(norm(port.name))
    if not base:
        return None
    if base in VECTOR_BASES:
        return f"{base}[{index}]" if index is not None else None
    return base if index is None else None


def port_bits(port: Port) -> list[int | None]:
    return list(port.indices) if port.is_vector else [None]


def input_value(endpoint: str | None, inputs: dict[str, Any]) -> str:
    if not endpoint:
        return "0"
    if endpoint.startswith("i_sw["):
        bit = int(endpoint[5:-1])
        switches = inputs.get("switches") or []
        return "1" if bit < len(switches) and switches[bit] else "0"
    button = BUTTON_ENDPOINTS.get(endpoint)
    if button:
        pressed = bool((inputs.get("buttons") or {}).get(button, False))
        if endpoint == "i_user_btn":
            return "0" if pressed else "1"
        return "1" if pressed else "0"
    return "0"


def _bits(raw: dict[str, str], base: str, high: int) -> int | None:
    value = 0
    for bit in range(high, -1, -1):
        char = raw.get(f"{base}[{bit}]")
        if char is None:
            char = "1"  # pull-up
        if char not in "01":
            return None
        value = (value << 1) | (char == "1")
    return value


def _active_low(raw: dict[str, str], index: int) -> bool:
    return raw.get(f"o_n_col_or_7segm[{index}]", "1") == "0"


class BoardDecoder:
    """Turns sampled pin values into the visible state of the shield.

    The 7-segment displays and the RGB matrix are time multiplexed. Each element keeps
    the last value it showed while selected, together with the cycle when it was last
    selected. An element is rendered as lit if it was refreshed within the persistence
    window (default 40 ms of simulated time, roughly the human flicker threshold).
    """

    PERSISTENCE_S = 0.040

    def __init__(self, period_ns: float) -> None:
        self.period_ns = period_ns
        self.persist_cycles = max(8, math.ceil(self.PERSISTENCE_S * 1e9 / max(period_ns, 1e-6)))
        self.digits = [[False] * 8 for _ in range(4)]
        self.digit_seen = [-10**12] * 4
        self.matrix = [[[False] * 8 for _ in range(3)] for _ in range(8)]  # row -> channel -> cols
        self.matrix_seen = [[-10**12] * 3 for _ in range(8)]
        self.raw: dict[str, str] = {}
        self.raw_cycle = 0

    def _latch(self, raw: dict[str, str], last_cycle: int) -> None:
        select = _bits(raw, "o_mux_sel_color_or_7segm", 1)
        row = _bits(raw, "o_mux_row_or_digit", 2)
        if select is None or row is None:
            return
        cols = [_active_low(raw, i) for i in range(8)]
        if select == 3:
            digit = row & 3
            self.digits[digit] = cols
            self.digit_seen[digit] = last_cycle
        else:
            self.matrix[row][select] = cols
            self.matrix_seen[row][select] = last_cycle

    def apply(self, samples: list[tuple[int, dict[str, str]]], end_cycle: int) -> None:
        """`samples` are (cycle, raw) changes ordered by cycle; raw holds from cycle until the next change."""
        for cycle, raw in samples:
            if self.raw and cycle - 1 >= self.raw_cycle:
                self._latch(self.raw, cycle - 1)
            self.raw, self.raw_cycle = raw, cycle
        if self.raw:
            self._latch(self.raw, end_cycle)

    def state(self, cycle: int) -> dict[str, Any]:
        raw = self.raw
        fresh = lambda seen: cycle - seen <= self.persist_cycles  # noqa: E731
        digits = [segs if fresh(self.digit_seen[d]) else [False] * 8 for d, segs in enumerate(self.digits)]
        matrix = []
        for row in range(8):
            values = []
            for col in range(8):
                mask = 0
                for channel in range(3):
                    if fresh(self.matrix_seen[row][channel]) and self.matrix[row][channel][col]:
                        mask |= 1 << channel
                values.append(mask)
            matrix.append(values)
        select = _bits(raw, "o_mux_sel_color_or_7segm", 1) if raw else None
        row = _bits(raw, "o_mux_row_or_digit", 2) if raw else None
        return {
            "leds": [raw.get(f"o_led[{bit}]", "0") == "1" for bit in range(8)],
            "matrix": matrix,
            "sevenSegment": digits,
            "traffic": {
                "red": raw.get("o_sem_r", "0") == "1",
                "yellow": raw.get("o_sem_y", "0") == "1",
                "green": raw.get("o_sem_g", "0") == "1",
            },
            "mux": {"select": select, "row": row},
            "raw": raw,
            "cycle": cycle,
            "timeNs": cycle * self.period_ns,
        }
