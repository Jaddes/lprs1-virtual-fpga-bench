export type InputState = {
  switches: boolean[];
  buttons: Record<string, boolean>;
};

export type BoardState = {
  leds: boolean[];
  matrix: string[][];
  sevenSegment: boolean[][];
  traffic: { red: boolean; yellow: boolean; green: boolean };
  raw: Record<string, string>;
  cycle: number;
  timeNs: number;
};

export type WaveSignal = {
  name: string;
  width: number;
  events: Array<{ t: number; v: string }>;
};

export type ProjectFile = { name: string; content: string };

export type ServerMessage = {
  type: string;
  ok?: boolean;
  message?: string;
  logs?: string[];
  errors?: string[];
  board?: BoardState;
  waveforms?: WaveSignal[];
  ports?: Array<{ name: string; direction: string; type: string; mapping?: string }>;
  toolchain?: { ghdl: string; version: string };
};
