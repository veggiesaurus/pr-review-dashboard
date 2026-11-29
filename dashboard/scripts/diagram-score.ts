// Scores checks against errors diagram-mutate.ts planted: for each kind of error, how many each check pointed at.
// Usage: bun scripts/diagram-score.ts KEYS_DIR MUTANTS_ROOT ORIGINALS_ROOT --repo CLONE CONFIG...
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { KINDS, type Planted } from "./diagram-mutate.ts";
import { checker } from "./diagram-tools.ts";

const args = process.argv.slice(2);
const repo = args[args.indexOf("--repo") + 1] ?? "";
const [keys, mutants, originals, ...configs] = args.filter((arg, at) => arg !== "--repo" && args[at - 1] !== "--repo");
if (!keys || !mutants || !originals || !repo) {
  console.error("usage: bun scripts/diagram-score.ts KEYS_DIR MUTANTS_ROOT ORIGINALS_ROOT --repo CLONE CONFIG...");
  process.exit(2);
}

type Issue = { diagram?: number; part?: string; kind?: string; where?: string; problem?: string };
const points = (issue: Issue, planted: Planted) => {
  const text = `${issue.where ?? ""} ${issue.problem ?? ""}`;
  const names = [planted.part, ...planted.near];
  // An outcome's key says which branch went, as `branch "label" (id)`: naming that label or id counts too.
  const gone = planted.kind === "outcome" ? [...planted.was.matchAll(/"([^"]+)"|\((\w+)\)/g)].map(match => match[1] ?? match[2] ?? "") : [];
  return (
    issue.diagram === planted.diagram && (names.includes(issue.part ?? "") || [...names, ...gone].some(name => name && text.includes(name)))
  );
};

// What the script alone says of a layer's diagrams, a line per finding.
async function mechanical(dir: string) {
  const check = checker(dir, repo);
  const data = JSON.parse(readFileSync(join(dir, "diagrams.json"), "utf8"));
  const lines: { diagram: number; text: string }[] = [];
  for (const [index, diagram] of (data.diagrams ?? []).entries()) {
    if (diagram.model) {
      const result = await check(structuredClone(diagram), false);
      lines.push(
        ...[...result.problems, ...result.notes.filter(note => note.startsWith("WARN"))].map(text => ({ diagram: index + 1, text })),
      );
    }
  }
  return lines;
}

const columns = ["script", ...configs];
const caught = new Map<string, number>();
const total = new Map<string, number>();
const raised = new Map<string, number>();
const extra = new Map<string, number>();
const add = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const missed: string[] = [];

for (const file of readdirSync(keys)
  .filter(name => name.endsWith(".json"))
  .sort()) {
  const [set = "", layer = ""] = file.replace(".json", "").split("-");
  // An error planted in a part that a later one deleted can't be seen by anyone, so it isn't counted.
  const drawn = readFileSync(join(mutants, "base", set, layer, "diagrams.json"), "utf8");
  const planted = (JSON.parse(readFileSync(join(keys, file), "utf8")) as Planted[]).filter(one => drawn.includes(`"id": "${one.part}"`));
  const before = new Set((await mechanical(join(originals, layer))).map(line => `${line.diagram} ${line.text}`));
  const after = (await mechanical(join(mutants, "base", set, layer))).filter(line => !before.has(`${line.diagram} ${line.text}`));
  for (const one of planted) {
    add(total, one.kind);
    const names = [one.part, ...one.near];
    if (after.some(line => line.diagram === one.diagram && names.some(name => line.text.includes(`"${name}"`)))) {
      add(caught, `script ${one.kind}`);
    }
  }
  add(raised, "script", after.length);
  const onPlanted = (line: { diagram: number; text: string }) =>
    planted.some(one => line.diagram === one.diagram && [one.part, ...one.near].some(name => line.text.includes(`"${name}"`)));
  add(extra, "script", after.filter(line => !onPlanted(line)).length);
  for (const config of configs) {
    const verify = join(mutants, config, set, layer, "diagram-verify.json");
    if (!existsSync(verify)) {
      console.log(`(no result yet for ${config} ${set} ${layer})`);
      continue;
    }
    const issues: Issue[] = JSON.parse(readFileSync(verify, "utf8")).issues ?? [];
    add(raised, config, issues.length);
    add(extra, config, issues.filter(issue => !planted.some(one => points(issue, one))).length);
    for (const one of planted) {
      if (issues.some(issue => points(issue, one))) {
        add(caught, `${config} ${one.kind}`);
      } else {
        missed.push(`${config} ${set} ${layer} d${one.diagram} ${one.kind} at ${one.part}: ${one.was} -> ${one.now}`.slice(0, 170));
      }
    }
  }
}

const pad = (text: string, width = 13) => text.padEnd(width);
console.log(pad("kind", 11) + pad("planted", 9) + columns.map(column => pad(column)).join(""));
for (const kind of KINDS) {
  console.log(
    pad(kind, 11) +
      pad(String(total.get(kind) ?? 0), 9) +
      columns.map(column => pad(String(caught.get(`${column} ${kind}`) ?? 0))).join(""),
  );
}
const sum = (column: string) => KINDS.reduce((n, kind) => n + (caught.get(`${column} ${kind}`) ?? 0), 0);
const all = KINDS.reduce((n, kind) => n + (total.get(kind) ?? 0), 0);
console.log(
  pad("all", 11) + pad(String(all), 9) + columns.map(column => pad(`${sum(column)} (${Math.round((100 * sum(column)) / all)}%)`)).join(""),
);
console.log(pad("raised", 20) + columns.map(column => pad(String(raised.get(column) ?? 0))).join(""));
console.log(pad("not on a planted", 20) + columns.map(column => pad(String(extra.get(column) ?? 0))).join(""));
if (process.env.MISSED) {
  console.log(`\nmissed:\n${missed.join("\n")}`);
}
