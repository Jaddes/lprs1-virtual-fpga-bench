export type ButtonName = "up" | "down" | "left" | "right" | "center" | "reset" | "user";

/** switches[bit] is SW<bit>; buttons are true while pressed. */
export type InputState = {
  switches: boolean[];
  buttons: Record<ButtonName, boolean>;
};

export type BoardState = {
  /** leds[bit] is LED<bit> (o_led(bit)). */
  leds: boolean[];
  /** matrix[row][col] is an RGB bit mask: 1 = red, 2 = green, 4 = blue. */
  matrix: number[][];
  /** sevenSegment[digit] — digit 0 is the rightmost display; segments a,b,c,d,e,f,g,dp. */
  sevenSegment: boolean[][];
  traffic: { red: boolean; yellow: boolean; green: boolean };
  mux: { select: number | null; row: number | null };
  raw: Record<string, string>;
  cycle: number;
  timeNs: number;
  /** Duty cycle 0..1 per element over the last frame (fast engine only; used as brightness). */
  levels?: { leds: number[]; segments: number[][]; matrix: number[][]; traffic: number[] };
};

export type WaveSignalDef = {
  id: string;
  name: string;
  width: number;
  kind: string;
  group: "port" | "internal" | "fsm";
  enum?: string[];
  /** fast engine: integer signal stored as two's complement */
  signedInt?: boolean;
};

export type Diagnostic = {
  file: string;
  line: number | null;
  column: number | null;
  severity: "error" | "warning" | "note";
  message: string;
};

export type PinRow = {
  port: string;
  direction: string;
  pin: string | null;
  endpoint: string | null;
  component: string | null;
};

export type ProjectFile = { name: string; content: string };

export type ServerMessage = {
  type: "health" | "compiled" | "state" | "error";
  request?: string;
  seq?: number;
  ok?: boolean;
  sessionId?: string;
  top?: string;
  logs?: string[];
  errors?: string[];
  diagnostics?: Diagnostic[];
  board?: BoardState;
  waveSignals?: WaveSignalDef[];
  waveDelta?: Record<string, Array<[number, string]>>;
  simTimeFs?: number;
  elapsedMs?: number;
  restarted?: boolean;
  ports?: Array<{ name: string; direction: string; type: string; supported: boolean }>;
  pinMap?: PinRow[];
  entities?: string[];
  toolchain?: { ghdl: string; version: string };
  fast?: FastPayload;
};

/** Fast engine model produced by server/fastsim.py (GHDL synthesis -> JavaScript). */
export type FastPayload = {
  code: string;
  waveSignals: WaveSignalDef[];
  info: { fastPath: boolean; outDriven: number; clock: string | null; registers: number; combNodes: number; combLoops?: number };
  periodNs: number;
  inEndpoints: string[];
  outEndpoints: string[];
  tbInputs: Array<string | null>;
};

export type Engine = "fast" | "ghdl";

export type LogLine = { id: number; text: string; level: "info" | "error" | "warning" | "sim" };
