import type { ClassChart, DiagramModel, ErChart, Flow, FlowNode, Note, Sequence, StateChart, Step, Target } from "./diagram.schema";
import type { LocalChanges } from "./local";
import type { Layer } from "./payload";

// A diagram as data, written in place of mermaid text. Every part has an id, a line saying what it is and the code it
// stands for, so the page can show that code, take a note on it and change it alone. compile() writes mermaid to lay it out.

export type {
  Actor,
  ClassChart,
  DiagramModel,
  ErChart,
  Flow,
  FlowEdge,
  FlowNode,
  HunkTarget,
  LinesTarget,
  Note,
  Sequence,
  StateChart,
  Step,
  Target,
} from "./diagram.schema";

export const MARKS = ["added", "changed", "removed"] as const;
export type Mark = (typeof MARKS)[number];

export type Branch = { id: string; label: string; explain?: string; code: Target[]; edited?: string; items: Item[] };
export type Block = { id: string; type: "alt" | "opt" | "loop" | "par" | "critical" | "break"; branches: Branch[]; in?: string };
export type Item = Step | Note | Block;

// A part as the page shows it when picked, whatever kind of diagram it is in.
export type Part = {
  id: string;
  kind: "actor" | "step" | "note" | "branch" | "node" | "edge" | "state" | "transition" | "class" | "relation" | "entity" | "relationship";
  // "Post API → Cache: look up slug" for a step, the label for the rest.
  title: string;
  mark?: Mark;
  explain?: string;
  code: Target[];
  edited?: string;
  repo?: string;
};

const walk = (items: Item[], visit: (item: Item, branch: Branch | null) => void, branch: Branch | null = null) => {
  for (const item of items) {
    visit(item, branch);
    if ("branches" in item) {
      for (const inner of item.branches) {
        walk(inner.items, visit, inner);
      }
    }
  }
};

const RELATION_WORD: Record<ClassChart["relations"][number]["kind"], string> = {
  inherits: "inherits",
  implements: "implements",
  composition: "owns",
  aggregation: "holds",
  association: "refers to",
  dependency: "uses",
};

// Every part of a diagram, in the order it is drawn.
export function partsOf(model: DiagramModel): Part[] {
  if (model.type === "flow") {
    const name = new Map(model.nodes.map(node => [node.id, node.label]));
    return [
      ...model.nodes.map((node): Part => ({ ...node, kind: "node", title: node.label })),
      ...model.edges.map(
        (edge): Part => ({
          ...edge,
          kind: "edge",
          title: `${name.get(edge.from)} → ${name.get(edge.to)}${edge.label ? `: ${edge.label}` : ""}`,
        }),
      ),
    ];
  }
  if (model.type === "class") {
    const name = new Map(model.classes.map(one => [one.id, one.label]));
    return [
      ...model.classes.map((one): Part => ({ ...one, kind: "class", title: one.label })),
      ...model.relations.map(
        (line): Part => ({
          ...line,
          kind: "relation",
          title: line.label
            ? `${name.get(line.from)} → ${name.get(line.to)}: ${line.label}`
            : `${name.get(line.from)} ${RELATION_WORD[line.kind]} ${name.get(line.to)}`,
        }),
      ),
    ];
  }
  if (model.type === "er") {
    const name = new Map(model.entities.map(one => [one.id, one.label]));
    return [
      ...model.entities.map((one): Part => ({ ...one, kind: "entity", title: one.label })),
      ...model.relationships.map(
        (line): Part => ({ ...line, kind: "relationship", title: `${name.get(line.from)} → ${name.get(line.to)}: ${line.label}` }),
      ),
    ];
  }
  if (model.type === "state") {
    const name = new Map(model.states.map(state => [state.id, state.label]));
    return [
      ...model.states.map((state): Part => ({ ...state, kind: "state", title: state.label })),
      ...model.transitions.map(
        (move): Part => ({ ...move, kind: "transition", title: `${name.get(move.from)} → ${name.get(move.to)}: ${move.label}` }),
      ),
    ];
  }
  const name = new Map(model.actors.map(actor => [actor.id, actor.label]));
  const parts: Part[] = model.actors.map(actor => ({ ...actor, kind: "actor", title: actor.label }));
  walk(model.items, item => {
    if ("branches" in item) {
      parts.push(...item.branches.map((branch): Part => ({ ...branch, kind: "branch", title: `${item.type}: ${branch.label}` })));
    } else if (item.type === "note") {
      parts.push({ ...item, kind: "note", title: item.label });
    } else {
      parts.push({ ...item, kind: "step", title: `${name.get(item.from)} → ${name.get(item.to)}: ${item.label}` });
    }
  });
  return parts;
}

