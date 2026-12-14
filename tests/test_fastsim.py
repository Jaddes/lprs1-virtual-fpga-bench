"""Fast engine tests: the synthesized JavaScript model must match the GHDL simulation.

Every design is compiled through the real backend (GHDL analysis + GHDL synthesis), driven
with the same random input sequence in both engines, and the board pins are compared after
every clock cycle. Requires GHDL and Node.js.
"""

from __future__ import annotations

import json
import random
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import server.session as session_module  # noqa: E402
from server import fastsim  # noqa: E402
from server.board import BoardDecoder  # noqa: E402
from server.session import SimulationSession  # noqa: E402
from tests.test_backend import COUNTER, COUNTER_QSF, HEADER, inputs, read_demo  # noqa: E402

NODE = shutil.which("node")


class RecordingDecoder(BoardDecoder):
    """Keeps every raw output sample GHDL produced."""

    samples: list[tuple[int, dict[str, str]]] = []

    def apply(self, samples, end_cycle):  # type: ignore[override]
        RecordingDecoder.samples.extend(samples)
        super().apply(samples, end_cycle)


def run_fast(code: str, cmds: list[list[int]], waves: bool = False) -> dict[str, Any]:
    assert NODE
    result = subprocess.run(
        [NODE, str(ROOT / "tests" / "fast_runner.mjs")],
        input=json.dumps({"code": code, "cmds": cmds, "waves": waves}),
        capture_output=True, text=True, timeout=300, encoding="utf-8",
    )
    if result.returncode:
        raise AssertionError(result.stderr[-3000:])
    return json.loads(result.stdout)


def timeline(events: list[tuple[int, int | None]]) -> dict[int, int | None]:
    out: dict[int, int | None] = {}
    for cycle, word in events:
        out[cycle] = word
    return out


def value_at(points: dict[int, int | None], keys: list[int], cycle: int) -> int | None:
    best = None
    for key in keys:
        if key <= cycle:
            best = points[key]
        else:
            break
    return best


class Equivalence:
    """Mixin: compile `files`, drive both engines with random inputs and compare pins."""

    def check(self, files: list[dict[str, str]], seed: int, steps: int = 70, top: str = "",
              max_cycles: int = 40, extra: list[tuple[int, dict[str, Any]]] | None = None) -> SimulationSession:
        rng = random.Random(seed)
        original = session_module.BoardDecoder
        session_module.BoardDecoder = RecordingDecoder
        RecordingDecoder.samples = []
        session = SimulationSession()
        self.addCleanup(session.close)
        try:
            response = session.compile({"files": files, "top": top, "clockPeriodNs": 83.333, "inputs": inputs()})
            self.assertTrue(response.get("ok"), response.get("errors"))
            self.assertIn("fast", response, response.get("logs"))
            plan = list(extra or [])
            for _ in range(steps):
                buttons = {name: rng.random() < 0.15 for name in ("up", "down", "left", "right", "center")}
                buttons["reset"] = rng.random() < 0.05
                buttons["user"] = rng.random() < 0.1
                plan.append((rng.choice([1, 1, 2, 3, 5, 8, 13, max_cycles]), {
                    "switches": [rng.random() < 0.5 for _ in range(8)], "buttons": buttons,
                }))
            for cycles, state in plan:
                session.simulate(cycles, state)
        finally:
            session_module.BoardDecoder = original
        payload = response["fast"]
        tb_inputs = payload["tbInputs"]
        cmds = []
        for cycles, bits in session.input_log:
            word = 0
            for endpoint, bit in zip(tb_inputs, bits):
                if endpoint in fastsim.IN_ENDPOINTS and bit == "1":
                    word |= 1 << fastsim.IN_ENDPOINTS.index(endpoint)
            cmds.append([cycles, word])
        fast = run_fast(payload["code"], cmds, waves=True)
        self.assertEqual(fast["cycle"], session.cycle)

        driven = payload["info"]["outDriven"]
        ghdl_events: list[tuple[int, int | None]] = []
        for cycle, raw in RecordingDecoder.samples:
            word = 0
            known = True
            for slot, endpoint in enumerate(fastsim.OUT_ENDPOINTS):
                if not driven >> slot & 1:
                    continue
                char = raw.get(endpoint, "0")
                if char not in "01":
                    known = False
                elif char == "1":
                    word |= 1 << slot
            ghdl_events.append((cycle, word if known else None))
        ghdl = timeline(ghdl_events)
        mine = timeline([(c, w & driven) for c, w in fast["outs"]])
        gk, mk = sorted(ghdl), sorted(mine)
        mismatches = []
        for cycle in sorted(set(gk) | set(mk)):
            if cycle < 3:
                continue  # power-on reset window (GHDL starts from 'U')
            expected = value_at(ghdl, gk, cycle)
            actual = value_at(mine, mk, cycle)
            if expected is None:
                continue
            if expected != actual:
                mismatches.append((cycle, f"{expected:024b}", None if actual is None else f"{actual:024b}"))
        self.assertFalse(mismatches, f"{len(mismatches)} razlika, prve: {mismatches[:5]}")
        self.assertGreater(len(ghdl), 2, "dizajn treba da menja izlaze tokom testa")
        return session


