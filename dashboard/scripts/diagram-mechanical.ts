// What a script can tell about a diagram written as data without understanding it: marks against the diff, steps
// against the order of the lines they link, labels against the code, every way out of a function accounted for.
import type { DrawnFunction } from "../shared/diagram.schema.ts";
import type { ClassChart, DiagramModel, ErChart, Item, Part, Sequence, StateChart, Target } from "../shared/diagram.ts";

export type HunkLines = { path: string; status: string; lines: [string, number | null, number | null, string][] };
type Lines = Exclude<Target, { hunk: string }>;
export type Context = {
  // A hunk of this layer's diff, by its id.
  hunk: (id: string) => HunkLines | undefined;
  read: (repo: string | undefined, sha: string, path: string) => Promise<string[] | null>;
  // Another repo's file at its default branch, when the commit asked about isn't on that branch.
  onDefault: (repo: string, sha: string, path: string) => Promise<{ sha: string; lines: string[] } | null>;
  fix: boolean;
};
export type Found = { problems: string[]; warnings: string[]; moved: number };

// Above these a sequence diagram is past what a reader follows, and what a checker gets right.
export const MOST = { steps: 18, actors: 6, branches: 8, depth: 2 };
const STATUS: Record<string, RegExp> = {
  400: /bad.?request/i,
  401: /unauthori[sz]ed/i,
  403: /forbidden/i,
  404: /not.?found/i,
  409: /conflict/i,
  422: /unprocessable/i,
  429: /too.?many/i,
  500: /internal/i,
  502: /bad.?gateway/i,
  503: /unavailable/i,
};
const EXIT = /^\s*(return\b|throw\b|raise\b)/;

const isLines = (target: Target): target is Lines => !("hunk" in target);
const sameFile = (a: { repo?: string; sha: string; path: string }, b: { repo?: string; sha: string; path: string }) =>
  (a.repo ?? "") === (b.repo ?? "") && a.sha === b.sha && a.path === b.path;

function size(model: Sequence): string[] {
  let steps = 0;
  let branches = 0;
  let deepest = 0;
  const walk = (items: Item[], depth: number) => {
    deepest = Math.max(deepest, depth);
    for (const item of items) {
      if ("branches" in item) {
        branches += item.branches.length;
        for (const branch of item.branches) {
          walk(branch.items, depth + 1);
        }
      } else {
        steps++;
      }
    }
  };
  walk(model.items, 0);
  const over = [
    steps > MOST.steps && `${steps} steps and notes (at most ${MOST.steps})`,
    model.actors.length > MOST.actors && `${model.actors.length} actors (at most ${MOST.actors})`,
    branches > MOST.branches && `${branches} branches (at most ${MOST.branches})`,
    deepest > MOST.depth && `blocks ${deepest} deep (at most ${MOST.depth})`,
  ].filter(Boolean);
  return over.length ? [`the diagram has ${over.join(", ")}: split it in two, each showing one flow`] : [];
}

function marks(parts: Part[], context: Context): Pick<Found, "problems" | "warnings"> {
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const part of parts) {
    const hunks = part.code.flatMap(target => ("hunk" in target ? [context.hunk(target.hunk)].filter(found => found !== undefined) : []));
    if (!part.mark || !hunks.length) {
      continue;
    }
    const at = `${part.kind} "${part.id}"`;
    const adds = hunks.some(hunk => hunk.lines.some(row => row[0] === "+"));
    const removes = hunks.some(hunk => hunk.lines.some(row => row[0] === "-"));
    if (part.mark === "added" && !adds) {
      problems.push(`${at} is marked added, but the hunks it links add no line`);
    } else if (part.mark === "removed" && !removes) {
      problems.push(`${at} is marked removed, but the hunks it links remove no line`);
    }
  }
  return { problems, warnings };
}

// The text a part's links show, with a few lines either side of lines at a commit.
async function linkedText(part: Part, context: Context, around = 3): Promise<string | null> {
  const texts: string[] = [];
  for (const target of part.code) {
    if ("hunk" in target) {
      texts.push(...(context.hunk(target.hunk)?.lines.map(row => row[3]) ?? []));
    } else {
      const lines = await context.read(target.repo, target.sha, target.path);
      texts.push(...(lines?.slice(Math.max(0, target.lines[0] - 1 - around), target.lines[1] + around) ?? []));
    }
  }
  return texts.length ? texts.join("\n") : null;
}

