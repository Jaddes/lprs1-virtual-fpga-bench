import type { BoardState } from "../types";

/**
 * Board output word produced by the fast engine (bit = slot in server/fastsim.py OUT_ENDPOINTS):
 *   0-7  o_led[0..7]              8-10  o_mux_row_or_digit[0..2]
 *   11-12 o_mux_sel_color_or_7segm 13-20 o_n_col_or_7segm[0..7] (active low)
 *   21-23 o_sem_r, o_sem_y, o_sem_g
 */
export const OUT_SLOTS = 24;
const ROW_SHIFT = 8;
const SEL_SHIFT = 11;
const COL_SHIFT = 13;
const SEM_SHIFT = 21;
/** Shield lines with pull-ups: undriven mux/column pins read as '1' (Lab 5: display 3 by default). */
const PULLUP_MASK = (0b111 << ROW_SHIFT) | (0b11 << SEL_SHIFT) | (0xff << COL_SHIFT);
const PERSISTENCE_S = 0.04;
const HASH_SIZE = 4096;
const LIT = 0.04; // minimum duty cycle that still reads as "on"
/** Brightness is quantised so an unchanged picture produces an identical frame (no re-render). */
const q = (level: number) => Math.round(Math.min(1, level) * 20) / 20;

/**
 * Turns output-word changes into what the shield shows, including real brightness:
 * every element accumulates its on-time over a frame, and multiplexed displays are
 * normalised by the number of slots that were scanned (like the eye integrates them).
 * Elements not refreshed during a short frame (single stepping) keep their last value
 * for 40 ms of simulated time, like the GHDL engine's decoder.
 */
export class FastDecoder {
  private cur = 0;
  private since = 0;
  private frameStart = 0;
  private readonly persist: number;
  private readonly endpoints: string[];
  private readonly driven: number;
  private ledOn = new Float64Array(8);
  private semOn = new Float64Array(3);
  private segOn = Array.from({ length: 4 }, () => new Float64Array(8));
  private digitTime = new Float64Array(4);
  private digitSeen = new Float64Array(4).fill(-1e18);
  private digitLatch = Array.from({ length: 4 }, () => Array<boolean>(8).fill(false));
  private matOn = Array.from({ length: 8 }, () => Array.from({ length: 3 }, () => new Float64Array(8)));
  private matTime = Array.from({ length: 8 }, () => new Float64Array(3));
  private matSeen = Array.from({ length: 8 }, () => new Float64Array(3).fill(-1e18));
  private matLatch = Array.from({ length: 8 }, () => Array.from({ length: 3 }, () => Array<boolean>(8).fill(false)));

  constructor(private readonly periodNs: number, driven: number, endpoints: string[]) {
    this.persist = Math.max(8, Math.ceil((PERSISTENCE_S * 1e9) / Math.max(periodNs, 1e-6)));
    this.driven = driven;
    this.endpoints = endpoints;
  }

  reset(cycle = 0) {
    this.cur = this.withPullups(0);
    this.since = cycle;
    this.frameStart = cycle;
    this.clearAccumulators();
    this.digitSeen.fill(-1e18);
    this.matSeen.forEach((row) => row.fill(-1e18));
  }

  private withPullups(word: number) {
    return ((word & this.driven) | (PULLUP_MASK & ~this.driven)) >>> 0;
  }

  // Small open-addressing hash (word -> cycles) used when a frame has many output changes:
  // a multiplexed display cycles through few distinct words, so they are summed first.
  private hashKeys = new Int32Array(HASH_SIZE).fill(-1);
  private hashVals = new Float64Array(HASH_SIZE);
  private hashUsed: number[] = [];

  /** Output changes as a flat [cycle, word, cycle, word, ...] list, in time order. */
  changes(outs: number[]) {
    if (outs.length <= 2048) {
      for (let i = 0; i < outs.length; i += 2) this.change(outs[i], outs[i + 1]);
      return;
    }
    let since = this.since;
    let cur = this.cur;
    const keys = this.hashKeys;
    const vals = this.hashVals;
    for (let i = 0; i < outs.length; i += 2) {
      const cycle = outs[i];
      if (cycle > since) {
        let slot = (Math.imul(cur, 0x9e3779b1) >>> 20) & (HASH_SIZE - 1);
        while (keys[slot] !== -1 && keys[slot] !== cur) slot = (slot + 1) & (HASH_SIZE - 1);
        if (keys[slot] === -1) {
          if (this.hashUsed.length > HASH_SIZE / 2) this.flushHash(since);
          keys[slot] = cur;
          this.hashUsed.push(slot);
        }
        vals[slot] += cycle - since;
        since = cycle;
      }
      cur = this.withPullups(outs[i + 1]);
    }
    this.flushHash(since);
    this.cur = cur;
    this.since = since;
  }

  private flushHash(end: number) {
    for (const slot of this.hashUsed) {
      this.accumulate(this.hashKeys[slot], this.hashVals[slot], end);
      this.hashKeys[slot] = -1;
      this.hashVals[slot] = 0;
    }
    this.hashUsed = [];
  }

  /** A change of the output word at `cycle` (the value holds from that cycle on). */
  change(cycle: number, word: number) {
    if (cycle > this.since) this.accumulate(this.cur, cycle - this.since, cycle);
    this.cur = this.withPullups(word);
    this.since = Math.max(this.since, cycle);
  }

