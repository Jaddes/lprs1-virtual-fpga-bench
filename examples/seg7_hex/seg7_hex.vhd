-- Hex value of the switches on displays 1..0 and a step counter on displays 3..2.
-- Displays are time multiplexed through o_mux_row_or_digit (digit 0 = rightmost);
-- o_mux_sel_color_or_7segm = "11" selects the 7-segment bank; segments are active low.
library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

entity seg7_hex is
  port (
    i_clk                    : in  std_logic;
    i_pb_rst                 : in  std_logic;
    i_pb_up                  : in  std_logic;
    i_sw                     : in  std_logic_vector(7 downto 0);
    o_led                    : out std_logic_vector(7 downto 0);
    o_mux_row_or_digit       : out std_logic_vector(2 downto 0);
    o_mux_sel_color_or_7segm : out std_logic_vector(1 downto 0);
    o_n_col_or_7segm         : out std_logic_vector(7 downto 0)
  );
end entity;

architecture rtl of seg7_hex is
  signal s_scan  : unsigned(3 downto 0) := (others => '0');
  signal s_count : unsigned(7 downto 0) := (others => '0');
  signal s_up_d  : std_logic := '0';
  signal s_nibble : std_logic_vector(3 downto 0);
  signal s_digit  : std_logic_vector(1 downto 0);

  function to_7seg(v : std_logic_vector(3 downto 0)) return std_logic_vector is
  begin  -- returns "gfedcba" active high
    case v is
      when x"0" => return "0111111"; when x"1" => return "0000110";
      when x"2" => return "1011011"; when x"3" => return "1001111";
      when x"4" => return "1100110"; when x"5" => return "1101101";
      when x"6" => return "1111101"; when x"7" => return "0000111";
      when x"8" => return "1111111"; when x"9" => return "1101111";
      when x"A" => return "1110111"; when x"B" => return "1111100";
      when x"C" => return "0111001"; when x"D" => return "1011110";
      when x"E" => return "1111001"; when others => return "1110001";
    end case;
  end function;
  signal s_seg : std_logic_vector(6 downto 0);
begin
  process (i_clk, i_pb_rst)
  begin
    if i_pb_rst = '1' then
      s_scan  <= (others => '0');
      s_count <= (others => '0');
      s_up_d  <= '0';
    elsif rising_edge(i_clk) then
      s_scan <= s_scan + 1;
      s_up_d <= i_pb_up;
      if i_pb_up = '1' and s_up_d = '0' then   -- count button presses (rising edge)
        s_count <= s_count + 1;
      end if;
    end if;
  end process;

  s_digit <= std_logic_vector(s_scan(3 downto 2));
  with s_digit select s_nibble <=
    i_sw(3 downto 0)                    when "00",
    i_sw(7 downto 4)                    when "01",
    std_logic_vector(s_count(3 downto 0)) when "10",
    std_logic_vector(s_count(7 downto 4)) when others;

  s_seg <= to_7seg(s_nibble);
  -- o_n_col_or_7segm(0) = a ... (6) = g, (7) = dp ; all active low
  o_n_col_or_7segm <= '1' & not s_seg;
  o_mux_row_or_digit <= '0' & s_digit;
  o_mux_sel_color_or_7segm <= "11";
  o_led <= std_logic_vector(s_count);
end architecture;
