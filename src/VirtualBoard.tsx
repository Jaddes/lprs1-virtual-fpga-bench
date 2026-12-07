import type { CSSProperties } from "react";
import type { BoardState, InputState } from "./types";

const BUTTONS = [
  ["up", "UP"], ["left", "LEFT"], ["center", "CENTER"],
  ["right", "RIGHT"], ["down", "DOWN"], ["reset", "RESET"],
] as const;

const segmentClass = (on: boolean) => `seg ${on ? "seg-on" : ""}`;

function Digit({ segments }: { segments: boolean[] }) {
  return (
    <div className="digit" aria-label={`segmenti ${segments.map(Number).join("")}`}>
      <i className={`${segmentClass(segments[0])} a`} /><i className={`${segmentClass(segments[1])} b`} />
      <i className={`${segmentClass(segments[2])} c`} /><i className={`${segmentClass(segments[3])} d`} />
      <i className={`${segmentClass(segments[4])} e`} /><i className={`${segmentClass(segments[5])} f`} />
      <i className={`${segmentClass(segments[6])} g`} /><i className={`${segmentClass(segments[7])} dp`} />
    </div>
  );
}

export function VirtualBoard({ board, inputs, setSwitch, setButton, displayMode }: {
  board: BoardState;
  inputs: InputState;
  setSwitch: (index: number) => void;
  setButton: (name: string, pressed: boolean) => void;
  displayMode: "matrix" | "seven";
}) {
  return (
    <section className="board-shell" aria-label="Virtuelna LPRS1 ploča">
      <div className="board-topline"><span>LPRS1 MAX1000 SHIELD</span><b>VIRTUAL I/O</b></div>
      <div className="board-grid">
        <div className="display-zone">
          <div className={`matrix ${displayMode === "matrix" ? "is-visible" : "is-muted"}`}>
            {board.matrix.flatMap((row, r) => row.map((color, c) => (
              <span key={`${r}-${c}`} className="matrix-pixel" style={{ "--pixel": color } as CSSProperties} />
            )))}
          </div>
          <div className={`seven-bank ${displayMode === "seven" ? "is-visible" : "is-muted"}`}>
            {board.sevenSegment.map((segments, index) => <Digit key={index} segments={segments} />)}
          </div>
        </div>

        <div className="controls-zone">
          <div className="fpga-module"><span>MAX1000</span><small>10M16SAU169</small><i /></div>
          <div className="led-bank" aria-label="LED indikatori">
            {board.leds.map((on, i) => <span key={i} className={`led ${on ? "led-on" : ""}`} title={`LED ${7 - i}`} />)}
          </div>
          <div className="switch-bank">
            {inputs.switches.map((on, i) => (
              <button key={i} className={`toggle ${on ? "on" : ""}`} onClick={() => setSwitch(i)} aria-pressed={on}>
                <span /><small>SW{7 - i}</small>
              </button>
            ))}
          </div>
          <div className="button-layout">
            {BUTTONS.map(([name, label]) => (
              <button key={name} className={`push ${inputs.buttons[name] ? "pressed" : ""}`}
                onPointerDown={() => setButton(name, true)} onPointerUp={() => setButton(name, false)}
                onPointerLeave={() => setButton(name, false)}>
                <span />{label}
              </button>
            ))}
            <div className="traffic" aria-label="Semafor">
              <span className={board.traffic.red ? "red on" : "red"} />
              <span className={board.traffic.yellow ? "yellow on" : "yellow"} />
              <span className={board.traffic.green ? "green on" : "green"} />
            </div>
          </div>
        </div>
      </div>
      <div className="board-footer"><span>12 MHz OSC</span><span>ACTIVE HIGH I/O</span><span>PIN PROFILE v1.0</span></div>
    </section>
  );
}