// What the schema can't say by shape: ids are the diagram's own, and every reference names a part that is there.
export function problemsOf(model: DiagramModel): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const own = (value: string) => {
    if (seen.has(value)) {
      problems.push(`id "${value}" is used twice`);
    }
    seen.add(value);
  };
  if (model.type === "flow") {
    for (const one of [...model.groups, ...model.nodes, ...model.edges]) {
      own(one.id);
    }
    const nodes = new Set(model.nodes.map(node => node.id));
    const groups = new Set(model.groups.map(group => group.id));
    for (const node of model.nodes) {
      if (node.group && !groups.has(node.group)) {
        problems.push(`node "${node.id}" is in group "${node.group}", which isn't there`);
      }
    }
    for (const edge of model.edges) {
      for (const end of [edge.from, edge.to]) {
        if (!nodes.has(end)) {
          problems.push(`edge "${edge.id}" joins "${end}", which isn't a node`);
        }
      }
    }
    return problems;
  }
  if (model.type === "class" || model.type === "er") {
    const boxes = model.type === "class" ? model.classes : model.entities;
    const lines = model.type === "class" ? model.relations : model.relationships;
    for (const one of [...boxes, ...lines]) {
      own(one.id);
    }
    const ids = new Set(boxes.map(box => box.id));
    for (const line of lines) {
      for (const end of [line.from, line.to].filter(end => !ids.has(end))) {
        problems.push(`${model.type === "class" ? "relation" : "relationship"} "${line.id}" joins "${end}", which isn't there`);
      }
    }
    return problems;
  }
  if (model.type === "state") {
    for (const one of [...model.states, ...model.transitions]) {
      own(one.id);
    }
    const states = new Set(model.states.map(state => state.id));
    for (const name of [model.initial, ...model.final].filter(name => !states.has(name))) {
      problems.push(`"${name}" is given as initial or final, but isn't a state`);
    }
    for (const move of model.transitions) {
      for (const end of [move.from, move.to].filter(end => !states.has(end))) {
        problems.push(`transition "${move.id}" joins "${end}", which isn't a state`);
      }
      if (model.final.includes(move.from) && move.to !== move.from) {
        problems.push(`transition "${move.id}" leaves "${move.from}", which is given as final`);
      }
    }
    // A state no path reaches from the start is one the code never gets to, or a transition left out.
    const reached = new Set([model.initial]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const move of model.transitions) {
        if (reached.has(move.from) && !reached.has(move.to)) {
          reached.add(move.to);
          grew = true;
        }
      }
    }
    for (const state of model.states.filter(state => !reached.has(state.id))) {
      problems.push(`nothing leads to state "${state.id}" from "${model.initial}": add the transition into it, or drop it`);
    }
    for (const one of model.values?.is ?? []) {
      if (one.state && !states.has(one.state)) {
        problems.push(`value "${one.value}" is drawn by "${one.state}", which isn't a state`);
      }
    }
    for (const state of model.values ? model.states : []) {
      if (!model.values?.is.some(one => one.state === state.id)) {
        problems.push(`state "${state.id}" stands for none of the values listed: name the value it is, or drop it`);
      }
    }
    return problems;
  }
  for (const actor of model.actors) {
    own(actor.id);
  }
  const actors = new Set(model.actors.map(actor => actor.id));
  walk(model.items, item => {
    own(item.id);
    if ("branches" in item) {
      for (const branch of item.branches) {
        own(branch.id);
      }
      return;
    }
    for (const name of item.type === "note" ? item.over : [item.from, item.to]) {
      if (!actors.has(name)) {
        problems.push(`${item.type} "${item.id}" names "${name}", which isn't an actor`);
      }
    }
  });
  return problems;
}

