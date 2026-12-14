"""Backend tests: every check runs real GHDL simulations, no mocked results.

Run with:  .venv\\Scripts\\python.exe -m unittest discover -s tests -v
"""

from __future__ import annotations

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server.board import parse_qsf  # noqa: E402
from server.session import GHDL_FLAGS, SimulationSession, find_ghdl  # noqa: E402
from server.vhdl import parse_diagnostics, parse_entities  # noqa: E402

HEADER = "library ieee;\nuse ieee.std_logic_1164.all;\nuse ieee.numeric_std.all;\n"
NO_BUTTONS = {"up": False, "down": False, "left": False, "right": False, "center": False, "reset": False}


def inputs(switches: int = 0, **buttons: bool) -> dict:
    return {"switches": [bool(switches >> bit & 1) for bit in range(8)], "buttons": {**NO_BUTTONS, **buttons}}


def read_demo() -> tuple[str, str]:
    text = (ROOT / "src" / "demo.ts").read_text(encoding="utf-8")
    vhdl = re.search(r"DEMO_VHDL = `(.*?)`;", text, re.S).group(1)
    qsf = re.search(r"DEMO_QSF = `(.*?)`;", text, re.S).group(1)
    return vhdl, qsf


SEVEN_SEG = HEADER + """
entity seg4 is port(
  i_clk, i_pb_rst : in std_logic;
  o_mux_row_or_digit : out std_logic_vector(2 downto 0);
  o_mux_sel_color_or_7segm : out std_logic_vector(1 downto 0);
  o_n_col_or_7segm : out std_logic_vector(7 downto 0));
end;
architecture rtl of seg4 is
  signal d : unsigned(1 downto 0) := "00";
begin
  process(i_clk, i_pb_rst) begin
    if i_pb_rst = '1' then d <= "00";
    elsif rising_edge(i_clk) then d <= d + 1; end if;
  end process;
  o_mux_sel_color_or_7segm <= "11";
  o_mux_row_or_digit <= '0' & std_logic_vector(d);
  -- digit k lights only segment k (a=0, b=1, c=2, d=3), active low
  with d select o_n_col_or_7segm <=
    "11111110" when "00", "11111101" when "01", "11111011" when "10", "11110111" when others;
end;
"""

MATRIX = HEADER + """
entity mtx is port(
  i_clk : in std_logic;
  i_sw : in std_logic_vector(7 downto 0);
  o_mux_row_or_digit : out std_logic_vector(2 downto 0);
  o_mux_sel_color_or_7segm : out std_logic_vector(1 downto 0);
  o_n_col_or_7segm : out std_logic_vector(7 downto 0));
end;
architecture rtl of mtx is
  signal ch : unsigned(1 downto 0) := "00";
begin
  process(i_clk) begin
    if rising_edge(i_clk) then
      if ch = 2 then ch <= "00"; else ch <= ch + 1; end if;
    end if;
  end process;
  o_mux_row_or_digit <= "010";                    -- row 2
  o_mux_sel_color_or_7segm <= std_logic_vector(ch); -- R, G, B channels
  -- red: col 0, green: col 0 and 1, blue: switches pattern
  o_n_col_or_7segm <= "11111110" when ch = 0 else "11111100" when ch = 1 else not i_sw;
end;
"""

FSM = HEADER + """
entity fsm_demo is port(i_clk, i_pb_rst, i_pb_up : in std_logic; o_sem_r, o_sem_y, o_sem_g : out std_logic); end;
architecture rtl of fsm_demo is
  type t_state is (RED, RED_YELLOW, GREEN, YELLOW);
  signal state : t_state := RED;
begin
  process(i_clk, i_pb_rst) begin
    if i_pb_rst = '1' then state <= RED;
    elsif rising_edge(i_clk) then
      if i_pb_up = '1' then
        case state is
          when RED => state <= RED_YELLOW;
          when RED_YELLOW => state <= GREEN;
          when GREEN => state <= YELLOW;
          when YELLOW => state <= RED;
        end case;
      end if;
    end if;
  end process;
  o_sem_r <= '1' when state = RED or state = RED_YELLOW else '0';
  o_sem_y <= '1' when state = RED_YELLOW or state = YELLOW else '0';
  o_sem_g <= '1' when state = GREEN else '0';
end;
"""

