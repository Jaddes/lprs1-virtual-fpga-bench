import { useEffect, useRef } from "react";
import type { WaveSignal } from "./types";

export function Waveform({ signals }: { signals: WaveSignal[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = Math.max(250, signals.length * 38 + 44);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.fillStyle = "#07100e";
    ctx.fillRect(0, 0, width, height);
    const labelWidth = 150;
    const right = width - 18;
    const maxTime = Math.max(1, ...signals.flatMap((s) => s.events.map((e) => e.t)));
    ctx.font = "11px 'IBM Plex Mono', monospace";
    ctx.strokeStyle = "rgba(132, 168, 156, .12)";
    for (let i = 0; i <= 8; i += 1) {
      const x = labelWidth + ((right - labelWidth) * i) / 8;
      ctx.beginPath(); ctx.moveTo(x, 24); ctx.lineTo(x, height); ctx.stroke();
      ctx.fillStyle = "#6e8b82";
      ctx.fillText(`${Math.round((maxTime * i) / 8)} ns`, x + 3, 16);
    }
    signals.forEach((signal, row) => {
      const y = 44 + row * 38;
      ctx.fillStyle = "#bfd0ca";
      ctx.fillText(signal.name.length > 20 ? `…${signal.name.slice(-19)}` : signal.name, 12, y + 4);
      if (signal.width > 1) {
        ctx.strokeStyle = "#55d6a9";
        ctx.beginPath();
        ctx.moveTo(labelWidth, y - 9); ctx.lineTo(right, y - 9);
        ctx.moveTo(labelWidth, y + 9); ctx.lineTo(right, y + 9); ctx.stroke();
        signal.events.forEach((event, index) => {
          const x = labelWidth + ((right - labelWidth) * event.t) / maxTime;
          const next = signal.events[index + 1];
          const nx = next ? labelWidth + ((right - labelWidth) * next.t) / maxTime : right;
          ctx.fillStyle = "#a6c9bd";
          ctx.fillText(event.v, x + 4, y + 4, Math.max(0, nx - x - 5));
          if (index) { ctx.beginPath(); ctx.moveTo(x, y - 9); ctx.lineTo(x + 5, y + 9); ctx.stroke(); }
        });
      } else {
        ctx.strokeStyle = "#66e8b6";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        signal.events.forEach((event, index) => {
          const x = labelWidth + ((right - labelWidth) * event.t) / maxTime;
          const yv = event.v === "1" ? y - 10 : y + 10;
          if (index === 0) ctx.moveTo(x, yv); else ctx.lineTo(x, yv);
          const next = signal.events[index + 1];
          const nx = next ? labelWidth + ((right - labelWidth) * next.t) / maxTime : right;
          ctx.lineTo(nx, yv);
        });
        ctx.stroke();
      }
    });
  }, [signals]);

  return <canvas ref={canvasRef} className="wave-canvas" aria-label="Vremenski dijagram signala" />;
}
