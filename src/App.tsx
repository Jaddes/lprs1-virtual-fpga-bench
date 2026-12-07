import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise, BracketsCurly, CaretRight, Circuitry, Clock, FileArrowUp,
  Pause, Play, Pulse, SlidersHorizontal, Stop, TerminalWindow,
} from "@phosphor-icons/react";
import { VirtualBoard } from "./VirtualBoard";
import { Waveform } from "./Waveform";
import type { BoardState, InputState, ProjectFile, ServerMessage, WaveSignal } from "./types";
import { DEMO_QSF, DEMO_VHDL } from "./demo";

const emptyBoard: BoardState = {
  leds: Array(8).fill(false), matrix: Array.from({ length: 8 }, () => Array(8).fill("#26352f")),
  sevenSegment: Array.from({ length: 4 }, () => Array(8).fill(false)),
  traffic: { red: false, yellow: false, green: false }, raw: {}, cycle: 0, timeNs: 0,
};

const initialInputs: InputState = {
  switches: Array(8).fill(false),
  buttons: { up: false, down: false, left: false, right: false, center: false, reset: false },
};

export function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [compiled, setCompiled] = useState(false);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<ProjectFile[]>([{ name: "lprs1_demo.vhd", content: DEMO_VHDL }, { name: "lprs1_demo.qsf", content: DEMO_QSF }]);
  const [activeFile, setActiveFile] = useState(0);
  const [top, setTop] = useState("lprs1_demo");
  const [clockNs, setClockNs] = useState(83.333);
  const [displayMode, setDisplayMode] = useState<"matrix" | "seven">("matrix");
  const [inputs, setInputs] = useState<InputState>(initialInputs);
  const [board, setBoard] = useState<BoardState>(emptyBoard);
  const [waveforms, setWaveforms] = useState<WaveSignal[]>([]);
  const [logs, setLogs] = useState<string[]>(["LPRS1 bench spreman. Učitaj projekat ili pokreni demo."]);
  const [tab, setTab] = useState<"code" | "wave" | "console">("code");
  const [toolchain, setToolchain] = useState("GHDL: povezivanje…");

  const send = useCallback((payload: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(payload));
  }, []);

  useEffect(() => {
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${protocol}://${location.host}/ws`);
    wsRef.current = socket;
    socket.onopen = () => { setConnected(true); socket.send(JSON.stringify({ type: "health" })); };
    socket.onclose = () => { setConnected(false); setRunning(false); };
    socket.onmessage = (event) => {
      const msg: ServerMessage = JSON.parse(event.data);
      if (msg.type === "health" && msg.toolchain) setToolchain(`${msg.toolchain.version} · lokalni proces`);
      if (msg.logs?.length) setLogs((old) => [...old, ...msg.logs!].slice(-120));
      if (msg.errors?.length) { setLogs((old) => [...old, ...msg.errors!].slice(-120)); setTab("console"); }
      if (msg.type === "compiled") setCompiled(Boolean(msg.ok));
      if (msg.board) setBoard(msg.board);
      if (msg.waveforms) setWaveforms(msg.waveforms);
      if (["compiled", "state", "error"].includes(msg.type)) setBusy(false);
    };
    return () => socket.close();
  }, []);

  useEffect(() => {
    if (!running || !compiled || busy) return;
    const timer = window.setTimeout(() => {
      setBusy(true);
      send({ type: "run", cycles: 6, inputs });
    }, 220);
    return () => clearTimeout(timer);
  }, [running, compiled, busy, inputs, send]);

  const compile = () => {
    setBusy(true); setLogs(["Analiza VHDL izvora i pin mape…"]);
    send({ type: "compile", files, top, clockPeriodNs: clockNs });
  };

  const applyInputs = (next: InputState) => {
    setInputs(next);
    if (compiled) { setBusy(true); send({ type: "input", inputs: next }); }
  };

  const setSwitch = (index: number) => applyInputs({ ...inputs, switches: inputs.switches.map((v, i) => i === index ? !v : v) });
  const setButton = (name: string, pressed: boolean) => applyInputs({ ...inputs, buttons: { ...inputs.buttons, [name]: pressed } });

  const onFiles = async (list: FileList | null) => {
    if (!list) return;
    const loaded = await Promise.all(Array.from(list).map(async (file) => ({ name: file.name, content: await file.text() })));
    setFiles(loaded); setActiveFile(0);
    const qpf = loaded.find((f) => f.name.endsWith(".qpf"));
    const vhd = loaded.find((f) => f.name.endsWith(".vhd") || f.name.endsWith(".vhdl"));
    if (qpf) setTop(qpf.content.match(/PROJECT_REVISION\s*=\s*"?([^"\r\n]+)/i)?.[1]?.trim() || top);
    else if (vhd) setTop(vhd.content.match(/entity\s+(\w+)\s+is/i)?.[1] || top);
    setCompiled(false); setLogs([`Učitano ${loaded.length} fajlova.`]);
  };

  const updateCode = (content: string) => setFiles(files.map((f, i) => i === activeFile ? { ...f, content } : f));
  const source = files[activeFile]?.content ?? "";
  const statusText = useMemo(() => busy ? "SIMULACIJA" : running ? "RUNNING" : compiled ? "PAUSED" : "NOT LOADED", [busy, running, compiled]);

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand"><Circuitry weight="fill" /><div><b>LPRS1</b><span>VIRTUAL FPGA BENCH</span></div></div>
        <div className="project-meta"><span>PROJECT</span><strong>{top}</strong><em className={connected ? "online" : ""}>{connected ? "BACKEND ONLINE" : "BACKEND OFFLINE"}</em></div>
        <div className="header-actions">
          <label className="upload"><FileArrowUp /> UČITAJ PROJEKAT<input type="file" multiple accept=".vhd,.vhdl,.qsf,.qpf,.sdc" onChange={(e) => onFiles(e.target.files)} /></label>
          <button className="compile" onClick={compile} disabled={!connected || busy}><BracketsCurly /> COMPILE & LOAD</button>
        </div>
      </header>

      <section className="toolbar">
        <div className="transport">
          <button onClick={() => setRunning(true)} disabled={!compiled}><Play weight="fill" /></button>
          <button onClick={() => setRunning(false)}><Pause weight="fill" /></button>
          <button onClick={() => { setRunning(false); send({ type: "stop" }); }}><Stop weight="fill" /></button>
          <button onClick={() => { setBusy(true); send({ type: "step", cycles: 1, inputs }); }} disabled={!compiled}><CaretRight weight="bold" /></button>
          <button onClick={() => { setRunning(false); setBusy(true); send({ type: "reset", inputs }); }} disabled={!compiled}><ArrowClockwise /></button>
        </div>
        <div className="status-chip"><Pulse /><span>{statusText}</span><b>{board.cycle} cikl.</b><b>{board.timeNs.toFixed(1)} ns</b></div>
        <label className="clock-setting"><Clock /> period<input type="number" min="1" step="0.001" value={clockNs} onChange={(e) => setClockNs(Number(e.target.value))} />ns</label>
        <div className="mode-switch"><SlidersHorizontal /><button className={displayMode === "matrix" ? "active" : ""} onClick={() => setDisplayMode("matrix")}>MATRIX</button><button className={displayMode === "seven" ? "active" : ""} onClick={() => setDisplayMode("seven")}>7-SEG</button></div>
        <span className="toolchain">{toolchain}</span>
      </section>

      <div className="workspace">
        <div className="bench-pane">
          <VirtualBoard board={board} inputs={inputs} setSwitch={setSwitch} setButton={setButton} displayMode={displayMode} />
          <div className="pin-strip"><b>PIN MAP</b><span>CLK H6</span><span>RST F1</span><span>SW K1…M3</span><span>LED D8…A8</span><span>MUX BANK 5</span></div>
        </div>

        <aside className="workbench-pane">
          <nav className="tabs">
            <button className={tab === "code" ? "active" : ""} onClick={() => setTab("code")}><BracketsCurly /> SOURCE</button>
            <button className={tab === "wave" ? "active" : ""} onClick={() => setTab("wave")}><Pulse /> WAVEFORM</button>
            <button className={tab === "console" ? "active" : ""} onClick={() => setTab("console")}><TerminalWindow /> CONSOLE</button>
          </nav>
          {tab === "code" && <div className="code-pane">
            <div className="file-tabs">{files.map((file, i) => <button key={file.name} className={i === activeFile ? "active" : ""} onClick={() => setActiveFile(i)}>{file.name}</button>)}</div>
            <textarea spellCheck={false} value={source} onChange={(e) => updateCode(e.target.value)} aria-label="VHDL source editor" />
          </div>}
          {tab === "wave" && <div className="wave-pane"><Waveform signals={waveforms} />{!waveforms.length && <p>Pokreni ili izvrši jedan takt da bi se prikazali signali.</p>}</div>}
          {tab === "console" && <div className="console-pane">{logs.map((line, i) => <div key={`${i}-${line}`} className={/error|failed/i.test(line) ? "error" : /warning/i.test(line) ? "warning" : ""}><span>{String(i + 1).padStart(2, "0")}</span>{line}</div>)}</div>}
        </aside>
      </div>
    </main>
  );
}
