import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { NODE_PREFIX, PSEUDO } from "shared/diagram";
import { MARKS, type Mark } from "src/components/visualize/source";
import { cn } from "src/utils/cn";

// A flowchart's boxes drawn by the page instead of mermaid: mermaid lays the chart out, then each node's group is
// emptied and a component takes its place, drawing the same shape from the theme's tokens and answering the reader.

export type Edge = { id: string; start: string; end: string };
// paint turns off the fill or the outline where mermaid did: some shapes are a fill path under an outline path.
type Shape = { tag: "rect" | "polygon" | "path" | "circle" | "ellipse"; attrs: Record<string, string>; paint: string };
// part is the node's id in the diagram's data, which compile() prefixed to make the id mermaid has.
export type FlowNode = {
  id: string;
  part: string;
  slot: SVGGElement;
  shapes: Shape[];
  label: string;
  box: Record<string, string>;
  mark: Mark | null;
};
export type Flow = { root: SVGSVGElement; nodes: FlowNode[]; edges: Edge[] };

const TAGS = new Set(["rect", "polygon", "path", "circle", "ellipse"]);
const GEOMETRY = ["x", "y", "width", "height", "points", "d", "transform", "cx", "cy", "r", "rx", "ry"];
const NODE_ID = /-flowchart-(.+)-\d+$/;

const attrs = (el: Element, names: string[]) =>
  Object.fromEntries(names.flatMap(name => (el.hasAttribute(name) ? [[name, el.getAttribute(name) ?? ""]] : [])));

// A node's shapes, through any groups mermaid wrapped them in, each carrying its groups' transforms.
function shapesOf(el: Element, outer = ""): Shape[] {
  const transform = `${outer} ${el.getAttribute("transform") ?? ""}`.trim();
  if (el.tagName === "g") {
    return [...el.children].flatMap(child => shapesOf(child, transform));
  }
  if (!TAGS.has(el.tagName)) {
    return [];
  }
  return [
    {
      tag: el.tagName as Shape["tag"],
      attrs: { ...attrs(el, GEOMETRY), ...(transform ? { transform } : {}) },
      paint: cn(el.getAttribute("fill") === "none" && "fill-none", el.getAttribute("stroke") === "none" && "stroke-none"),
    },
  ];
}

// Reads what mermaid drew for each node, then empties the node for the component to fill.
export function takeNodes(root: SVGSVGElement): FlowNode[] {
  return [...root.querySelectorAll<SVGGElement>("g.node")].flatMap(slot => {
    const id = NODE_ID.exec(slot.id)?.[1];
    // A state diagram's start and end dots stay as mermaid drew them: they are no part to pick.
    if (!id || PSEUDO.test(id)) {
      return [];
    }
    const label = slot.querySelector(":scope > g.label");
    const object = label?.querySelector("foreignObject");
    const node: FlowNode = {
      id,
      part: id.startsWith(NODE_PREFIX) ? id.slice(NODE_PREFIX.length) : id,
      slot,
      shapes: [...slot.children].filter(child => child !== label).flatMap(child => shapesOf(child)),
      label: (label?.querySelector<HTMLElement>(".nodeLabel")?.textContent ?? "").trim(),
      box: { ...attrs(label ?? slot, ["transform"]), ...(object ? attrs(object, ["width", "height"]) : {}) },
      mark: MARKS.find(mark => slot.classList.contains(mark)) ?? null,
    };
    // Mermaid's own rules are scoped to `.node`, and would outrank the component's classes.
    slot.removeAttribute("class");
    slot.replaceChildren();
    return [node];
  });
}

const FILL: Record<Mark | "plain", string> = {
  plain: "fill-muted stroke-muted-foreground",
  added: "fill-diff-add stroke-success stroke-2",
  changed: "fill-accent stroke-primary stroke-2",
  removed: "fill-diff-del stroke-danger stroke-2 [stroke-dasharray:5_3]",
};

