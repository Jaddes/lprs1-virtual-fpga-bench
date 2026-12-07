# Design QA — LPRS1 Virtual FPGA Bench

- Source visual: `C:\Users\borko\AppData\Local\Temp\codex-clipboard-63b3bff0-8abd-4cfc-977a-9f1a3cc1686a.jpg` (1292×1938)
- Implementation: `http://127.0.0.1:4173/`
- Implementation capture: `C:\Users\borko\OneDrive\Documents\ChatGPT\LPRS\lprs1-virtual-bench\implementation.png` (1280×720)
- Verification viewport: maximized Vivaldi window, 1280×720 captured state
- Tested state: demo compiled with GHDL 6.0.0, matrix mode, waveform tab, interactive switch/button history, paused after continuous execution

## Full-view comparison

The implementation preserves the visual hierarchy of the supplied board photograph: the 8×8 matrix is the dominant left-hand module; the MAX1000 module, eight switches, directional buttons, reset and vertical traffic light occupy the right-hand PCB area; four seven-segment digits are kept on the board and can be selected as the active multiplexed display. The surrounding dark workbench, transport bar, source editor, console and waveform panel are intentional software-only extensions.

The green solder-mask palette, rectangular PCB outline, discrete switch row, small status LEDs and mint/red/yellow light states make the virtual board immediately recognizable without pretending to be a photographic clone. Text and controls remain legible at the tested viewport and the primary board controls fit without overlap.

## Interaction and runtime evidence

- Compile & Load completed and reported the local GHDL version.
- SW7 changed the simulated LED/matrix/traffic output through a new GHDL run.
- UP produced a pulse in the waveform history.
- Play advanced the cycle/time counters and Pause stopped execution.
- Waveform view showed clock, reset, button, switch, LED, mux, color-select and column buses.
- Application console remained free of frontend runtime errors during the tested flow; backend smoke validation independently checks VCD generation and parsing.

## Findings

- No P0/P1/P2 design or functional issue found in the tested MVP flow.
- The physical photograph places the seven-segment bank above the matrix, while the responsive software board keeps it in the left module and emphasizes either matrix or seven-segment mode. This is an intentional responsive abstraction, not a functional mismatch.
- Very narrow mobile layouts are usable by scrolling but are not the primary target for this laboratory desktop tool.

final result: passed
