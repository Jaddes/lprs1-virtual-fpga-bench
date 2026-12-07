import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type WheelEvent } from "react";
import { ArrowCounterClockwise, Cube, MagnifyingGlassMinus, MagnifyingGlassPlus, Square } from "@phosphor-icons/react";
import type { BoardState, ButtonName, InputState } from "../types";

/*
 * Geometry is measured from docs/reference/lprs1-board-photo.jpg (photo pixels, origin moved to
 * x = 230, y = 490). The PCB is 728 × 453 units; the RGB matrix overhangs the left and bottom
 * edges exactly like the physical shield.
 */
const VIEW = { w: 790, h: 530 };
const PCB = { x: 42, y: 32, w: 728, h: 453 };
const MATRIX = { x: 12, y: 166, size: 362 };
const DIGITS = { x: 50, y: 80, w: 74, h: 82, gap: 4 };
const MODULE = { x: 393, y: 40, w: 352, h: 140 };
const SWITCHES = { x: 426, y: 222, pitch: 38.4, w: 26, h: 46 };
const BUTTONS: Array<{ name: ButtonName; label: string; x: number; y: number; hint: string }> = [
  { name: "up", label: "UP", x: 570, y: 318, hint: "↑" },
  { name: "left", label: "LEFT", x: 505, y: 388, hint: "←" },
  { name: "center", label: "CENTER", x: 574, y: 388, hint: "Enter" },
  { name: "right", label: "RIGHT", x: 645, y: 386, hint: "→" },
  { name: "down", label: "DOWN", x: 578, y: 458, hint: "↓" },
  { name: "reset", label: "RESET", x: 702, y: 310, hint: "R" },
];
const TRAFFIC = [
  { key: "red" as const, y: 370, on: "#ff3b2f", off: "#5a1712" },
  { key: "yellow" as const, y: 414, on: "#ffd23a", off: "#5a4a12" },
  { key: "green" as const, y: 456, on: "#3cff6a", off: "#124a22" },
];
const MATRIX_RGB = ["#1a1d1c", "#ff3b30", "#35ff8a", "#ffe14a", "#3d7dff", "#ff4ff0", "#45f3ff", "#ffffff"];

// Seven-segment polygons in a 60 × 100 box (a, b, c, d, e, f, g), slightly italic like the parts on the board.
const SEGMENTS = [
  "M14 6 L46 6 L41 12 L19 12 Z",
  "M48 8 L48 46 L42 42 L43 14 Z",
  "M48 54 L48 92 L43 86 L42 58 Z",
  "M14 94 L46 94 L41 88 L19 88 Z",
  "M12 54 L18 58 L17 86 L12 92 Z",
  "M12 8 L18 14 L18 42 L12 46 Z",
  "M15 50 L19 46 L41 46 L45 50 L41 54 L19 54 Z",
];

type View = { tilt: number; yaw: number; zoom: number; panX: number; panY: number };
const MAX_ZOOM = 5;
const MIN_ZOOM = 0.5;
/** Board regions (SVG units) for the focus menu. */
const FOCUS: Array<{ id: string; label: string; box: [number, number, number, number] }> = [
  { id: "digits", label: "Displeji", box: [44, 52, 326, 116] },
  { id: "matrix", label: "RGB matrica", box: [8, 160, 370, 370] },
  { id: "module", label: "MAX1000 i LED", box: [388, 34, 362, 152] },
  { id: "switches", label: "Prekidači", box: [414, 206, 320, 100] },
  { id: "buttons", label: "Tasteri i semafor", box: [388, 286, 372, 200] },
];
const DEFAULT_VIEW: View = { tilt: 10, yaw: 0, zoom: 1, panX: 0, panY: 0 };
const FLAT_VIEW: View = { tilt: 0, yaw: 0, zoom: 1, panX: 0, panY: 0 };

function loadView(): View {
  try {
    const raw = localStorage.getItem("lprs1.boardView");
    if (raw) return { ...DEFAULT_VIEW, ...JSON.parse(raw) };
  } catch { /* storage unavailable */ }
  return DEFAULT_VIEW;
}

/** Opacity of a lit element from its duty cycle (fast engine); full brightness when unknown. */
function glow(level: number | undefined): number {
  return level === undefined ? 1 : 0.3 + 0.7 * Math.min(1, Math.max(0, level));
}