async function labels(parts: Part[], context: Context): Promise<string[]> {
  const warnings: string[] = [];
  for (const part of parts) {
    const label = part.kind === "step" ? part.title.slice(part.title.indexOf(": ") + 2) : "";
    // A plain 200 is rarely written out in a handler; any other status is.
    const codes = label.match(/\b(?:20[1-9]|2[1-9]\d|[45]\d\d)\b/g) ?? [];
    const route = /\b(?:GET|POST|PUT|PATCH|DELETE)\s+(\S+)/.exec(label)?.[1];
    const last = route
      ?.split(/[/?]/)
      .filter(segment => /^[a-z][\w-]{2,}$/i.test(segment))
      .at(-1);
    if (!codes.length && !last) {
      continue;
    }
    const text = await linkedText(part, context);
    if (text === null) {
      continue;
    }
    for (const code of codes) {
      if (!text.includes(code) && !STATUS[code]?.test(text)) {
        warnings.push(`step "${part.id}" says ${code}, but the code it links has no ${code}: check the status and the link`);
      }
    }
    if (last && !text.includes(last)) {
      warnings.push(`step "${part.id}" names the route ${route}, but the code it links doesn't mention "${last}": check the link`);
    }
  }
  return warnings;
}

// A step's or edge's label shows in its code, as words or parts of names: "rotate token" in rotateToken(). Not a box's,
// named as its team names it, nor a transition's, whose code sets the state its event leads to.
const STOP = new Set(
  "the and for with from into then else when that this not its their any all only now new old get set via per back each one".split(" "),
);
const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .match(/[a-z][a-z0-9]{2,}/g) ?? [];
const stem = (word: string) => word.replace(/(ing|ed|es|s)$/, "").slice(0, 5);

async function linked(parts: Part[], context: Context): Promise<string[]> {
  const warnings: string[] = [];
  for (const part of parts.filter(one => ["step", "edge"].includes(one.kind) && one.code.some(isLines))) {
    const colon = part.title.indexOf(": ");
    const label = colon < 0 ? "" : part.title.slice(colon + 2);
    const said = new Set(
      words(label)
        .filter(word => !STOP.has(word))
        .map(stem),
    );
    // Only the lines linked: the code around them is the same file's, and shares its words.
    const text = said.size ? await linkedText(part, context, 0) : null;
    const have = text === null ? null : new Set(words(text).map(stem));
    if (have && ![...said].some(word => have.has(word))) {
      warnings.push(`${part.kind} "${part.id}" says "${label}", but no word of it is in the code it links: check the link`);
    }
  }
  return warnings;
}

// A reply comes after a call the other way, and a step's first link is the sender's code: where the link is in the
// receiver's repo and not the sender's, the arrow is likely the wrong way round.
function arrows(model: Sequence): string[] {
  const warnings: string[] = [];
  const home = new Map(model.actors.map(actor => [actor.id, actor.repo ?? ""]));
  const called = new Set<string>();
  const walk = (items: Item[]) => {
    for (const item of items) {
      if ("branches" in item) {
        for (const branch of item.branches) {
          walk(branch.items);
        }
        continue;
      }
      if (item.type === "note") {
        continue;
      }
      if (item.style === "reply" && item.from !== item.to && !called.has(`${item.to}>${item.from}`)) {
        warnings.push(`reply "${item.id}" is drawn before any call it could answer: nothing has gone from ${item.to} to ${item.from} yet`);
      }
      called.add(`${item.from}>${item.to}`);
      const [first] = item.code;
      const where = first && ("hunk" in first ? "" : (first.repo ?? ""));
      if (where !== undefined && home.get(item.from) !== where && home.get(item.to) === where && item.from !== item.to) {
        warnings.push(
          `step "${item.id}" goes from ${item.from} to ${item.to}, but its first link is ${where ? `in ${where}` : "in this repo"}, where ${item.to} lives: a step links the sender's code first, so check the arrow`,
        );
      }
    }
  };
  walk(model.items);
  return warnings;
}

