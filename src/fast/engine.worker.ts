/// <reference lib="webworker" />
/**
 * Fast engine worker: runs the JavaScript model generated from the GHDL synthesis netlist
 * (server/fastsim.py) at the board's real clock rate, decodes the shield and streams
 * waveform changes. Every lit element and every waveform value comes from that model.
 */
import type { FastPayload, WaveSignalDef } from "../types";
import { FastDecoder } from "./decoder";
import { BUSY, type FromWorker, type ToWorker } from "./protocol";

type Model = {
  powerOn(): void;
  applyInputs(word: number, record: boolean): void;
  run(cycles: number, record: boolean): number;
  take(): { ev: number[]; outs: number[]; cyc: number; busy: boolean[] };
  snapshot(): number[][];
  readonly cycle: number;
};

const FRAME_MS = 33;
const SLICE_MS = 12;
const CLOCK_BUDGET = 256; // cycles per run call for which clock edges are drawn individually
const MAX_LOG = 150_000;

let model: Model | null = null;
let payload: FastPayload | null = null;
let decoder: FastDecoder | null = null;
let defs: WaveSignalDef[] = [];
let periodFs = 83_333_000;
let lowFs = 41_666_500;
let hz = 12e6;
let inputWord = 0;
let resetBit = 0;
const queue: number[] = [];
let running = false;
let ratio = 1;
let delta: Record<string, Array<[number, string]>> = {};
let clockLast: string | null = null;
let log: Array<[number, number]> = [];
let logOverflow = false;
let lastFrame = 0;
let chunk = 4096;
let baseTime = 0;
let baseCycle = 0;
const rate: Array<[number, number]> = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const channel = new MessageChannel();
channel.port1.onmessage = () => tick();

const post = (message: FromWorker) => (self as unknown as Worker).postMessage(message);

function fail(error: unknown) {
  running = false;
  post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}

// ------------------------------------------------------------------ waveform values
function format(def: WaveSignalDef, lo: number, hi: number): string {
  if (lo === -1) return BUSY;
  if (def.enum) return String(lo);
  if (def.kind === "integer") {
    if (def.signedInt && def.width <= 32) {
      const shift = 32 - def.width;
      return String(def.width === 32 ? lo | 0 : (lo << shift) >> shift);
    }
    return String(hi * 4294967296 + lo);
  }
  if (def.width <= 1) return lo ? "1" : "0";
  if (def.width <= 32) return lo.toString(2).padStart(def.width, "0");
  return hi.toString(2).padStart(def.width - 32, "0") + lo.toString(2).padStart(32, "0");
}

function timeFs(t2: number) {
  return Math.floor(t2 / 2) * periodFs + (t2 % 2 ? lowFs : 0);
}

function push(id: string, t: number, value: string) {
  (delta[id] ??= []).push([t, value]);
}

function clockEvents(start: number, cycles: number) {
  if (!payload?.info.clock) return;
  if (cycles <= CLOCK_BUDGET) {
    for (let k = start; k < start + cycles; k++) {
      push("clk", k * periodFs, "0");
      push("clk", k * periodFs + lowFs, "1");
    }
    clockLast = "1";
  } else if (clockLast !== BUSY) {
    push("clk", start * periodFs, BUSY);
    clockLast = BUSY;
  }
}

/** Move model output into the decoder and the waveform delta. */
function collect() {
  if (!model || !decoder) return;
  const { ev, outs, busy, cyc } = model.take();
  decoder.changes(outs);
  const signals = payload!.waveSignals;
  for (let i = 0; i < ev.length; i += 4) {
    const def = signals[ev[i]];
    push(def.id, timeFs(ev[i + 1]), format(def, ev[i + 2], ev[i + 3]));
  }
  if (busy.some(Boolean)) {
    // dense signals: close the "busy" span with the exact value at the end of the frame
    const now = model.snapshot();
    busy.forEach((isBusy, i) => {
      if (isBusy) push(signals[i].id, cyc * periodFs, format(signals[i], now[i][0], now[i][1]));
    });
  }
}

// ------------------------------------------------------------------ input log (testbench export)
function logInputs(word: number) {
  const last = log[log.length - 1];
  if (last && last[1] === word) return;
  if (last && last[0] === 0) last[1] = word;
  else if (log.length < MAX_LOG) log.push([0, word]);
  else logOverflow = true;
}

function logCycles(cycles: number) {
  const last = log[log.length - 1];
  if (last) last[0] += cycles;
}

function applyWord(word: number) {
  model!.applyInputs(word, true);
  logInputs(word);
}

/** Run `cycles` clock cycles; every queued input change gets at least one cycle. */
function exec(cycles: number) {
  if (!model) return;
  let left = cycles;
  while (left > 0) {
    const next = queue.shift();
    if (next !== undefined) applyWord(next);
    const n = queue.length ? 1 : left;
    clockEvents(model.cycle, n);
    model.run(n, true);
    logCycles(n);
    left -= n;
  }
}