const Digit = memo(function Digit({ x, segments, index, levels }: { x: number; segments: boolean[]; index: number; levels?: number[] }) {
  const lit = segments.some(Boolean);
  return (
    <g transform={`translate(${x} ${DIGITS.y})`} aria-label={`Displej ${index}: ${segments.map((s) => (s ? 1 : 0)).join("")}`} role="img">
      <rect width={DIGITS.w} height={DIGITS.h} rx="2" fill="url(#digitBody)" stroke="#1b1d1c" />
      <rect x="4" y="4" width={DIGITS.w - 8} height={DIGITS.h - 8} rx="1.5" fill="#3d403e" />
      <g transform="translate(9 3) scale(0.95 0.76)">
        {SEGMENTS.map((d, i) => (
          <path key={i} d={d} fill={segments[i] ? "#ff4b25" : "#8f948d"} opacity={segments[i] ? glow(levels?.[i]) : 0.42} filter={segments[i] ? "url(#segGlow)" : undefined} />
        ))}
        <circle cx="54" cy="93" r="3.6" fill={segments[7] ? "#ff4b25" : "#8f948d"} opacity={segments[7] ? glow(levels?.[7]) : 0.42} filter={segments[7] ? "url(#segGlow)" : undefined} />
      </g>
      {lit && <rect width={DIGITS.w} height={DIGITS.h} fill="#ff4b25" opacity="0.06" />}
    </g>
  );
});

function SilkText({ x, y, children, size = 7, anchor = "middle", rotate }: { x: number; y: number; children: string; size?: number; anchor?: "start" | "middle" | "end"; rotate?: number }) {
  return (
    <text x={x} y={y} fontSize={size} textAnchor={anchor} className="silk" transform={rotate ? `rotate(${rotate} ${x} ${y})` : undefined}>{children}</text>
  );
}

function Traces() {
  // Decorative copper routing following the shield's main buses.
  const paths = [
    "M380 300 H452 L470 282 V270", "M380 312 H462 L486 288 V270", "M380 324 H472 L500 296 V270",
    "M380 336 H482 L514 304 V270", "M380 348 H492 L528 312 V270",
    "M560 270 V296 L570 306", "M600 270 V300 L612 312 V360", "M640 270 V340 L645 350",
    "M680 270 V300 L702 300", "M720 270 V286 L740 300 V430", "M470 360 L486 376 H520",
    "M520 430 L540 450 H560", "M600 470 H700 L720 450", "M430 380 V470 L444 480",
    "M398 182 V200 H700 L712 188", "M440 182 V196", "M520 182 V196", "M600 182 V196",
    "M360 90 H384", "M360 120 H384 L392 128", "M130 166 V160", "M210 166 V160",
  ];
  return (
    <g className="traces">
      {paths.map((d) => <path key={d} d={d} />)}
      {[[452, 286], [486, 300], [528, 318], [612, 330], [702, 300], [486, 376], [540, 450], [700, 470], [444, 480], [712, 188]].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.6" className="via" />
      ))}
    </g>
  );
}

