import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardState, ButtonName, Diagnostic, InputState, LogLine, PinRow, ProjectFile, ServerMessage } from "./types";
import { WaveStore } from "./wave/store";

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

/**
 * Owns the WebSocket to the FastAPI/GHDL backend. Requests are strictly serialised:
 * at most one is in flight; the latest pending input change is coalesced and sent next.
 */
export function useSimulator() {
  const wsRef = useRef<WebSocket | null>(null);
  const waves = useMemo(() => new WaveStore(), []);
  const [connected, setConnected] = useState(false);
  const [toolchain, setToolchain] = useState<string>("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [compiled, setCompiled] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [board, setBoard] = useState<BoardState>(emptyBoard);
  const [inputs, setInputsState] = useState<InputState>(initialInputs);
  const [logs, setLogs] = useState<LogLine[]>([line("Bench je spreman. Otvori projekat ili kompajliraj ugrađeni demo.")]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [pinMap, setPinMap] = useState<PinRow[]>([]);
  const [entities, setEntities] = useState<string[]>([]);
  const [compiledTop, setCompiledTop] = useState<string>("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [speed, setSpeed] = useState({ cyclesPerSecond: 0, lastElapsedMs: 0 });
  const [cyclesPerTick, setCyclesPerTick] = useState(64);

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

  useEffect(() => { cyclesPerTickRef.current = cyclesPerTick; }, [cyclesPerTick]);

  const addLogs = useCallback((items: LogLine[]) => setLogs((old) => [...old, ...items].slice(-600)), []);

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
    if (tickTimer.current !== null) return;
    tickTimer.current = window.setTimeout(() => {
      tickTimer.current = null;
      if (busyRef.current || !compiledRef.current) return;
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
    if (msg.waveSignals) waves.reset(msg.waveSignals);
    if (msg.waveDelta) waves.append(msg.waveDelta, msg.simTimeFs ?? 0);
    if (msg.board) setBoard(msg.board);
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
      if (seconds > 0.25) setSpeed({ cyclesPerSecond: stats.cycles / seconds, lastElapsedMs: msg.elapsedMs ?? 0 });
    }
    busyRef.current = false;
    setBusy(false);
    if (runningRef.current || pendingInputRef.current.length) scheduleTick();
  }, [addLogs, scheduleTick, waves]);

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
        compiledRef.current = false;
        runningRef.current = false;
        busyRef.current = false;
        setCompiled(false);
        setRunning(false);
        setBusy(false);
        setCompiling(false);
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
    setCompiling(true);
    setDiagnostics([]);
    waves.clear();
    addLogs([line(`Kompajliram ${files.filter((f) => /\.vhdl?$/i.test(f.name)).length} VHDL fajl(a) kroz GHDL…`)]);
    if (!send({ type: "compile", files, top, clockPeriodNs, inputs: inputsRef.current })) setCompiling(false);
  }, [addLogs, send, waves]);

  const setInputs = useCallback((update: (old: InputState) => InputState) => {
    const next = update(inputsRef.current);
    inputsRef.current = next;
    setInputsState(next);
    if (!compiledRef.current) return;
    const queue = pendingInputRef.current;
    queue.push(next);
    if (queue.length > 32) queue.splice(1, queue.length - 32); // keep the first and the latest changes
    if (!busyRef.current) scheduleTick();
  }, [scheduleTick]);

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
    runStats.current = { cycles: 0, started: performance.now() };
    setRunning(true);
    if (!busyRef.current) scheduleTick();
  }, [scheduleTick]);

  const pause = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
  }, []);

  const step = useCallback((cycles = 1) => {
    if (!compiledRef.current || busyRef.current) return;
    runningRef.current = false;
    setRunning(false);
    send({ type: "step", cycles, inputs: inputsRef.current });
  }, [send]);

  const reset = useCallback(() => {
    if (!compiledRef.current || busyRef.current) return;
    send({ type: "reset", inputs: inputsRef.current });
  }, [send]);

  const stop = useCallback(() => {
    if (!compiledRef.current) return;
    runningRef.current = false;
    setRunning(false);
    const attempt = () => {
      if (busyRef.current) { window.setTimeout(attempt, 20); return; }
      send({ type: "stop", inputs: inputsRef.current });
    };
    attempt();
  }, [send]);

  const clearLogs = useCallback(() => setLogs([]), []);

  const status: SimStatus = !connected ? "offline" : compiling ? "compiling" : running ? "running" : lastError && !compiled ? "error" : compiled ? "ready" : "idle";

  return {
    connected, toolchain, sessionId, compiled, compiling, running, busy, status,
    board, inputs, logs, diagnostics, pinMap, entities, compiledTop, lastError, speed,
    cyclesPerTick, setCyclesPerTick, waves,
    compile, toggleSwitch, setButton, run, pause, step, reset, stop, clearLogs,
  };
}

export type Simulator = ReturnType<typeof useSimulator>;
