library ieee;
use ieee.std_logic_1164.all;

entity led_switches is
  port (
    i_sw  : in  std_logic_vector(7 downto 0);
    o_led : out std_logic_vector(7 downto 0)
  );
end entity;

architecture rtl of led_switches is
begin
  o_led <= i_sw;
end architecture;
