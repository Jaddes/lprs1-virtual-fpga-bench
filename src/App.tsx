import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  ArrowClockwise, BracketsCurly, CaretRight, Circuitry, Code, Columns, Cpu, FastForward,
  GearSix, Pause, Play, Pulse, SquaresFour, Stop, TerminalWindow, Tag, WaveSine, X,
} from "@phosphor-icons/react";
import { Board } from "./board/Board";
import { LogicAnalyzer } from "./wave/LogicAnalyzer";
import { SourceEditor } from "./panels/SourceEditor";
import { ConsolePanel, PinMapPanel, ProjectPanel } from "./panels/Panels";
import { useSimulator } from "./useSimulator";
import { EXAMPLES, detectProject, type Example } from "./examples";
import { formatTime } from "./wave/store";
import { SPEEDS } from "./fast/protocol";
import type { ButtonName, Diagnostic, ProjectFile } from "./types";

type Mode = "balanced" | "board" | "wave" | "code";
type Tab = "source" | "console" | "project" | "pins";
type Sizes = { right: number; bottom: number };

const DEFAULT_SIZES: Record<Mode, Sizes> = {
  balanced: { right: 0.36, bottom: 0.34 },
  board: { right: 0, bottom: 0 },
  wave: { right: 0, bottom: 0.68 },
  code: { right: 0.6, bottom: 0 },
};
const MIN = { board: 380, right: 340, top: 230, bottom: 170 };
const SKIP_DIRS = /(^|\/)(db|incremental_db|output_files|simulation|greybox_tmp|qar|\.qsys_edit|work)\//i;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch { return fallback; }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota or private mode */ }
}

const MODES: Array<{ id: Mode; label: string; icon: ReactNode; title: string }> = [
  { id: "balanced", label: "Balanced", icon: <SquaresFour />, title: "Ploča, kod i analyzer zajedno" },
  { id: "board", label: "Board", icon: <Cpu />, title: "Ploča maksimalno velika" },
  { id: "wave", label: "Waveform", icon: <WaveSine />, title: "Logic analyzer maksimalno velik" },
  { id: "code", label: "Code", icon: <Code />, title: "Editor i konzola" },
];

