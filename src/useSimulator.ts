import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardState, ButtonName, Diagnostic, Engine, FastPayload, InputState, LogLine, PinRow, ProjectFile, ServerMessage } from "./types";
import { WaveStore } from "./wave/store";
import type { FromWorker, SpeedRatio, ToWorker } from "./fast/protocol";

export const emptyBoard: BoardState = {
  leds: Array(8).fill(false),
  matrix: Array.from({ length: 8 }, () => Array(8).fill(0)),
  sevenSegment: Array.from({ length: 4 }, () => Array(8).fill(false)),
  traffic: { red: false, yellow: false, green: false },
  mux: { select: null, row: null },
  raw: {},
  cycle: 0,
  timeNs: 0,
};

export const initialInputs: InputState = {
  switches: Array(8).fill(false),
  buttons: { up: false, down: false, left: false, right: false, center: false, reset: false, user: false },
};

export type SimStatus = "offline" | "idle" | "compiling" | "ready" | "running" | "error";

let logId = 0;
const line = (text: string, level: LogLine["level"] = "info"): LogLine => ({ id: ++logId, text, level });

const BUTTON_ENDPOINTS: Record<string, ButtonName> = {
  i_pb_rst: "reset", i_pb_up: "up", i_pb_down: "down", i_pb_left: "left", i_pb_right: "right", i_pb_center: "center", i_user_btn: "user",
};

/** Physical pin levels of the board inputs, packed in the fast engine's input order. */
export function inputWord(inputs: InputState, endpoints: string[]): number {
  let word = 0;
  endpoints.forEach((endpoint, slot) => {
    let level = false;
    const sw = /^i_sw\[(\d)\]$/.exec(endpoint);
    if (sw) level = Boolean(inputs.switches[Number(sw[1])]);
    else if (endpoint === "i_user_btn") level = !inputs.buttons.user; // active low on the MAX1000
    else if (BUTTON_ENDPOINTS[endpoint]) level = Boolean(inputs.buttons[BUTTON_ENDPOINTS[endpoint]]);
    if (level) word |= 1 << slot;
  });
  return word >>> 0;
}

function loadPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch { return fallback; }
}
function savePref(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

/**
 * Two engines share one UI:
 *  - "fast": GHDL synthesis netlist compiled to JavaScript, run in a Web Worker in real time;
 *  - "ghdl": the interactive GHDL process on the backend (event-driven VHDL semantics).
 * Requests to the backend are strictly serialised: at most one is in flight.
 */
export function useSimulator() {
  const wsRef = useRef<WebSocket | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const waves = useMemo(() => new WaveStore(), []);
  const [connected, setConnected] = useState(false);
  const [toolchain, setToolchain] = useState<string>("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [compiled, setCompiled] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [board, setBoard] = useState<BoardState>(emptyBoard);
  /** Cycle counter and time; kept apart so a running clock does not redraw an unchanged board. */
  const [clock, setClock] = useState({ cycle: 0, timeNs: 0 });
  const boardSignature = useRef("");
  const [inputs, setInputsState] = useState<InputState>(initialInputs);
  const [logs, setLogs] = useState<LogLine[]>([line("Bench je spreman. Otvori projekat ili kompajliraj ugrađeni demo.")]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [pinMap, setPinMap] = useState<PinRow[]>([]);
  const [entities, setEntities] = useState<string[]>([]);
  const [compiledTop, setCompiledTop] = useState<string>("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [speed, setSpeed] = useState({ cyclesPerSecond: 0, lastElapsedMs: 0, realTime: 0 });
  const [cyclesPerTick, setCyclesPerTick] = useState(64);
  const [enginePref, setEnginePref] = useState<Engine>(() => loadPref<Engine>("lprs1.engine", "fast"));
  const [fastModel, setFastModel] = useState<FastPayload | null>(null);
  const [speedRatio, setSpeedRatioState] = useState<SpeedRatio>(() => loadPref<SpeedRatio>("lprs1.speed", 1));
  /** True from compile until the fast engine has produced its first (power-on) frame. */
  const [loadingFast, setLoadingFast] = useState(false);

  const engine: Engine = enginePref === "fast" && fastModel ? "fast" : "ghdl";
  const engineRef = useRef<Engine>(engine);
  engineRef.current = engine;
  const enginePrefRef = useRef(enginePref);
  enginePrefRef.current = enginePref;
  const fastModelRef = useRef<FastPayload | null>(null);
  const speedRatioRef = useRef(speedRatio);
  speedRatioRef.current = speedRatio;

  const inputsRef = useRef(inputs);
  const busyRef = useRef(false);
  /** Input snapshots not yet simulated; each becomes at least one clock cycle so short taps are never lost. */
  const pendingInputRef = useRef<InputState[]>([]);
  const runningRef = useRef(false);
  const compiledRef = useRef(false);
  const cyclesPerTickRef = useRef(cyclesPerTick);
  const seqRef = useRef(0);
  const tickTimer = useRef<number | null>(null);
  const runStats = useRef({ cycles: 0, started: 0 });
  const tbLogResolve = useRef<((log: Array<[number, string]>) => void) | null>(null);

  useEffect(() => { cyclesPerTickRef.current = cyclesPerTick; }, [cyclesPerTick]);

  const addLogs = useCallback((items: LogLine[]) => setLogs((old) => [...old, ...items].slice(-600)), []);

  // ------------------------------------------------------------------ fast engine (worker)
  const toWorker = useCallback((message: ToWorker) => workerRef.current?.postMessage(message), []);

  const onWorker = useCallback((event: MessageEvent<FromWorker>) => {
    const msg = event.data;
    if (engineRef.current !== "fast") return;
    if (msg.type === "loaded") {
      waves.reset(msg.waveSignals);
    } else if (msg.type === "frame") {
      if (msg.restarted) {
        waves.reset(waves.order.map((id) => waves.tracks.get(id)!.def));
        setLoadingFast(false);
      }
      waves.append(msg.waveDelta, msg.endFs);
      setClock({ cycle: msg.board.cycle, timeNs: msg.board.timeNs });
      const { cycle: _c, timeNs: _t, ...visual } = msg.board;
      const signature = JSON.stringify(visual);
      if (signature !== boardSignature.current) {
        boardSignature.current = signature;
        setBoard(msg.board);
      }
      if (msg.running) setSpeed({ cyclesPerSecond: msg.cyclesPerSecond, lastElapsedMs: 0, realTime: msg.realTime });
      if (!msg.running && runningRef.current) {
        runningRef.current = false;
        setRunning(false);
      }
    } else if (msg.type === "tbLog") {
      tbLogResolve.current?.(msg.log);
      tbLogResolve.current = null;
    } else if (msg.type === "error") {
      setLoadingFast(false);
      runningRef.current = false;
      setRunning(false);
      setLastError(msg.message);
      addLogs([line(`Brzi engine: ${msg.message}`, "error")]);
    }
  }, [addLogs, waves]);

  const ensureWorker = useCallback(() => {
    if (!workerRef.current) {
      const worker = new Worker(new URL("./fast/engine.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = onWorker;
      worker.onerror = (event) => {
        setLastError(`Brzi engine: ${event.message}`);
        addLogs([line(`Brzi engine: ${event.message}`, "error")]);
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  }, [addLogs, onWorker]);

  useEffect(() => () => { workerRef.current?.terminate(); workerRef.current = null; }, []);
  useEffect(() => { if (workerRef.current) workerRef.current.onmessage = onWorker; }, [onWorker]);

  const loadFast = useCallback((model: FastPayload) => {
    setLoadingFast(true);
    ensureWorker();
    toWorker({ type: "load", model, inputWord: inputWord(inputsRef.current, model.inEndpoints), speed: speedRatioRef.current });
  }, [ensureWorker, toWorker]);

  // ------------------------------------------------------------------ GHDL backend
  const send = useCallback((payload: Record<string, unknown>) => {
    const socket = wsRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    seqRef.current += 1;
    busyRef.current = true;
    setBusy(true);
    socket.send(JSON.stringify({ ...payload, seq: seqRef.current }));
    return true;
  }, []);

  const scheduleTick = useCallback(() => {
    if (tickTimer.current !== null || engineRef.current !== "ghdl") return;
    tickTimer.current = window.setTimeout(() => {
      tickTimer.current = null;
      if (busyRef.current || !compiledRef.current || engineRef.current !== "ghdl") return;
      const queued = pendingInputRef.current.shift();
      if (queued) {
        send({ type: "input", inputs: queued });
      } else if (runningRef.current) {
        send({ type: "run", cycles: cyclesPerTickRef.current, inputs: inputsRef.current });
      }
    }, runningRef.current ? 16 : 0);
  }, [send]);

  const handleMessage = useCallback((msg: ServerMessage) => {
    if (msg.type === "health") {
      setToolchain(msg.toolchain?.version ?? "GHDL");
      if (msg.sessionId) setSessionId(msg.sessionId);
    }
    if (msg.type === "compiled") {
      setCompiling(false);
      setDiagnostics(msg.diagnostics ?? []);
      compiledRef.current = Boolean(msg.ok);
      setCompiled(Boolean(msg.ok));
      fastModelRef.current = msg.ok ? msg.fast ?? null : null;
      setFastModel(fastModelRef.current);
      if (msg.ok) {
        setPinMap(msg.pinMap ?? []);
        setEntities(msg.entities ?? []);
        setCompiledTop(msg.top ?? "");
        if (msg.sessionId) setSessionId(msg.sessionId);
        setLastError(null);
      } else {
        runningRef.current = false;
        setRunning(false);
        setLastError(`Kompajliranje nije uspelo: ${msg.diagnostics?.filter((d) => d.severity === "error").length || 1} greška(e).`);
      }
    }
    const fastActive = enginePrefRef.current === "fast" && fastModelRef.current !== null;
    engineRef.current = fastActive ? "fast" : "ghdl";
    if (msg.type === "compiled" && msg.ok && fastActive) loadFast(fastModelRef.current!);
    if (!fastActive) {
      if (msg.waveSignals) waves.reset(msg.waveSignals);
      if (msg.waveDelta) waves.append(msg.waveDelta, msg.simTimeFs ?? 0);
      if (msg.board) {
        setBoard(msg.board);
        setClock({ cycle: msg.board.cycle, timeNs: msg.board.timeNs });
        boardSignature.current = "";
      }
    }
    if (msg.logs?.length) addLogs(msg.logs.map((text) => line(text, msg.request === "run" || msg.request === "step" || msg.request === "input" ? "sim" : "info")));
    if (msg.errors?.length) {
      addLogs(msg.errors.map((text) => line(text, /warning/i.test(text) ? "warning" : "error")));
      if (msg.type === "error") {
        runningRef.current = false;
        setRunning(false);
        setLastError(msg.errors[msg.errors.length - 1]);
      }
    }
    if (msg.type === "state" && msg.request === "run" && msg.board) {
      const stats = runStats.current;
      stats.cycles += cyclesPerTickRef.current;
      const seconds = (performance.now() - stats.started) / 1000;
      if (seconds > 0.25) setSpeed({ cyclesPerSecond: stats.cycles / seconds, lastElapsedMs: msg.elapsedMs ?? 0, realTime: 0 });
    }
    busyRef.current = false;
    setBusy(false);
    if (runningRef.current || pendingInputRef.current.length) scheduleTick();
  }, [addLogs, loadFast, scheduleTick, waves]);

  useEffect(() => {
    let disposed = false;
    let retry: number | undefined;
    const connect = () => {
      const protocol = location.protocol === "https:" ? "wss" : "ws";
      const socket = new WebSocket(`${protocol}://${location.host}/ws`);
      wsRef.current = socket;
      socket.onopen = () => {
        if (disposed) { socket.close(); return; }
        setConnected(true);
        socket.send(JSON.stringify({ type: "health" }));
      };
      socket.onclose = () => {
        if (disposed) return;
        setConnected(false);
        busyRef.current = false;
        setBusy(false);
        setCompiling(false);
        // The fast engine runs in the browser and keeps going; the GHDL session is gone.
        if (engineRef.current === "ghdl") {
          compiledRef.current = false;
          setCompiled(false);
          runningRef.current = false;
          setRunning(false);
        }
        retry = window.setTimeout(connect, 1500);
      };
      socket.onmessage = (event) => { if (!disposed) handleMessage(JSON.parse(event.data)); };
    };
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      const socket = wsRef.current;
      if (socket?.readyState === WebSocket.CONNECTING) socket.onopen = () => socket.close();
      else socket?.close();
    };
  }, [handleMessage]);

  // ------------------------------------------------------------------ actions
  const compile = useCallback((files: ProjectFile[], top: string, clockPeriodNs: number) => {
    runningRef.current = false;
    pendingInputRef.current = [];
    setRunning(false);
    toWorker({ type: "pause" });
    setCompiling(true);
    setDiagnostics([]);
    waves.clear();
    addLogs([line(`Kompajliram ${files.filter((f) => /\.vhdl?$/i.test(f.name)).length} VHDL fajl(a) kroz GHDL…`)]);
    if (!send({ type: "compile", files, top, clockPeriodNs, inputs: inputsRef.current })) setCompiling(false);
  }, [addLogs, send, toWorker, waves]);

  const setInputs = useCallback((update: (old: InputState) => InputState) => {
    const next = update(inputsRef.current);
    inputsRef.current = next;
    setInputsState(next);
    if (!compiledRef.current) return;
    if (engineRef.current === "fast" && fastModelRef.current) {
      toWorker({ type: "inputs", word: inputWord(next, fastModelRef.current.inEndpoints) });
      return;
    }
    const queue = pendingInputRef.current;
    queue.push(next);
    if (queue.length > 32) queue.splice(1, queue.length - 32); // keep the first and the latest changes
    if (!busyRef.current) scheduleTick();
  }, [scheduleTick, toWorker]);

  const toggleSwitch = useCallback((bit: number) => {
    setInputs((old) => ({ ...old, switches: old.switches.map((v, i) => (i === bit ? !v : v)) }));
  }, [setInputs]);

  const setButton = useCallback((name: ButtonName, pressed: boolean) => {
    if (inputsRef.current.buttons[name] === pressed) return;
    setInputs((old) => ({ ...old, buttons: { ...old.buttons, [name]: pressed } }));
  }, [setInputs]);

  const run = useCallback(() => {
    if (!compiledRef.current) return;
    runningRef.current = true;
    setRunning(true);
    if (engineRef.current === "fast") { toWorker({ type: "run" }); return; }
    runStats.current = { cycles: 0, started: performance.now() };
    if (!busyRef.current) scheduleTick();
  }, [scheduleTick, toWorker]);

  const pause = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
    if (engineRef.current === "fast") toWorker({ type: "pause" });
  }, [toWorker]);

  const step = useCallback((cycles = 1) => {
    if (!compiledRef.current) return;
    runningRef.current = false;
    setRunning(false);
    if (engineRef.current === "fast") { toWorker({ type: "step", cycles }); return; }
    if (busyRef.current) return;
    send({ type: "step", cycles, inputs: inputsRef.current });
  }, [send, toWorker]);

  const reset = useCallback(() => {
    if (!compiledRef.current) return;
    if (engineRef.current === "fast") { toWorker({ type: "reset" }); return; }
    if (busyRef.current) return;
    send({ type: "reset", inputs: inputsRef.current });
  }, [send, toWorker]);

  const stop = useCallback(() => {
    if (!compiledRef.current) return;
    runningRef.current = false;
    setRunning(false);
    if (engineRef.current === "fast") { toWorker({ type: "stop" }); return; }
    const attempt = () => {
      if (busyRef.current) { window.setTimeout(attempt, 20); return; }
      send({ type: "stop", inputs: inputsRef.current });
    };
    attempt();
  }, [send, toWorker]);

  /** Switch engines; the simulation restarts from t = 0 in the chosen engine. */
  const setEngine = useCallback((next: Engine) => {
    setEnginePref(next);
    enginePrefRef.current = next;
    savePref("lprs1.engine", next);
    runningRef.current = false;
    setRunning(false);
    toWorker({ type: "pause" });
    const fast = next === "fast" && fastModelRef.current !== null;
    engineRef.current = fast ? "fast" : "ghdl";
    if (!compiledRef.current) return;
    waves.clear();
    if (fast) loadFast(fastModelRef.current!);
    else {
      setLoadingFast(false);
      const attempt = () => {
        if (busyRef.current) { window.setTimeout(attempt, 20); return; }
        send({ type: "stop", inputs: inputsRef.current });
      };
      attempt();
    }
  }, [loadFast, send, toWorker, waves]);

  const setSpeedRatio = useCallback((ratio: SpeedRatio) => {
    setSpeedRatioState(ratio);
    savePref("lprs1.speed", ratio);
    toWorker({ type: "speed", ratio });
  }, [toWorker]);

  /** Input history of the fast engine, for the replay testbench. */
  const fastInputLog = useCallback(() => new Promise<Array<[number, string]>>((resolve) => {
    tbLogResolve.current = resolve;
    toWorker({ type: "tbLog" });
  }), [toWorker]);

  const clearLogs = useCallback(() => setLogs([]), []);

  const status: SimStatus = !connected && engine === "ghdl" ? "offline" : compiling || (loadingFast && engine === "fast") ? "compiling" : running ? "running" : lastError && !compiled ? "error" : compiled ? "ready" : "idle";

  return {
    connected, toolchain, sessionId, compiled, compiling, running, busy, status,
    board, clock, inputs, logs, diagnostics, pinMap, entities, compiledTop, lastError, speed,
    cyclesPerTick, setCyclesPerTick, waves,
    engine, enginePref, setEngine, fastModel, speedRatio, setSpeedRatio, fastInputLog,
    compile, toggleSwitch, setButton, run, pause, step, reset, stop, clearLogs,
  };
}

export type Simulator = ReturnType<typeof useSimulator>;
