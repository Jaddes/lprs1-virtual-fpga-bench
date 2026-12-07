# Prototype Instructions

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.

## Prototype decisions (LPRS1 bench rework)

- Visual source of truth for the board is `docs/reference/lprs1-board-photo.jpg`; component geometry lives in the constants at the top of `src/board/Board.tsx` (measured in photo pixels). Keep: 7-segment row above the matrix, matrix overhanging the left/bottom PCB edges, MAX1000 module top right with USB on the right edge, switch row under the module, UP/LEFT/CENTER/RIGHT/DOWN cross with RESET top right, vertical traffic light right of the matrix, "LPRS1 MAX1000 Shield v1.0" silkscreen.
- Every lit element must come from the GHDL simulation (`BoardState` from the backend). Never hardcode outputs in the frontend.
- Workspace: neutral graphite UI, one mint/cyan accent (`--accent`), realistic green PCB; IBM Plex Sans for UI, IBM Plex Mono for code/signals; sentence-case labels; functional text ≥ 12 px; must fit 1280×720 without overlap.
- Layout: app bar → resizable board | Source/Console/Project/Pin Map → full-width logic analyzer; focus modes Balanced/Board/Waveform/Code with Reset layout; persist in `localStorage`.
- Verification: `npm run typecheck`, `npm run build`, `npm run test:sites`, `npm run test:smoke`, `npm run test:backend`, and `npm run test:e2e` (needs `python dev.py` running and Edge/Chrome). `tests/e2e.mjs --shots docs/screenshots` refreshes the QA screenshots.
- Two engines: the **fast engine** (default) synthesizes with `ghdl --synth`, `server/fastsim.py` compiles the netlist to JavaScript, and `src/fast/engine.worker.ts` runs it in real time at 12 MHz; the **GHDL engine** (live `ghdl -r`) stays as the precise/fallback path. Any change to the fast engine must keep `tests/test_fastsim.py` (pin-by-pin equivalence with GHDL on random input sequences) green.
- The Product Design plugin's `get-context` skill is not installed in the Claude Code environment used for the rework; the board photo was used directly as the visual source.
