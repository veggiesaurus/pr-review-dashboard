import { NODE_PREFIX } from "shared/diagram";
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
// notes in the order its source has them, so the nth drawn is the nth line of that kind.
export function tagSequence(svg: SVGSVGElement, lines: FoldedLine[], ids: (string | null)[], headings: Map<Section, SVGTextElement[]>) {
  const idOf = (line: FoldedLine) => (line.from >= 0 ? ids[line.from] : null);
  // A participant is a box with its name after it, a person a group holding the figure and the name.
  for (const box of svg.querySelectorAll(`[name^="${NODE_PREFIX}"]`)) {
    const id = box.getAttribute("name")?.slice(NODE_PREFIX.length);
    tag(box, id);
    tag(box.nextElementSibling?.matches("text") ? box.nextElementSibling : null, id);
  }
  const messages = lines.filter(line => isMessage(line.text)).map(idOf);
  const each = (selector: string, id: (at: number) => string | null | undefined, of = (element: Element): Element | null => element) => {
    [...svg.querySelectorAll(selector)].forEach((element, at) => {
      tag(of(element), id(at));
    });
  };
  each("text.messageText", at => messages[at]);
  each(".messageLine0, .messageLine1", at => messages[at]);
  const notes = lines.filter(line => line.from >= 0 && isNote(line.text)).map(idOf);
  each(
    "rect.note",
    at => notes[at],
    box => box.parentElement,
  );
  headings.forEach((texts, section) => {
    for (const text of texts) {
      tag(text, ids[section.start]);
    }
  });
}

// One stop for the keyboard per part, named for a screen reader; a part drawn as several things is still one button.
export function makeButtons(svg: SVGSVGElement, titles: Map<string, string>) {
  const seen = new Set<string>();
  // Its words first: they lie over the box they label, so the box can't take a click meant for the part.
  const all = ["text[data-part], g[data-part]", "rect[data-part]"].flatMap(selector => [...svg.querySelectorAll(selector)]);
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
