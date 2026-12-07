import type { WaveSignalDef } from "../types";

/** Max retained value changes per signal; older changes are dropped (the full VCD stays on the backend). */
export const MAX_EVENTS = 400_000;

export type Track = {
  def: WaveSignalDef;
  times: number[]; // femtoseconds, ascending
  values: string[];
};

/**
 * Mutable store for streamed waveform data. React only receives a version number;
 * the canvas renderer reads the arrays directly so long simulations stay cheap.
 */
export class WaveStore {
  tracks = new Map<string, Track>();
  order: string[] = [];
  endFs = 0;
  trimmedBeforeFs = 0;
  version = 0;
  private listeners = new Set<() => void>();

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  reset(defs: WaveSignalDef[]) {
    this.tracks = new Map(defs.map((def) => [def.id, { def, times: [], values: [] }]));
    this.order = defs.map((def) => def.id);
    this.endFs = 0;
    this.trimmedBeforeFs = 0;
    this.emit();
  }

  clear() { this.reset([]); }

  append(delta: Record<string, Array<[number, string]>>, endFs: number) {
    for (const [id, events] of Object.entries(delta)) {
      const track = this.tracks.get(id);
      if (!track) continue;
      for (const [t, v] of events) {
        track.times.push(t);
        track.values.push(v);
      }
      if (track.times.length > MAX_EVENTS) {
        const drop = track.times.length - MAX_EVENTS;
        this.trimmedBeforeFs = Math.max(this.trimmedBeforeFs, track.times[drop]);
        track.times.splice(0, drop);
        track.values.splice(0, drop);
      }
    }
    this.endFs = Math.max(this.endFs, endFs);
    this.emit();
  }
}

/** Index of the last event at or before t (or -1). */
export function indexAt(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export function valueAt(track: Track, t: number): string | null {
  const i = indexAt(track.times, t);
  return i < 0 ? null : track.values[i];
}

export type Radix = "bin" | "hex" | "udec" | "sdec";

/** Value used by the fast engine for spans where a signal changed too often to record each change. */
export const BUSY = "~";

export function formatValue(track: Track, raw: string | null, radix: Radix): string {
  if (raw === null) return "—";
  if (raw === BUSY) return "≈ česte promene";
  const { def } = track;
  if (def.enum) {
    const index = Number(raw);
    return Number.isInteger(index) && def.enum[index] !== undefined ? def.enum[index] : raw;
  }
  if (def.kind === "integer" || def.kind === "real") return raw;
  if (def.width <= 1) return raw;
  if (!/^[01]+$/.test(raw)) return raw;
  switch (radix) {
    case "bin": return raw;
    case "hex": {
      let out = "";
      const padded = raw.padStart(Math.ceil(raw.length / 4) * 4, "0");
      for (let i = 0; i < padded.length; i += 4) out += parseInt(padded.slice(i, i + 4), 2).toString(16).toUpperCase();
      return `0x${out}`;
    }
    case "udec": return BigInt(`0b${raw}`).toString();
    case "sdec": {
      const unsigned = BigInt(`0b${raw}`);
      const signed = raw[0] === "1" ? unsigned - (1n << BigInt(raw.length)) : unsigned;
      return signed.toString();
    }
  }
}

const UNITS: Array<[number, string]> = [[1e15, "s"], [1e12, "ms"], [1e9, "µs"], [1e6, "ns"], [1e3, "ps"], [1, "fs"]];

export function formatTime(fs: number, digits = 3): string {
  const abs = Math.abs(fs);
  for (const [scale, unit] of UNITS) {
    if (abs >= scale || scale === 1) {
      const value = fs / scale;
      return `${Number(value.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits })} ${unit}`;
    }
  }
  return `${fs} fs`;
}

export function formatNs(fs: number): string {
  return `${(fs / 1e6).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ns`;
}

/** VCD text of everything in the store (used by the fast engine, whose data lives in the browser). */
export function toVcd(store: WaveStore, top: string): string {
  const ids = store.order.filter((id) => store.tracks.get(id)?.times.length);
  const code = (index: number) => {
    let out = "";
    let n = index;
    do { out += String.fromCharCode(33 + (n % 94)); n = Math.floor(n / 94); } while (n > 0);
    return out;
  };
  const lines = ["$date " + new Date().toISOString() + " $end", "$version LPRS1 Virtual FPGA Bench (fast engine) $end", "$timescale 1 fs $end", `$scope module ${top || "top"} $end`];
  const codes = new Map<string, string>();
  ids.forEach((id, index) => {
    const def = store.tracks.get(id)!.def;
    const width = def.enum ? Math.max(1, Math.ceil(Math.log2(Math.max(2, def.enum.length)))) : def.kind === "integer" ? Math.max(def.width, 1) : def.width;
    codes.set(id, code(index));
    lines.push(`$var wire ${width} ${code(index)} ${def.name.replace(/\s+/g, "_")} $end`);
  });
  lines.push("$upscope $end", "$enddefinitions $end");
  const events: Array<[number, string, string]> = [];
  for (const id of ids) {
    const track = store.tracks.get(id)!;
    const width = track.def.width;
    for (let i = 0; i < track.times.length; i++) {
      const raw = track.values[i];
      let value: string;
      if (raw === BUSY) value = width <= 1 && !track.def.enum ? "x" : "bx";
      else if (track.def.enum || track.def.kind === "integer") {
        const n = BigInt.asUintN(Math.max(1, width), BigInt(raw));
        value = `b${n.toString(2)}`;
      } else value = width <= 1 ? raw : `b${raw}`;
      events.push([track.times[i], value, codes.get(id)!]);
    }
  }
  events.sort((a, b) => a[0] - b[0]);
  let last = -1;
  for (const [t, value, c] of events) {
    if (t !== last) { lines.push(`#${Math.round(t)}`); last = t; }
    lines.push(value.startsWith("b") ? `${value} ${c}` : `${value}${c}`);
  }
  return lines.join("\n") + "\n";
}