function Max1000({ leds, levels }: { leds: boolean[]; levels?: number[] }) {
  const { x, y, w, h } = MODULE;
  return (
    <g aria-label="MAX1000 modul" role="img">
      <rect x={x + 3} y={y + 4} width={w} height={h} rx="5" fill="#04140a" opacity="0.55" />
      <rect x={x} y={y} width={w} height={h} rx="5" fill="url(#moduleMask)" stroke="#0a3a1c" />
      {/* castellated header rows */}
      {Array.from({ length: 26 }, (_, i) => (
        <g key={i}>
          <circle cx={x + 16 + i * 12.6} cy={y + 8} r="2.6" fill="#c9a24a" stroke="#6b5420" strokeWidth="0.8" />
          <circle cx={x + 16 + i * 12.6} cy={y + h - 8} r="2.6" fill="#c9a24a" stroke="#6b5420" strokeWidth="0.8" />
        </g>
      ))}
      <SilkText x={x + 24} y={y + 80} size={8} rotate={-90}>MAX1000</SilkText>
      {/* FPGA 10M16SAU169 (UBGA) */}
      <rect x={x + 120} y={y + 24} width="58" height="58" rx="3" fill="#141616" stroke="#2d3130" />
      <rect x={x + 124} y={y + 28} width="50" height="50" rx="2" fill="url(#chipSheen)" />
      <circle cx={x + 130} cy={y + 34} r="2" fill="#2a2e2d" />
      <text x={x + 149} y={y + 56} className="chip-text" textAnchor="middle">10M16SA</text>
      {/* SDRAM / flash / FTDI / regulators */}
      <rect x={x + 50} y={y + 32} width="52" height="40" rx="2" fill="#151817" stroke="#2d3130" />
      <rect x={x + 54} y={y + 70} width="40" height="22" rx="2" fill="#151817" stroke="#2d3130" />
      <rect x={x + 202} y={y + 36} width="34" height="34" rx="2" fill="#151817" stroke="#2d3130" />
      <rect x={x + 258} y={y + 26} width="44" height="44" rx="2" fill="#151817" stroke="#2d3130" />
      <text x={x + 280} y={y + 51} className="chip-text" textAnchor="middle">FT2232</text>
      <rect x={x + 210} y={y + 82} width="18" height="10" rx="1" fill="#1d2120" />
      <rect x={x + 236} y={y + 84} width="14" height="8" rx="1" fill="#c8b28a" />
      <rect x={x + 186} y={y + 92} width="10" height="6" rx="1" fill="#c8b28a" />
      {/* user button + reset button on the module */}
      <rect x={x + 318} y={y + 20} width="16" height="12" rx="2" fill="#d8dad6" stroke="#8b8e8a" />
      {/* micro USB protruding over the right edge */}
      <rect x={x + w - 18} y={y + 38} width="34" height="28" rx="3" fill="url(#usbMetal)" stroke="#6b706d" />
      <rect x={x + w - 4} y={y + 46} width="18" height="12" rx="2" fill="#2b2e2d" />
      {/* 8 user LEDs (o_led 7..0, left to right) */}
      {Array.from({ length: 8 }, (_, i) => {
        const bit = 7 - i;
        const on = leds[bit];
        const cx = x + 214 + i * 13;
        const cy = y + h - 22;
        return (
          <g key={bit} aria-label={`LED${bit} ${on ? "uključena" : "isključena"}`} role="img">
            <rect x={cx - 4} y={cy - 3} width="8" height="6" rx="1" fill={on ? "#ff5a3c" : "#e9e2cf"} stroke="#9a947f" strokeWidth="0.6" filter={on ? "url(#ledGlow)" : undefined} opacity={on ? glow(levels?.[bit]) : 1} />
            <text x={cx} y={cy + 13} className="silk tiny" textAnchor="middle">{bit}</text>
          </g>
        );
      })}
      <circle cx={x + w - 26} cy={y + h - 22} r="3" fill="#36ff6c" filter="url(#ledGlow)" aria-label="Napajanje" />
      <SilkText x={x + 210} y={y + h - 34} size={5.5} anchor="start">LED7 … LED0</SilkText>
    </g>
  );
}

function SlideSwitch({ bit, on, onToggle }: { bit: number; on: boolean; onToggle: (bit: number) => void }) {
  const index = 7 - bit;
  const x = SWITCHES.x + index * SWITCHES.pitch;
  const y = SWITCHES.y;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); onToggle(bit); }
  };
  return (
    <g className="hit switch" role="switch" aria-checked={on} aria-label={`Prekidač SW${bit}`} tabIndex={0}
      onClick={() => onToggle(bit)} onKeyDown={onKey} transform={`translate(${x} ${y})`}>
      <rect x="-6" y="-8" width={SWITCHES.w + 12} height={SWITCHES.h + 34} fill="transparent" />
      <rect width={SWITCHES.w} height={SWITCHES.h} rx="2" fill="url(#switchBody)" stroke="#8d918e" />
      <rect x="5" y="6" width={SWITCHES.w - 10} height={SWITCHES.h - 12} rx="1.5" fill="#1b1d1c" />
      <rect className="knob" x="7" y={on ? 8 : SWITCHES.h - 24} width={SWITCHES.w - 14} height="16" rx="1.5" fill="url(#knob)" stroke="#6d716e" />
      <rect className="focus-ring" x="-5" y="-6" width={SWITCHES.w + 10} height={SWITCHES.h + 30} rx="4" />
      <SilkText x={SWITCHES.w / 2} y={SWITCHES.h + 15} size={8.5}>{`SW${bit}`}</SilkText>
      <circle cx={SWITCHES.w / 2} cy={SWITCHES.h + 20} r="1.6" fill={on ? "#3fe0c5" : "transparent"} />
    </g>
  );
}

