// Plants known errors in diagrams written as data, to measure how many a check catches. OUT_DIR gets what a checker
// reads; KEY.json, kept apart, says where the errors are. Usage: bun scripts/diagram-mutate.ts LAYER OUT_DIR KEY.json --repo CLONE
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { run } from "../server/exec.ts";
import { sourceReader } from "../server/source.ts";
import { diagramModelSchema } from "../shared/diagram.schema.ts";
import type { Block, DiagramModel, Item, Mark, Sequence, Step, Target } from "../shared/diagram.ts";

const SEQUENCE = ["order", "mark", "status", "link", "outcome", "direction", "number"] as const;
// For flowcharts, state, class and ER diagrams: a line the wrong way, to the wrong box, gone, or saying the wrong thing;
// a member or column made up; two lines' labels swapped.
const SHAPES = ["mark", "link", "direction", "target", "drop", "member", "meaning", "swap"] as const;
export const KINDS = [...new Set([...SEQUENCE, ...SHAPES])];
export type Kind = (typeof SEQUENCE)[number] | (typeof SHAPES)[number];
// part is where a checker should point: the part changed, or for something deleted the block it was in. near are
// the parts beside it, which count as pointing at it too.
export type Planted = { diagram: number; kind: Kind; part: string; near: string[]; was: string; now: string };

type Read = (target: Exclude<Target, { hunk: string }>) => Promise<string[] | null>;

const STATUS: Record<string, string> = {
  200: "204",
  201: "200",
  400: "422",
  401: "403",
  403: "401",
  404: "410",
  409: "412",
  429: "423",
  500: "502",
  503: "500",
};
// A quantity with its unit, not a status code that happens to be followed by a letter ("401s", "200 minVersion").
const UNIT = /\b(?![1-5]\d\ds?\b)(\d+)(\s?(?:s|ms|min|minutes?|seconds?|hours?|h|days?|%))(?![A-Za-z])/;

// A small seeded generator, so a seed gives the same errors every time.
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const isStep = (item: Item): item is Step => !("branches" in item) && item.type !== "note";
const lists = (items: Item[]): Item[][] => [
  items,
  ...items.flatMap(item => ("branches" in item ? item.branches.flatMap(branch => lists(branch.items)) : [])),
];

type Coded = { id: string; mark?: Mark; code: Target[] };
type Planting = Omit<Planted, "diagram"> | null;

function flipMark(parts: Coded[], pick: <T>(from: T[]) => T | undefined, take: (...ids: string[]) => void): Planting {
  const part =
    pick(parts.filter(candidate => candidate.mark)) ?? pick(parts.filter(candidate => candidate.code.some(target => "hunk" in target)));
  if (!part) {
    return null;
  }
  const was = part.mark;
  part.mark = was === "added" ? "changed" : "added";
  take(part.id);
  return { kind: "mark", part: part.id, near: [], was: was ?? "unmarked", now: part.mark };
}