def example(name: str) -> list[dict[str, str]]:
    folder = ROOT / "examples" / name
    return [{"name": p.name, "content": p.read_text(encoding="utf-8")} for p in sorted(folder.iterdir()) if p.suffix in {".vhd", ".qsf"}]


ARITH = HEADER + """
entity arith is port(
  i_clk, i_pb_rst, i_pb_up, i_pb_down, i_pb_center : in std_logic;
  i_sw : in std_logic_vector(7 downto 0);
  o_led : out std_logic_vector(7 downto 0);
  o_n_col_or_7segm : out std_logic_vector(7 downto 0);
  o_mux_sel_color_or_7segm : out std_logic_vector(1 downto 0);
  o_mux_row_or_digit : out std_logic_vector(2 downto 0);
  o_sem_r, o_sem_y, o_sem_g : out std_logic);
end;
architecture rtl of arith is
  signal wide  : unsigned(39 downto 0) := x"FFFFFFFFF0";
  signal acc   : signed(7 downto 0) := (others => '0');
  signal sh    : std_logic_vector(63 downto 0) := x"0123456789ABCDEF";
  signal prod  : unsigned(15 downto 0);
  signal sel   : integer range 0 to 7 := 0;
begin
  process(i_clk, i_pb_rst) begin
    if i_pb_rst = '1' then
      wide <= x"FFFFFFFFF0"; acc <= (others => '0'); sh <= x"0123456789ABCDEF"; sel <= 0;
    elsif rising_edge(i_clk) then
      wide <= wide + unsigned(i_sw(3 downto 0)) + 1;
      if i_pb_up = '1' then acc <= acc + signed(i_sw(7 downto 4));
      elsif i_pb_down = '1' then acc <= acc - 3; end if;
      if i_pb_center = '1' then sh <= sh(0) & sh(63 downto 1);
      else sh <= sh(62 downto 0) & sh(63); end if;
      if sel = 7 then sel <= 0; else sel <= sel + 1; end if;
    end if;
  end process;
  prod <= unsigned(i_sw) * unsigned(wide(7 downto 0));
  with i_sw(7 downto 6) select o_led <=
    std_logic_vector(wide(39 downto 32)) when "00",
    std_logic_vector(shift_left(unsigned(sh(15 downto 8)), to_integer(unsigned(i_sw(2 downto 0))))) when "01",
    std_logic_vector(prod(15 downto 8)) when "10",
    std_logic_vector(shift_right(acc, to_integer(unsigned(i_sw(1 downto 0))))) when others;
  o_n_col_or_7segm <= sh(63 downto 56) xor sh(7 downto 0) xor std_logic_vector(wide(23 downto 16));
  o_mux_sel_color_or_7segm <= "11";
  o_mux_row_or_digit <= std_logic_vector(to_unsigned(sel, 3));
  o_sem_r <= '1' when acc < -5 else '0';
  o_sem_y <= '1' when acc >= 4 else '0';
  o_sem_g <= '1' when unsigned(sh(31 downto 0)) > wide(31 downto 0) else '0';
end;
"""

