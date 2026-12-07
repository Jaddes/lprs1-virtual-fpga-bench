// Runs a fast-engine model produced by server/fastsim.py on an input log and prints the
// board-output word after every cycle where it changed. Used by tests/test_fastsim.py.
//   stdin:  {"code": "...", "cmds": [[cycles, inputWord], ...], "waves": bool}
//   stdout: {"outs": [[cycle, word], ...], "ev": number, "cycle": number}
import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8"));
const model = new Function(input.code)();
model.powerOn();
const outs = [];
let events = 0;
for (const [cycles, word] of input.cmds) {
  model.applyInputs(word, Boolean(input.waves));
  // An input change is visible at the end of the next cycle (as in the GHDL testbench).
  const before = model.take();
  events += before.ev.length / 4;
  for (let i = 0; i < before.outs.length; i += 2) outs.push([before.outs[i] + (cycles > 0 ? 1 : 0), before.outs[i + 1]]);
  if (cycles > 0) {
    model.run(cycles, Boolean(input.waves));
    const after = model.take();
    events += after.ev.length / 4;
    for (let i = 0; i < after.outs.length; i += 2) outs.push([after.outs[i], after.outs[i + 1]]);
  }
}
process.stdout.write(JSON.stringify({ outs, ev: events, cycle: model.cycle }));
