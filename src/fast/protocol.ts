import type { BoardState, FastPayload, WaveSignalDef } from "../types";

/** Fraction of real time the fast engine aims for; 0 = as fast as possible. */
export type SpeedRatio = number;

export const SPEEDS: Array<{ ratio: SpeedRatio; label: string }> = [
  { ratio: 1, label: "Realno 1×" },
  { ratio: 0, label: "Maksimalno" },
  { ratio: 0.1, label: "Sporije 10×" },
  { ratio: 0.01, label: "Sporije 100×" },
  { ratio: 0.001, label: "Sporije 1 000×" },
  { ratio: 0.00001, label: "Sporije 100 000×" },
];

export type ToWorker =
  | { type: "load"; model: FastPayload; inputWord: number; speed: SpeedRatio }
  | { type: "inputs"; word: number }
  | { type: "run" }
  | { type: "pause" }
  | { type: "step"; cycles: number }
  | { type: "reset" }
  | { type: "stop" }
  | { type: "speed"; ratio: SpeedRatio }
  | { type: "tbLog" };

export type FromWorker =
  | { type: "loaded"; waveSignals: WaveSignalDef[] }
  | {
      type: "frame";
      board: BoardState;
      waveDelta: Record<string, Array<[number, string]>>;
      endFs: number;
      restarted?: boolean;
      running: boolean;
      cyclesPerSecond: number;
      realTime: number;
    }
  | { type: "tbLog"; log: Array<[number, string]> }
  | { type: "error"; message: string };

export const BUSY = "~";
