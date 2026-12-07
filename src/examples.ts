import type { ProjectFile } from "./types";
import { DEMO_QSF, DEMO_VHDL } from "./demo";

export type Example = { id: string; title: string; description: string; top: string; files: ProjectFile[] };

const raw = import.meta.glob("../examples/**/*.{vhd,vhdl,qsf,sdc}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const DESCRIPTIONS: Record<string, [string, string]> = {
  led_switches: ["Prekidači → LED", "Kombinaciona mreža: o_led <= i_sw."],
  counter: ["Brojač na LED", "8-bitni brojač; UP dozvoljava brojanje, RESET briše."],
  seg7_hex: ["7-segmentni heks prikaz", "Multipleks 4 displeja: prekidači i broj pritisaka tastera UP."],
  traffic_fsm: ["FSM semafor", "Murov automat; CENTER menja stanje, SW0 uključuje treptanje."],
  blink_divider: ["Brojač 2 Hz (pravi delitelj)", "Delitelj 12 MHz → 2 Hz bez skraćivanja; u brzom engine-u radi u realnom vremenu."],
};

const grouped = new Map<string, ProjectFile[]>();
for (const [path, content] of Object.entries(raw)) {
  const match = path.match(/examples\/([^/]+)\/(.+)$/);
  if (!match) continue;
  const list = grouped.get(match[1]) ?? [];
  list.push({ name: match[2], content });
  grouped.set(match[1], list);
}

export const EXAMPLES: Example[] = [
  {
    id: "lprs1_demo", title: "LPRS1 demo", top: "lprs1_demo",
    description: "Brojač, LED, RGB matrica i semafor — koristi sve izlaze ploče.",
    files: [{ name: "lprs1_demo.vhd", content: DEMO_VHDL }, { name: "lprs1_demo.qsf", content: DEMO_QSF }],
  },
  ...[...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, files]) => ({
    id,
    title: DESCRIPTIONS[id]?.[0] ?? id,
    description: DESCRIPTIONS[id]?.[1] ?? "",
    top: files.find((f) => f.name.endsWith(".qsf"))?.content.match(/TOP_LEVEL_ENTITY\s+"?(\w+)/i)?.[1] ?? id,
    files: files.sort((a, b) => Number(/\.qsf$/i.test(a.name)) - Number(/\.qsf$/i.test(b.name))),
  })),
];

/** Best-effort detection of top level and clock period from loaded project files. */
export function detectProject(files: ProjectFile[]): { top: string | null; clockNs: number | null } {
  const qsf = files.find((f) => /\.qsf$/i.test(f.name));
  const qpf = files.find((f) => /\.qpf$/i.test(f.name));
  const sdc = files.find((f) => /\.sdc$/i.test(f.name));
  let top = qsf?.content.match(/TOP_LEVEL_ENTITY\s+"?(\w+)/i)?.[1] ?? qpf?.content.match(/PROJECT_REVISION\s*=\s*"?(\w+)/i)?.[1] ?? null;
  if (!top) {
    const vhd = files.find((f) => /\.vhdl?$/i.test(f.name) && !/_tb\.vhdl?$/i.test(f.name));
    top = vhd?.content.match(/entity\s+(\w+)\s+is/i)?.[1] ?? null;
  }
  const period = sdc?.content.match(/create_clock[^\n]*-period\s+([\d.]+)/i)?.[1];
  return { top, clockNs: period ? Number(period) : null };
}