// Steps and blocks whose code is in one function run in the order of its lines, unless something says otherwise.
function order(model: Sequence): string[] {
  const warnings: string[] = [];
  const within = (target: Lines) => {
    const declared = model.functions.find(fn => sameFile(fn, target) && target.lines[0] >= fn.lines[0] && target.lines[0] <= fn.lines[1]);
    return declared ? declared.id : model.functions.length ? null : `${target.repo ?? ""}@${target.sha}:${target.path}`;
  };
  const anchor = (code: Target[]) => {
    const target = code.find(isLines);
    const fn = target && within(target);
    return target && fn ? { fn, line: target.lines[0], path: target.path } : null;
  };
  const walk = (items: Item[]) => {
    const last = new Map<string, { id: string; line: number }>();
    for (const item of items) {
      const at = "branches" in item ? item.branches.map(branch => anchor(branch.code)).find(found => found !== null) : anchor(item.code);
      if ("branches" in item) {
        for (const branch of item.branches) {
          walk(branch.items);
        }
      }
      if (!at) {
        continue;
      }
      const before = last.get(at.fn);
      if (before && at.line < before.line) {
        warnings.push(
          `"${item.id}" is drawn after "${before.id}", but its code (${at.path}:${at.line}) comes before that one's (line ${before.line}): check which runs first, an early return above all`,
        );
      }
      last.set(at.fn, { id: item.id, line: at.line });
    }
  };
  walk(model.items);
  return warnings;
}

async function ledger(model: Sequence, parts: Part[], context: Context): Promise<string[]> {
  const problems: string[] = [];
  const blocks: { id: string; in?: string }[] = [];
  const collect = (items: Item[]) => {
    for (const item of items) {
      if ("branches" in item) {
        blocks.push(item);
        for (const branch of item.branches) {
          collect(branch.items);
        }
      }
    }
  };
  collect(model.items);
  const known = new Set([...parts.map(part => part.id), ...blocks.map(block => block.id)]);
  const unnamed = blocks.filter(block => !block.in).map(block => block.id);
  if (unnamed.length) {
    problems.push(
      `blocks ${unnamed.join(", ")} name no function: give each "in" the id of the function in "functions" whose code decides it`,
    );
  }
  for (const block of blocks) {
    if (block.in && !model.functions.some(fn => fn.id === block.in)) {
      problems.push(`block "${block.id}" is in "${block.in}", which isn't one of the diagram's functions`);
    }
  }
  for (const fn of model.functions) {
    problems.push(...(await exits(fn, known, context)));
  }
  return problems;
}

async function exits(fn: DrawnFunction, known: Set<string>, context: Context): Promise<string[]> {
  const at = `function "${fn.id}"`;
  const lines = await context.read(fn.repo, fn.sha, fn.path);
  if (!lines) {
    return [`${at}: ${fn.path} can't be read at ${fn.sha.slice(0, 7)}`];
  }
  const [from, to] = fn.lines;
  if (to > lines.length || lines[from - 1]?.trim() !== fn.quote.trim()) {
    return [
      `${at}: line ${from} of ${fn.path} isn't its quote: lines are the whole function, and quote its first line as it is at that commit`,
    ];
  }
  const problems: string[] = [];
  const listed = new Set(fn.exits.map(exit => exit.line));
  const missed = lines.flatMap((text, index) =>
    index + 1 >= from && index + 1 <= to && EXIT.test(text) && !listed.has(index + 1) ? [index + 1] : [],
  );
  for (const line of missed.slice(0, 6)) {
    problems.push(`${at} line ${line} is a way out its exits don't list: ${(lines[line - 1] ?? "").trim().slice(0, 90)}`);
  }
  if (missed.length > 6) {
    problems.push(`${at} has ${missed.length - 6} more ways out its exits don't list`);
  }
  for (const exit of fn.exits) {
    if (exit.line < from || exit.line > to) {
      problems.push(`${at} lists an exit at line ${exit.line}, outside its lines ${from}-${to}`);
    }
    for (const part of [exit.part ?? []].flat().filter(name => !known.has(name))) {
      problems.push(`${at} says "${part}" draws the exit at line ${exit.line}, which isn't a part of the diagram`);
    }
  }
  return problems;
}

// A link into another repo sits on its default branch when the code is there.
async function provenance(parts: Part[], context: Context): Promise<Found> {
  const found: Found = { problems: [], warnings: [], moved: 0 };
  for (const part of parts) {
    for (const target of part.code) {
      if ("hunk" in target || !target.repo) {
        continue;
      }
      const merged = await context.onDefault(target.repo, target.sha, target.path);
      const lines = merged?.lines.flatMap((text, index) => (text.trim() === target.quote.trim() ? [index + 1] : [])) ?? [];
      const [line] = lines;
      if (!merged || lines.length !== 1 || !line) {
        continue;
      }
      if (context.fix) {
        target.lines = [line, line + target.lines[1] - target.lines[0]];
        target.sha = merged.sha;
        found.moved++;
      } else {
        found.problems.push(
          `${part.kind} "${part.id}" links ${target.repo}@${target.sha.slice(0, 7)}, which isn't on its default branch, though the same line is, at ${merged.sha.slice(0, 7)}: link that, or run with --fix`,
        );
      }
    }
  }
  return found;
}