async function moveLink(parts: Coded[], random: () => number, read: Read, take: (...ids: string[]) => void): Promise<Planting> {
  const pick = <T>(from: T[]): T | undefined => from[Math.floor(random() * from.length)];
  for (const part of parts.filter(candidate => candidate.code.some(target => !("hunk" in target))).sort(() => random() - 0.5)) {
    const target = part.code.find((found): found is Exclude<Target, { hunk: string }> => !("hunk" in found));
    const lines = target && (await read(target));
    if (!target || !lines) {
      continue;
    }
    const [from, to] = target.lines;
    // Another real line of the same file, far enough away to be other code, so the link still passes the link check.
    const others = lines.flatMap((text, at) => {
      const away = Math.abs(at + 1 - from);
      return away >= 12 && away <= 60 && text.trim().length >= 14 && !/^\s*(\/\/|\*|\/\*|#|\}|\)|import\b)/.test(text) ? [at + 1] : [];
    });
    const moved = pick(others);
    if (!moved) {
      continue;
    }
    const was = `${target.path}:${from}-${to}`;
    target.lines = [moved, Math.min(lines.length, moved + (to - from))];
    target.quote = (lines[moved - 1] ?? "").trim().slice(0, 200);
    take(part.id);
    return { kind: "link", part: part.id, near: [], was, now: `${target.path}:${target.lines.join("-")}` };
  }
  return null;
}

// Names a model often makes up for a class or table: plausible, and absent from most code they are drawn against.
const INVENTED = ["expiresAt", "ownerId", "createdBy", "version", "status", "updatedAt", "retries", "label"];
const MEANING: Record<string, string> = {
  composition: "aggregation",
  aggregation: "composition",
  association: "dependency",
  dependency: "association",
  inherits: "implements",
  implements: "inherits",
  one: "zero-or-many",
  "zero-or-many": "one",
  "zero-or-one": "one-or-many",
  "one-or-many": "zero-or-one",
};

type Line = Coded & { from: string; to: string; label?: string; kind?: string; fromHas?: string };
function shapesOf(model: Exclude<DiagramModel, Sequence>): {
  boxes: (Coded & { members?: { name: string }[]; columns?: { name: string }[] })[];
  lines: Line[];
} {
  if (model.type === "flow") {
    return { boxes: model.nodes, lines: model.edges };
  }
  if (model.type === "state") {
    return { boxes: model.states, lines: model.transitions };
  }
  if (model.type === "class") {
    return { boxes: model.classes, lines: model.relations };
  }
  return { boxes: model.entities, lines: model.relationships };
}

async function plantShape(
  model: Exclude<DiagramModel, Sequence>,
  kind: Kind,
  used: Set<string>,
  random: () => number,
  read: Read,
): Promise<Planting> {
  const pick = <T>(from: T[]): T | undefined => from[Math.floor(random() * from.length)];
  const take = (...ids: string[]) => {
    for (const id of ids) {
      used.add(id);
    }
  };
  const { boxes, lines } = shapesOf(model);
  const free = <T extends { id: string }>(list: T[]) => list.filter(one => !used.has(one.id));
  const looped = (line: Line) => line.from === line.to;
  if (kind === "mark") {
    return flipMark(free([...boxes, ...lines]), pick, take);
  }
  if (kind === "link") {
    return moveLink(free([...boxes, ...lines]), random, read, take);
  }
  if (kind === "direction") {
    const line = pick(free(lines).filter(one => !looped(one) && !used.has(one.from) && !used.has(one.to)));
    if (!line) {
      return null;
    }
    [line.from, line.to] = [line.to, line.from];
    take(line.id);
    return { kind, part: line.id, near: [], was: `${line.to} to ${line.from}`, now: `${line.from} to ${line.to}` };
  }
  if (kind === "target") {
    const line = model.type === "flow" || model.type === "state" ? pick(free(lines).filter(one => !looped(one))) : undefined;
    const to =
      line && pick(boxes.filter(box => box.id !== line.from && box.id !== line.to && !("shape" in box && box.shape === "decision")));
    if (!line || !to) {
      return null;
    }
    const was = line.to;
    line.to = to.id;
    take(line.id);
    return { kind, part: line.id, near: [], was: `${line.from} to ${was}`, now: `${line.from} to ${to.id}` };
  }
  if (kind === "drop") {
    const line = lines.length > 1 ? pick(free(lines).filter(one => !used.has(one.from) && !used.has(one.to))) : undefined;
    if (!line) {
      return null;
    }
    lines.splice(lines.indexOf(line), 1);
    take(line.from, line.to);
    // The line is gone, so a check points at it through the boxes it joined.
    return {
      kind,
      part: line.from,
      near: [line.to, line.id],
      was: `${line.id}: ${line.from} to ${line.to}${line.label ? ` "${line.label}"` : ""}`,
      now: "not drawn",
    };
  }
  if (kind === "member") {
    const box = pick(free(boxes).filter(one => (one.members ?? one.columns ?? []).length));
    const list = box?.members ?? box?.columns ?? [];
    const member = pick(list);
    const name = member && pick(INVENTED.filter(candidate => !list.some(one => one.name.toLowerCase() === candidate.toLowerCase())));
    if (!box || !member || !name) {
      return null;
    }
    const was = member.name;
    member.name = model.type === "er" ? name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`) : name;
    take(box.id);
    return { kind, part: box.id, near: [], was, now: member.name };
  }
  if (kind === "meaning") {
    const line = pick(free(lines).filter(one => (one.kind && MEANING[one.kind]) || (one.fromHas && MEANING[one.fromHas])));
    if (!line) {
      return null;
    }
    take(line.id);
    if (line.kind) {
      const was = line.kind;
      line.kind = MEANING[was];
      return { kind, part: line.id, near: [], was, now: line.kind ?? "" };
    }
    const was = line.fromHas ?? "";
    line.fromHas = MEANING[was];
    return { kind, part: line.id, near: [], was: `${line.from} has ${was}`, now: `${line.from} has ${line.fromHas}` };
  }
  // swap: two lines out of one box saying each other's thing, as a decision's yes and no.
  const pairs = free(lines).flatMap(one =>
    free(lines).flatMap(other =>
      one.id < other.id && one.from === other.from && one.label && other.label && one.label !== other.label ? [[one, other] as const] : [],
    ),
  );
  const pair = pick(pairs);
  if (!pair) {
    return null;
  }
  const [one, other] = pair;
  [one.label, other.label] = [other.label, one.label];
  take(one.id, other.id);
  return {
    kind: "swap",
    part: one.id,
    near: [other.id],
    was: `${one.id} "${other.label}", ${other.id} "${one.label}"`,
    now: `${one.id} "${one.label}", ${other.id} "${other.label}"`,
  };
}

// One error of a kind, in a part no earlier error touched; null when the diagram has nowhere to put it.
async function plant(
  model: Sequence,
  kind: Kind,
  used: Set<string>,
  random: () => number,
  read: Read,
): Promise<Omit<Planted, "diagram"> | null> {
  const pick = <T>(from: T[]): T | undefined => from[Math.floor(random() * from.length)];
  const all = lists(model.items);
  const steps = all
    .flat()
    .filter(isStep)
    .filter(step => !used.has(step.id));
  const take = (...ids: string[]) => {
    for (const id of ids) {
      used.add(id);
    }
  };
  if (kind === "order") {
    const pairs = all.flatMap(list =>
      list.flatMap((item, at) => {
        const next = list[at + 1];
        return next && isStep(item) && isStep(next) && !used.has(item.id) && !used.has(next.id) && item.label !== next.label
          ? [{ list, at, item, next }]
          : [];
      }),
    );
    const found = pick(pairs);
    if (!found) {
      return null;
    }
    found.list[found.at] = found.next;
    found.list[found.at + 1] = found.item;
    take(found.item.id, found.next.id);
    return {
      kind,
      part: found.item.id,
      near: [found.next.id],
      was: `${found.item.id} before ${found.next.id}`,
      now: `${found.next.id} before ${found.item.id}`,
    };
  }
  if (kind === "mark") {
    return flipMark(steps, pick, take);
  }
  if (kind === "status") {
    const step = pick(steps.filter(candidate => /\b[1-5]\d\d\b/.test(candidate.label)));
    const code = step && /\b([1-5]\d\d)\b/.exec(step.label)?.[1];
    if (!step || !code) {
      return null;
    }
    const was = step.label;
    step.label = step.label.replace(code, STATUS[code] ?? String(Number(code) + 1));
    take(step.id);
    return { kind, part: step.id, near: [], was, now: step.label };
  }
  if (kind === "link") {
    return moveLink(steps, random, read, take);
  }
  if (kind === "outcome") {
    // Not a branch an earlier error is in: deleting it would take that error out of sight with it.
    const inside = (items: Item[]): string[] =>
      lists(items)
        .flat()
        .map(item => item.id);
    const blocks = all
      .flat()
      .filter((item): item is Block => "branches" in item && item.branches.length > 1 && !used.has(item.id))
      .filter(block => !inside(block.branches.at(-1)?.items ?? []).some(id => used.has(id)));
    const block = pick(blocks);
    const gone = block?.branches.at(-1);
    if (!block || !gone) {
      return null;
    }
    block.branches.pop();
    if (block.type === "alt" && block.branches.length === 1) {
      block.type = "opt";
    }
    take(block.id, ...block.branches.map(branch => branch.id));
    return {
      kind,
      part: block.id,
      // What went counts too: a check that says a deleted step is missing has found the error.
      near: [...block.branches.map(branch => branch.id), gone.id, ...inside(gone.items)],
      was: `branch "${gone.label}" (${gone.id})`,
      now: "not drawn",
    };
  }
  if (kind === "direction") {
    const step = pick(steps.filter(candidate => candidate.from !== candidate.to && candidate.style === "call"));
    if (!step) {
      return null;
    }
    [step.from, step.to] = [step.to, step.from];
    take(step.id);
    return { kind, part: step.id, near: [], was: `${step.to} to ${step.from}`, now: `${step.from} to ${step.to}` };
  }
  const step = pick(steps.filter(candidate => UNIT.test(candidate.explain ?? "") || UNIT.test(candidate.label)));
  if (!step) {
    return null;
  }
  const inLabel = UNIT.test(step.label);
  const text = inLabel ? step.label : (step.explain ?? "");
  const changed = text.replace(UNIT, (_, n: string, unit: string) => `${Number(n) === 1 ? 3 : Number(n) * 2}${unit}`);
  if (inLabel) {
    step.label = changed;
  } else {
    step.explain = changed;
  }
  take(step.id);
  return { kind: "number", part: step.id, near: [], was: text, now: changed };
}

// per errors of different kinds in each diagram, the kinds taken in turn so a set of diagrams covers them all. One the
// schema no longer takes is put back: an error that can't be loaded tests nothing.
export async function mutate(diagrams: { model?: unknown }[], seed: number, per: number, read: Read) {
  const random = seeded(seed);
  const planted: Planted[] = [];
  for (const [index, diagram] of diagrams.entries()) {
    const parsed = diagramModelSchema.safeParse(diagram.model);
    if (!parsed.success) {
      continue;
    }
    let model = parsed.data;
    const kinds: readonly Kind[] = model.type === "sequence" ? SEQUENCE : SHAPES;
    const used = new Set<string>();
    const start = (index * per + seed * 3) % kinds.length;
    let done = 0;
    for (let turn = 0; turn < kinds.length && done < per; turn++) {
      const kind = kinds[(start + turn) % kinds.length] as Kind;
      const before = structuredClone(model);
      const one =
        model.type === "sequence" ? await plant(model, kind, used, random, read) : await plantShape(model, kind, used, random, read);
      if (one && diagramModelSchema.safeParse(model).success) {
        planted.push({ diagram: index + 1, ...one });
        done++;
      } else {
        model = before;
      }
    }
    diagram.model = diagramModelSchema.parse(model);
  }
  return planted;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const [layer, out, key] = args.filter((arg, at) => !arg.startsWith("--") && !["--repo", "--seed", "--per"].includes(args[at - 1] ?? ""));
  const repo = flag("--repo");
  if (!layer || !out || !key || !repo) {
    console.error("usage: bun scripts/diagram-mutate.ts LAYER_DIR OUT_DIR KEY.json --repo CLONE [--seed N] [--per N]");
    process.exit(2);
  }
  const reader = sourceReader(run, repo);
  const own = (JSON.parse(readFileSync(join(layer, "hunks.json"), "utf8")).meta?.repo ?? "").toLowerCase();
  const read: Read = async target => {
    const name = target.repo?.toLowerCase();
    const got = await reader.read(name && name !== own ? name : null, target.sha, target.path);
    return "lines" in got ? got.lines : null;
  };
  const data = JSON.parse(readFileSync(join(layer, "diagrams.json"), "utf8"));
  const planted = await mutate(data.diagrams ?? [], Number(flag("--seed") ?? 1), Number(flag("--per") ?? 4), read);
  mkdirSync(out, { recursive: true });
  for (const name of ["hunks.json", "review.diff", "guide.json", "description.md", "diagram-rules.md", "issue.md"]) {
    if (existsSync(join(layer, name))) {
      cpSync(join(layer, name), join(out, name));
    }
  }
  writeFileSync(join(out, "diagrams.json"), `${JSON.stringify(data, null, 1)}\n`);
  mkdirSync(dirname(key), { recursive: true });
  writeFileSync(key, `${JSON.stringify(planted, null, 1)}\n`);
  for (const one of planted) {
    console.log(`diagram ${one.diagram} ${one.kind} at ${one.part}: ${one.was} -> ${one.now}`);
  }
}
