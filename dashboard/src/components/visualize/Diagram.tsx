import { useEffect, useMemo, useRef, useState } from "react";

import { compile, type DiagramModel, NODE_PREFIX, partsOf } from "shared/diagram";
import { type Flow, FlowNodes, takeNodes } from "src/components/visualize/flow";
import { decorate, type Folds, foldedLines, parse, type Toggle } from "src/components/visualize/fold";
import { type DiagramTheme, renderDiagram } from "src/components/visualize/mermaid";
import { makeButtons, markParts, tagSequence, tagShapes } from "src/components/visualize/parts";
import { diagramKind, prepare } from "src/components/visualize/source";
import "src/components/visualize/visualize.css";

// card: across its card, but never shrinking the labels under MIN_LABEL pixels (its box scrolls sideways instead) nor
// enlarging past 1.5x. width: across its column, up to twice its natural size, for the full-screen viewer to scroll.
type Fit = "card" | "width";
const MIN_LABEL = 11;
// And no larger than the page's body text, however much room the card has.
const MAX_LABEL = 14;

const NO_PARTS = new Set<string>();

const viewBox = (svg: SVGSVGElement) => (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);

// The drawing's typical label size in its own units, from the styles mermaid gave it.
function labelSize(svg: SVGSVGElement) {
  const sizes = [...svg.querySelectorAll("text, foreignObject span")]
    .map(label => Number.parseFloat(getComputedStyle(label).fontSize))
    .filter(size => size > 0)
    .sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] ?? 14;
}