function PushButton({ name, label, x, y, pressed, onPress, hint }: { name: ButtonName; label: string; x: number; y: number; pressed: boolean; onPress: (name: ButtonName, pressed: boolean) => void; hint: string }) {
  const down = (event: ReactPointerEvent) => {
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    onPress(name, true);
  };
  const up = () => onPress(name, false);
  const onKey = (event: KeyboardEvent, isDown: boolean) => {
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (!event.repeat || !isDown) onPress(name, isDown); }
  };
  return (
    <g className="hit push" role="button" aria-pressed={pressed} aria-label={`Taster ${label} (${hint})`} tabIndex={0}
      onPointerDown={down} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onKeyDown={(e) => onKey(e, true)} onKeyUp={(e) => onKey(e, false)} transform={`translate(${x} ${y})`}>
      <rect x="-26" y="-26" width="52" height="60" fill="transparent" />
      <rect x="-18" y="-18" width="36" height="36" rx="2" fill="url(#tactBody)" stroke="#2a2c2b" />
      {[[-15, -15], [15, -15], [-15, 15], [15, 15]].map(([cx, cy]) => <circle key={`${cx}${cy}`} cx={cx} cy={cy} r="2" fill="#a9aca8" />)}
      <circle r="10.5" fill={pressed ? "#101211" : "#1c1f1e"} stroke="#000" />
      <circle r="9" fill="url(#tactCap)" transform={pressed ? "scale(0.9)" : undefined} />
      {pressed && <circle r="12.5" fill="none" stroke="#3fe0c5" strokeWidth="1.5" />}
      <rect className="focus-ring" x="-22" y="-22" width="44" height="44" rx="5" />
      <SilkText x={0} y={label === "DOWN" || label === "UP" ? -23 : 31} size={8}>{label}</SilkText>
    </g>
  );
}