// The mermaid text for a diagram, with for each of its lines the id of the part that line draws. Ids are prefixed so
// none can be a word mermaid keeps for itself, such as "end".
export type Compiled = { source: string; ids: (string | null)[] };
export const NODE_PREFIX = "n_";

const ARROW = { call: "->>", reply: "-->>", async: "-)" } as const;
const BRANCH_WORD: Record<Block["type"], string> = { alt: "else", par: "and", critical: "option", opt: "", loop: "", break: "" };

function compileSequence(model: Sequence): Compiled {
  const lines: [string, string | null][] = [["sequenceDiagram", null]];
  const name = (actor: string) => `${NODE_PREFIX}${actor}`;
  // Actors from another repo stand together in a box named for it.
  let boxed: string | undefined;
  for (const actor of model.actors) {
    if (actor.repo !== boxed) {
      if (boxed) {
        lines.push(["  end", null]);
      }
      if (actor.repo) {
        // The name alone: two boxes side by side have no room for their owners too.
        lines.push([`  box ${actor.repo.split("/")[1]}`, null]);
      }
      boxed = actor.repo;
    }
    lines.push([`  ${actor.kind === "person" ? "actor" : "participant"} ${name(actor.id)} as ${actor.label}`, actor.id]);
  }
  if (boxed) {
    lines.push(["  end", null]);
  }
  const emit = (items: Item[], depth: number) => {
    const pad = "  ".repeat(depth);
    let open: Mark | undefined;
    const close = () => {
      if (open) {
        lines.push([`${pad}end`, null]);
        open = undefined;
      }
    };
    for (const item of items) {
      const mark = "branches" in item ? undefined : item.mark;
      if (mark !== open) {
        close();
        if (mark) {
          lines.push([`${pad}rect ${mark}`, null]);
          open = mark;
        }
      }
      const inner = open ? `${pad}  ` : pad;
      if ("branches" in item) {
        item.branches.forEach((branch, index) => {
          lines.push([`${pad}${index === 0 ? item.type : BRANCH_WORD[item.type]} ${branch.label}`, branch.id]);
          emit(branch.items, depth + 1);
        });
        lines.push([`${pad}end`, null]);
      } else if (item.type === "note") {
        lines.push([`${inner}Note over ${item.over.map(name).join(",")}: ${item.label}`, item.id]);
      } else {
        lines.push([`${inner}${name(item.from)}${ARROW[item.style]}${name(item.to)}: ${item.label}`, item.id]);
      }
    }
    close();
  };
  emit(model.items, 1);
  return { source: lines.map(([text]) => text).join("\n"), ids: lines.map(([, part]) => part) };
}

const SHAPE: Record<FlowNode["shape"], [string, string]> = {
  box: ["[", "]"],
  round: ["(", ")"],
  store: ["[(", ")]"],
  queue: ["[[", "]]"],
  decision: ["{", "}"],
  external: ["([", "])"],
};

