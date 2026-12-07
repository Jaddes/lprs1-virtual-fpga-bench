library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

-- Binarni brojač na LED koji se uvećava dva puta u sekundi.
-- Delitelj je pravi (12 MHz / 6 000 000), bez skraćivanja za simulaciju:
-- u brzom engine-u radi u realnom vremenu, kao na ploči.
entity blink_divider is
  port (
    i_clk    : in  std_logic;
    i_pb_rst : in  std_logic;
    i_sw     : in  std_logic_vector(7 downto 0);
    o_led    : out std_logic_vector(7 downto 0);
    o_sem_g  : out std_logic
  );
end entity;

architecture rtl of blink_divider is
  constant HALF_SECOND : natural := 6_000_000;
  signal s_div  : integer range 0 to HALF_SECOND - 1 := 0;
  signal s_cnt  : unsigned(7 downto 0) := (others => '0');
  signal s_tick : std_logic := '0';
begin
  process (i_clk, i_pb_rst)
  begin
    if i_pb_rst = '1' then
      s_div <= 0;
      s_cnt <= (others => '0');
      s_tick <= '0';
    elsif rising_edge(i_clk) then
      if s_div = HALF_SECOND - 1 then
        s_div <= 0;
        s_cnt <= s_cnt + 1;
        s_tick <= not s_tick;
      else
        s_div <= s_div + 1;
      end if;
    end if;
  end process;

  -- SW7 obrće smer prikaza (samo da prekidači imaju efekat)
  o_led <= std_logic_vector(s_cnt) when i_sw(7) = '0' else not std_logic_vector(s_cnt);
  o_sem_g <= s_tick;
end architecture;