COUNTER = HEADER + """
entity Brojac is port(
  iRST : in std_logic;
  iCLK : in std_logic;
  iEN  : in std_logic;
  oCNT : out std_logic_vector(7 downto 0));
end entity;
architecture Behavioral of Brojac is
  signal sCNT : unsigned(7 downto 0) := (others => '0');
begin
  process(iRST, iCLK) begin
    if iRST = '1' then
      sCNT <= (others => '0');
    elsif rising_edge(iCLK) then
      if iEN = '1' then sCNT <= sCNT + 1; end if;
    end if;
  end process;
  oCNT <= std_logic_vector(sCNT);
end Behavioral;
"""

COUNTER_QSF = """set_global_assignment -name TOP_LEVEL_ENTITY Brojac
set_location_assignment PIN_H6 -to iCLK
set_location_assignment PIN_C2 -to iEN
set_location_assignment PIN_F1 -to iRST
set_location_assignment PIN_D8 -to oCNT[7]
set_location_assignment PIN_C10 -to oCNT[6]
set_location_assignment PIN_C9 -to oCNT[5]
set_location_assignment PIN_B10 -to oCNT[4]
set_location_assignment PIN_A10 -to oCNT[3]
set_location_assignment PIN_A11 -to oCNT[2]
set_location_assignment PIN_A9 -to oCNT[1]
set_location_assignment PIN_A8 -to oCNT[0]
"""


class BackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.session = SimulationSession()

    def tearDown(self) -> None:
        self.session.close()

    def compile(self, files: dict[str, str], top: str = "", period: float = 83.333) -> dict:
        result = self.session.compile({"top": top, "clockPeriodNs": period, "files": [{"name": k, "content": v} for k, v in files.items()]})
        return result

    # ------------------------------------------------------------------ core flow
    def test_demo_switches_buttons_and_traffic(self) -> None:
        vhdl, qsf = read_demo()
        result = self.compile({"lprs1_demo.vhd": vhdl, "lprs1_demo.qsf": qsf}, "lprs1_demo")
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["board"]["cycle"], 3)
        self.assertEqual(result["board"]["leds"], [False] * 8)
        state = self.session.simulate(1, inputs(0b1000_0001))
        # counter still 0 -> LEDs mirror switches; SW7 drives red, so green is off
        self.assertEqual(state["board"]["leds"], [True] + [False] * 6 + [True])
        self.assertEqual(state["board"]["traffic"], {"red": True, "yellow": False, "green": False})
        state = self.session.simulate(3, inputs(0, up=True))
        self.assertEqual(state["board"]["leds"][:3], [True, True, False])  # counter = 3
        self.assertEqual(state["board"]["traffic"]["green"], True)
        state = self.session.reset(inputs(0))
        self.assertEqual(state["board"]["leds"], [False] * 8)
        pin_map = {row["port"]: row["pin"] for row in result["pinMap"]}
        self.assertEqual(pin_map["i_sw[7]"], "K1")
        self.assertEqual(pin_map["o_n_col_or_7segm[0]"], "H8")
        self.assertEqual(pin_map["o_sem_g"], "B1")

    def test_long_run_has_no_history_limit(self) -> None:
        vhdl, qsf = read_demo()
        self.assertTrue(self.compile({"d.vhd": vhdl, "d.qsf": qsf}, "lprs1_demo")["ok"])
        for _ in range(3):
            state = self.session.simulate(100_000, inputs(0, up=True))
        self.assertEqual(state["board"]["cycle"], 300_003)
        expected = 300_000 % 256
        leds = sum(1 << bit for bit, on in enumerate(state["board"]["leds"]) if on)
        self.assertEqual(leds, expected)

    def test_every_example_project_compiles(self) -> None:
        for folder in sorted((ROOT / "examples").iterdir()):
            files = {f.name: f.read_text(encoding="utf-8") for f in folder.iterdir() if f.suffix in {".vhd", ".qsf"}}
            result = self.compile(files)
            self.assertTrue(result["ok"], (folder.name, result.get("errors")))
            self.assertEqual(result["top"], folder.name)

    def test_single_step_waveform_reaches_the_last_clock_edge(self) -> None:
        vhdl, qsf = read_demo()
        result = self.compile({"d.vhd": vhdl, "d.qsf": qsf}, "lprs1_demo")
        clock = next(s["id"] for s in result["waveSignals"] if s["name"] == "i_clk")
        period_fs = round(83.333 * 1e6)
        for _ in range(3):
            state = self.session.simulate(1, inputs())
            cycle = state["board"]["cycle"]
            rising = [t for t, v in state["waveDelta"][clock] if v == "1"]
            self.assertEqual(rising[-1], (cycle - 1) * period_fs + period_fs // 2, "VCD must be flushed up to the current cycle")

    def test_power_on_uses_current_switch_positions(self) -> None:
        vhdl, qsf = read_demo()
        result = self.session.compile({"top": "lprs1_demo", "clockPeriodNs": 83.333, "inputs": inputs(0b1000_0000),
                                       "files": [{"name": "d.vhd", "content": vhdl}, {"name": "d.qsf", "content": qsf}]})
        self.assertTrue(result["board"]["leds"][7])
        self.assertTrue(self.session.restart(inputs(0b0000_0001))["board"]["leds"][0])

    def test_qsf_counter_enable_async_reset_edge_and_waveforms(self) -> None:
        """Lab counter: CENTER is enable; outputs and internal state must follow real VHDL semantics."""
        result = self.compile({"Brojac.vhd": COUNTER, "Brojac.qsf": COUNTER_QSF}, period=10)
        self.assertTrue(result["ok"], result)

        pins = {row["port"]: row for row in result["pinMap"]}
        self.assertEqual((pins["iCLK"]["pin"], pins["iCLK"]["endpoint"]), ("H6", "i_clk"))
        self.assertEqual((pins["iEN"]["pin"], pins["iEN"]["endpoint"]), ("C2", "i_pb_center"))
        self.assertEqual(pins["iEN"]["component"], "Taster CENTER")
        self.assertEqual((pins["iRST"]["pin"], pins["iRST"]["endpoint"]), ("F1", "i_pb_rst"))
        self.assertEqual((pins["oCNT[0]"]["pin"], pins["oCNT[0]"]["endpoint"]), ("A8", "o_led[0]"))
        self.assertEqual((pins["oCNT[7]"]["pin"], pins["oCNT[7]"]["endpoint"]), ("D8", "o_led[7]"))

        def led_word(state: dict) -> int:
            return sum(1 << bit for bit, on in enumerate(state["board"]["leds"]) if on)

        self.assertEqual(led_word(result), 0)
        self.assertEqual(led_word(self.session.simulate(5, inputs(center=False))), 0)
        enabled = self.session.simulate(15, inputs(center=True))
        self.assertEqual(led_word(enabled), 15)
        held = self.session.simulate(5, inputs(center=False))
        self.assertEqual(led_word(held), 15)

        definitions = {item["name"].lower(): item["id"] for item in result["waveSignals"]}
        for name in ("iclk", "irst", "ien", "ocnt", "scnt"):
            self.assertIn(name, definitions, f"waveform is missing {name}")

        # Assert reset at a command boundary. Because reset is asynchronous, sCNT changes
        # immediately, before the next rising clock edge half a period later.
        start_fs = self.session.cycle * self.session.period_fs
        reset = self.session.simulate(1, inputs(center=True, reset=True))
        self.assertEqual(led_word(reset), 0)
        reset_times = [t for t, value in reset["waveDelta"][definitions["irst"]] if value == "1"]
        count_zero_times = [t for t, value in reset["waveDelta"][definitions["scnt"]] if value == "00000000"]
        rising_times = [t for t, value in reset["waveDelta"][definitions["iclk"]] if value == "1"]
        self.assertIn(start_fs, reset_times)
        self.assertIn(start_fs, count_zero_times)
        self.assertGreater(rising_times[0], start_fs)

        self.assertEqual(led_word(self.session.simulate(1, inputs(center=False, reset=False))), 0)
        before = self.session.cycle * self.session.period_fs
        one = self.session.simulate(1, inputs(center=True, reset=False))
        self.assertEqual(led_word(one), 1)
        output_events = one["waveDelta"][definitions["ocnt"]]
        self.assertIn([before + self.session.period_fs // 2, "00000001"], output_events)

    def test_restart_returns_to_time_zero(self) -> None:
        vhdl, qsf = read_demo()
        self.assertTrue(self.compile({"d.vhd": vhdl, "d.qsf": qsf}, "lprs1_demo")["ok"])
        self.session.simulate(50, inputs(0, up=True))
        state = self.session.restart()
        self.assertEqual(state["board"]["cycle"], 3)
        self.assertIn("waveSignals", state)
        self.assertTrue(all(events[0][0] == 0 for events in state["waveDelta"].values() if events and events[0][0] < 10**6))

    # ------------------------------------------------------------------ displays
    def test_seven_segment_digits_are_latched_by_select_lines(self) -> None:
        self.assertTrue(self.compile({"seg4.vhd": SEVEN_SEG})["ok"])
        state = self.session.simulate(8, inputs())
        digits = state["board"]["sevenSegment"]
        for digit in range(4):
            expected = [False] * 8
            expected[digit] = True
            self.assertEqual(digits[digit], expected, f"digit {digit}")

    def test_unassigned_select_lines_default_to_display_3(self) -> None:
        # Lab 5: when o_mux_* lines are not driven the shield enables display 3.
        source = HEADER + """
entity only_segments is port(o7 : out std_logic_vector(6 downto 0)); end;
architecture rtl of only_segments is begin o7 <= "0110000"; end;  -- a..g, active low -> "1"
"""
        qsf = "\n".join(f"set_location_assignment PIN_{pin} -to o7[{bit}]" for bit, pin in zip(range(6, -1, -1), ["H8", "K10", "H5", "H4", "J1", "J2", "L12"]))
        result = self.compile({"only_segments.vhd": source, "only_segments.qsf": qsf})
        self.assertTrue(result["ok"], result)
        digits = result["board"]["sevenSegment"]
        self.assertEqual(digits[3][:7], [True, False, False, True, True, True, True])
        self.assertEqual(digits[0], [False] * 8)

    def test_matrix_channels_mix_per_row(self) -> None:
        self.assertTrue(self.compile({"mtx.vhd": MATRIX})["ok"])
        state = self.session.simulate(6, inputs(0b1000_0001))
        row = state["board"]["matrix"][2]
        self.assertEqual(row[0], 0b111)  # R + G + B (switch 0)
        self.assertEqual(row[1], 0b010)  # G only
        self.assertEqual(row[7], 0b100)  # B only (switch 7)
        self.assertEqual(row[4], 0)
        self.assertEqual(state["board"]["matrix"][0], [0] * 8)

    # ------------------------------------------------------------------ diagnostics
    def test_compile_error_reports_file_line_and_column(self) -> None:
        broken = HEADER + "entity broken is port(a : in std_logic; y : out std_logic); end;\narchitecture rtl of broken is begin\n  y <= a and ;\nend;\n"
        result = self.compile({"rtl/broken.vhd": broken}, "broken")
        self.assertFalse(result["ok"])
        diag = result["diagnostics"][0]
        self.assertEqual(diag["file"], "rtl/broken.vhd")
        self.assertEqual(diag["line"], 6)
        self.assertIsInstance(diag["column"], int)
        # and a corrected design compiles in the same session
        fixed = broken.replace("a and ;", "not a;")
        self.assertTrue(self.compile({"rtl/broken.vhd": fixed}, "broken")["ok"])

    def test_parse_diagnostics_format(self) -> None:
        out = "automat.vhd:42:17:error: no declaration for \"sSTATE\"\nghdl: compilation error"
        diag = parse_diagnostics(out)
        self.assertEqual((diag[0].file, diag[0].line, diag[0].column), ("automat.vhd", 42, 17))

    # ------------------------------------------------------------------ project structure
    def test_multi_file_project_with_lab_style_names(self) -> None:
        child = HEADER + "entity inv is port(a : in std_logic; y : out std_logic); end;\narchitecture rtl of inv is begin y <= not a; end;\n"
        top = HEADER + """
entity lab_top is port(iSW : in std_logic_vector(1 downto 0); oLED : out std_logic_vector(1 downto 0)); end;
architecture rtl of lab_top is begin
  u0 : entity work.inv port map(a => iSW(0), y => oLED(0));
  u1 : entity work.inv port map(a => iSW(1), y => oLED(1));
end;
"""
        qsf = "set_global_assignment -name TOP_LEVEL_ENTITY lab_top\n" \
              "set_location_assignment PIN_M3 -to iSW[0]\nset_location_assignment PIN_L3 -to iSW[1]\n" \
              "set_location_assignment PIN_A8 -to oLED[0]\nset_location_assignment PIN_D8 -to oLED[1]\n"
        # top file first on purpose: GHDL must resolve the dependency order itself
        result = self.compile({"a_top.vhd": top, "z_inv.vhd": child, "lab.qsf": qsf})
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["top"], "lab_top")
        state = self.session.simulate(1, inputs(0b01))
        self.assertEqual(state["board"]["leds"][0], False)  # not '1'
        self.assertEqual(state["board"]["leds"][7], True)   # not '0' on D8 = LED7

    def test_parse_entities_with_generic_widths(self) -> None:
        src = HEADER + "entity g is generic(W : natural := 6); port(d : in std_logic_vector(W-1 downto 0); q : out std_logic); end;"
        port = parse_entities({"g.vhd": src})["g"].ports[0]
        self.assertEqual((port.left, port.right, port.width), (5, 0, 6))

    def test_qsf_parsing(self) -> None:
        mapping, pins, top = parse_qsf('set_global_assignment -name TOP_LEVEL_ENTITY automat\nset_location_assignment PIN_H6 -to iCLK\n')
        self.assertEqual((mapping, pins, top), ({"iclk": "i_clk"}, {"iclk": "H6"}, "automat"))

    # ------------------------------------------------------------------ FSM visibility
    def test_fsm_enum_states_are_visible_in_waveforms(self) -> None:
        result = self.compile({"fsm.vhd": FSM})
        self.assertTrue(result["ok"], result)
        fsm = [s for s in result["waveSignals"] if s.get("enum")]
        self.assertEqual(len(fsm), 1)
        self.assertEqual(fsm[0]["enum"], ["RED", "RED_YELLOW", "GREEN", "YELLOW"])
        self.assertEqual(fsm[0]["name"], "state")
        names = [s["name"] for s in result["waveSignals"]]
        self.assertEqual(len(names), len(set(names)), "no duplicated testbench/DUT signals")
        self.assertIn("i_clk", names)
        state = self.session.simulate(2, inputs(up=True))
        values = [v for _t, v in state["waveDelta"][fsm[0]["id"]]]
        self.assertEqual(values, ["1", "2"])
        self.assertEqual(state["board"]["traffic"], {"red": False, "yellow": False, "green": True})

    # ------------------------------------------------------------------ determinism
    def test_replay_testbench_reproduces_interactive_outputs(self) -> None:
        vhdl, qsf = read_demo()
        self.assertTrue(self.compile({"lprs1_demo.vhd": vhdl, "lprs1_demo.qsf": qsf}, "lprs1_demo")["ok"])
        observed = []
        for step in [inputs(0b1010_0000), inputs(0, up=True), inputs(0, up=True), inputs(0b11, left=True), inputs(0b11)]:
            for _ in range(3):
                observed.append(self.session.simulate(2, step)["board"]["leds"])
        tb = self.session.replay_testbench()
        ghdl = find_ghdl()
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "demo.vhd").write_text(vhdl, encoding="utf-8")
            Path(tmp, "tb.vhd").write_text(tb, encoding="utf-8")
            Path(tmp, "work").mkdir()
            for args in (["-a", "demo.vhd", "tb.vhd"], ["-e", "lprs1_generated_tb"]):
                run = subprocess.run([ghdl, args[0], *GHDL_FLAGS, "--workdir=work", *args[1:]], cwd=tmp, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            run = subprocess.run([ghdl, "-r", *GHDL_FLAGS, "--workdir=work", "lprs1_generated_tb"], cwd=tmp, capture_output=True, text=True)
        lines = [l for l in run.stdout.splitlines() if l.startswith(("O ", "D "))]
        self.assertEqual(lines[-1], f"D {self.session.cycle}")
        # final replayed o_led equals the interactive final LEDs
        last = [l for l in lines if l.startswith("O ")][-1].split()[2]
        led_bits = last[:8]  # o_led is the first output port, bit 7 first
        self.assertEqual([c == "1" for c in reversed(led_bits)], observed[-1])


class ProtocolTests(unittest.TestCase):
    def test_websocket_flow_and_downloads(self) -> None:
        try:
            from fastapi.testclient import TestClient
        except Exception as exc:  # pragma: no cover - httpx missing
            self.skipTest(f"fastapi.testclient nije dostupan: {exc}")
        from server.main import app

        vhdl, qsf = read_demo()
        client = TestClient(app)
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"type": "health", "seq": 1})
            health = ws.receive_json()
            self.assertEqual((health["type"], health["seq"]), ("health", 1))
            self.assertIn("GHDL", health["toolchain"]["version"])
            ws.send_json({"type": "compile", "top": "lprs1_demo", "clockPeriodNs": 83.333,
                          "files": [{"name": "lprs1_demo.vhd", "content": vhdl}, {"name": "lprs1_demo.qsf", "content": qsf}]})
            compiled = ws.receive_json()
            self.assertTrue(compiled["ok"], compiled)
            session_id = compiled["sessionId"]
            ws.send_json({"type": "input", "inputs": inputs(0b0000_0100)})
            self.assertEqual(ws.receive_json()["board"]["leds"][2], True)
            ws.send_json({"type": "step", "cycles": 1, "inputs": inputs(0)})
            self.assertEqual(ws.receive_json()["board"]["cycle"], 5)
            ws.send_json({"type": "run", "cycles": 100, "inputs": inputs(0, right=True)})
            run = ws.receive_json()
            self.assertEqual(run["board"]["cycle"], 105)
            ws.send_json({"type": "reset", "inputs": inputs(0)})
            self.assertEqual(ws.receive_json()["board"]["leds"], [False] * 8)
            ws.send_json({"type": "stop"})
            self.assertEqual(ws.receive_json()["board"]["cycle"], 3)
            vcd = client.get(f"/api/sessions/{session_id}/wave.vcd")
            self.assertEqual(vcd.status_code, 200)
            self.assertIn("$enddefinitions", vcd.text)
            tb = client.get(f"/api/sessions/{session_id}/testbench.vhd")
            self.assertEqual(tb.status_code, 200)
            self.assertIn("LPRS_STEPS", tb.text)
            ws.send_json({"type": "bogus"})
            self.assertEqual(ws.receive_json()["type"], "error")
        self.assertEqual(client.get(f"/api/sessions/{session_id}/wave.vcd").status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