function compileFlow(model: Flow): Compiled {
  const lines: [string, string | null][] = [[`flowchart ${model.direction}`, null]];
  const name = (node: string) => `${NODE_PREFIX}${node}`;
  const draw = (node: FlowNode, pad: string) => {
    const [open, close] = SHAPE[node.shape];
    lines.push([`${pad}${name(node.id)}${open}"${node.label}"${close}`, node.id]);
  };
  for (const group of model.groups) {
    lines.push([`  subgraph ${name(group.id)}["${group.repo ? `${group.label} · ${group.repo}` : group.label}"]`, group.id]);
    for (const node of model.nodes.filter(inside => inside.group === group.id)) {
      draw(node, "    ");
    }
    lines.push(["  end", null]);
  }
  for (const node of model.nodes.filter(loose => !loose.group)) {
    draw(node, "  ");
  }
  for (const edge of model.edges) {
    const arrow = edge.style === "dashed" ? "-.->" : "-->";
    lines.push([`  ${name(edge.from)} ${arrow}${edge.label ? `|"${edge.label}"|` : ""} ${name(edge.to)}`, edge.id]);
  }
  lines.push(...classes(model.nodes));
  return { source: lines.map(([text]) => text).join("\n"), ids: lines.map(([, part]) => part) };
}

const classes = (nodes: { id: string; mark?: Mark }[]): [string, null][] =>
  MARKS.flatMap(mark => {
    const marked = nodes.filter(node => node.mark === mark).map(node => `${NODE_PREFIX}${node.id}`);
    return marked.length ? [[`  class ${marked.join(",")} ${mark}`, null] as [string, null]] : [];
  });

// The start and end dots of a state diagram, which mermaid draws and which are no part of its data.
export const PSEUDO = /^(start|end\d+)_$/;

// A state diagram is laid out as a flowchart: rounded boxes for states, a labelled line for each transition. The
// transitions come before the start and end lines, so mermaid's edges line up with them by number.
function compileState(model: StateChart): Compiled {
  const name = (state: string) => `${NODE_PREFIX}${state}`;
  const lines: [string, string | null][] = [
    [`flowchart ${model.direction}`, null],
    ["  start_@{ shape: sm-circ }", null],
    ...model.states.map((state): [string, string] => [`  ${name(state.id)}("${state.label}")`, state.id]),
    ...model.transitions.map((move): [string, string] => [`  ${name(move.from)} -->|"${move.label}"| ${name(move.to)}`, move.id]),
    [`  start_ --> ${name(model.initial)}`, null],
    ...model.final.flatMap((state, at): [string, null][] => [
      [`  end${at}_@{ shape: fr-circ }`, null],
      [`  ${name(state)} --> end${at}_`, null],
    ]),
    ...classes(model.states),
  ];
  return { source: lines.map(([text]) => text).join("\n"), ids: lines.map(([, part]) => part) };
}

const VISIBILITY = { public: "+", private: "-", protected: "#", package: "~" } as const;
// Mermaid writes a generic's angle brackets as tildes.
const generic = (text: string) => text.replace(/[<>]/g, "~");
// Each kind's arrow as mermaid writes it, and whether the class it points from is written on the right.
const RELATION: Record<ClassChart["relations"][number]["kind"], [string, boolean]> = {
  inherits: ["<|--", true],
  implements: ["<|..", true],
  composition: ["*--", false],
  aggregation: ["o--", false],
  association: ["-->", false],
  dependency: ["..>", false],
};

