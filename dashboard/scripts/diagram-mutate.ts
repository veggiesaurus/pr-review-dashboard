// Plants known errors in diagrams written as data, to measure how many a check catches. OUT_DIR gets what a checker
// reads; KEY.json, kept apart, says where the errors are. Usage: bun scripts/diagram-mutate.ts LAYER OUT_DIR KEY.json --repo CLONE
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { run } from "../server/exec.ts";
import { sourceReader } from "../server/source.ts";
import { diagramModelSchema } from "../shared/diagram.schema.ts";
import type { Block, Item, Sequence, Step, Target } from "../shared/diagram.ts";

export const KINDS = ["order", "mark", "status", "link", "outcome", "direction", "number"] as const;
export type Kind = (typeof KINDS)[number];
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
    const step =
      pick(steps.filter(candidate => candidate.mark)) ?? pick(steps.filter(candidate => candidate.code.some(target => "hunk" in target)));
    if (!step) {
      return null;
    }
    const was = step.mark;
    step.mark = was === "added" ? "changed" : "added";
    take(step.id);
    return { kind, part: step.id, near: [], was: was ?? "unmarked", now: step.mark };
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
    for (const step of steps.filter(candidate => candidate.code.some(target => !("hunk" in target))).sort(() => random() - 0.5)) {
      const target = step.code.find((found): found is Exclude<Target, { hunk: string }> => !("hunk" in found));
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
      take(step.id);
      return { kind, part: step.id, near: [], was, now: `${target.path}:${target.lines.join("-")}` };
    }
    return null;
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

// per errors of different kinds in each sequence diagram, the kinds taken in turn so a set of diagrams covers them all.
export async function mutate(diagrams: { model?: unknown }[], seed: number, per: number, read: Read) {
  const random = seeded(seed);
  const planted: Planted[] = [];
  for (const [index, diagram] of diagrams.entries()) {
    const parsed = diagramModelSchema.safeParse(diagram.model);
    if (!parsed.success || parsed.data.type !== "sequence") {
      continue;
    }
    const model = parsed.data;
    const used = new Set<string>();
    const start = (index * per + seed * 3) % KINDS.length;
    let done = 0;
    for (let turn = 0; turn < KINDS.length && done < per; turn++) {
      const kind = KINDS[(start + turn) % KINDS.length] as Kind;
      const one = await plant(model, kind, used, random, read);
      if (one) {
        planted.push({ diagram: index + 1, ...one });
        done++;
      }
    }
    // The schema must still take it: an error that can't be loaded tests nothing.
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
