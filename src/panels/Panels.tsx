import { useEffect, useMemo, useState } from "react";
import { Copy, FileCode, FolderOpen, FilePlus, Trash, WarningCircle, XCircle, Info, Broom } from "@phosphor-icons/react";
import type { BoardState, Diagnostic, Engine, FastPayload, InputState, LogLine, PinRow, ProjectFile } from "../types";
import { EXAMPLES, type Example } from "../examples";

// ------------------------------------------------------------------ console

export function ConsolePanel({ logs, diagnostics, onOpen, onClear }: {
  logs: LogLine[];
  diagnostics: Diagnostic[];
  onOpen: (d: Diagnostic) => void;
  onClear: () => void;
}) {
  const [filter, setFilter] = useState<"all" | "problems">("all");
  const shown = filter === "all" ? logs : logs.filter((l) => l.level === "error" || l.level === "warning");
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;
  const copy = () => navigator.clipboard?.writeText(logs.map((l) => l.text).join("\n"));
  return (
    <div className="console-panel">
      <div className="panel-toolbar">
        <div className="segmented" role="tablist" aria-label="Filter konzole">
          <button role="tab" aria-selected={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>Sve poruke</button>
          <button role="tab" aria-selected={filter === "problems"} className={filter === "problems" ? "on" : ""} onClick={() => setFilter("problems")}>Samo problemi</button>
        </div>
        <span className="counts">
          <span className={errors ? "err" : ""}><XCircle /> {errors}</span>
          <span className={warnings ? "warn" : ""}><WarningCircle /> {warnings}</span>
        </span>
        <button className="icon-btn" onClick={copy} title="Kopiraj konzolu" aria-label="Kopiraj konzolu"><Copy /></button>
        <button className="icon-btn" onClick={onClear} title="Obriši konzolu" aria-label="Obriši konzolu"><Broom /></button>
      </div>
      {diagnostics.length > 0 && (
        <ul className="diagnostics" aria-label="Greške kompajlera">
          {diagnostics.map((d, i) => (
            <li key={i}>
              <button className={`diag ${d.severity}`} onClick={() => onOpen(d)} disabled={!d.file}>
                {d.severity === "error" ? <XCircle weight="fill" /> : d.severity === "warning" ? <WarningCircle weight="fill" /> : <Info />}
                <span className="loc">{d.file ? `${d.file}${d.line ? `:${d.line}` : ""}${d.column ? `:${d.column}` : ""}` : "GHDL"}</span>
                <span className="msg">{d.message}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="log" role="log" aria-live="polite">
        {shown.map((l, i) => (
          <div key={l.id} className={`log-line ${l.level}`}><span className="n">{i + 1}</span><span>{l.text}</span></div>
        ))}
        {!shown.length && <p className="empty">Nema poruka.</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ project

export function ProjectPanel(props: {
  files: ProjectFile[];
  activeFile: number;
  onSelectFile: (index: number) => void;
  onRemoveFile: (index: number) => void;
  onLoadFiles: (files: FileList | null) => void;
  onLoadExample: (example: Example) => void;
  onNewFile: () => void;
  top: string;
  setTop: (top: string) => void;
  entities: string[];
  clockNs: number;
  setClockNs: (n: number) => void;
  cyclesPerTick: number;
  setCyclesPerTick: (n: number) => void;
  engine: Engine;
  enginePref: Engine;
  setEngine: (engine: Engine) => void;
  fastInfo: FastPayload["info"] | null;
  compiled: boolean;
}) {
  const localEntities = useMemo(() => {
    const names = new Set(props.entities);
    props.files.forEach((f) => { for (const m of f.content.matchAll(/\bentity\s+(\w+)\s+is\b/gi)) names.add(m[1]); });
    return [...names];
  }, [props.files, props.entities]);
  const freq = props.clockNs > 0 ? 1000 / props.clockNs : 0;
  return (
    <div className="project-panel">
      <section>
        <h3>Fajlovi projekta</h3>
        <div className="button-row">
          <label className="text-btn"><FolderOpen /> Otvori folder
            {/* @ts-expect-error webkitdirectory is a non-standard but widely supported attribute */}
            <input type="file" webkitdirectory="" directory="" multiple onChange={(e) => { props.onLoadFiles(e.target.files); e.target.value = ""; }} />
          </label>
          <label className="text-btn"><FileCode /> Otvori fajlove
            <input type="file" multiple accept=".vhd,.vhdl,.qsf,.qpf,.sdc" onChange={(e) => { props.onLoadFiles(e.target.files); e.target.value = ""; }} />
          </label>
          <button className="text-btn" onClick={props.onNewFile}><FilePlus /> Novi VHDL</button>
        </div>
        <ul className="file-list">
          {props.files.map((f, i) => (
            <li key={f.name} className={i === props.activeFile ? "on" : ""}>
              <button className="file" onClick={() => props.onSelectFile(i)}>
                <span className={`ext ${f.name.split(".").pop()?.toLowerCase()}`}>{f.name.split(".").pop()}</span>
                <span className="fname">{f.name}</span>
                <span className="lines">{f.content.split("\n").length} lin.</span>
              </button>
              <button className="icon-btn" onClick={() => props.onRemoveFile(i)} aria-label={`Ukloni ${f.name}`} title="Ukloni iz projekta"><Trash /></button>
            </li>
          ))}
        </ul>
        <p className="hint">Folder Quartus projekta: učitavaju se samo .vhd, .vhdl, .qsf, .qpf i .sdc; db/, output_files/ i slični folderi se preskaču.</p>
      </section>
      <section>
        <h3>Simulacija</h3>
        <div className="form-grid">
          <label htmlFor="top">Top-level entitet</label>
          <select id="top" value={props.top} onChange={(e) => props.setTop(e.target.value)}>
            {!localEntities.includes(props.top) && <option value={props.top}>{props.top || "—"}</option>}
            {localEntities.map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
          <label htmlFor="period">Period takta</label>
          <div className="with-unit">
            <input id="period" type="number" min="0.001" step="0.001" value={props.clockNs} onChange={(e) => props.setClockNs(Number(e.target.value))} />
            <span>ns · {freq >= 1 ? `${freq.toFixed(3)} MHz` : `${(freq * 1000).toFixed(3)} kHz`}</span>
          </div>
          <span className="label">Engine</span>
          <div className="engine-choice" role="radiogroup" aria-label="Engine simulacije">
            <label className={props.enginePref === "fast" ? "on" : ""}>
              <input type="radio" name="engine" checked={props.enginePref === "fast"} onChange={() => props.setEngine("fast")} />
              <b>Brzi (realno vreme)</b>
              <span>GHDL sintetiše dizajn, netlista radi u browseru na 12 MHz. Ponaša se kao FPGA.</span>
            </label>
            <label className={props.enginePref === "ghdl" ? "on" : ""}>
              <input type="radio" name="engine" checked={props.enginePref === "ghdl"} onChange={() => props.setEngine("ghdl")} />
              <b>GHDL (precizna VHDL simulacija)</b>
              <span>Događajna VHDL semantika i kompletan VCD. Sporije; za velike delitelje smanji brojač.</span>
            </label>
          </div>
          {props.compiled && props.enginePref === "fast" && props.engine !== "fast" && (
            <p className="hint warn span2">Brzi engine nije dostupan za ovaj dizajn (razlog je u konzoli), pa se koristi GHDL.</p>
          )}
          {props.compiled && props.engine === "fast" && props.fastInfo && (
            <p className="hint span2">Sintetisano: {props.fastInfo.registers} bitova registara, {props.fastInfo.combNodes} kombinacionih čvorova{props.fastInfo.fastPath ? "" : ", izvedeni taktovi"}.</p>
          )}
          {props.engine === "ghdl" && (
            <>
              <label htmlFor="speed">Brzina u Run režimu</label>
              <div className="with-unit">
                <select id="speed" value={props.cyclesPerTick} onChange={(e) => props.setCyclesPerTick(Number(e.target.value))}>
                  {[1, 4, 16, 64, 256, 1024, 4096, 16384, 65536].map((n) => <option key={n} value={n}>{n.toLocaleString("en-US")} taktova po koraku</option>)}
                </select>
              </div>
            </>
          )}
        </div>
        <p className="hint">Period se čuva uz projekat i primenjuje se pri sledećem kompajliranju. Podrazumevano 83,333 ns = 12 MHz oscilator MAX1000.</p>
      </section>
      <section>
        <h3>Primeri</h3>
        <ul className="examples">
          {EXAMPLES.map((ex) => (
            <li key={ex.id}>
              <button onClick={() => props.onLoadExample(ex)}>
                <b>{ex.title}</b>
                <span>{ex.description}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ pin map

type ProfileRow = { pin: string; endpoint: string; label: string };

export function PinMapPanel({ pinMap, board, inputs, compiled }: { pinMap: PinRow[]; board: BoardState; inputs: InputState; compiled: boolean }) {
  const [profile, setProfile] = useState<ProfileRow[]>([]);
  useEffect(() => {
    fetch("/api/profile").then((r) => (r.ok ? r.json() : [])).then(setProfile).catch(() => setProfile([]));
  }, []);
  const portsByPin = useMemo(() => {
    const map = new Map<string, PinRow[]>();
    pinMap.forEach((row) => { if (row.pin) map.set(row.pin, [...(map.get(row.pin) ?? []), row]); });
    return map;
  }, [pinMap]);
  const unmapped = pinMap.filter((row) => !row.endpoint);

  const liveValue = (endpoint: string, direction: "in" | "out"): string => {
    if (direction === "out") return board.raw[endpoint] ?? (/o_mux|o_n_col/.test(endpoint) ? "1↑" : "—");
    const sw = endpoint.match(/^i_sw\[(\d)\]$/);
    if (sw) return inputs.switches[Number(sw[1])] ? "1" : "0";
    const buttons: Record<string, keyof InputState["buttons"]> = { i_pb_rst: "reset", i_pb_up: "up", i_pb_down: "down", i_pb_left: "left", i_pb_right: "right", i_pb_center: "center", i_user_btn: "user" };
    if (endpoint === "i_clk") return "takt";
    const b = buttons[endpoint];
    if (b) return endpoint === "i_user_btn" ? (inputs.buttons[b] ? "0" : "1") : inputs.buttons[b] ? "1" : "0";
    return "—";
  };

  return (
    <div className="pins-panel">
      <p className="hint">Mapiranje po fizičkim pinovima iz QSF-a (ili po imenima portova kada QSF ne postoji). Vrednosti su trenutno stanje GHDL simulacije; „1↑“ znači da linija nije vođena i pull-up je drži na 1.</p>
      <table className="pin-table">
        <thead>
          <tr><th>Pin</th><th>Komponenta</th><th>Port u dizajnu</th><th className="num">Vrednost</th></tr>
        </thead>
        <tbody>
          {profile.map((row) => {
            const ports = portsByPin.get(row.pin) ?? [];
            const direction = row.endpoint.startsWith("o_") ? "out" : "in";
            const value = compiled ? liveValue(row.endpoint, direction) : "—";
            return (
              <tr key={row.pin} className={ports.length ? "mapped" : "free"}>
                <td className="mono">{row.pin}</td>
                <td>{row.label}</td>
                <td className="mono">{ports.length ? ports.map((p) => p.port).join(", ") : <span className="muted">nepovezan</span>}</td>
                <td className={`mono num v${value}`}>{value}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {unmapped.length > 0 && (
        <>
          <h3>Portovi bez LPRS1 pina</h3>
          <ul className="unmapped">{unmapped.map((r) => <li key={r.port} className="mono">{r.port} <span className="muted">({r.direction}{r.pin ? `, pin ${r.pin} van profila` : ""})</span></li>)}</ul>
        </>
      )}
    </div>
  );
}