export const Board = memo(function Board({ board, inputs, onToggleSwitch, onButton, showPins }: {
  board: BoardState;
  inputs: InputState;
  onToggleSwitch: (bit: number) => void;
  onButton: (name: ButtonName, pressed: boolean) => void;
  showPins: boolean;
}) {
  const [view, setView] = useState<View>(loadView);
  const drag = useRef<{ x: number; y: number; view: View; mode: "orbit" | "pan" } | null>(null);

  useEffect(() => {
    try { localStorage.setItem("lprs1.boardView", JSON.stringify(view)); } catch { /* ignore */ }
  }, [view]);

  const stageRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState("");

  /** Camera geometry: size of the (untransformed) camera box and its transform origin on screen. */
  const camera = () => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const w = rect.width - 24;
    const h = rect.height - 22;
    return { w, h, ox: rect.left + 12 + w * 0.5, oy: rect.top + 10 + h * 0.55 };
  };

  /** Zoom keeping the screen point (clientX, clientY) fixed; without a point, zoom at the center. */
  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const cam = camera();
    setFocus("");
    setView((v) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      if (!cam || clientX === undefined || clientY === undefined) return { ...v, zoom };
      const px = clientX - cam.ox;
      const py = clientY - cam.oy;
      const k = zoom / v.zoom;
      return { ...v, zoom, panX: px - (px - v.panX) * k, panY: py - (py - v.panY) * k };
    });
  }, []);
  const zoomBy = useCallback((factor: number) => zoomAt(factor), [zoomAt]);

  /** Frame one part of the board (top view, so the framing is exact). */
  const focusOn = useCallback((id: string) => {
    setFocus(id);
    const target = FOCUS.find((f) => f.id === id);
    const cam = camera();
    if (!target || !cam) { setView(FLAT_VIEW); return; }
    const [rx, ry, rw, rh] = target.box;
    const scale = Math.min(cam.w / VIEW.w, cam.h / VIEW.h);
    const offX = (cam.w - VIEW.w * scale) / 2;
    const offY = (cam.h - VIEW.h * scale) / 2;
    const lx = offX + (rx + rw / 2) * scale - cam.w * 0.5;
    const ly = offY + (ry + rh / 2) * scale - cam.h * 0.55;
    const zoom = Math.min(MAX_ZOOM, Math.max(1, 0.85 * Math.min(cam.w / (rw * scale), (cam.h - 50) / (rh * scale))));
    // keep the framed part above the view toolbar that overlays the bottom of the stage
    setView({ tilt: 0, yaw: 0, zoom, panX: -lx * zoom, panY: -ly * zoom - 24 });
  }, []);

  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest(".hit, .view-controls")) return;
    zoomAt(event.shiftKey ? 1 / 2 : 2, event.clientX, event.clientY);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Orbit with right/middle mouse or Alt+drag; pan with Shift+drag. Left clicks go to the controls.
    const orbit = event.button === 2 || (event.button === 0 && event.altKey);
    const pan = event.button === 1 || (event.button === 0 && event.shiftKey);
    if (!orbit && !pan) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, view, mode: orbit ? "orbit" : "pan" };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (d.mode === "orbit") {
      setView({ ...d.view, yaw: Math.max(-25, Math.min(25, d.view.yaw + dx * 0.15)), tilt: Math.max(0, Math.min(40, d.view.tilt - dy * 0.15)) });
    } else {
      setFocus("");
      setView({ ...d.view, panX: d.view.panX + dx, panY: d.view.panY + dy });
    }
  };
  const endDrag = () => { drag.current = null; };

  const transform = `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom}) rotateX(${view.tilt}deg) rotateY(${view.yaw}deg)`;
  const digitX = (position: number) => DIGITS.x + position * (DIGITS.w + DIGITS.gap);
  const cell = MATRIX.size / 8;

  return (
    <div className="board-stage" ref={stageRef} onWheel={onWheel} onDoubleClick={onDoubleClick} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={endDrag} onPointerCancel={endDrag} onContextMenu={(e) => e.preventDefault()}>
      <div className="board-camera" style={{ transform }}>
        <svg className="board-svg" viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} preserveAspectRatio="xMidYMid meet" aria-label="Virtuelna LPRS1 MAX1000 Shield ploča">
          <defs>
            <linearGradient id="pcbMask" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#10893f" />
              <stop offset="0.55" stopColor="#0b7536" />
              <stop offset="1" stopColor="#086530" />
            </linearGradient>
            <pattern id="maskGrain" width="6" height="6" patternUnits="userSpaceOnUse">
              <rect width="6" height="6" fill="transparent" />
              <circle cx="1" cy="1" r="0.5" fill="#000" opacity="0.06" />
              <circle cx="4" cy="3.5" r="0.45" fill="#fff" opacity="0.04" />
            </pattern>
            <linearGradient id="moduleMask" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#0f7a3a" />
              <stop offset="1" stopColor="#0a6230" />
            </linearGradient>
            <linearGradient id="chipSheen" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#262a29" />
              <stop offset="1" stopColor="#151817" />
            </linearGradient>
            <linearGradient id="usbMetal" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#d9dcda" />
              <stop offset="1" stopColor="#8d928f" />
            </linearGradient>
            <linearGradient id="digitBody" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#5a5d5b" />
              <stop offset="1" stopColor="#474a48" />
            </linearGradient>
            <linearGradient id="switchBody" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#d4d7d4" />
              <stop offset="0.5" stopColor="#f2f3f1" />
              <stop offset="1" stopColor="#c3c6c3" />
            </linearGradient>
            <linearGradient id="knob" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#fafbf9" />
              <stop offset="1" stopColor="#b8bcb9" />
            </linearGradient>
            <linearGradient id="tactBody" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#3a3d3c" />
              <stop offset="1" stopColor="#232625" />
            </linearGradient>
            <radialGradient id="tactCap" cx="0.4" cy="0.35" r="0.7">
              <stop offset="0" stopColor="#3b3f3e" />
              <stop offset="1" stopColor="#141615" />
            </radialGradient>
            <radialGradient id="dotDiffuser" cx="0.5" cy="0.45" r="0.6">
              <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
              <stop offset="0.55" stopColor="#ffffff" stopOpacity="0.25" />
              <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
            <filter id="segGlow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="1.6" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            <filter id="ledGlow" x="-200%" y="-200%" width="500%" height="500%">
              <feGaussianBlur stdDeviation="2.4" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            <filter id="matrixBloom" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="7" />
            </filter>
            <filter id="boardShadow" x="-10%" y="-10%" width="125%" height="130%">
              <feDropShadow dx="0" dy="10" stdDeviation="10" floodColor="#000" floodOpacity="0.55" />
            </filter>
          </defs>

          {/* PCB with edge thickness */}
          <g filter="url(#boardShadow)">
            <rect x={PCB.x} y={PCB.y + 5} width={PCB.w} height={PCB.h} rx="7" fill="#063d1e" />
            <rect x={PCB.x} y={PCB.y} width={PCB.w} height={PCB.h} rx="7" fill="url(#pcbMask)" stroke="#0d5a2c" strokeWidth="1.5" />
            <rect x={PCB.x} y={PCB.y} width={PCB.w} height={PCB.h} rx="7" fill="url(#maskGrain)" />
          </g>
          <Traces />

          {/* mounting holes */}
          {[[66, 56], [744, 460]].map(([cx, cy]) => (
            <g key={cx}>
              <circle cx={cx} cy={cy} r="11" fill="#d8c17a" opacity="0.9" />
              <circle cx={cx} cy={cy} r="8" fill="url(#usbMetal)" stroke="#5c605e" />
              <path d={`M${cx - 5} ${cy} H${cx + 5} M${cx} ${cy - 5} V${cy + 5}`} stroke="#4d514f" strokeWidth="1.8" />
            </g>
          ))}

          {/* 3.5 mm audio jacks and header above the displays */}
          {[[126, 8], [234, 8]].map(([x, y]) => (
            <g key={x}>
              <rect x={x} y={y} width="50" height="64" rx="4" fill="#1d2433" stroke="#0e121a" />
              <rect x={x + 8} y={y + 4} width="34" height="26" rx="3" fill="#283247" />
              <circle cx={x + 25} cy={y + 17} r="7" fill="#0b0d12" stroke="#4b5874" />
            </g>
          ))}
          {[[100, 46], [110, 46], [206, 46], [216, 46]].map(([x, y]) => <rect key={`${x}`} x={x} y={y} width="6" height="22" rx="1" fill="#111" />)}
          {[0, 1, 2].map((i) => <rect key={i} x={312 + i * 10} y={52} width="7" height="7" fill="#c9a24a" />)}

          {/* Four 7-segment displays: digit 3 is leftmost, digit 0 rightmost */}
          {[3, 2, 1, 0].map((digit, position) => (
            <Digit key={digit} index={digit} x={digitX(position)} segments={board.sevenSegment[digit] ?? []} levels={board.levels?.segments[digit]} />
          ))}

          {/* RGB 8×8 matrix module (overhangs PCB) */}
          <g aria-label="RGB 8×8 matrica" role="img">
            <rect x={MATRIX.x + 2} y={MATRIX.y + 6} width={MATRIX.size} height={MATRIX.size} rx="2" fill="#000" opacity="0.5" />
            <rect x={MATRIX.x} y={MATRIX.y} width={MATRIX.size} height={MATRIX.size} rx="2" fill="#17191a" stroke="#050606" />
            <g filter="url(#matrixBloom)" opacity="0.55">
              {board.matrix.flatMap((row, r) => row.map((mask, c) => mask ? (
                <circle key={`b${r}-${c}`} cx={MATRIX.x + cell * (c + 0.5)} cy={MATRIX.y + cell * (r + 0.5)} r={cell * 0.42} fill={MATRIX_RGB[mask]} />
              ) : null))}
            </g>
            {board.matrix.flatMap((row, r) => row.map((mask, c) => {
              const cx = MATRIX.x + cell * (c + 0.5);
              const cy = MATRIX.y + cell * (r + 0.5);
              return (
                <g key={`${r}-${c}`}>
                  <circle cx={cx} cy={cy} r={cell * 0.36} fill={mask ? MATRIX_RGB[mask] : "#cfd3cd"} opacity={mask ? glow(board.levels?.matrix[r]?.[c]) : 0.86} />
                  {mask ? <circle cx={cx} cy={cy} r={cell * 0.34} fill="url(#dotDiffuser)" opacity="0.75" /> : (
                    <path d={`M${cx - 4} ${cy + 3} v-6 M${cx} ${cy + 3} v-6 M${cx + 4} ${cy + 3} v-6`} stroke="#9ca19a" strokeWidth="0.9" />
                  )}
                </g>
              );
            }))}
          </g>

          <Max1000 leds={board.leds} levels={board.levels?.leds} />

          {/* switch row */}
          <rect x={SWITCHES.x - 12} y={SWITCHES.y - 14} width={8 * SWITCHES.pitch + 14} height="6" fill="none" />
          {Array.from({ length: 8 }, (_, i) => 7 - i).map((bit) => (
            <SlideSwitch key={bit} bit={bit} on={inputs.switches[bit]} onToggle={onToggleSwitch} />
          ))}
          {/* SMD resistors/caps around switches */}
          {Array.from({ length: 8 }, (_, i) => (
            <rect key={i} x={SWITCHES.x + 4 + i * SWITCHES.pitch} y={SWITCHES.y - 14} width="12" height="5" rx="0.8" fill="#c7b38c" />
          ))}

          {/* support logic ICs between matrix and buttons */}
          {[[384, 232], [384, 296]].map(([x, y]) => (
            <g key={y}>
              <rect x={x} y={y} width="30" height="22" rx="1.5" fill="#151817" />
              {Array.from({ length: 5 }, (_, i) => <rect key={i} x={x + 3 + i * 5.5} y={y - 3} width="2.4" height="3" fill="#b9bcb8" />)}
              {Array.from({ length: 5 }, (_, i) => <rect key={`b${i}`} x={x + 3 + i * 5.5} y={y + 22} width="2.4" height="3" fill="#b9bcb8" />)}
            </g>
          ))}

          {/* traffic light (vertical, right of the matrix) */}
          <g aria-label={`Semafor: ${TRAFFIC.filter((t) => board.traffic[t.key]).map((t) => t.key).join(", ") || "ugašen"}`} role="img">
            {TRAFFIC.map((light) => {
              const on = board.traffic[light.key];
              const level = glow(board.levels?.traffic[["red", "yellow", "green"].indexOf(light.key)]);
              return (
                <g key={light.key}>
                  {on && <circle cx={413} cy={light.y} r="20" fill={light.on} opacity={0.35 * level} filter="url(#matrixBloom)" />}
                  <circle cx={413} cy={light.y} r="11" fill={on ? light.on : light.off} stroke="#0a2a14" opacity={on ? level : 1} />
                  <ellipse cx={410} cy={light.y - 4} rx="5" ry="3" fill="#fff" opacity={on ? 0.55 : 0.18} />
                </g>
              );
            })}
            <SilkText x={432} y={474} size={6} anchor="start">D4</SilkText>
          </g>

          {BUTTONS.map((button) => (
            <PushButton key={button.name} {...button} pressed={inputs.buttons[button.name]} onPress={onButton} />
          ))}

          {/* silkscreen */}
          <text x={712} y={364} className="silk brand" textAnchor="middle">LPRS1</text>
          <text x={712} y={378} className="silk brand" textAnchor="middle">MAX1000</text>
          <text x={712} y={392} className="silk brand" textAnchor="middle">Shield</text>
          <text x={712} y={406} className="silk brand" textAnchor="middle">v1.0</text>
          {["R25", "R37", "C16", "R97", "R103", "C26", "R91", "R89", "Q15", "R88", "R92", "R95"].map((label, i) => (
            <SilkText key={label} x={[470, 520, 440, 598, 636, 540, 478, 452, 470, 496, 530, 548][i]} y={[214, 300, 288, 336, 304, 356, 362, 476, 484, 476, 478, 432][i]} size={5}>{label}</SilkText>
          ))}

          {showPins && <PinLabels />}
        </svg>
      </div>
      <div className="view-controls" role="toolbar" aria-label="Pogled na ploču">
        <select className="focus-select" value={focus} onChange={(e) => focusOn(e.target.value)} aria-label="Fokus na deo ploče" title="Uvećaj jedan deo ploče (dupli klik na ploču uvećava to mesto, Shift + dupli klik umanjuje)">
          <option value="">Cela ploča</option>
          {FOCUS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        <span className="sep" />
        <button className="icon-btn" onClick={() => zoomBy(1 / 1.15)} title="Udalji (Ctrl + točkić)" aria-label="Udalji"><MagnifyingGlassMinus /></button>
        <span className="zoom-readout">{Math.round(view.zoom * 100)}%</span>
        <button className="icon-btn" onClick={() => zoomBy(1.15)} title="Približi (Ctrl + točkić)" aria-label="Približi"><MagnifyingGlassPlus /></button>
        <span className="sep" />
        <button className={`icon-btn ${view.tilt === 0 && view.yaw === 0 ? "active" : ""}`} onClick={() => setView((v) => ({ ...v, tilt: 0, yaw: 0 }))} title="Pogled odozgo" aria-label="Pogled odozgo"><Square /></button>
        <button className={`icon-btn ${view.tilt > 0 ? "active" : ""}`} onClick={() => setView((v) => ({ ...v, tilt: 22, yaw: -6 }))} title="Nagnut 3D pogled (Alt + prevlačenje za rotaciju)" aria-label="Nagnut pogled"><Cube /></button>
        <button className="text-btn" onClick={() => { setFocus(""); setView(view.tilt === 0 && view.zoom === 1 ? FLAT_VIEW : DEFAULT_VIEW); }} title="Vrati podrazumevani pogled"><ArrowCounterClockwise /> Reset view</button>
      </div>
    </div>
  );
});