export function App() {
  const sim = useSimulator();
  const stored = useMemo(() => load("lprs1.project", { files: EXAMPLES[0].files, top: EXAMPLES[0].top, clockNs: 83.333, activeFile: 0 }), []);
  const [files, setFiles] = useState<ProjectFile[]>(stored.files);
  const [activeFile, setActiveFile] = useState(Math.min(stored.activeFile, stored.files.length - 1));
  const [top, setTop] = useState(stored.top);
  const [clockNs, setClockNs] = useState(stored.clockNs);
  const [compiledSnapshot, setCompiledSnapshot] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("source");
  const [mode, setMode] = useState<Mode>(() => load("lprs1.layout", { mode: "balanced" as Mode }).mode);
  const [sizes, setSizes] = useState<Record<Mode, Sizes>>(() => load("lprs1.layout.sizes", DEFAULT_SIZES));
  const [showPins, setShowPins] = useState(false);
  const [goto, setGoto] = useState<{ line: number; column: number | null; nonce: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const topRowRef = useRef<HTMLDivElement>(null);
  const [workspaceSize, setWorkspaceSize] = useState({ w: 1200, h: 700 });

  useEffect(() => { save("lprs1.project", { files, top, clockNs, activeFile }); }, [files, top, clockNs, activeFile]);
  useEffect(() => { save("lprs1.layout", { mode }); }, [mode]);
  useEffect(() => { save("lprs1.layout.sizes", sizes); }, [sizes]);

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWorkspaceSize({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const snapshot = useMemo(() => JSON.stringify([files, top, clockNs]), [files, top, clockNs]);
  const dirty = compiledSnapshot !== null && compiledSnapshot !== snapshot;

  // ------------------------------------------------------------------ project actions
  const compile = useCallback(() => {
    setCompiledSnapshot(snapshot);
    sim.compile(files, top, clockNs);
  }, [sim, files, top, clockNs, snapshot]);

  useEffect(() => {
    if (sim.compiledTop && sim.compiledTop !== top) setTop(sim.compiledTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim.compiledTop]);

  useEffect(() => {
    if (!sim.compiling && sim.diagnostics.some((d) => d.severity === "error")) setTab("console");
  }, [sim.compiling, sim.diagnostics]);

  const loadFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    const picked = Array.from(list).filter((file) => {
      const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      return /\.(vhdl?|qsf|qpf|sdc)$/i.test(file.name) && !SKIP_DIRS.test(path);
    });
    if (!picked.length) {
      sim.clearLogs();
      return;
    }
    const paths = picked.map((file) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name);
    const rootPrefix = paths.every((p) => p.includes("/")) ? `${paths[0].split("/")[0]}/` : "";
    const loaded = await Promise.all(picked.map(async (file, i) => ({ name: paths[i].startsWith(rootPrefix) ? paths[i].slice(rootPrefix.length) : paths[i], content: await file.text() })));
    loaded.sort((a, b) => Number(/\.(qsf|qpf|sdc)$/i.test(a.name)) - Number(/\.(qsf|qpf|sdc)$/i.test(b.name)) || a.name.localeCompare(b.name));
    applyProject(loaded);
  };

  const applyProject = (loaded: ProjectFile[], forcedTop?: string) => {
    const detected = detectProject(loaded);
    setFiles(loaded);
    setActiveFile(Math.max(0, loaded.findIndex((f) => /\.vhdl?$/i.test(f.name) && f.content.match(new RegExp(`entity\\s+${forcedTop ?? detected.top}\\s+is`, "i")))));
    setTop(forcedTop ?? detected.top ?? top);
    if (detected.clockNs) setClockNs(detected.clockNs);
    setCompiledSnapshot(null);
    setTab("source");
  };

  const loadExample = (example: Example) => applyProject(example.files.map((f) => ({ ...f })), example.top);

  const updateFile = (content: string) => setFiles((old) => old.map((f, i) => (i === activeFile ? { ...f, content } : f)));

  const openDiagnostic = (d: Diagnostic) => {
    const index = files.findIndex((f) => f.name === d.file || f.name.endsWith(`/${d.file}`) || d.file.endsWith(f.name));
    if (index < 0 || !d.line) return;
    setActiveFile(index);
    if (mode === "board" || mode === "wave") setMode("balanced");
    setTab("source");
    setGoto({ line: d.line, column: d.column, nonce: Date.now() });
  };

  // ------------------------------------------------------------------ layout
  const current = sizes[mode];
  const rightVisible = mode === "balanced" || mode === "code";
  const bottomVisible = mode === "balanced" || mode === "wave";
  const rightPx = rightVisible ? Math.min(workspaceSize.w - MIN.board, Math.max(MIN.right, current.right * workspaceSize.w)) : 0;
  const bottomPx = bottomVisible ? Math.min(workspaceSize.h - MIN.top, Math.max(MIN.bottom, current.bottom * workspaceSize.h)) : 0;

  const startDrag = (axis: "right" | "bottom") => (event: ReactPointerEvent) => {
    event.preventDefault();
    const el = workspaceRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const move = (e: PointerEvent) => {
      setSizes((s) => {
        const value = axis === "right" ? (rect.right - e.clientX) / rect.width : (rect.bottom - e.clientY) / rect.height;
        return { ...s, [mode]: { ...s[mode], [axis]: Math.min(0.85, Math.max(0.1, value)) } };
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const keyResize = (axis: "right" | "bottom") => (event: ReactKeyboardEvent) => {
    const grow = axis === "right" ? event.key === "ArrowLeft" : event.key === "ArrowUp";
    const shrink = axis === "right" ? event.key === "ArrowRight" : event.key === "ArrowDown";
    if (!grow && !shrink) return;
    event.preventDefault();
    setSizes((s) => ({ ...s, [mode]: { ...s[mode], [axis]: Math.min(0.85, Math.max(0.1, s[mode][axis] + (grow ? 0.02 : -0.02))) } }));
  };
  const resetLayout = () => {
    setSizes(DEFAULT_SIZES);
    setMode("balanced");
  };

  // ------------------------------------------------------------------ keyboard
  useEffect(() => {
    const keyButtons: Record<string, ButtonName> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "center" };
    const isField = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    const inBoard = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(".board-pane"));
    const down = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); compile(); return; }
      if (event.key === "F5") { event.preventDefault(); compile(); return; }
      if (isField(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === " " && !(event.target instanceof HTMLButtonElement) && !(event.target instanceof SVGElement)) {
        event.preventDefault();
        if (sim.running) sim.pause(); else sim.run();
        return;
      }
      if (event.key === "." ) { sim.step(1); return; }
      if (/^[0-7]$/.test(event.key)) { sim.toggleSwitch(Number(event.key)); return; }
      if (inBoard(event.target) && keyButtons[event.key] && !(event.target instanceof SVGElement && event.key === "Enter")) {
        event.preventDefault();
        if (!event.repeat) sim.setButton(keyButtons[event.key], true);
      }
      if (event.key === "r" || event.key === "R") { if (!event.repeat) sim.setButton("reset", true); }
    };
    const up = (event: KeyboardEvent) => {
      if (keyButtons[event.key]) sim.setButton(keyButtons[event.key], false);
      if (event.key === "r" || event.key === "R") sim.setButton("reset", false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, [sim, compile]);

  // ------------------------------------------------------------------ render helpers
  const statusLabel = {
    offline: "Backend nije povezan",
    idle: "Nije kompajlirano",
    compiling: "Kompajliram…",
    ready: "Spremno",
    running: "Radi",
    error: "Greška",
  }[sim.status];
  const errorCount = sim.diagnostics.filter((d) => d.severity === "error").length;
  const muxText = sim.board.mux.select === null ? "Multipleks: linije nisu definisane"
    : sim.board.mux.select === 3 ? `7-seg aktivan · cifra ${(sim.board.mux.row ?? 0) & 3}`
      : `Matrica · red ${sim.board.mux.row} · kanal ${["R", "G", "B"][sim.board.mux.select]}`;
  const file = files[activeFile];
  const fileDiagnostics = sim.diagnostics.filter((d) => file && (d.file === file.name || file.name.endsWith(`/${d.file}`) || d.file.endsWith(file.name)));

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand" title="LPRS1 Virtual FPGA Bench">
          <Circuitry weight="duotone" />
          <span>LPRS1 <b>Virtual Bench</b></span>
        </div>
        <div className="project-chip" title={files.map((f) => f.name).join("\n")}>
          <span className="label">Projekat</span>
          <b>{top || "bez naziva"}</b>
          <span className="meta">{files.length} fajl{files.length === 1 ? "" : "ova"}</span>
        </div>
        <div className={`status-pill ${sim.status}`} role="status">
          <i />
          <span>{statusLabel}</span>
          <em>{sim.engine === "fast" ? "Brzi engine" : sim.connected ? sim.toolchain.replace(/\s*\(.*$/, "") || "GHDL" : "pokreće se…"}</em>
        </div>

        <div className="transport" role="toolbar" aria-label="Kontrola simulacije">
          <button className={`btn primary ${dirty ? "dirty" : ""}`} onClick={compile} disabled={!sim.connected || sim.compiling} title="Kompajliraj i učitaj (Ctrl+Enter)">
            <BracketsCurly /> {sim.compiling ? "Kompajliram…" : dirty ? "Kompajliraj izmene" : "Compile"}
          </button>
          <span className="divider" />
          {sim.running ? (
            <button className="btn" onClick={sim.pause} title="Pauza (razmak)"><Pause weight="fill" /> Pause</button>
          ) : (
            <button className="btn" onClick={sim.run} disabled={!sim.compiled} title="Pokreni (razmak)"><Play weight="fill" /> Run</button>
          )}
          <button className="icon-btn lg" onClick={() => sim.step(1)} disabled={!sim.compiled || sim.running} title="Jedan takt (.)" aria-label="Jedan takt"><CaretRight weight="bold" /></button>
          <button className="icon-btn lg" onClick={() => sim.step(100)} disabled={!sim.compiled || sim.running} title="100 taktova" aria-label="100 taktova"><FastForward weight="fill" /></button>
          <button className="icon-btn lg" onClick={sim.reset} disabled={!sim.compiled} title="Reset taster 2 takta" aria-label="Reset"><ArrowClockwise /></button>
          <button className="icon-btn lg" onClick={sim.stop} disabled={!sim.compiled} title="Stop: vrati simulaciju na t = 0" aria-label="Stop"><Stop weight="fill" /></button>
          {sim.engine === "fast" && (
            <select className="speed-select" value={sim.speedRatio} onChange={(e) => sim.setSpeedRatio(Number(e.target.value))} aria-label="Brzina simulacije" title="Brzina u odnosu na stvarni 12 MHz takt ploče">
              {SPEEDS.map((s) => <option key={s.ratio} value={s.ratio}>{s.label}</option>)}
            </select>
          )}
          <div className="counters" aria-live="off">
            <span><small>Takt</small><b>{sim.clock.cycle.toLocaleString("en-US")}</b></span>
            <span><small>Vreme</small><b>{formatTime(Math.round(sim.clock.timeNs * 1e6), 3)}</b></span>
            {sim.running && (
              <span title={`${Math.round(sim.speed.cyclesPerSecond).toLocaleString("en-US")} taktova u sekundi${sim.engine === "fast" ? " (procenat stvarnog 12 MHz takta)" : ""}`}>
                <small>{sim.engine === "fast" ? "Realno vreme" : "Brzina"}</small>
                <b className={sim.engine === "fast" && sim.speedRatio === 1 && sim.speed.realTime < 0.95 ? "warn" : ""}>
                  {sim.engine === "fast" ? `${Math.round(sim.speed.realTime * 100)}%` : `${Math.round(sim.speed.cyclesPerSecond).toLocaleString("en-US")}/s`}
                </b>
              </span>
            )}
          </div>
        </div>

        <div className="modes" role="tablist" aria-label="Fokus radnog prostora">
          {MODES.map((m) => (
            <button key={m.id} role="tab" aria-label={`${m.label} focus`} aria-selected={mode === m.id} className={mode === m.id ? "on" : ""} onClick={() => setMode(m.id)} title={m.title}>
              {m.icon}<span>{m.label}</span>
            </button>
          ))}
          <button className="icon-btn" onClick={resetLayout} title="Reset layout" aria-label="Reset layout"><Columns /></button>
          <button className="icon-btn" onClick={() => { setTab("project"); if (!rightVisible) setMode("balanced"); }} title="Podešavanja projekta i simulacije" aria-label="Podešavanja"><GearSix /></button>
        </div>
      </header>

      {sim.lastError && (
        <div className="banner error" role="alert">
          <span>{sim.lastError}</span>
          {errorCount > 0 && <button className="link-btn" onClick={() => { setTab("console"); if (!rightVisible) setMode("balanced"); }}>Prikaži greške</button>}
          {sim.compiled && <button className="link-btn" onClick={sim.stop}>Restartuj simulaciju</button>}
        </div>
      )}
      {!sim.connected && (
        <div className="banner warn" role="alert"><span>Nema veze sa backendom (FastAPI + GHDL na portu 8000). Pokušavam ponovo…</span></div>
      )}

      <div className="workspace" ref={workspaceRef} style={{ gridTemplateRows: bottomVisible ? `1fr 6px ${bottomPx}px` : "1fr" }}>
        <div className="top-row" ref={topRowRef} style={{ gridTemplateColumns: rightVisible ? `1fr 6px ${rightPx}px` : "1fr" }}>
          <section className="board-pane" aria-label="Virtuelna ploča">
            <div className="pane-head">
              <h2>LPRS1 MAX1000 Shield v1.0</h2>
              <span className="mux">{muxText}</span>
              <button className={`chip-toggle ${showPins ? "on" : ""}`} onClick={() => setShowPins((s) => !s)} aria-pressed={showPins}><Tag /> Pinovi</button>
            </div>
            <Board board={sim.board} inputs={sim.inputs} onToggleSwitch={sim.toggleSwitch} onButton={sim.setButton} showPins={showPins} />
            <div className="pane-foot">
              <span>Prekidači <kbd>0</kbd>–<kbd>7</kbd></span>
              <span>Tasteri: drži mišem, strelice i <kbd>Enter</kbd> na ploči, <kbd>R</kbd> reset</span>
              <span>Run/Pause <kbd>Space</kbd>, korak <kbd>.</kbd></span>
            </div>
          </section>

          {rightVisible && (
            <>
              <div className="splitter v" role="separator" aria-orientation="vertical" aria-label="Širina desnog panela" tabIndex={0}
                onPointerDown={startDrag("right")} onKeyDown={keyResize("right")} onDoubleClick={() => setSizes((s) => ({ ...s, [mode]: DEFAULT_SIZES[mode] }))} />
              <aside className="side-pane">
                <nav className="tabs" role="tablist">
                  <button role="tab" aria-selected={tab === "source"} className={tab === "source" ? "on" : ""} onClick={() => setTab("source")}><BracketsCurly /> Source</button>
                  <button role="tab" aria-selected={tab === "console"} className={tab === "console" ? "on" : ""} onClick={() => setTab("console")}>
                    <TerminalWindow /> Console {errorCount > 0 && <b className="badge">{errorCount}</b>}
                  </button>
                  <button role="tab" aria-selected={tab === "project"} className={tab === "project" ? "on" : ""} onClick={() => setTab("project")}><GearSix /> Project</button>
                  <button role="tab" aria-selected={tab === "pins"} className={tab === "pins" ? "on" : ""} onClick={() => setTab("pins")}><Pulse /> Pin Map</button>
                </nav>
                {tab === "source" && (
                  <div className="source-panel">
                    <div className="file-tabs" role="tablist" aria-label="Otvoreni fajlovi">
                      {files.map((f, i) => (
                        <button key={f.name} role="tab" aria-selected={i === activeFile} className={i === activeFile ? "on" : ""} onClick={() => setActiveFile(i)} title={f.name}>
                          {f.name.split("/").pop()}
                          {sim.diagnostics.some((d) => d.severity === "error" && (d.file === f.name || d.file.endsWith(f.name))) && <i className="err-dot" aria-label="ima grešku" />}
                        </button>
                      ))}
                    </div>
                    {file ? (
                      <SourceEditor value={file.content} onChange={updateFile} diagnostics={fileDiagnostics} goto={goto} language={/\.vhdl?$/i.test(file.name) ? "vhdl" : "text"} />
                    ) : <p className="empty">Projekat nema fajlova. Otvori folder ili izaberi primer u kartici Project.</p>}
                    <div className="editor-status">
                      <span>{file?.name}</span>
                      <span>{dirty ? "Izmene nisu kompajlirane" : sim.compiled ? "Kompajlirano" : ""}</span>
                    </div>
                  </div>
                )}
                {tab === "console" && <ConsolePanel logs={sim.logs} diagnostics={sim.diagnostics} onOpen={openDiagnostic} onClear={sim.clearLogs} />}
                {tab === "project" && (
                  <ProjectPanel files={files} activeFile={activeFile} onSelectFile={(i) => { setActiveFile(i); setTab("source"); }}
                    onRemoveFile={(i) => { setFiles((old) => old.filter((_, k) => k !== i)); setActiveFile(0); }}
                    onLoadFiles={loadFiles} onLoadExample={loadExample}
                    onNewFile={() => {
                      const name = `novi_${files.length + 1}.vhd`;
                      setFiles((old) => [...old, { name, content: "library ieee;\nuse ieee.std_logic_1164.all;\n\nentity novi is\n  port (\n    i_sw  : in  std_logic_vector(7 downto 0);\n    o_led : out std_logic_vector(7 downto 0)\n  );\nend entity;\n\narchitecture rtl of novi is\nbegin\n  o_led <= i_sw;\nend architecture;\n" }]);
                      setActiveFile(files.length);
                      setTab("source");
                    }}
                    top={top} setTop={setTop} entities={sim.entities} clockNs={clockNs} setClockNs={setClockNs}
                    cyclesPerTick={sim.cyclesPerTick} setCyclesPerTick={sim.setCyclesPerTick}
                    engine={sim.engine} enginePref={sim.enginePref} setEngine={sim.setEngine} fastInfo={sim.fastModel?.info ?? null} compiled={sim.compiled} />
                )}
                {tab === "pins" && <PinMapPanel pinMap={sim.pinMap} board={sim.board} inputs={sim.inputs} compiled={sim.compiled} />}
              </aside>
            </>
          )}
        </div>

        {bottomVisible && (
          <>
            <div className="splitter h" role="separator" aria-orientation="horizontal" aria-label="Visina logic analyzera" tabIndex={0}
              onPointerDown={startDrag("bottom")} onKeyDown={keyResize("bottom")} onDoubleClick={() => setSizes((s) => ({ ...s, [mode]: DEFAULT_SIZES[mode] }))} />
            <LogicAnalyzer store={sim.waves} sessionId={sim.sessionId} running={sim.running} engine={sim.engine} fastInputLog={sim.fastInputLog} top={sim.compiledTop} />
          </>
        )}
      </div>
      {mode !== "balanced" && (
        <button className="mode-exit" onClick={() => setMode("balanced")}><X /> Izađi iz fokusa</button>
      )}
    </div>
  );
}
