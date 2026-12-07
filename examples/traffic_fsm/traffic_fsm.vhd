-- Moore FSM traffic light. Each press of CENTER advances one state;
-- SW0 = '1' switches to the blinking yellow "hazard" mode.
library ieee;
use ieee.std_logic_1164.all;

entity traffic_fsm is
  port (
    i_clk       : in  std_logic;
    i_pb_rst    : in  std_logic;
    i_pb_center : in  std_logic;
    i_sw        : in  std_logic_vector(7 downto 0);
    o_sem_r     : out std_logic;
    o_sem_y     : out std_logic;
    o_sem_g     : out std_logic
  );
end entity;

architecture rtl of traffic_fsm is
  type t_state is (RED, RED_YELLOW, GREEN, YELLOW, HAZARD_ON, HAZARD_OFF);
  signal s_state, s_next : t_state;
  signal s_btn_d : std_logic := '0';
  signal s_step  : std_logic;
begin
  s_step <= i_pb_center and not s_btn_d;

  process (i_clk, i_pb_rst)
  begin
    if i_pb_rst = '1' then
      s_state <= RED;
      s_btn_d <= '0';
    elsif rising_edge(i_clk) then
      s_state <= s_next;
      s_btn_d <= i_pb_center;
    end if;
  end process;

  process (s_state, s_step, i_sw)
  begin
    s_next <= s_state;
    if i_sw(0) = '1' then
      if s_state = HAZARD_ON then s_next <= HAZARD_OFF; else s_next <= HAZARD_ON; end if;
    elsif s_step = '1' then
      case s_state is
        when RED        => s_next <= RED_YELLOW;
        when RED_YELLOW => s_next <= GREEN;
        when GREEN      => s_next <= YELLOW;
        when others     => s_next <= RED;
      end case;
    end if;
  end process;

  o_sem_r <= '1' when s_state = RED or s_state = RED_YELLOW else '0';
  o_sem_y <= '1' when s_state = RED_YELLOW or s_state = YELLOW or s_state = HAZARD_ON else '0';
  o_sem_g <= '1' when s_state = GREEN else '0';
end architecture;
