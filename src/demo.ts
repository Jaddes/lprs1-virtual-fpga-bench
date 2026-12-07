export const DEMO_VHDL = `library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

entity lprs1_demo is
  port (
    i_clk       : in  std_logic;
    i_pb_rst    : in  std_logic;
    i_pb_up     : in  std_logic;
    i_pb_down   : in  std_logic;
    i_pb_left   : in  std_logic;
    i_pb_right  : in  std_logic;
    i_pb_center : in  std_logic;
    i_sw        : in  std_logic_vector(7 downto 0);
    o_led       : out std_logic_vector(7 downto 0);
    o_mux_row_or_digit : out std_logic_vector(2 downto 0);
    o_mux_sel_color_or_7segm : out std_logic_vector(1 downto 0);
    o_n_col_or_7segm : out std_logic_vector(7 downto 0);
    o_sem_r     : out std_logic;
    o_sem_y     : out std_logic;
    o_sem_g     : out std_logic
  );
end entity;

architecture rtl of lprs1_demo is
  signal counter : unsigned(7 downto 0) := (others => '0');
  signal row     : unsigned(2 downto 0) := (others => '0');
begin
  process(i_clk, i_pb_rst)
  begin
    if i_pb_rst = '1' then
      counter <= (others => '0');
      row <= (others => '0');
    elsif rising_edge(i_clk) then
      if i_pb_up = '1' or i_pb_right = '1' then counter <= counter + 1;
      elsif i_pb_down = '1' or i_pb_left = '1' then counter <= counter - 1;
      end if;
      row <= row + 1;
    end if;
  end process;

  o_led <= i_sw xor std_logic_vector(counter);
  o_mux_row_or_digit <= std_logic_vector(row);
  o_mux_sel_color_or_7segm <= std_logic_vector(counter(1 downto 0));
  o_n_col_or_7segm <= not std_logic_vector(rotate_left(unsigned(i_sw xor std_logic_vector(counter)), to_integer(row)));
  o_sem_r <= i_sw(7);
  o_sem_y <= i_sw(6) or i_pb_center;
  o_sem_g <= not i_sw(7) and not i_sw(6);
end architecture;`;

export const DEMO_QSF = `set_global_assignment -name FAMILY "MAX 10"
set_global_assignment -name DEVICE 10M16SAU169C8G
set_global_assignment -name TOP_LEVEL_ENTITY lprs1_demo
set_location_assignment PIN_H6 -to i_clk
set_location_assignment PIN_F1 -to i_pb_rst
set_location_assignment PIN_C1 -to i_pb_down
set_location_assignment PIN_D1 -to i_pb_left
set_location_assignment PIN_E3 -to i_pb_right
set_location_assignment PIN_C2 -to i_pb_center
set_location_assignment PIN_E1 -to i_pb_up
set_location_assignment PIN_K1 -to i_sw[7]
set_location_assignment PIN_K2 -to i_sw[6]
set_location_assignment PIN_N2 -to i_sw[5]
set_location_assignment PIN_N3 -to i_sw[4]
set_location_assignment PIN_M1 -to i_sw[3]
set_location_assignment PIN_M2 -to i_sw[2]
set_location_assignment PIN_L3 -to i_sw[1]
set_location_assignment PIN_M3 -to i_sw[0]
set_location_assignment PIN_D8 -to o_led[7]
set_location_assignment PIN_C10 -to o_led[6]
set_location_assignment PIN_C9 -to o_led[5]
set_location_assignment PIN_B10 -to o_led[4]
set_location_assignment PIN_A10 -to o_led[3]
set_location_assignment PIN_A11 -to o_led[2]
set_location_assignment PIN_A9 -to o_led[1]
set_location_assignment PIN_A8 -to o_led[0]
set_location_assignment PIN_J13 -to o_mux_row_or_digit[0]
set_location_assignment PIN_K11 -to o_mux_row_or_digit[1]
set_location_assignment PIN_K12 -to o_mux_row_or_digit[2]
set_location_assignment PIN_J10 -to o_mux_sel_color_or_7segm[0]
set_location_assignment PIN_H10 -to o_mux_sel_color_or_7segm[1]
set_location_assignment PIN_H8 -to o_n_col_or_7segm[0]
set_location_assignment PIN_K10 -to o_n_col_or_7segm[1]
set_location_assignment PIN_H5 -to o_n_col_or_7segm[2]
set_location_assignment PIN_H4 -to o_n_col_or_7segm[3]
set_location_assignment PIN_J1 -to o_n_col_or_7segm[4]
set_location_assignment PIN_J2 -to o_n_col_or_7segm[5]
set_location_assignment PIN_L12 -to o_n_col_or_7segm[6]
set_location_assignment PIN_J12 -to o_n_col_or_7segm[7]
set_location_assignment PIN_H13 -to o_sem_r
set_location_assignment PIN_E4 -to o_sem_y
set_location_assignment PIN_B1 -to o_sem_g`;