// A class diagram, drawn by mermaid as one, so its boxes keep their members. The relations come in their order, which
// is the order mermaid draws their lines.
function compileClass(model: ClassChart): Compiled {
  const name = (one: string) => `${NODE_PREFIX}${one}`;
  const lines: [string, string | null][] = [
    ["classDiagram", null],
    [`  direction ${model.direction}`, null],
  ];
  for (const one of model.classes) {
    const head = `  class ${name(one.id)}["${generic(one.label)}"]`;
    const inside = [
      ...(one.stereotype ? [`<<${one.stereotype}>>`] : []),
      ...one.members.map(member => {
        const seen = member.visibility ? VISIBILITY[member.visibility] : "";
        return member.kind === "method"
          ? `${seen}${member.name}(${generic(member.args ?? "")})${member.type ? ` ${generic(member.type)}` : ""}`
          : `${seen}${member.name}${member.type ? ` : ${generic(member.type)}` : ""}`;
      }),
    ];
    if (!inside.length) {
      lines.push([head, one.id]);
      continue;
    }
    lines.push([`${head} {`, one.id], ...inside.map((text): [string, null] => [`    ${text}`, null]), ["  }", null]);
  }
  for (const line of model.relations) {
    const [arrow, reversed] = RELATION[line.kind];
    const ends = [
      { end: name(line.from), count: line.multiplicity?.from },
      { end: name(line.to), count: line.multiplicity?.to },
    ];
    // A count sits between its class and the arrow: `A "1" --> "0..1" B`.
    const [left, right] = reversed ? [ends[1], ends[0]] : [ends[0], ends[1]];
    const drawn = `${left?.end}${left?.count ? ` "${left.count}"` : ""} ${arrow} ${right?.count ? `"${right.count}" ` : ""}${right?.end}`;
    lines.push([`  ${drawn}${line.label ? ` : ${line.label}` : ""}`, line.id]);
  }
  for (const mark of MARKS) {
    const marked = model.classes.filter(one => one.mark === mark).map(one => name(one.id));
    if (marked.length) {
      // classDiagram reads `class A changed` as declaring a class.
      lines.push([`  cssClass "${marked.join(",")}" ${mark}`, null]);
    }
  }
  return { source: lines.map(([text]) => text).join("\n"), ids: lines.map(([, part]) => part) };
}

// Crow's foot ends, the left one as it is drawn beside the first table, the right beside the second.
const END: Record<ErChart["relationships"][number]["fromHas"], [string, string]> = {
  "zero-or-one": ["|o", "o|"],
  one: ["||", "||"],
  "zero-or-many": ["}o", "o{"],
  "one-or-many": ["}|", "|{"],
};

function compileEr(model: ErChart): Compiled {
  const name = (one: string) => `${NODE_PREFIX}${one}`;
  const lines: [string, string | null][] = [
    ["erDiagram", null],
    [`  direction ${model.direction}`, null],
  ];
  for (const one of model.entities) {
    const head = `  ${name(one.id)}["${one.label}"]`;
    if (!one.columns.length) {
      lines.push([head, one.id]);
      continue;
    }
    lines.push([`${head} {`, one.id]);
    for (const column of one.columns) {
      const keys = column.keys.length ? ` ${column.keys.join(", ")}` : "";
      lines.push([`    ${column.type} ${column.name}${keys}${column.comment ? ` "${column.comment}"` : ""}`, null]);
    }
    lines.push(["  }", null]);
  }
  for (const line of model.relationships) {
    // The end beside a table says how many of it the other side's row has.
    const [left] = END[line.toHas];
    const [, right] = END[line.fromHas];
    lines.push([`  ${name(line.from)} ${left}${line.identifying ? "--" : ".."}${right} ${name(line.to)} : "${line.label}"`, line.id]);
  }
  lines.push(...classes(model.entities));
  return { source: lines.map(([text]) => text).join("\n"), ids: lines.map(([, part]) => part) };
}

export const compile = (model: DiagramModel): Compiled =>
  model.type === "flow"
    ? compileFlow(model)
    : model.type === "state"
      ? compileState(model)
      : model.type === "class"
        ? compileClass(model)
        : model.type === "er"
          ? compileEr(model)
          : compileSequence(model);

