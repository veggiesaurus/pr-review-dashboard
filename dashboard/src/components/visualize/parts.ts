import { type ClassChart, type ErChart, NODE_PREFIX } from "shared/diagram";
import { type FoldedLine, isMessage, isNote, type Section } from "src/components/visualize/fold";
import { create } from "zustand";

// The part of a diagram the reader has picked, one at a time across the page, so a thread can pick one from outside.
export type Picked = { layer: number; index: number; part: string };
// stepping: the diagram being stepped through, and at each of its blocks with several branches the one taken.
type PartState = {
  picked: Picked | null;
  pick: (picked: Picked | null) => void;
  stepping: { layer: number; index: number } | null;
  choices: Record<string, string>;
  step: (stepping: PartState["stepping"]) => void;
  choose: (block: string, branch: string) => void;
};
export const usePartStore = create<PartState>(set => ({
  picked: null,
  pick: picked => set({ picked }),
  stepping: null,
  choices: {},
  step: stepping => set({ stepping, choices: {} }),
  choose: (block, branch) => set(state => ({ choices: { ...state.choices, [block]: branch } })),
}));

const tag = (element: Element | null | undefined, id: string | null | undefined) => {
  if (element && id) {
    element.setAttribute("data-part", id);
  }
};

// Puts on everything mermaid drew for a sequence diagram the id of the part it stands for. Mermaid draws messages and
// notes in the order its source has them, so the nth drawn is the nth line of that kind. False when some aren't tagged.
export function tagSequence(
  svg: SVGSVGElement,
  lines: FoldedLine[],
  ids: (string | null)[],
  headings: Map<Section, SVGTextElement[]>,
): boolean {
  const idOf = (line: FoldedLine) => (line.from >= 0 ? ids[line.from] : null);
  // A participant is a box with its name after it, a person a group holding the figure and the name.
  for (const box of svg.querySelectorAll(`[name^="${NODE_PREFIX}"]`)) {
    const id = box.getAttribute("name")?.slice(NODE_PREFIX.length);
    tag(box, id);
    tag(box.nextElementSibling?.matches("text") ? box.nextElementSibling : null, id);
  }
  const messages = lines.filter(line => isMessage(line.text)).map(idOf);
  // Mermaid draws no ids on them, so where it drew a different number the order can't be trusted, and none is tagged.
  const each = (selector: string, of: (string | null | undefined)[], take = (element: Element): Element | null => element) => {
    const drawn = [...svg.querySelectorAll(selector)];
    if (drawn.length !== of.length) {
      return false;
    }
    drawn.forEach((element, at) => {
      tag(take(element), of[at]);
    });
    return true;
  };
  const notes = lines.filter(line => line.from >= 0 && isNote(line.text)).map(idOf);
  const matched = [
    each("text.messageText", messages),
    each(".messageLine0, .messageLine1", messages),
    each("rect.note", notes, box => box.parentElement),
  ].every(Boolean);
  headings.forEach((texts, section) => {
    for (const text of texts) {
      tag(text, ids[section.start]);
    }
  });
  return matched;
}

const TAIL = /_(\d+)$/;
const NODE = /-(?:classId|entity)-(.+)-\d+$/;

// A line is a pixel wide, so it gets a wide unseen copy beside it to take the click.
export function hitPath(line: SVGPathElement) {
  const hit = line.cloneNode() as SVGPathElement;
  for (const name of ["data-id", "id", "class", "style", "marker-end", "marker-start"]) {
    hit.removeAttribute(name);
  }
  hit.setAttribute("class", "prg-hit");
  line.after(hit);
}

// Puts on mermaid's own drawing of a class or ER diagram the id of each part: a box by the name compile() gave it, a
// line by its place among the lines, which mermaid numbers in the order the source has them. False when the lines aren't.
export function tagShapes(svg: SVGSVGElement, model: ClassChart | ErChart): boolean {
  const boxes = new Map<string, { id: string }>(
    (model.type === "class" ? model.classes : model.entities).map(box => [`${NODE_PREFIX}${box.id}`, box]),
  );
  for (const node of svg.querySelectorAll("g.node")) {
    const box = boxes.get(NODE.exec(node.id)?.[1] ?? "");
    tag(node, box?.id);
  }
  const lines = model.type === "class" ? model.relations : model.relationships;
  const drawn = [...svg.querySelectorAll<SVGPathElement>("path.relation[data-id], path.relationshipLine[data-id]")].sort(
    (a, b) => Number(TAIL.exec(a.dataset.id ?? "")?.[1]) - Number(TAIL.exec(b.dataset.id ?? "")?.[1]),
  );
  // Mermaid names a line id_<end>_<end>_<n>, a table's end as entity-<name>-<n>. Lines are tagged only where each
  // names the boxes its part joins: a line linked to another's code is worse than one not linked.
  const joins = (path: SVGPathElement, line: { from: string; to: string }) => {
    const [a, b] = [line.from, line.to].map(end => `(?:entity-)?${NODE_PREFIX}${end}(?:-\\d+)?`);
    return new RegExp(`^id_(?:${a}_${b}|${b}_${a})_\\d+$`).test(path.dataset.id ?? "");
  };
  if (drawn.length !== lines.length || drawn.some((path, at) => !joins(path, lines[at] ?? { from: "", to: "" }))) {
    return false;
  }
  drawn.forEach((path, at) => {
    const line = lines[at];
    if (!line) {
      return;
    }
    tag(path, line.id);
    path.setAttribute("data-mark", line.mark ?? "");
    tag(svg.querySelector(`g.label[data-id="${CSS.escape(path.dataset.id ?? "")}"]`)?.closest("g.edgeLabel"), line.id);
    hitPath(path);
  });
  return true;
}

// One stop for the keyboard per part, named for a screen reader; a part drawn as several things is still one button.
export function makeButtons(svg: SVGSVGElement, titles: Map<string, string>) {
  const seen = new Set<string>();
  // Its words first: they lie over the box they label, so the box can't take a click meant for the part.
  // A line with no words on it is its own button.
  const all = ["text[data-part], g[data-part]", "rect[data-part]", "path[data-part]:not(.prg-hit)"].flatMap(selector => [
    ...svg.querySelectorAll(selector),
  ]);
  for (const element of all) {
    const id = element.getAttribute("data-part") ?? "";
    // A participant is drawn at the top and again at the bottom: the top one is the button.
    if (seen.has(id) || element.matches(".actor-bottom") || element.previousElementSibling?.matches(".actor-bottom")) {
      continue;
    }
    seen.add(id);
    element.setAttribute("tabindex", "0");
    element.setAttribute("role", "button");
    element.setAttribute("aria-label", titles.get(id) ?? id);
  }
}

// Marks the picked part, the ones with notes, the ones edited since the build and the ones whose code has moved on.
export function markParts(
  svg: SVGSVGElement,
  picked: string | null,
  noted: Set<string>,
  edited: Set<string>,
  stale: Set<string>,
  off: Set<string>,
) {
  for (const element of svg.querySelectorAll("[data-part]")) {
    const id = element.getAttribute("data-part") ?? "";
    element.toggleAttribute("data-picked", id === picked);
    element.toggleAttribute("data-noted", noted.has(id));
    element.toggleAttribute("data-edited", edited.has(id));
    element.toggleAttribute("data-stale", stale.has(id));
    element.toggleAttribute("data-off", off.has(id));
    if (element.getAttribute("role") === "button") {
      element.setAttribute("aria-pressed", String(id === picked));
    }
  }
}