function Node({
  node,
  part,
  lit,
  dim,
  pinned,
  onHover,
  onPin,
}: {
  node: FlowNode;
  part?: string;
  lit: boolean;
  dim: boolean;
  pinned: boolean;
  onHover: (on: boolean) => void;
  // Left out when the diagram's own listener does the picking.
  onPin?: () => void;
}) {
  const keys = (event: KeyboardEvent) => {
    if (onPin && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onPin();
    }
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG group can't be a <button>
    <g
      role="button"
      tabIndex={0}
      aria-pressed={pinned}
      data-part={part}
      data-mark={node.mark ?? undefined}
      aria-label={node.label}
      className={cn("group cursor-pointer outline-none transition-opacity", dim && "opacity-30")}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      onClick={onPin}
      onKeyDown={keys}
    >
      {node.shapes.map(({ tag: Tag, attrs: geometry, paint }, index) => (
        <Tag
          // biome-ignore lint/suspicious/noArrayIndexKey: a node's shapes are fixed once drawn
          key={index}
          {...geometry}
          className={cn(
            FILL[node.mark ?? "plain"],
            "[rx:var(--radius)] [ry:var(--radius)] transition-[stroke,stroke-width]",
            lit && "stroke-primary stroke-2",
            "group-focus-visible:stroke-ring group-focus-visible:stroke-[3]",
            paint,
          )}
        />
      ))}
      <foreignObject width={node.box.width} height={node.box.height} transform={node.box.transform}>
        <div className="text-balance text-center text-[14px] text-foreground leading-normal">{node.label}</div>
      </foreignObject>
    </g>
  );
}

// With parts the chart was written as data: its boxes and lines are parts, picked through the diagram's own listener
// (they carry data-part), and the picked one is lit as a pinned box is. Without, a click pins a box here.
type FlowParts = { edges: string[]; marks: (Mark | undefined)[]; picked: string | null; onPick?: (part: string | null) => void };

export function FlowNodes({ root, nodes, edges, parts }: Flow & { parts?: FlowParts }) {
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const pickedNode = parts ? (nodes.find(node => node.part === parts.picked)?.id ?? null) : pinned;
  const pickedEdge = parts?.picked ? edges[parts.edges.indexOf(parts.picked)] : undefined;
  const active = pickedNode ?? (pickedEdge ? null : hover);
  const near = useMemo(() => {
    if (pickedEdge) {
      return new Set([pickedEdge.start, pickedEdge.end]);
    }
    return active
      ? new Set([active, ...edges.flatMap(edge => (edge.start === active ? [edge.end] : edge.end === active ? [edge.start] : []))])
      : null;
  }, [active, pickedEdge, edges]);

  // The lines are still mermaid's, so they are lit through attributes visualize.css styles.
  useEffect(() => {
    root.toggleAttribute("data-focus", Boolean(active || pickedEdge));
    for (const edge of edges) {
      const lit = edge === pickedEdge || edge.start === active || edge.end === active;
      for (const el of root.querySelectorAll(`[data-id="${CSS.escape(edge.id)}"]`)) {
        (el.closest(".edgeLabel") ?? el).toggleAttribute("data-lit", lit);
      }
    }
  }, [root, edges, active, pickedEdge]);

  // A line is a pixel wide, so each gets a wide unseen copy to take the click.
  const edgeParts = parts?.edges;
  const marks = parts?.marks;
  useEffect(() => {
    if (!edgeParts) {
      return;
    }
    edges.forEach((edge, at) => {
      const part = edgeParts[at];
      for (const el of root.querySelectorAll(`[data-id="${CSS.escape(edge.id)}"]`)) {
        const target = el.closest(".edgeLabel") ?? el;
        if (!part || target.hasAttribute("data-part")) {
          continue;
        }
        target.setAttribute("data-part", part);
        if (target instanceof SVGPathElement) {
          target.setAttribute("data-mark", marks?.[at] ?? "");
          const hit = target.cloneNode() as SVGPathElement;
          for (const name of ["data-id", "id", "class", "style", "marker-end", "marker-start"]) {
            hit.removeAttribute(name);
          }
          hit.setAttribute("class", "prg-hit");
          target.after(hit);
        }
      }
    });
  }, [root, edges, edgeParts, marks]);

  const onPick = parts?.onPick;
  useEffect(() => {
    if (!active && !pickedEdge) {
      return;
    }
    const clear = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinned(null);
        setHover(null);
        onPick?.(null);
      }
    };
    window.addEventListener("keydown", clear);
    return () => window.removeEventListener("keydown", clear);
  }, [active, pickedEdge, onPick]);

  return nodes.map(node =>
    createPortal(
      <Node
        node={node}
        part={parts ? node.part : undefined}
        lit={node.id === active}
        dim={Boolean(near && !near.has(node.id))}
        pinned={node.id === pickedNode}
        onHover={on => setHover(on ? node.id : current => (current === node.id ? null : current))}
        onPin={parts ? undefined : () => setPinned(current => (current === node.id ? null : node.id))}
      />,
      node.slot,
      node.id,
    ),
  );
}
