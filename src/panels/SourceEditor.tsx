import { Fragment, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { Diagnostic } from "../types";

const KEYWORDS = new Set(`abs access after alias all and architecture array assert attribute begin block body buffer bus case component configuration constant
disconnect downto else elsif end entity exit file for function generate generic group guarded if impure in inertial inout is label library linkage literal loop map
mod nand new next nor not null of on open or others out package port postponed procedure process pure range record register reject rem report return rol ror select
severity signal shared sla sll sra srl subtype then to transport type unaffected units until use variable wait when while with xnor xor`.split(/\s+/));
const TYPES = new Set("std_logic std_ulogic std_logic_vector std_ulogic_vector unsigned signed integer natural positive boolean bit bit_vector string time character real".split(" "));

function highlightLine(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const comment = text.indexOf("--");
  const code = comment >= 0 ? text.slice(0, comment) : text;
  const pattern = /("(?:[^"]|"")*"|'[01XZUWLH-]'|\b\d[\d_]*(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code))) {
    if (match.index > last) out.push(code.slice(last, match.index));
    const token = match[0];
    const lower = token.toLowerCase();
    let cls = "";
    if (token.startsWith('"') || token.startsWith("'")) cls = "tk-str";
    else if (/^\d/.test(token)) cls = "tk-num";
    else if (KEYWORDS.has(lower)) cls = "tk-kw";
    else if (TYPES.has(lower)) cls = "tk-type";
    out.push(cls ? <span key={match.index} className={cls}>{token}</span> : token);
    last = match.index + token.length;
  }
  if (last < code.length) out.push(code.slice(last));
  if (comment >= 0) out.push(<span key="c" className="tk-com">{text.slice(comment)}</span>);
  return out;
}

export function SourceEditor({ value, onChange, diagnostics, goto, language }: {
  value: string;
  onChange: (value: string) => void;
  diagnostics: Diagnostic[];
  goto: { line: number; column: number | null; nonce: number } | null;
  language: "vhdl" | "text";
}) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => value.split("\n"), [value]);
  const byLine = useMemo(() => {
    const map = new Map<number, Diagnostic>();
    diagnostics.forEach((d) => { if (d.line && (!map.has(d.line) || d.severity === "error")) map.set(d.line, d); });
    return map;
  }, [diagnostics]);

  const syncScroll = () => {
    const t = textRef.current;
    if (!t) return;
    if (highlightRef.current) { highlightRef.current.scrollTop = t.scrollTop; highlightRef.current.scrollLeft = t.scrollLeft; }
    if (gutterRef.current) gutterRef.current.scrollTop = t.scrollTop;
  };

  useEffect(() => {
    const t = textRef.current;
    if (!t || !goto) return;
    const before = lines.slice(0, goto.line - 1).join("\n").length + (goto.line > 1 ? 1 : 0);
    const offset = before + Math.max(0, (goto.column ?? 1) - 1);
    t.focus();
    t.setSelectionRange(offset, offset + (lines[goto.line - 1]?.length ?? 0) - Math.max(0, (goto.column ?? 1) - 1));
    const lineHeight = parseFloat(getComputedStyle(t).lineHeight) || 20;
    t.scrollTop = Math.max(0, (goto.line - 4) * lineHeight);
    syncScroll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goto?.nonce]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const t = event.currentTarget;
      const { selectionStart, selectionEnd } = t;
      const next = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`;
      onChange(next);
      requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = selectionStart + 2; });
    }
  };

  return (
    <div className="editor">
      <div className="gutter" ref={gutterRef} aria-hidden="true">
        {lines.map((_, i) => {
          const d = byLine.get(i + 1);
          return <div key={i} className={d ? `ln ${d.severity}` : "ln"} title={d?.message}>{i + 1}</div>;
        })}
        <div className="gutter-pad" />
      </div>
      <div className="editor-surface">
        <pre className="highlight" ref={highlightRef} aria-hidden="true">
          {lines.map((text, i) => {
            const d = byLine.get(i + 1);
            return (
              <Fragment key={i}>
                <span className={d ? `line-mark ${d.severity}` : undefined}>{language === "vhdl" ? highlightLine(text) : text}</span>
                {"\n"}
              </Fragment>
            );
          })}
          {"\n"}
        </pre>
        <textarea ref={textRef} value={value} spellCheck={false} wrap="off" onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll} onKeyDown={onKeyDown} aria-label="Izvorni kod" />
      </div>
    </div>
  );
}