const QUOTED = /(["'`])((?:(?!\1)[^\\\n]){1,80})\1/g;

// The values a state diagram's states are: every quoted value in the lines of the type is listed, and each listed
// one is there. ponytail: only quoted values are seen, so a value missing from an enum of bare names isn't caught.
async function values(model: StateChart, context: Context): Promise<string[]> {
  const from = model.values;
  if (!from) {
    return [];
  }
  const lines = await context.read(from.repo, from.sha, from.path);
  if (!lines) {
    return [`values: ${from.path} can't be read at ${from.sha.slice(0, 7)}`];
  }
  const [first, last] = from.lines;
  if (last > lines.length || lines[first - 1]?.trim() !== from.quote.trim()) {
    return [
      `values: line ${first} of ${from.path} isn't its quote: lines are the whole type, and quote its first line as it is at that commit`,
    ];
  }
  const text = lines.slice(first - 1, last).join("\n");
  const listed = new Set(from.is.map(one => one.value));
  const quoted = new Set([...text.matchAll(QUOTED)].map(match => match[2] ?? ""));
  return [
    ...[...quoted]
      .filter(value => !listed.has(value))
      .map(
        value => `values: "${value}" is in ${from.path} lines ${first}-${last} but isn't listed: give it a state, or say why it is skipped`,
      ),
    ...from.is
      .filter(one => !text.includes(one.value))
      .map(one => `values: "${one.value}" is listed, but isn't in ${from.path} lines ${first}-${last}`),
  ];
}

// The names a piece of code uses, as a value might be written there: its quoted strings, its identifiers and every run
// of words in a camelCase or snake_case one, all lower case with nothing between, so "totp_required" is found in
// TotpRequired and "AuthStore" in useAuthStore.
const flat = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const runs = (word: string) => {
  const words = word.split(/(?<=[a-z0-9])(?=[A-Z])|_/).filter(Boolean);
  return words.flatMap((_, from) => words.slice(from).map((__, at) => words.slice(from, from + at + 1).join("")));
};
const namesIn = (text: string) =>
  new Set(
    [...[...text.matchAll(QUOTED)].map(match => match[2] ?? ""), ...(text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).flatMap(runs)].map(flat),
  );

// A transition's code should set the state it goes to. One back to the same state need set nothing.
async function landings(model: StateChart, parts: Part[], context: Context): Promise<string[]> {
  const warnings: string[] = [];
  for (const move of model.transitions.filter(move => move.from !== move.to)) {
    const names = (model.values?.is ?? []).flatMap(one => (one.state === move.to ? [one.value] : []));
    const part = parts.find(found => found.id === move.id);
    const text = part && names.length ? await linkedText(part, context) : null;
    const used = text ? namesIn(text) : null;
    if (used && !names.some(name => used.has(flat(name)))) {
      warnings.push(
        `transition "${move.id}" goes to "${move.to}", but its linked code doesn't mention ${names.map(name => `"${name}"`).join(" or ")}: check where it lands`,
      );
    }
  }
  return warnings;
}

// The name a class or table goes by in code: "auth.Session<T>" is Session.
const nameOf = (label: string) => flat(label.replace(/<.*$/, "").split(".").at(-1) ?? label);

// What a class or table shows is in the code it links: a member or column drawn that the code doesn't have was made up,
// or kept after a rename. A box should be named in its own code, and a line joins two boxes the code connects.
async function shapes(model: ClassChart | ErChart, parts: Part[], context: Context): Promise<Pick<Found, "problems" | "warnings">> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const kind = model.type === "class" ? "class" : "entity";
  // A method's parameters count too: the name before any ":" or "?" of each.
  const params = (args = "") => args.split(",").flatMap(arg => /^\s*\.{0,3}([A-Za-z_$][\w$]*)/.exec(arg)?.slice(1) ?? []);
  const boxes = (model.type === "class" ? model.classes : model.entities).map(box => ({
    ...box,
    names: "members" in box ? box.members.flatMap(member => [member.name, ...params(member.args)]) : box.columns.map(column => column.name),
  }));
  const text = new Map<string, Set<string> | null>();
  for (const part of parts) {
    const found = await linkedText(part, context);
    text.set(part.id, found === null ? null : namesIn(found));
  }
  const what = model.type === "class" ? "member" : "column";
  for (const box of boxes) {
    const used = text.get(box.id);
    if (!used) {
      if (box.names.length) {
        problems.push(`${kind} "${box.id}" shows ${what}s but links no code to check them against: link its declaration`);
      }
      continue;
    }
    for (const name of box.names.filter(name => !used.has(flat(name)))) {
      problems.push(
        `${kind} "${box.id}" shows the ${model.type === "class" ? "member or parameter" : "column"} "${name}", which the code it links doesn't have: link its whole declaration, or drop or rename it`,
      );
    }
    if (!used.has(nameOf(box.label))) {
      warnings.push(`${kind} "${box.id}" is labelled "${box.label}", but the code it links doesn't name it: check the link and the label`);
    }
  }
  const label = new Map(boxes.map(box => [box.id, box.label]));
  const lines = model.type === "class" ? model.relations : model.relationships;
  for (const line of lines) {
    const own = text.get(line.id);
    const [from, to] = [text.get(line.from), text.get(line.to)];
    const names = (set: Set<string> | null | undefined, other: string) => Boolean(set?.has(nameOf(label.get(other) ?? "")));
    const sayFrom = names(from, line.to) || names(own, line.to);
    const sayTo = names(to, line.from) || names(own, line.from);
    const at = `${model.type === "class" ? "relation" : "relationship"} "${line.id}"`;
    if ("kind" in line && (line.kind === "inherits" || line.kind === "implements")) {
      // The subclass names what it extends, never the other way round.
      if (!names(from, line.to) && names(to, line.from)) {
        warnings.push(
          `${at} says "${line.from}" ${line.kind} "${line.to}", but only "${line.to}"'s code names the other: check the direction`,
        );
      } else if ((from || own) && !names(from, line.to) && !names(own, line.to)) {
        warnings.push(
          `${at} says "${line.from}" ${line.kind} "${line.to}", but "${line.from}"'s code doesn't name "${label.get(line.to)}": check the link`,
        );
      }
    } else if ((from || to || own) && !sayFrom && !sayTo) {
      warnings.push(`${at} joins "${line.from}" and "${line.to}", but neither's code nor its own names the other: check what joins them`);
    }
  }
  return { problems, warnings };
}

// A line can't be older than the boxes it joins: one to a class, table, state or node the change adds is added too.
function newEnds(model: DiagramModel): string[] {
  const [boxes, lines, what] =
    model.type === "class"
      ? [model.classes, model.relations, "relation"]
      : model.type === "er"
        ? [model.entities, model.relationships, "relationship"]
        : model.type === "state"
          ? [model.states, model.transitions, "transition"]
          : model.type === "flow"
            ? [model.nodes, model.edges, "edge"]
            : [[], [], ""];
  const added = new Set(boxes.filter(box => box.mark === "added").map(box => box.id));
  return lines.flatMap(line => {
    const end = [line.from, line.to].find(one => added.has(one));
    return end && line.mark !== "added"
      ? [`${what} "${line.id}" joins "${end}", which is new in this change, so it is new too: mark it added`]
      : [];
  });
}

export async function mechanical(model: DiagramModel, parts: Part[], context: Context): Promise<Found> {
  const marked = marks(parts, context);
  const pinned = await provenance(parts, context);
  const found: Found = {
    problems: [...marked.problems, ...pinned.problems, ...newEnds(model)],
    warnings: [...marked.warnings, ...(await labels(parts, context)), ...(await linked(parts, context))],
    moved: pinned.moved,
  };
  if (model.type === "sequence") {
    found.problems.push(...size(model), ...(await ledger(model, parts, context)));
    found.warnings.push(...order(model), ...arrows(model));
  }
  if (model.type === "class" || model.type === "er") {
    const drawn = await shapes(model, parts, context);
    found.problems.push(...drawn.problems);
    found.warnings.push(...drawn.warnings);
  }
  if (model.type === "state") {
    found.problems.push(...(await values(model, context)));
    found.warnings.push(...(await landings(model, parts, context)));
    if (!model.values) {
      found.warnings.push('no "values": nothing checks that a state is missing, so give the type its states come from when there is one');
    }
  }
  return found;
}
