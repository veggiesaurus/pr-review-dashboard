// Checks and draws every diagram in a diagrams.json: for one written as data, its shape and that every link is real.
// Usage: bun scripts/diagrams.mjs WORK/diagrams.json [--repo CLONE] [--fix]
import { readFileSync, writeFileSync } from "node:fs";

import { checker, draw, sourceOf, workOf } from "./diagram-tools.ts";

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--repo");
const repo = args.includes("--repo") ? args[args.indexOf("--repo") + 1] : null;
const fix = args.includes("--fix");
if (!file) {
  console.error("usage: bun scripts/diagrams.mjs DIAGRAMS.json [--repo CLONE] [--fix]");
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, "utf8"));
const diagrams = data.diagrams ?? [];
const check = checker(workOf(file), repo ?? null);

let failed = 0;
let moved = 0;
const sources = [];
for (const [index, diagram] of diagrams.entries()) {
  const name = `diagram ${index + 1} (${diagram.title})`;
  if (!diagram.model) {
    sources.push(sourceOf(diagram, null));
    continue;
  }
  const result = await check(diagram, fix);
  moved += result.moved;
  for (const note of result.notes) {
    console.log(note.startsWith("WARN ") ? `WARN ${name}: ${note.slice(5)}` : `     ${name}: ${note}`);
  }
  for (const problem of result.problems) {
    console.log(`FAIL ${name}: ${problem}`);
  }
  failed += result.problems.length ? 1 : 0;
  if (result.model) {
    diagram.model = result.model;
  }
  sources.push(result.model ? sourceOf(diagram, result.model) : null);
}
if (moved) {
  writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`);
  console.log(`rewrote ${file}: ${moved} ${moved === 1 ? "link" : "links"} moved to where the quote is`);
}
const drawn = await draw(sources.map(source => source ?? "flowchart LR\n  a"));
for (const [index, diagram] of diagrams.entries()) {
  const problem = sources[index] === null ? null : drawn[index];
  if (problem) {
    failed++;
  }
  if (sources[index] !== null) {
    console.log(
      problem ? `FAIL diagram ${index + 1} (${diagram.title}): ${problem}` : `ok   diagram ${index + 1} (${diagram.title}) draws`,
    );
  }
}
console.log(`${diagrams.length} diagrams, ${failed ? `${failed} failed` : "all good"}`);
process.exit(failed ? 1 : 0);