function frame(restarted = false) {
  if (!model || !decoder) return;
  collect();
  const board = decoder.frame(model.cycle);
  const now = performance.now();
  rate.push([now, model.cycle]);
  while (rate.length > 2 && now - rate[0][0] > 1000) rate.shift();
  const [t0, c0] = rate[0];
  const cps = running && now > t0 ? ((model.cycle - c0) * 1000) / (now - t0) : 0;
  post({
    type: "frame", board, waveDelta: delta, endFs: model.cycle * periodFs, restarted,
    running, cyclesPerSecond: cps, realTime: cps / hz,
  });
  delta = {};
  lastFrame = now;
}

// ------------------------------------------------------------------ lifecycle
function restart() {
  if (!model || !payload || !decoder) return;
  stopTimer();
  queue.length = 0;
  model.powerOn();
  decoder.reset(0);
  delta = {};
  clockLast = null;
  log = [];
  logOverflow = false;
  // Same power-on sequence as the GHDL engine: reset held 2 cycles, switches where they are.
  applyWord(inputWord | resetBit);
  exec(2);
  applyWord(inputWord);
  exec(1);
  rate.length = 0;
  frame(true);
  if (running) startTimer();
}

function stopTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function startTimer() {
  baseTime = performance.now();
  baseCycle = model?.cycle ?? 0;
  rate.length = 0;
  schedule(0);
}

function schedule(delay: number) {
  stopTimer();
  if (delay <= 0) channel.port2.postMessage(0);
  else timer = setTimeout(tick, delay);
}

function tick() {
  timer = null;
  if (!running || !model) return;
  try {
    const start = performance.now();
    let target = Number.POSITIVE_INFINITY;
    if (ratio > 0) {
      const due = baseCycle + ((start - baseTime) / 1000) * hz * ratio;
      target = Math.floor(due) - model.cycle;
      const slack = Math.max(1, hz * ratio * 0.1);
      if (target > slack) {
        // the model cannot keep up: drop the debt instead of freezing the UI
        baseTime = start;
        baseCycle = model.cycle;
        target = Math.ceil(slack);
      }
    }
    let done = 0;
    while (done < target && performance.now() - start < SLICE_MS) {
      const n = Math.min(target - done, chunk);
      const t0 = performance.now();
      exec(n);
      done += n;
      const spent = performance.now() - t0;
      if (spent < 1) chunk = Math.min(chunk * 2, 1 << 22);
      else if (spent > 4) chunk = Math.max(64, chunk >> 1);
      if (queue.length) break;
    }
    if (performance.now() - lastFrame >= FRAME_MS || done === 0) frame();
    const caughtUp = ratio > 0 && done >= target;
    schedule(caughtUp ? 4 : 0);
  } catch (error) {
    fail(error);
    frame();
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  try {
    switch (message.type) {
      case "load": {
        stopTimer();
        running = false;
        payload = message.model;
        model = new Function(payload.code)() as Model;
        periodFs = Math.max(2, Math.round(payload.periodNs * 1e6));
        lowFs = Math.floor(periodFs / 2);
        hz = 1e9 / payload.periodNs;
        ratio = message.speed;
        inputWord = message.inputWord;
        const rst = payload.inEndpoints.indexOf("i_pb_rst");
        resetBit = rst >= 0 ? 1 << rst : 0;
        decoder = new FastDecoder(payload.periodNs, payload.info.outDriven, payload.outEndpoints);
        defs = [...payload.waveSignals];
        if (payload.info.clock) defs.unshift({ id: "clk", name: payload.info.clock, width: 1, kind: "wire", group: "port" });
        post({ type: "loaded", waveSignals: defs });
        restart();
        break;
      }
      case "inputs":
        inputWord = message.word;
        if (!model) break;
        queue.push(message.word);
        if (queue.length > 64) queue.splice(1, queue.length - 64);
        if (!running) {
          // paused: an input change is simulated for one clock cycle (like the GHDL engine)
          exec(1);
          frame();
        }
        break;
      case "run":
        if (!model || running) break;
        running = true;
        startTimer();
        break;
      case "pause":
        running = false;
        stopTimer();
        if (model) frame();
        break;
      case "step":
        if (!model) break;
        running = false;
        stopTimer();
        exec(Math.max(1, Math.min(message.cycles, 100_000_000)));
        frame();
        break;
      case "reset":
        if (!model) break;
        queue.push(inputWord | resetBit, inputWord | resetBit, inputWord);
        if (!running) {
          exec(3);
          frame();
        }
        break;
      case "stop":
        running = false;
        restart();
        break;
      case "speed":
        ratio = message.ratio;
        if (running) startTimer();
        break;
      case "tbLog": {
        const endpoints = payload?.tbInputs ?? [];
        const ins = payload?.inEndpoints ?? [];
        const bits = (word: number) => endpoints.map((ep) => {
          const slot = ep ? ins.indexOf(ep) : -1;
          return slot >= 0 && (word >>> slot) & 1 ? "1" : "0";
        }).join("");
        post({ type: "tbLog", log: log.filter(([cycles]) => cycles > 0).map(([cycles, word]) => [cycles, bits(word)]) });
        if (logOverflow) post({ type: "error", message: "Dnevnik ulaza je predugačak; testbench sadrži samo početak simulacije." });
        break;
      }
    }
  } catch (error) {
    fail(error);
  }
};