  private accumulate(word: number, length: number, end: number) {
    for (let bit = 0; bit < 8; bit++) if ((word >>> bit) & 1) this.ledOn[bit] += length;
    for (let k = 0; k < 3; k++) if ((word >>> (SEM_SHIFT + k)) & 1) this.semOn[k] += length;
    const row = (word >>> ROW_SHIFT) & 7;
    const sel = (word >>> SEL_SHIFT) & 3;
    const cols = (~word >>> COL_SHIFT) & 0xff; // active low
    if (sel === 3) {
      const digit = row & 3;
      this.digitTime[digit] += length;
      this.digitSeen[digit] = end;
      const latch = this.digitLatch[digit];
      for (let s = 0; s < 8; s++) {
        const on = ((cols >>> s) & 1) === 1;
        latch[s] = on;
        if (on) this.segOn[digit][s] += length;
      }
    } else {
      this.matTime[row][sel] += length;
      this.matSeen[row][sel] = end;
      const latch = this.matLatch[row][sel];
      for (let c = 0; c < 8; c++) {
        const on = ((cols >>> c) & 1) === 1;
        latch[c] = on;
        if (on) this.matOn[row][sel][c] += length;
      }
    }
  }

  private clearAccumulators() {
    this.ledOn.fill(0);
    this.semOn.fill(0);
    this.segOn.forEach((d) => d.fill(0));
    this.digitTime.fill(0);
    this.matOn.forEach((row) => row.forEach((ch) => ch.fill(0)));
    this.matTime.forEach((row) => row.fill(0));
  }

  /** Board state for the frame ending at `cycle`; starts a new frame. */
  frame(cycle: number): BoardState {
    if (cycle > this.since) {
      this.accumulate(this.cur, cycle - this.since, cycle);
      this.since = cycle;
    }
    if (cycle <= this.frameStart) {
      // no time passed since the last frame (e.g. right after power-on): show the current pins
      this.clearAccumulators();
      this.accumulate(this.cur, 1, cycle);
      this.frameStart = cycle - 1;
    }
    const window = Math.max(1, cycle - this.frameStart);
    const fresh = (seen: number) => cycle - seen <= this.persist;

    const ledLevel = Array.from(this.ledOn, (on) => q(on / window));
    const semLevel = Array.from(this.semOn, (on) => q(on / window));

    const scannedDigits = this.digitTime.reduce((n, t) => n + (t > 0 ? 1 : 0), 0);
    const segLevels: number[][] = [];
    const segments: boolean[][] = [];
    for (let d = 0; d < 4; d++) {
      const levels: number[] = [];
      for (let s = 0; s < 8; s++) {
        let level = 0;
        if (this.digitTime[d] > 0) level = Math.min(1, (this.segOn[d][s] / window) * scannedDigits);
        else if (fresh(this.digitSeen[d]) && this.digitLatch[d][s]) level = 1;
        levels.push(q(level));
      }
      segLevels.push(levels);
      segments.push(levels.map((l) => l >= LIT));
    }

    let scannedSlots = 0;
    for (let r = 0; r < 8; r++) for (let ch = 0; ch < 3; ch++) if (this.matTime[r][ch] > 0) scannedSlots++;
    const matrix: number[][] = [];
    const matrixLevel: number[][] = [];
    for (let r = 0; r < 8; r++) {
      const masks: number[] = [];
      const levels: number[] = [];
      for (let c = 0; c < 8; c++) {
        let mask = 0;
        let best = 0;
        for (let ch = 0; ch < 3; ch++) {
          let level = 0;
          if (this.matTime[r][ch] > 0) level = Math.min(1, (this.matOn[r][ch][c] / window) * Math.max(1, scannedSlots / 3));
          else if (fresh(this.matSeen[r][ch]) && this.matLatch[r][ch][c]) level = 1;
          if (level >= LIT) mask |= 1 << ch;
          best = Math.max(best, level);
        }
        masks.push(mask);
        levels.push(q(best));
      }
      matrix.push(masks);
      matrixLevel.push(levels);
    }

    const word = this.cur;
    const raw: Record<string, string> = {};
    this.endpoints.forEach((endpoint, slot) => {
      if ((this.driven >>> slot) & 1) raw[endpoint] = ((word >>> slot) & 1) ? "1" : "0";
    });
    const selDriven = ((this.driven >>> SEL_SHIFT) & 3) !== 0 || ((this.driven >>> ROW_SHIFT) & 7) !== 0;
    this.frameStart = cycle;
    this.clearAccumulators();
    return {
      leds: ledLevel.map((l) => l >= LIT),
      matrix,
      sevenSegment: segments,
      traffic: { red: semLevel[0] >= LIT, yellow: semLevel[1] >= LIT, green: semLevel[2] >= LIT },
      mux: selDriven || this.driven ? { select: (word >>> SEL_SHIFT) & 3, row: (word >>> ROW_SHIFT) & 7 } : { select: null, row: null },
      raw,
      cycle,
      timeNs: cycle * this.periodNs,
      levels: { leds: ledLevel, segments: segLevels, matrix: matrixLevel, traffic: semLevel },
    };
  }
}