CLOCKS = HEADER + """
entity clocks is port(
  i_clk, i_pb_rst : in std_logic;
  i_sw : in std_logic_vector(7 downto 0);
  o_led : out std_logic_vector(7 downto 0);
  o_sem_r, o_sem_y, o_sem_g : out std_logic);
end;
architecture rtl of clocks is
  signal div    : unsigned(1 downto 0) := "00";
  signal slow   : std_logic := '0';
  signal cnt    : unsigned(3 downto 0) := (others => '0');
  signal fall   : unsigned(2 downto 0) := (others => '0');
  signal synced : std_logic := '0';
begin
  process(i_clk) begin
    if rising_edge(i_clk) then
      div <= div + 1;
      if div = "10" then slow <= not slow; div <= "00"; end if;
      synced <= i_sw(0);
    end if;
  end process;
  process(slow, i_pb_rst) begin
    if i_pb_rst = '1' then cnt <= (others => '0');
    elsif rising_edge(slow) then cnt <= cnt + unsigned(i_sw(3 downto 1)) + 1; end if;
  end process;
  process(i_clk) begin
    if falling_edge(i_clk) then
      if synced = '1' then fall <= fall + 1; end if;
    end if;
  end process;
  o_led <= std_logic_vector(fall) & '0' & std_logic_vector(cnt);
  o_sem_r <= slow; o_sem_y <= synced; o_sem_g <= div(0);
end;
"""

MEMORY = HEADER + """
entity memory is port(
  i_clk, i_pb_rst, i_pb_center, i_pb_up : in std_logic;
  i_sw : in std_logic_vector(7 downto 0);
  o_led : out std_logic_vector(7 downto 0);
  o_n_col_or_7segm : out std_logic_vector(7 downto 0));
end;
architecture rtl of memory is
  type ram_t is array (0 to 15) of std_logic_vector(7 downto 0);
  signal ram  : ram_t := (others => x"5A");
  signal data : unsigned(7 downto 0) := x"00";
  signal ptr  : unsigned(3 downto 0) := x"0";
begin
  process(i_clk) begin
    if rising_edge(i_clk) then
      data <= data + 7;
      if i_pb_center = '1' then ram(to_integer(unsigned(i_sw(3 downto 0)))) <= std_logic_vector(data); end if;
      if i_pb_up = '1' then ptr <= ptr + 1; end if;
    end if;
  end process;
  o_led <= ram(to_integer(unsigned(i_sw(7 downto 4))));
  o_n_col_or_7segm <= ram(to_integer(ptr));
end;
"""

HIER = HEADER + """
entity bitcount is
  generic (W : natural := 4);
  port (clk, rst, en : in std_logic; q : out std_logic_vector(W - 1 downto 0));
end;
architecture rtl of bitcount is
  signal c : unsigned(W - 1 downto 0) := (others => '0');
begin
  process(clk, rst) begin
    if rst = '1' then c <= (others => '0');
    elsif rising_edge(clk) then if en = '1' then c <= c + 1; end if; end if;
  end process;
  q <= std_logic_vector(c);
end;
library ieee;
use ieee.std_logic_1164.all;
entity hier_top is port(
  i_clk, i_pb_rst, i_pb_left, i_pb_right : in std_logic;
  o_led : out std_logic_vector(7 downto 0);
  o_sem_r : out std_logic);
end;
architecture rtl of hier_top is
  signal a : std_logic_vector(2 downto 0);
  signal b : std_logic_vector(4 downto 0);
begin
  u1 : entity work.bitcount generic map (W => 3) port map (clk => i_clk, rst => i_pb_rst, en => i_pb_left, q => a);
  u2 : entity work.bitcount generic map (W => 5) port map (clk => i_clk, rst => i_pb_rst, en => i_pb_right, q => b);
  o_led <= a & b;
  o_sem_r <= a(2) and b(4);
end;
"""