/** LPRS1 pin of every board part, drawn next to the part itself (from the course pin table). */
const SWITCH_PINS = ["M3", "L3", "M2", "M1", "N3", "N2", "K2", "K1"]; // SW0..SW7
const LED_PINS = ["A8", "A9", "A11", "A10", "B10", "C9", "C10", "D8"]; // LED0..LED7
const COLUMN_PINS = ["H8", "K10", "H5", "H4", "J1", "J2", "L12", "J12"]; // column 0..7 = segment a..dp
const BUTTON_PINS: Record<ButtonName, string> = { up: "E1", down: "C1", left: "D1", right: "E3", center: "C2", reset: "F1", user: "E6" };
const TRAFFIC_PINS = { red: "H13", yellow: "E4", green: "B1" };

function PinTag({ x, y, text, anchor = "middle", rotate = false }: { x: number; y: number; text: string; anchor?: "start" | "middle" | "end"; rotate?: boolean }) {
  const width = text.length * 4.05 + 6;
  const left = anchor === "middle" ? -width / 2 : anchor === "end" ? -width : 0;
  return (
    <g transform={`translate(${x} ${y})${rotate ? " rotate(-90)" : ""}`}>
      <rect x={left} y={-5.5} width={width} height={11} rx={2.5} />
      <text x={left + width / 2} y={0.4} textAnchor="middle" dominantBaseline="middle">{text}</text>
    </g>
  );
}

