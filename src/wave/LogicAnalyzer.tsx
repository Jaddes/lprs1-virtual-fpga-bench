import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowsInLineHorizontal, ArrowsOutLineHorizontal, CornersOut, DownloadSimple, Eye, EyeSlash,
  MagnifyingGlass, MagnifyingGlassMinus, MagnifyingGlassPlus, PushPin, PushPinSlash, Crosshair, ListChecks,
} from "@phosphor-icons/react";
import { BUSY, formatTime, formatValue, indexAt, toVcd, valueAt, type Radix, type Track, type WaveStore } from "./store";
import type { Engine } from "../types";

const ROW = 30;
const AXIS = 30;
const MIN_SPAN = 1_000; // 1 ps
const RADIX_ORDER: Radix[] = ["hex", "bin", "udec", "sdec"];

type Prefs = { labelWidth: number; radix: Record<string, Radix>; hidden: string[]; pinned: string[]; order: string[] };
const DEFAULT_PREFS: Prefs = { labelWidth: 260, radix: {}, hidden: [], pinned: [], order: [] };

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem("lprs1.analyzer");
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return DEFAULT_PREFS;
}

function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

function css(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

type View = { start: number; span: number };

export function LogicAnalyzer({ store, sessionId, running, compact, engine = "ghdl", fastInputLog, top = "" }: {
  store: WaveStore; sessionId: string | null; running: boolean; compact?: boolean;
  engine?: Engine; fastInputLog?: () => Promise<Array<[number, string]>>; top?: string;
}) {
  const version = useSyncExternalStore(useCallback((cb) => store.subscribe(cb), [store]), () => store.version);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [baseView, setBaseView] = useState<View>({ start: 0, span: 2_000_000_000 }); // 2 µs
  const [follow, setFollow] = useState(true);
  const [cursorA, setCursorA] = useState<number | null>(null);
  const [cursorB, setCursorB] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; t: number; row: number } | null>(null);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ w: 600, h: 200 });
  const [dragName, setDragName] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const axisRef = useRef<HTMLCanvasElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ x: number; start: number; moved: boolean; shift: boolean } | null>(null);

  useEffect(() => {
    try { localStorage.setItem("lprs1.analyzer", JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  // ------------------------------------------------------------------ rows
  const tracks: Track[] = useMemo(() => {
    void version;
    const all = store.order.map((id) => store.tracks.get(id)!).filter(Boolean);
    const rank = (t: Track) => {
      const pinned = prefs.pinned.indexOf(t.def.name);
      if (pinned >= 0) return pinned - 10_000;
      const ordered = prefs.order.indexOf(t.def.name);
      if (ordered >= 0) return ordered;
      return 5_000 + all.indexOf(t);
    };
    return [...all].sort((a, b) => rank(a) - rank(b));
  }, [store, version, prefs.pinned, prefs.order]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tracks.filter((t) => !prefs.hidden.includes(t.def.name) && (!q || t.def.name.toLowerCase().includes(q)));
  }, [tracks, prefs.hidden, query]);

  const endFs = store.endFs;
  const startFs = store.trimmedBeforeFs;

  // Follow the live edge while running. Derived during render (no state update per frame),
  // so a fast stream of frames cannot chain effect updates.
  const view = useMemo<View>(() => (
    follow && endFs > 0 && (endFs > baseView.start + baseView.span || endFs < baseView.start)
      ? { ...baseView, start: Math.max(0, endFs - baseView.span * 0.92) }
      : baseView
  ), [baseView, follow, endFs]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback((next: View | ((v: View) => View)) => {
    setBaseView(typeof next === "function" ? next(viewRef.current) : next);
  }, []);

  // first data after a (re)start: show everything
  const prevEnd = useRef(0);
  useEffect(() => {
    if (prevEnd.current === 0 && endFs > 0) {
      setView({ start: 0, span: Math.max(endFs * 1.08, MIN_SPAN) });
      setCursorA(null);
      setCursorB(null);
      setFollow(true);
    }
    prevEnd.current = endFs;
  }, [endFs]);

  // ------------------------------------------------------------------ geometry
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const box = scrollRef.current;
      setSize({ w: Math.max(50, element.clientWidth), h: Math.max(40, (box?.clientHeight ?? 200)) });
    });
    observer.observe(element);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, []);

  const toX = useCallback((t: number) => ((t - view.start) / view.span) * size.w, [view, size.w]);
  const toT = useCallback((x: number) => view.start + (x / size.w) * view.span, [view, size.w]);

  const zoomAt = useCallback((factor: number, anchorX?: number) => {
    setFollow(false);
    setView((v) => {
      const span = Math.min(Math.max(MIN_SPAN, v.span * factor), Math.max(endFs * 4, 1e9));
      const ax = anchorX ?? size.w / 2;
      const anchorT = v.start + (ax / size.w) * v.span;
      return { start: Math.max(0, anchorT - (ax / size.w) * span), span };
    });
  }, [endFs, size.w]);

  const fit = useCallback(() => {
    setView({ start: startFs, span: Math.max(MIN_SPAN, (endFs - startFs) * 1.02 || 1e6) });
    setFollow(false);
  }, [endFs, startFs]);

  const resetZoom = useCallback(() => {
    setView({ start: Math.max(0, endFs - 2_000_000_000), span: 2_000_000_000 });
    setFollow(true);
  }, [endFs]);

  // wheel: Ctrl/⌘ (or trackpad pinch) zooms, Shift or horizontal swipe pans, plain wheel scrolls rows
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAt(Math.exp(event.deltaY * 0.002), event.clientX - rect.left);
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        const delta = event.shiftKey ? event.deltaY : event.deltaX;
        setFollow(false);
        setView((v) => ({ ...v, start: Math.max(0, v.start + (delta / size.w) * v.span) }));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomAt, size.w]);

  // ------------------------------------------------------------------ drawing
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
    return () => { if (frame) cancelAnimationFrame(frame); };
    function draw() {
      const canvas = canvasRef.current;
      const axis = axisRef.current;
      if (!canvas || !axis) return;
      const ratio = window.devicePixelRatio || 1;
      const { w, h } = size;
      for (const [c, height] of [[canvas, h], [axis, AXIS]] as const) {
        c.width = Math.round(w * ratio);
        c.height = Math.round(height * ratio);
        c.style.width = `${w}px`;
        c.style.height = `${height}px`;
      }
      const colors = {
        bg: css("--wave-bg"), grid: css("--wave-grid"), text: css("--text-2"), muted: css("--text-3"),
        signal: css("--accent"), bus: css("--wave-bus"), x: css("--danger"), z: css("--warn"), dense: css("--accent"),
        cursorA: css("--accent"), cursorB: css("--warn"), rowAlt: css("--wave-row"), nodata: css("--wave-nodata"),
      };
      const ax = axis.getContext("2d")!;
      const ctx = canvas.getContext("2d")!;
      ax.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      // grid & axis
      const step = niceStep(view.span / Math.max(1, w / 110));
      const first = Math.floor(view.start / step) * step;
      ax.fillStyle = colors.bg; ax.fillRect(0, 0, w, AXIS);
      ctx.fillStyle = colors.bg; ctx.fillRect(0, 0, w, h);
      ax.font = "500 12px 'IBM Plex Mono', ui-monospace, monospace";
      ax.textBaseline = "middle";
      for (let t = first; t <= view.start + view.span; t += step) {
        const x = Math.round(toX(t)) + 0.5;
        ax.strokeStyle = colors.grid; ax.beginPath(); ax.moveTo(x, AXIS - 8); ax.lineTo(x, AXIS); ax.stroke();
        ax.fillStyle = colors.muted; ax.fillText(formatTime(t, 3), x + 4, AXIS / 2 - 1);
        ctx.strokeStyle = colors.grid; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        for (let k = 1; k < 5; k += 1) {
          const mx = Math.round(toX(t + (step * k) / 5)) + 0.5;
          ax.beginPath(); ax.moveTo(mx, AXIS - 4); ax.lineTo(mx, AXIS); ax.stroke();
        }
      }
      ax.strokeStyle = colors.grid; ax.beginPath(); ax.moveTo(0, AXIS - 0.5); ax.lineTo(w, AXIS - 0.5); ax.stroke();

      // no-data regions
      const dataEndX = toX(endFs);
      if (dataEndX < w) { ctx.fillStyle = colors.nodata; ctx.fillRect(Math.max(0, dataEndX), 0, w, h); }
      const dataStartX = toX(startFs);
      if (dataStartX > 0) { ctx.fillStyle = colors.nodata; ctx.fillRect(0, 0, Math.min(w, dataStartX), h); }

      const firstRow = Math.floor(scrollTop / ROW);
      const lastRow = Math.min(visible.length - 1, Math.ceil((scrollTop + h) / ROW));
      ctx.font = "500 12px 'IBM Plex Mono', ui-monospace, monospace";
      ctx.textBaseline = "middle";
      const tEnd = Math.min(view.start + view.span, endFs);

      for (let r = Math.max(0, firstRow); r <= lastRow; r += 1) {
        const track = visible[r];
        const top = r * ROW - scrollTop;
        if (r % 2) { ctx.fillStyle = colors.rowAlt; ctx.fillRect(0, top, w, ROW); }
        const { times, values, def } = track;
        if (!times.length) continue;
        const hi = top + 7;
        const lo = top + ROW - 7;
        const mid = top + ROW / 2;
        const isBit = def.width <= 1 && !def.enum && def.kind !== "integer" && def.kind !== "real";
        const radix = prefs.radix[def.name] ?? "hex";
        let i = Math.max(0, indexAt(times, view.start));
        let prevY: number | null = null;
        while (i < times.length && times[i] <= tEnd) {
          const t0 = Math.max(times[i], view.start);
          const t1 = Math.min(i + 1 < times.length ? times[i + 1] : endFs, tEnd);
          const x0 = toX(t0);
          const x1 = toX(t1);
          const value = values[i];
          if (value === BUSY) {
            // fast engine: the signal changed more often than the recording budget allows
            ctx.fillStyle = colors.dense;
            ctx.globalAlpha = 0.28;
            ctx.fillRect(x0, hi, Math.max(1, x1 - x0), lo - hi);
            ctx.globalAlpha = 0.6;
            ctx.strokeStyle = colors.dense;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = Math.floor(x0 / 6) * 6; x < x1; x += 6) {
              const a = Math.max(x, x0);
              ctx.moveTo(a, lo);
              ctx.lineTo(Math.min(x + (lo - hi), x1), lo - (Math.min(x + (lo - hi), x1) - a));
            }
            ctx.stroke();
            ctx.globalAlpha = 1;
            if (x1 - x0 > 120) {
              ctx.fillStyle = colors.text;
              ctx.fillText("česte promene — za svaku ivicu koristi Step ili sporiju brzinu", x0 + 6, mid + 0.5);
            }
            prevY = null;
            i += 1;
            continue;
          }
          if (x1 - x0 < 1 && i + 1 < times.length && times[i + 1] <= tEnd) {
            // many transitions inside one pixel: draw an activity bar and skip ahead
            const pixelEnd = toT(Math.floor(x0) + 1);
            const j = indexAt(times, pixelEnd);
            ctx.fillStyle = colors.dense;
            ctx.globalAlpha = 0.55;
            ctx.fillRect(Math.floor(x0), hi, 1, lo - hi);
            ctx.globalAlpha = 1;
            prevY = null;
            i = Math.max(i + 1, j);
            continue;
          }
          if (isBit) {
            if (value === "1" || value === "0") {
              const y = value === "1" ? hi : lo;
              ctx.strokeStyle = colors.signal; ctx.lineWidth = 1.5;
              ctx.beginPath();
              if (prevY !== null && prevY !== y) { ctx.moveTo(x0, prevY); ctx.lineTo(x0, y); } else ctx.moveTo(x0, y);
              ctx.lineTo(x1, y); ctx.stroke();
              if (value === "1") { ctx.fillStyle = colors.signal; ctx.globalAlpha = 0.08; ctx.fillRect(x0, hi, x1 - x0, lo - hi); ctx.globalAlpha = 1; }
              prevY = y;
            } else {
              const isZ = value === "Z";
              ctx.fillStyle = isZ ? colors.z : colors.x; ctx.globalAlpha = 0.22; ctx.fillRect(x0, hi, x1 - x0, lo - hi); ctx.globalAlpha = 1;
              ctx.strokeStyle = isZ ? colors.z : colors.x; ctx.lineWidth = 1.2;
              ctx.beginPath(); ctx.moveTo(x0, mid); ctx.lineTo(x1, mid); ctx.stroke();
              prevY = null;
            }
          } else {
            const slope = Math.min(4, (x1 - x0) / 2);
            const bad = /[XUZ-]/.test(value) && !def.enum;
            ctx.strokeStyle = bad ? colors.x : colors.bus; ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(x0, mid); ctx.lineTo(x0 + slope, hi); ctx.lineTo(x1 - slope, hi); ctx.lineTo(x1, mid);
            ctx.lineTo(x1 - slope, lo); ctx.lineTo(x0 + slope, lo); ctx.closePath();
            ctx.fillStyle = bad ? colors.x : colors.bus; ctx.globalAlpha = 0.1; ctx.fill(); ctx.globalAlpha = 1; ctx.stroke();
            const label = formatValue(track, value, radix);
            const room = x1 - x0 - 2 * slope - 6;
            if (room > 14) {
              ctx.fillStyle = colors.text;
              let text = label;
              while (text.length > 1 && ctx.measureText(text).width > room) text = text.slice(0, -2) + "…";
              if (ctx.measureText(text).width <= room) ctx.fillText(text, Math.max(x0 + slope + 3, Math.min(x0 + slope + 3, x1)), mid + 0.5);
            }
            prevY = null;
          }
          i += 1;
        }
      }

      // cursors
      const drawCursor = (t: number | null, color: string, label: string) => {
        if (t === null) return;
        const x = Math.round(toX(t)) + 0.5;
        if (x < 0 || x > w) return;
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); ctx.setLineDash([]);
        ax.fillStyle = color; ax.fillRect(x - 1, 0, 2, AXIS);
        const text = `${label} ${formatTime(t, 3)}`;
        ax.font = "600 11px 'IBM Plex Mono', ui-monospace, monospace";
        const tw = ax.measureText(text).width + 10;
        const bx = Math.min(w - tw, Math.max(0, x - tw / 2));
        ax.fillRect(bx, 3, tw, 17);
        ax.fillStyle = colors.bg; ax.fillText(text, bx + 5, 12);
      };
      drawCursor(cursorA, colors.cursorA, "A");
      drawCursor(cursorB, colors.cursorB, "B");
      if (hover) {
        ctx.strokeStyle = colors.muted; ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.moveTo(hover.x + 0.5, 0); ctx.lineTo(hover.x + 0.5, h); ctx.stroke(); ctx.globalAlpha = 1;
      }
    }
  }, [version, view, size, scrollTop, visible, prefs.radix, cursorA, cursorB, hover, endFs, startFs, toX, toT]);

  // ------------------------------------------------------------------ pointer interaction
  const snap = (t: number, x: number, rowIndex: number) => {
    const track = visible[rowIndex];
    if (!track || !track.times.length) return t;
    const i = indexAt(track.times, t);
    const candidates = [track.times[i], track.times[i + 1]].filter((c) => c !== undefined);
    let best = t;
    let bestDx = 7;
    for (const c of candidates) {
      const dx = Math.abs(toX(c) - x);
      if (dx < bestDx) { best = c; bestDx = dx; }
    }
    return best;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = { x: event.clientX, start: view.start, moved: false, shift: event.shiftKey };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const row = Math.floor((y + scrollTop) / ROW);
    setHover({ x, y, t: toT(x), row });
    const pan = panRef.current;
    if (pan) {
      const dx = event.clientX - pan.x;
      if (Math.abs(dx) > 3) pan.moved = true;
      if (pan.moved) {
        setFollow(false);
        setView((v) => ({ ...v, start: Math.max(0, pan.start - (dx / size.w) * v.span) }));
      }
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pan = panRef.current;
    panRef.current = null;
    if (!pan || pan.moved) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const row = Math.floor((event.clientY - rect.top + scrollTop) / ROW);
    const t = snap(toT(x), x, row);
    if (pan.shift) setCursorB(t); else setCursorA(t);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomAt(0.5); }
    else if (event.key === "-") { event.preventDefault(); zoomAt(2); }
    else if (event.key === "f" || event.key === "F") { event.preventDefault(); fit(); }
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      setFollow(false);
      const dir = event.key === "ArrowLeft" ? -1 : 1;
      setView((v) => ({ ...v, start: Math.max(0, v.start + dir * v.span * 0.15) }));
    }
  };

  // ------------------------------------------------------------------ label column
  const startResize = (event: ReactPointerEvent) => {
    const startX = event.clientX;
    const startWidth = prefs.labelWidth;
    const move = (e: PointerEvent) => setPrefs((p) => ({ ...p, labelWidth: Math.min(520, Math.max(150, startWidth + e.clientX - startX)) }));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const togglePin = (name: string) => setPrefs((p) => ({ ...p, pinned: p.pinned.includes(name) ? p.pinned.filter((n) => n !== name) : [...p.pinned, name] }));
  const toggleHidden = (name: string) => setPrefs((p) => ({ ...p, hidden: p.hidden.includes(name) ? p.hidden.filter((n) => n !== name) : [...p.hidden, name] }));
  const cycleRadix = (name: string) => setPrefs((p) => {
    const current = p.radix[name] ?? "hex";
    return { ...p, radix: { ...p.radix, [name]: RADIX_ORDER[(RADIX_ORDER.indexOf(current) + 1) % RADIX_ORDER.length] } };
  });
  const onDrop = (event: DragEvent, target: string) => {
    event.preventDefault();
    if (!dragName || dragName === target) return;
    const names = tracks.map((t) => t.def.name).filter((n) => n !== dragName);
    names.splice(names.indexOf(target), 0, dragName);
    setPrefs((p) => ({ ...p, order: names }));
    setDragName(null);
  };

  const cursorTime = cursorA ?? (hover ? hover.t : null);

  // ------------------------------------------------------------------ export
  const exportCsv = () => {
    const t0 = Math.max(view.start, startFs);
    const t1 = Math.min(view.start + view.span, endFs);
    const times = new Set<number>([t0]);
    for (const track of visible) {
      for (let i = Math.max(0, indexAt(track.times, t0)); i < track.times.length && track.times[i] <= t1; i += 1) {
        if (track.times[i] >= t0) times.add(track.times[i]);
      }
      if (times.size > 500_000) break;
    }
    const sorted = [...times].sort((a, b) => a - b);
    const header = ["time_ns", ...visible.map((t) => t.def.name)].join(",");
    const rows = sorted.map((t) => [(t / 1e6).toFixed(6), ...visible.map((track) => formatValue(track, valueAt(track, t), prefs.radix[track.def.name] ?? "hex"))].join(","));
    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "lprs1-waveform.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const download = (text: string, name: string, type: string) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  const exportVcd = () => download(toVcd(store, top), `${top || "lprs1"}.vcd`, "text/plain");

  const exportTestbench = async () => {
    if (!fastInputLog || !sessionId) return;
    const log = await fastInputLog();
    const response = await fetch(`/api/sessions/${sessionId}/testbench.vhd`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ log }),
    });
    if (response.ok) download(await response.text(), `${top || "lprs1"}_replay_tb.vhd`, "text/plain");
  };

  const totalHeight = visible.length * ROW;
  const hoverTrack = hover ? visible[hover.row] : undefined;

  return (
    <section className={`analyzer ${compact ? "compact" : ""}`} aria-label="Logic analyzer" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="analyzer-toolbar">
        <div className="group">
          <button className="icon-btn" onClick={() => zoomAt(2)} title="Udalji (−)" aria-label="Udalji"><MagnifyingGlassMinus /></button>
          <button className="icon-btn" onClick={() => zoomAt(0.5)} title="Približi (+)" aria-label="Približi"><MagnifyingGlassPlus /></button>
          <button className="text-btn" onClick={fit} title="Prikaži sve podatke (F)"><ArrowsOutLineHorizontal /> Fit</button>
          <button className="text-btn" onClick={resetZoom} title="Vrati zoom na 2 µs i prati simulaciju"><ArrowsInLineHorizontal /> Reset zoom</button>
          <button className={`text-btn ${follow ? "on" : ""}`} onClick={() => setFollow((f) => !f)} aria-pressed={follow} title="Automatski prati kraj simulacije">
            <CornersOut /> Follow{running && follow ? " ●" : ""}
          </button>
        </div>
        <div className="group readouts" aria-live="polite">
          <span className="readout a"><Crosshair /> A {cursorA !== null ? formatTime(cursorA) : "—"}</span>
          <span className="readout b">B {cursorB !== null ? formatTime(cursorB) : "shift + klik"}</span>
          <span className="readout">Δ {cursorA !== null && cursorB !== null ? formatTime(Math.abs(cursorB - cursorA)) : "—"}</span>
          {(cursorA !== null || cursorB !== null) && <button className="link-btn" onClick={() => { setCursorA(null); setCursorB(null); }}>Ukloni markere</button>}
        </div>
        <div className="group right">
          <label className="search">
            <MagnifyingGlass />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filtriraj signale" aria-label="Filtriraj signale" />
          </label>
          <div className="menu-anchor">
            <button className="text-btn" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}><ListChecks /> Signali {visible.length}/{tracks.length}</button>
            {menuOpen && (
              <div className="menu" role="dialog" aria-label="Vidljivi signali" onMouseLeave={() => setMenuOpen(false)}>
                <div className="menu-actions">
                  <button className="link-btn" onClick={() => setPrefs((p) => ({ ...p, hidden: [] }))}>Prikaži sve</button>
                  <button className="link-btn" onClick={() => setPrefs((p) => ({ ...p, hidden: tracks.filter((t) => t.def.group === "internal").map((t) => t.def.name) }))}>Samo portovi i FSM</button>
                  <button className="link-btn" onClick={() => setPrefs((p) => ({ ...p, order: [], pinned: [] }))}>Podrazumevani redosled</button>
                </div>
                <div className="menu-list">
                  {tracks.map((t) => (
                    <label key={t.def.id}>
                      <input type="checkbox" checked={!prefs.hidden.includes(t.def.name)} onChange={() => toggleHidden(t.def.name)} />
                      <span>{t.def.name}</span><em>{t.def.group === "fsm" ? "FSM" : t.def.width > 1 ? `[${t.def.width}]` : ""}</em>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button className="text-btn" onClick={exportCsv} disabled={!visible.length} title="CSV vidljivih signala u vidljivom vremenskom opsegu"><DownloadSimple /> CSV</button>
          {engine === "fast" ? (
            <>
              <button className="text-btn" onClick={exportVcd} disabled={!endFs} title="VCD snimljenih promena (segmenti sa čestim promenama su x)"><DownloadSimple /> VCD</button>
              <button className="text-btn" onClick={() => void exportTestbench()} disabled={!endFs || !sessionId} title="VHDL testbench koji ponavlja istoriju ulaza"><DownloadSimple /> Testbench</button>
            </>
          ) : (
            <>
              <a className={`text-btn ${sessionId && endFs ? "" : "disabled"}`} href={sessionId ? `/api/sessions/${sessionId}/wave.vcd` : undefined} download title="Kompletan VCD koji je GHDL zapisao"><DownloadSimple /> VCD</a>
              <a className={`text-btn ${sessionId && endFs ? "" : "disabled"}`} href={sessionId ? `/api/sessions/${sessionId}/testbench.vhd` : undefined} download title="VHDL testbench koji ponavlja istoriju ulaza"><DownloadSimple /> Testbench</a>
            </>
          )}
        </div>
      </div>

      <div className="analyzer-head" style={{ gridTemplateColumns: `${prefs.labelWidth}px 6px 1fr` }}>
        <div className="head-label">
          <span>Signal</span>
          <span className="head-value">{cursorTime !== null ? `@ ${formatTime(cursorTime)}` : "vrednost"}</span>
        </div>
        <div className="col-resizer" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Širina kolone signala" />
        <canvas ref={axisRef} className="axis-canvas" />
      </div>

      <div className="analyzer-body" ref={scrollRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} style={{ gridTemplateColumns: `${prefs.labelWidth}px 6px 1fr` }}>
        <div className="labels" style={{ height: totalHeight }}>
          {visible.map((track) => {
            const name = track.def.name;
            const pinned = prefs.pinned.includes(name);
            const value = cursorTime !== null ? formatValue(track, valueAt(track, cursorTime), prefs.radix[name] ?? "hex") : formatValue(track, track.values[track.values.length - 1] ?? null, prefs.radix[name] ?? "hex");
            const isBus = track.def.width > 1 && !track.def.enum && track.def.kind !== "integer";
            return (
              <div key={track.def.id} className={`label-row ${dragName === name ? "dragging" : ""} ${track.def.group}`} draggable
                onDragStart={() => setDragName(name)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, name)} onDragEnd={() => setDragName(null)}>
                <button className={`pin ${pinned ? "on" : ""}`} onClick={() => togglePin(name)} aria-label={pinned ? `Otkači ${name}` : `Zakači ${name} na vrh`} title={pinned ? "Otkači" : "Zakači na vrh"}>
                  {pinned ? <PushPinSlash /> : <PushPin />}
                </button>
                <span className="sig-name" title={name}>
                  {track.def.group === "fsm" && <b className="tag">FSM</b>}
                  {name}{track.def.width > 1 && !track.def.enum ? <small>[{track.def.width}]</small> : null}
                </span>
                <span className="sig-value" title={value}>{value}</span>
                {isBus ? (
                  <button className="radix" onClick={() => cycleRadix(name)} title="Promeni format (hex/bin/unsigned/signed)">{prefs.radix[name] ?? "hex"}</button>
                ) : <span className="radix-spacer" />}
                <button className="hide" onClick={() => toggleHidden(name)} aria-label={`Sakrij ${name}`} title="Sakrij"><EyeSlash /></button>
              </div>
            );
          })}
        </div>
        <div className="col-resizer" onPointerDown={startResize} />
        <div className="plot" ref={plotRef} style={{ height: Math.max(totalHeight, 1) }}>
          <canvas ref={canvasRef} className="wave-canvas" style={{ top: scrollTop }}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
            onPointerLeave={() => setHover(null)} aria-label="Vremenski dijagram" role="img" />
          {hover && hoverTrack && hover.row < visible.length && (
            <div className="wave-tip" style={{ left: Math.min(hover.x + 14, size.w - 220), top: scrollTop + Math.min(hover.y + 14, size.h - 56) }}>
              <b>{hoverTrack.def.name}</b>
              <span>{formatValue(hoverTrack, valueAt(hoverTrack, hover.t), prefs.radix[hoverTrack.def.name] ?? "hex")}</span>
              <em>{formatTime(hover.t)}</em>
            </div>
          )}
        </div>
        {!tracks.length && (
          <div className="analyzer-empty">
            <Eye />
            <p>Signali se pojavljuju posle kompajliranja. Klikni <b>Compile</b>, pa <b>Run</b> ili <b>Step</b>.</p>
          </div>
        )}
      </div>
    </section>
  );
}
