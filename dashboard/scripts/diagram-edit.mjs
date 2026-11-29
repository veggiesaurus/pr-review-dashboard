// Changes parts of one diagram written as data, in place, leaving the rest as it was. SESSION.md has the edit format.
// Usage: bun scripts/diagram-edit.mjs WORK/diagrams.json --repo CLONE [--state STATE] < edit.json
import { readFileSync, writeFileSync } from "node:fs";

import { checker, draw, sourceOf, workOf } from "./diagram-tools.ts";

const args = process.argv.slice(2);
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const file = args.find((arg, at) => !arg.startsWith("--") && !["--repo", "--state"].includes(args[at - 1]));
const repo = flag("--repo");
const state = flag("--state");
if (!file) {
  console.error("usage: bun scripts/diagram-edit.mjs DIAGRAMS.json --repo CLONE [--state STATE] < edit.json");
  process.exit(2);
}
const fail = message => {
  console.error(`not applied: ${message}`);
  process.exit(1);
};

const data = JSON.parse(readFileSync(file, "utf8"));
const edit = JSON.parse(readFileSync(0, "utf8"));
const diagram = typeof edit.diagram === "number" ? data.diagrams?.[edit.diagram - 1] : data.diagrams?.find(d => d.title === edit.diagram);
if (!diagram?.model) {
  fail(`no diagram ${JSON.stringify(edit.diagram)} written as data in ${file}`);
}
const model = diagram.model;

// Every list a part can sit in, by name, and each branch's own list by the branch's id.
function lists() {
  const out = new Map(
    ["actors", "items", "nodes", "edges", "groups", "states", "transitions", "classes", "relations", "entities", "relationships"].flatMap(
      name => (Array.isArray(model[name]) ? [[name, model[name]]] : []),
    ),
  );
  const all = [...out.values()];
  const walk = items => {
    for (const item of items) {
      if (Array.isArray(item.branches)) {
        all.push(item.branches);
        for (const branch of item.branches) {
          out.set(branch.id, branch.items);
          all.push(branch.items);
          walk(branch.items);
        }
      }
    }
  };
  walk(model.items ?? []);
  return { named: out, all };
}
const find = id => {
  for (const list of lists().all) {
    const at = list.findIndex(part => part.id === id);
    if (at >= 0) {
      return { list, at };
    }
  }
  return fail(`no part "${id}" in "${diagram.title}"`);
};

const log = [];
for (const op of edit.ops ?? []) {
  if (typeof op.why !== "string" || !op.why.trim()) {
    fail(`every op needs a "why": what changed, in a line (${JSON.stringify(op)})`);
  }
  if (op.op === "set") {
    const { list, at } = find(op.id);
    const { id: _id, type: _type, ...fields } = op.fields ?? {};
    list[at] = { ...list[at], ...fields, edited: op.why.trim() };
    log.push(`${op.id}: ${op.why.trim()}`);
  } else if (op.op === "remove") {
    const { list, at } = find(op.id);
    list.splice(at, 1);
    log.push(`removed ${op.id}: ${op.why.trim()}`);
  } else if (op.op === "add" && op.part?.id) {
    const beside = op.after ?? op.before;
    const part = { ...op.part, edited: op.why.trim() };
    if (beside) {
      const { list, at } = find(beside);
      list.splice(op.after ? at + 1 : at, 0, part);
    } else {
      const into = lists().named.get(op.into);
      if (!into) {
        fail(`"add" needs "after", "before" or "into" naming a branch or a list (${JSON.stringify(op.into)})`);
      }
      into.push(part);
    }
    log.push(`added ${op.part.id}: ${op.why.trim()}`);
  } else {
    fail(`unknown op ${JSON.stringify(op)}`);
  }
}
if (!log.length) {
  fail("no ops");
}

const result = await checker(workOf(file), repo)(diagram, true);
if (result.problems.length || !result.model) {
  fail(`the diagram would be wrong:\n  ${result.problems.join("\n  ")}`);
}
const [problem] = await draw([sourceOf(diagram, result.model)]);
if (problem) {
  fail(`mermaid can't draw it: ${problem}`);
}
diagram.model = result.model;
diagram.edits = [...(diagram.edits ?? []), ...log];
writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`);
for (const line of log) {
  console.log(`"${diagram.title}" ${line}`);
}
console.log(`${diagram.edits.length} edits since its last full build`);

// With the server's state file the page draws the change at once.
if (state) {
  const { origin, token } = JSON.parse(readFileSync(state, "utf8"));
  const reloaded = await fetch(`${origin}/api/reload`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  console.log(reloaded.ok ? "the page has it" : `the page didn't reload: ${reloaded.status} ${await reloaded.text()}`);
  process.exit(reloaded.ok ? 0 : 1);
}