function PinLabels() {
  const cell = MATRIX.size / 8;
  return (
    <g className="pin-tags" aria-hidden="true">
      {/* switches: above each switch (below them are the SW labels and the UP button) */}
      {SWITCH_PINS.map((pin, bit) => (
        <PinTag key={`sw${bit}`} x={SWITCHES.x + (7 - bit) * SWITCHES.pitch + SWITCHES.w / 2} y={SWITCHES.y - 25} text={pin} />
      ))}
      {/* push buttons: right of each button */}
      {BUTTONS.map((b) => <PinTag key={b.name} x={b.x + 23} y={b.y - 14} text={BUTTON_PINS[b.name]} anchor="start" />)}
      {/* MAX1000 user LEDs: above each LED, rotated so neighbours do not overlap */}
      {LED_PINS.map((pin, bit) => (
        <PinTag key={`led${bit}`} x={MODULE.x + 214 + (7 - bit) * 13} y={MODULE.y + MODULE.h - 40} text={pin} rotate />
      ))}
      <PinTag x={MODULE.x + 150} y={MODULE.y + MODULE.h - 14} text="USER E6 · takt H6" />
      {/* matrix columns = 7-segment segments a..dp (same active-low lines) */}
      {COLUMN_PINS.map((pin, c) => (
        <PinTag key={`col${c}`} x={MATRIX.x + cell * (c + 0.5)} y={MATRIX.y + 7} text={pin} />
      ))}
      <PinTag x={DIGITS.x + 4} y={DIGITS.y - 24} anchor="start" text="segmenti a…dp = kolone 0…7 (aktivni na 0)" />
      <PinTag x={DIGITS.x + 4} y={DIGITS.y - 11} anchor="start" text="red/cifra J13 K11 K12 · boja/7-seg J10 H10" />
      {/* traffic light */}
      {TRAFFIC.map((light) => <PinTag key={light.key} x={428} y={light.y} text={TRAFFIC_PINS[light.key]} anchor="start" />)}
    </g>
  );
}