@unittest.skipUnless(NODE, "Node.js nije instaliran")
class FastEquivalenceTests(Equivalence, unittest.TestCase):
    def test_demo_matches_ghdl(self) -> None:
        vhdl, qsf = read_demo()
        self.check([{"name": "demo.vhd", "content": vhdl}, {"name": "demo.qsf", "content": qsf}], seed=1)

    def test_examples_match_ghdl(self) -> None:
        for name in ("counter", "led_switches", "seg7_hex", "traffic_fsm"):
            with self.subTest(example=name):
                self.check(example(name), seed=len(name), max_cycles=400)

    def test_wide_signed_shift_and_multiply(self) -> None:
        self.check([{"name": "arith.vhd", "content": ARITH}], seed=7, steps=90)

    def test_derived_clock_and_falling_edge(self) -> None:
        self.check([{"name": "clocks.vhd", "content": CLOCKS}], seed=11, steps=80)

    def test_memory_array_with_variable_index(self) -> None:
        self.check([{"name": "memory.vhd", "content": MEMORY}], seed=5, steps=120)

    def test_hierarchy_with_generics(self) -> None:
        self.check([{"name": "hier.vhd", "content": HIER}], seed=3, top="hier_top")

    def test_qsf_counter_enable_and_reset_match_ghdl(self) -> None:
        files = [{"name": "Brojac.vhd", "content": COUNTER}, {"name": "Brojac.qsf", "content": COUNTER_QSF}]
        plan = [
            (5, inputs(center=False)),
            (15, inputs(center=True)),
            (5, inputs(center=False)),
            (2, inputs(center=True)),
            (1, inputs(center=True, reset=True)),
            (1, inputs(center=False, reset=False)),
            (4, inputs(center=True, reset=False)),
        ]
        self.check(files, seed=0, steps=0, extra=plan)


@unittest.skipUnless(NODE, "Node.js nije instaliran")
class FastActivityEquivalenceTests(FastEquivalenceTests):
    """Same designs with activity-driven evaluation forced on (normally only for large designs)."""

    def setUp(self) -> None:
        original = fastsim.ACTIVITY_NODES
        fastsim.ACTIVITY_NODES = 0
        self.addCleanup(setattr, fastsim, "ACTIVITY_NODES", original)