export function DiagramView({
  source: given,
  data,
  theme,
  folds,
  onToggle,
  fit,
  picked = null,
  onPick,
  noted = NO_PARTS,
  stale = NO_PARTS,
  off = NO_PARTS,
  follow = false,
}: {
  source: string;
  // The diagram as data, when it was written that way: its parts can then be picked, and source is ignored.
  data?: DiagramModel | null;
  theme: DiagramTheme;
  folds: Folds;
  onToggle?: Toggle;
  fit: Fit;
  picked?: string | null;
  onPick?: (part: string | null) => void;
  // The parts with notes on them, and those whose linked code the checkout has since changed.
  noted?: Set<string>;
  stale?: Set<string>;
  // While stepping: the parts on branches not taken, drawn faint, and follow keeps the picked part in view.
  off?: Set<string>;
  follow?: boolean;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const compiled = useMemo(() => (data ? compile(data) : null), [data]);
  const source = compiled?.source ?? given;
  const model = useMemo(() => (diagramKind(source) === "sequenceDiagram" ? parse(source) : null), [source]);
  const [error, setError] = useState<string | null>(null);
  const [unmatched, setUnmatched] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [drawn, setDrawn] = useState(0);
  const toggle = useRef(onToggle);
  toggle.current = onToggle;
  const pick = useRef({ picked, onPick });
  pick.current = { picked, onPick };
  const interactive = Boolean(onToggle);
  const label = useRef(14);
  const parts = useMemo(() => (data ? partsOf(data) : []), [data]);
  const edited = useMemo(() => new Set(parts.filter(part => part.edited).map(part => part.id)), [parts]);

  const size = () => {
    const root = host.current?.querySelector("svg");
    const [, , width = 0, height = 0] = root ? viewBox(root) : [];
    if (!root || !host.current || !width || !height) {
      return;
    }
    const across = host.current.clientWidth / width;
    const scale =
      fit === "width" ? Math.min(2, across) : Math.min(1.5, MAX_LABEL / label.current, Math.max(across, MIN_LABEL / label.current));
    root.style.maxWidth = "none";
    root.style.width = `${Math.floor(width * scale)}px`;
    root.style.height = `${Math.floor(height * scale)}px`;
  };
  const resize = useRef(size);
  resize.current = size;

  useEffect(() => {
    const again = () => resize.current();
    const watch = new ResizeObserver(again);
    if (host.current) {
      watch.observe(host.current);
    }
    window.addEventListener("resize", again);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", again);
    };
  }, []);

  useEffect(() => {
    let stale = false;
    const lines = model ? foldedLines(model, folds) : null;
    const text = prepare(lines ? lines.map(line => line.text).join("\n") : source, theme.marks);
    renderDiagram(text, theme).then(
      ({ svg, edges }) => {
        if (stale || !host.current) {
          return;
        }
        // Mermaid's own output, which its strict security level has already sanitised.
        host.current.innerHTML = svg;
        const root = host.current.querySelector("svg");
        let matched = true;
        if (root && model && lines) {
          const fold = interactive ? (kind: keyof Folds, ordinal: number) => toggle.current?.(kind, ordinal) : undefined;
          const headings = decorate(root, model, folds, fold, !compiled);
          if (compiled) {
            matched = tagSequence(root, lines, compiled.ids, headings);
          }
        }
        if (root && (data?.type === "class" || data?.type === "er")) {
          matched = tagShapes(root, data);
        }
        if (root && compiled) {
          // One listener for every part: a click or Enter on a part picks it, and on the picked one lets it go.
          const act = (event: Event) => {
            const id = (event.target as Element).closest("[data-part]")?.getAttribute("data-part");
            if (id && pick.current.onPick && (event.type === "click" || ["Enter", " "].includes((event as KeyboardEvent).key))) {
              event.preventDefault();
              pick.current.onPick(id === pick.current.picked ? null : id);
            }
          };
          root.addEventListener("click", act);
          root.addEventListener("keydown", act);
        }
        if (root) {
          label.current = labelSize(root);
          // A marked table tints every other row inline; its header and outline carry the mark alone.
          for (const row of root.querySelectorAll<SVGPathElement>(":is(.row-rect-odd, .row-rect-even) path[style]")) {
            row.style.removeProperty("fill");
          }
        }
        setUnmatched(!matched);
        setFlow(root && edges ? { root, nodes: takeNodes(root), edges } : null);
        setDrawn(count => count + 1);
        resize.current();
        setError(null);
      },
      (failure: unknown) => {
        if (!stale) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    );
    return () => {
      stale = true;
    };
  }, [source, model, compiled, data, folds, theme, interactive]);

  // After each drawing and each pick, once a flowchart's own parts are in place: drawn changes when they are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn and flow say when there is something new to mark
  useEffect(() => {
    const root = host.current?.querySelector("svg");
    if (root && data) {
      makeButtons(root, new Map(parts.map(part => [part.id, part.title])));
      markParts(root, picked, noted, edited, stale, off);
      if (follow) {
        root.querySelector("[data-picked]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }, [drawn, flow, data, parts, picked, noted, edited, stale, off, follow]);

  const flowParts = useMemo(() => {
    const lines = data?.type === "flow" ? data.edges : data?.type === "state" ? data.transitions : null;
    return lines && { edges: lines.map(line => line.id), marks: lines.map(line => line.mark), ends: lines };
  }, [data]);
  // A flowchart's lines are linked by place too, so only when each joins the boxes its part says.
  const linesMatch =
    !flow ||
    !flowParts ||
    flowParts.ends.every((line, at) => flow.edges[at]?.start === NODE_PREFIX + line.from && flow.edges[at]?.end === NODE_PREFIX + line.to);

  return (
    <>
      <span ref={host} className="prg-diagram block overflow-x-auto" hidden={Boolean(error)} />
      {flow && (
        <FlowNodes
          {...flow}
          parts={flowParts ? { edges: linesMatch ? flowParts.edges : [], marks: flowParts.marks, picked, onPick } : undefined}
        />
      )}
      {(unmatched || !linesMatch) && !error && (
        <span className="mt-2 block text-muted-foreground text-xs">
          Some of the lines couldn't be matched to their parts as drawn, so they aren't linked to code.
        </span>
      )}
      {error && (
        <span className="block text-left text-sm" role="alert">
          <span className="block text-danger">Mermaid couldn't draw this diagram: {error}</span>
          <span className="mt-2 block whitespace-pre-wrap font-mono text-muted-foreground text-xs">{source}</span>
        </span>
      )}
    </>
  );
}