// The parts whose linked code the checkout has changed since the review's head: the diagram may no longer show what
// that code does. A part edited since the build has been seen to, and code in another repo or layer can't be told.
export function changedLocally(model: DiagramModel, layer: Layer, local: LocalChanges | undefined): Set<string> {
  const stale = new Set<string>();
  const touched = (file: string, from: number, to: number) =>
    (local?.files[file] ?? []).some(edit => edit.after + 1 <= to && edit.after + Math.max(edit.gone.length, 1) >= from);
  for (const part of partsOf(model)) {
    const hit = part.code.some(target => {
      if ("hunk" in target) {
        const file = layer.files.find(found => target.hunk === found.id || target.hunk.startsWith(`${found.id}h`));
        const numbers = file?.hunks.find(hunk => hunk.id === target.hunk)?.lines.flatMap(row => (row[2] === null ? [] : [row[2]]));
        return Boolean(file) && touched(file?.id ?? "", numbers?.[0] ?? 0, numbers?.at(-1) ?? Number.MAX_SAFE_INTEGER);
      }
      const file = target.repo ? undefined : layer.files.find(found => found.path === target.path);
      return Boolean(file) && touched(file?.id ?? "", target.lines[0], target.lines[1]);
    });
    if (hit && !part.edited) {
      stale.add(part.id);
    }
  }
  return stale;
}

// For each hunk of a layer, the diagram parts that stand for it: a part linking a file stands for every hunk of it,
// and one linking lines of a changed file for the hunks those lines fall in.
export function partsByHunk(layer: Layer): Map<string, { index: number; part: Part }[]> {
  const found = new Map<string, { index: number; part: Part }[]>();
  layer.diagrams.forEach((diagram, index) => {
    for (const part of diagram.model ? partsOf(diagram.model) : []) {
      const hunks = new Set<string>();
      for (const target of part.code) {
        for (const file of layer.files) {
          for (const hunk of file.hunks) {
            const numbers = hunk.lines.flatMap(row => (row[2] === null ? [] : [row[2]]));
            const within =
              "hunk" in target
                ? target.hunk === hunk.id || target.hunk === file.id
                : !target.repo &&
                  target.path === file.path &&
                  target.lines[0] <= (numbers.at(-1) ?? 0) &&
                  target.lines[1] >= (numbers[0] ?? 0);
            if (within) {
              hunks.add(hunk.id);
            }
          }
        }
      }
      for (const hunk of hunks) {
        found.set(hunk, [...(found.get(hunk) ?? []), { index, part }]);
      }
    }
  });
  return found;
}

// One way through a sequence diagram, for stepping: the steps, notes and branch headings in order, taking at each
// block with several branches the one chosen (the first unless choices names another, by the block's id). off is
// everything on the branches not taken; forks gives each stop inside such a block its innermost one: the block, the
// branch taken and the choices.
export type Fork = { block: string; taken: string; branches: { id: string; label: string }[] };
export type Walk = { path: string[]; off: Set<string>; forks: Map<string, Fork> };
export function walkOf(model: Sequence, choices: Record<string, string>): Walk {
  const path: string[] = [];
  const off = new Set<string>();
  const forks: Walk["forks"] = new Map();
  const skip = (items: Item[]) =>
    walk(items, item => {
      off.add(item.id);
      for (const branch of "branches" in item ? item.branches : []) {
        off.add(branch.id);
      }
    });
  const follow = (items: Item[]) => {
    for (const item of items) {
      if (!("branches" in item)) {
        path.push(item.id);
        continue;
      }
      const taken = item.branches.find(branch => branch.id === choices[item.id]) ?? item.branches[0];
      for (const branch of item.branches) {
        if (branch !== taken) {
          off.add(branch.id);
          skip(branch.items);
        }
      }
      if (taken) {
        const from = path.length;
        path.push(taken.id);
        follow(taken.items);
        // After the branch's own steps, so a fork further in keeps the stops that are its own.
        for (const stop of item.branches.length > 1 ? path.slice(from) : []) {
          if (!forks.has(stop)) {
            forks.set(stop, { block: item.id, taken: taken.id, branches: item.branches.map(({ id, label }) => ({ id, label })) });
          }
        }
      }
    }
  };
  follow(model.items);
  return { path, off, forks };
}

// The marks a diagram uses, for its legend.
export const marksOf = (model: DiagramModel) => MARKS.filter(mark => partsOf(model).some(found => found.mark === mark));
