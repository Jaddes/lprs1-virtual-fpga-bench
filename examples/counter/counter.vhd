library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

entity counter is
  port (
    i_clk    : in  std_logic;
    i_pb_rst : in  std_logic;
    i_pb_up  : in  std_logic;
    o_led    : out std_logic_vector(7 downto 0)
  );
end entity;

architecture rtl of counter is
  signal value : unsigned(7 downto 0) := (others => '0');
begin
  process(i_clk, i_pb_rst)
  begin
    if i_pb_rst = '1' then
      value <= (others => '0');
    elsif rising_edge(i_clk) and i_pb_up = '1' then
      value <= value + 1;
    end if;
  end process;
  o_led <= std_logic_vector(value);
end architecture;
