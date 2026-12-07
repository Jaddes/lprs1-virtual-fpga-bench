from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server.main import SimulationSession


def main() -> None:
    source = """library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;
entity smoke is port(
  i_clk, i_pb_rst, i_pb_left : in std_logic;
  i_sw : in std_logic_vector(7 downto 0);
  o_led : out std_logic_vector(7 downto 0)
); end;
architecture rtl of smoke is signal c : unsigned(7 downto 0) := (others => '0'); begin
  process(i_clk, i_pb_rst) begin
    if i_pb_rst = '1' then c <= (others => '0');
    elsif rising_edge(i_clk) and i_pb_left = '1' then c <= c + 1; end if;
  end process;
  o_led <= std_logic_vector(c) xor i_sw;
end;"""
    session = SimulationSession()
    try:
        result = session.compile({
            "top": "smoke",
            "clockPeriodNs": 83.333,
            "files": [
                {"name": "smoke.vhd", "content": source},
            ],
        })
        assert result["ok"], result
        inputs = {"switches": [False] * 8, "buttons": {"left": True, "right": False, "center": False, "up": False, "down": False, "reset": False}}
        state = session.simulate(5, inputs)
        assert state["board"]["cycle"] >= 8
        assert state["waveforms"], "VCD waveform nije parsiran"
        print("SMOKE_OK", state["board"]["cycle"], len(state["waveforms"]), state["board"]["leds"])
    finally:
        session.close()


if __name__ == "__main__":
    main()