@unittest.skipUnless(NODE, "Node.js nije instaliran")
class FastEngineTests(unittest.TestCase):
    def compile(self, files: list[dict[str, str]]) -> dict[str, Any]:
        session = SimulationSession()
        self.addCleanup(session.close)
        response = session.compile({"files": files, "top": "", "clockPeriodNs": 83.333, "inputs": inputs()})
        self.assertTrue(response.get("ok"), response.get("errors"))
        return response

    def test_one_second_divider_runs_faster_than_real_time(self) -> None:
        """The use case that motivated the engine: a 12 MHz / 6_000_000 divider."""
        vhdl = HEADER + """
entity blink is port(i_clk, i_pb_rst : in std_logic; o_led : out std_logic_vector(7 downto 0)); end;
architecture rtl of blink is
  signal cnt : integer range 0 to 5_999_999 := 0;
  signal leds : unsigned(7 downto 0) := (others => '0');
begin
  process(i_clk, i_pb_rst) begin
    if i_pb_rst = '1' then cnt <= 0; leds <= (others => '0');
    elsif rising_edge(i_clk) then
      if cnt = 5_999_999 then cnt <= 0; leds <= leds + 1; else cnt <= cnt + 1; end if;
    end if;
  end process;
  o_led <= std_logic_vector(leds);
end;
"""
        response = self.compile([{"name": "blink.vhd", "content": vhdl}])
        code = response["fast"]["code"]
        script = (
            "const m = new Function(process.argv[1])(); m.powerOn(); m.applyInputs(0, false);"
            "const t = performance.now(); m.run(24000000, false); const dt = performance.now() - t;"
            "const r = m.take(); process.stdout.write(JSON.stringify({dt, outs: r.outs}));"
        )
        result = subprocess.run([NODE, "-e", script, code], capture_output=True, text=True, timeout=300)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        # 2 s of board time: LEDs count 1 at 0.5 s, 2 at 1.0 s, ... (cycle numbers are exact)
        self.assertEqual(data["outs"], [0, 0, 6000000, 1, 12000000, 2, 18000000, 3, 24000000, 4])
        self.assertLess(data["dt"], 2000, "24 M taktova (2 s ploče) mora da traje kraće od 2 s")

    def test_fsm_enum_and_integer_wave_metadata(self) -> None:
        response = self.compile(example("traffic_fsm"))
        signals = {s["name"]: s for s in response["fast"]["waveSignals"]}
        fsm = [s for s in signals.values() if s.get("enum")]
        self.assertTrue(fsm, signals.keys())
        self.assertIn("RED", " ".join(fsm[0]["enum"]).upper())

    def test_waveform_budget_marks_dense_signals_busy(self) -> None:
        response = self.compile([{"name": "arith.vhd", "content": ARITH}])
        code = response["fast"]["code"]
        script = (
            "const m = new Function(process.argv[1])(); m.powerOn(); m.applyInputs(0, true); m.take();"
            "m.run(10000, true); const r = m.take(); process.stdout.write(JSON.stringify({busy: r.busy, n: r.ev.length / 4}));"
        )
        result = subprocess.run([NODE, "-e", script, code], capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertTrue(any(data["busy"]), "brojač koji se menja svaki takt mora da pređe budžet")
        self.assertLess(data["n"], 10000 * 4)

    def test_unsynthesizable_design_falls_back_to_ghdl(self) -> None:
        vhdl = HEADER + """
entity waits is port(o_led : out std_logic_vector(7 downto 0)); end;
architecture sim of waits is begin
  process begin
    o_led <= x"01"; wait for 100 ns; o_led <= x"02"; wait;
  end process;
end;
"""
        session = SimulationSession()
        self.addCleanup(session.close)
        response = session.compile({"files": [{"name": "w.vhd", "content": vhdl}], "top": "", "clockPeriodNs": 83.333, "inputs": inputs()})
        self.assertTrue(response.get("ok"), response.get("errors"))
        self.assertNotIn("fast", response)
        self.assertTrue(any("Brzi engine nije dostupan" in line for line in response["logs"]))

    def test_combinational_loop_that_never_activates_is_supported(self) -> None:
        vhdl = HEADER + """
entity loopy is port(i_clk : in std_logic; i_sw : in std_logic_vector(7 downto 0); o_led : out std_logic_vector(7 downto 0)); end;
architecture rtl of loopy is
  type ram_t is array (0 to 3) of std_logic_vector(7 downto 0);
  signal ram : ram_t := (x"01", x"02", x"03", x"00");
  signal addr, rd : std_logic_vector(7 downto 0);
begin
  -- the address may come from the memory's own output (a structural loop)
  addr <= rd when i_sw(7) = '1' else i_sw;
  rd <= ram(to_integer(unsigned(addr(1 downto 0))));
  o_led <= rd;
end;
"""
        response = self.compile([{"name": "loopy.vhd", "content": vhdl}])
        self.assertIn("fast", response)
        self.assertEqual(response["fast"]["info"]["combLoops"], 1)
        code = response["fast"]["code"]
        # sw = 0x02 -> rd = ram(2) = 3; sw7 set: addr = rd -> ram(3 & 3) = 0 -> addr 0 -> 1 -> 2 -> 3 ... settles? (0 -> 1 -> 2 -> 3 -> 0 oscillates)
        script = (
            "const m = new Function(process.argv[1])(); m.powerOn(); m.applyInputs(2, false); m.run(1, false);"
            "let r = m.take(); let osc = false; try { m.applyInputs(2 | 128, false); m.run(1, false); } catch (e) { osc = /osciluje/.test(e.message); }"
            "process.stdout.write(JSON.stringify({outs: r.outs, osc}));"
        )
        result = subprocess.run([NODE, "-e", script, code], capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["outs"][-1], 3)
        self.assertTrue(data["osc"], "petlja koja stvarno osciluje mora da se prijavi")


if __name__ == "__main__":
    unittest.main()
