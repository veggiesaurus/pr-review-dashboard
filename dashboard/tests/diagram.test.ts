import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checker } from "../scripts/diagram-tools";
import { reanchor, resolveAnchor } from "../server/anchors";
import { Review } from "../server/review";
import { sourceReader } from "../server/source";
import { changedLocally, compile, type DiagramModel, partsByHunk, walkOf } from "../shared/diagram";
import { diagramModelSchema } from "../shared/diagram.schema";
import type { Diagram } from "../shared/payload";
import { loaded } from "./helpers";

const sequence = (items: unknown[]) =>
  diagramModelSchema.parse({
    type: "sequence",
    actors: [
      { id: "api", label: "Api" },
      { id: "db", label: "Db", kind: "store" },
    ],
    items,
  });

const save = { id: "save", from: "api", to: "db", label: "insert", mark: "changed", explain: "Writes the row.", code: [{ hunk: "f1h1" }] };
const reply = { id: "reply", from: "db", to: "api", label: "ok", style: "reply" };

describe("a diagram written as data", () => {
  test("each line of its mermaid names the part that line draws, which is how the page knows what was clicked", () => {
    const { source, ids } = compile(
      sequence([
        save,
        {
          id: "check",
          type: "alt",
          branches: [
            { id: "found", label: "row exists", items: [reply] },
            { id: "missing", label: "no row", items: [{ id: "fail", from: "db", to: "api", label: "404", style: "reply" }] },
          ],
        },
      ]),
    );
    const lines = source.split("\n");
    const drawnBy = (text: string) => ids[lines.findIndex(line => line.includes(text))];
    expect(ids).toHaveLength(lines.length);
    expect([drawnBy("insert"), drawnBy("alt row exists"), drawnBy("else no row"), drawnBy(": ok"), drawnBy("404")]).toEqual([
      "save",
      "found",
      "missing",
      "reply",
      "fail",
    ]);
    expect(drawnBy("rect changed")).toBeNull();
  });

  test("a state diagram's transitions are its first lines between states, in order, which is how a clicked line finds its part", () => {
    const { source, ids } = compile(
      diagramModelSchema.parse({
        type: "state",
        initial: "open",
        final: ["shut"],
        states: [
          { id: "open", label: "Open" },
          { id: "shut", label: "Shut", mark: "added" },
        ],
        transitions: [
          { id: "close", from: "open", to: "shut", label: "close()" },
          { id: "reopen", from: "shut", to: "shut", label: "close() again" },
        ],
      }),
    );
    const arrows = source.split("\n").flatMap((line, at) => (line.includes("-->") ? [ids[at]] : []));
    expect(arrows).toEqual(["close", "reopen", null, null]);
    expect(source).toContain("class n_shut added");
  });

  test("a class or ER diagram's lines carry their parts' ids in order, which is how a clicked line finds its part", () => {
    const classes = compile(
      diagramModelSchema.parse({
        type: "class",
        classes: [
          { id: "shape", label: "Shape" },
          { id: "square", label: "Square", mark: "added", members: [{ name: "area", kind: "method", type: "Map<string, number>" }] },
        ],
        relations: [
          { id: "is_shape", from: "square", to: "shape", kind: "inherits" },
          { id: "uses", from: "shape", to: "square", kind: "dependency", label: "draws" },
          { id: "holds", from: "square", to: "shape", kind: "association", multiplicity: { from: "1", to: "0..1" } },
        ],
      }),
    );
    const lines = classes.source.split("\n");
    const relationIds = lines.flatMap((line, at) => (/<\|--|\.\.>/.test(line) ? [classes.ids[at]] : []));
    expect(relationIds).toEqual(["is_shape", "uses"]);
    expect(lines).toContain("  n_shape <|-- n_square");
    // Mermaid refuses a count written after the class it belongs to.
    expect(lines).toContain('  n_square "1" --> "0..1" n_shape');
    expect(classes.source).toContain("area() Map~string, number~");
    const er = compile(
      diagramModelSchema.parse({
        type: "er",
        entities: [
          { id: "org", label: "org" },
          { id: "member", label: "member" },
        ],
        relationships: [{ id: "has", from: "org", to: "member", fromHas: "zero-or-many", toHas: "one", label: "has" }],
      }),
    );
    expect(er.source).toContain('n_org ||--o{ n_member : "has"');
  });

  test("is refused when two parts share an id, a step names an actor that isn't there, or an id reads as a hunk's", () => {
    const bad = (items: unknown[]) =>
      diagramModelSchema.safeParse({
        type: "sequence",
        actors: [
          { id: "api", label: "Api" },
          { id: "db", label: "Db" },
        ],
        items,
      }).success;
    expect(bad([save, { ...reply, id: "save" }])).toBe(false);
    expect(bad([{ ...save, to: "cache" }])).toBe(false);
    expect(bad([{ ...save, id: "f3h2" }])).toBe(false);
    expect(bad([save, reply])).toBe(true);
  });
});

function reviewWith(model: DiagramModel) {
  const data = loaded();
  const [layer] = data.response.layers;
  if (!layer) {
    throw new Error("the fixture has no layer");
  }
  const diagram: Diagram = { title: "Saving", why: "", sections: [], source: "", allNew: false, model };
  layer.diagrams = [diagram];
  return { review: new Review(data, async () => data), layer: layer.id };
}

describe("a note on a part of a diagram", () => {
  test("tells the session which part, what it is and where its code is", () => {
    const { review, layer } = reviewWith(sequence([save, reply]));
    const anchor = resolveAnchor(review, { kind: "diagram", layer, index: 0, part: "save" });
    expect(anchor?.label).toContain('the diagram "Saving", the step "Api → Db: insert"');
    expect(anchor?.detail).toContain("Marked changed by this change.");
    expect(anchor?.detail).toContain("Writes the row.");
    expect(anchor?.detail).toMatch(/Its code: .+/);
  });

  test("stays on its part when the part is edited, and is marked as gone when the part is removed", () => {
    const before = reviewWith(sequence([save, reply]));
    const note = resolveAnchor(before.review, { kind: "diagram", layer: before.layer, index: 0, part: "save" });
    if (!note) {
      throw new Error("the note didn't resolve");
    }
    const edited = reviewWith(sequence([reply, { ...save, label: "upsert", edited: "now an upsert" }]));
    const kept = reanchor(edited.review, note);
    expect(kept.outdated).toBeUndefined();
    expect(kept.label).toContain("upsert");
    expect(reanchor(reviewWith(sequence([reply])).review, note).outdated).toBe(true);
  });
});

function workWith(repo?: string) {
  const work = mkdtempSync(join(tmpdir(), "prg-diagram-"));
  writeFileSync(join(work, "hunks.json"), JSON.stringify({ meta: {}, files: [{ id: "f1", hunks: [{ id: "f1h1" }] }] }));
  return { work, check: checker(work, repo ?? null) };
}

describe("the diagram check", () => {
  test("fails a marked part that links to no hunk, and a link to a hunk the diff doesn't have", async () => {
    const { check } = workWith();
    const { problems } = await check(
      {
        model: sequence([
          { ...save, code: [] },
          { ...reply, code: [{ hunk: "f9h1" }] },
        ]),
      },
      false,
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('step "save" is marked changed but links to no hunk');
    expect(problems[1]).toContain('step "reply" links to f9h1, which the diff doesn\'t have');
    expect((await check({ model: sequence([save, reply]) }, false)).problems).toEqual([]);
  });

  test("finds again by its quote a link whose lines moved, and fails one whose quote is nowhere", async () => {
    const repo = mkdtempSync(join(tmpdir(), "prg-diagram-repo-"));
    const git = (...args: string[]) =>
      spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
        encoding: "utf8",
      });
    git("init", "-q");
    writeFileSync(join(repo, "a.ts"), "// moved down\n\nexport const save = () => db.insert(row);\n");
    git("add", "a.ts");
    git("commit", "-qm", "one");
    const sha = git("rev-parse", "HEAD").stdout.trim();
    const linked = (quote: string) => sequence([{ ...reply, code: [{ sha, path: "a.ts", lines: [1, 1], quote }] }]);
    const { check } = workWith(repo);

    const unfixed = await check({ model: linked("export const save = () => db.insert(row);") }, false);
    expect(unfixed.problems[0]).toContain("its quote is at line 3");
    const fixed = await check({ model: linked("export const save = () => db.insert(row);") }, true);
    expect(fixed.problems).toEqual([]);
    expect(JSON.stringify(fixed.model)).toContain('"lines":[3,3]');
    expect((await check({ model: linked("export const gone = 1;") }, true)).problems[0]).toContain("nowhere in the file");
  });

  test("warns when a section a diagram lists has none of its hunks linked, as after the guide's sections are reordered", async () => {
    const { work, check } = workWith();
    writeFileSync(
      join(work, "guide.json"),
      JSON.stringify({
        sections: [
          { title: "Save", items: ["f1h1"] },
          { title: "Load", items: ["f2"] },
        ],
      }),
    );
    const warned = (sections: number[]) =>
      check({ model: sequence([save, reply]), sections }, false).then(result => result.notes.filter(note => note.startsWith("WARN")));
    expect(await warned([1])).toEqual([]);
    expect(await warned([1, 2])).toEqual(['WARN section 2 ("Load") is listed, but no part links a hunk of it: check the number']);
  });

  test("an edit that would leave the diagram wrong changes nothing", () => {
    const { work } = workWith();
    const file = join(work, "diagrams.json");
    const text = JSON.stringify({ diagrams: [{ title: "Saving", why: "", sections: [], model: sequence([save, reply]) }] });
    writeFileSync(file, text);
    const edit = { diagram: 1, ops: [{ op: "set", id: "reply", fields: { to: "cache" }, why: "replies to the cache" }] };
    const ran = spawnSync("bun", [join(import.meta.dir, "..", "scripts", "diagram-edit.mjs"), file], {
      input: JSON.stringify(edit),
      encoding: "utf8",
    });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('names "cache", which isn\'t an actor');
    expect(readFileSync(file, "utf8")).toBe(text);
  });
});

describe("a part whose linked code the checkout has changed", () => {
  const [layer] = loaded().response.layers;
  const file = layer?.files.find(found => found.hunks.length);
  const [hunk] = file?.hunks ?? [];
  if (!layer || !file || !hunk) {
    throw new Error("the fixture has no hunk");
  }
  const line = hunk.lines.find(row => row[2] !== null)?.[2] ?? 1;
  const model = sequence([
    { ...save, code: [{ hunk: hunk.id }] },
    { ...reply, code: [{ sha: "a".repeat(40), path: file.path, lines: [line + 500, line + 501], quote: "x" }] },
  ]);
  const local = (after: number) => ({ where: "/checkout", files: { [file.id]: [{ after, gone: ["old"], add: ["new"] }] } });

  test("is flagged when the edit falls on the lines it links, and not when it falls elsewhere in the file", () => {
    expect([...changedLocally(model, layer, local(line - 1))]).toEqual(["save"]);
    expect([...changedLocally(model, layer, local(line + 499))]).toEqual(["reply"]);
    expect([...changedLocally(model, layer, local(line + 5000))]).toEqual([]);
    expect([...changedLocally(model, layer, undefined)]).toEqual([]);
  });

  test("is left alone once the part has been edited to match", () => {
    const seen = sequence([{ ...save, code: [{ hunk: hunk.id }], edited: "now an upsert" }]);
    expect([...changedLocally(seen, layer, local(line - 1))]).toEqual([]);
  });
});

test("a linked file read once is still served after its commit is gone, and one never read is not", async () => {
  const keep = mkdtempSync(join(tmpdir(), "prg-sources-"));
  let there = true;
  const reader = sourceReader(
    async () => (there ? { code: 0, stdout: "one\ntwo\n", stderr: "" } : { code: 128, stdout: "", stderr: "fatal: bad object" }),
    "/repo",
    keep,
  );
  expect(await reader.read(null, "a".repeat(40), "src/a.ts")).toEqual({ lines: ["one", "two"] });
  there = false;
  expect(await reader.read(null, "a".repeat(40), "src/a.ts")).toEqual({ lines: ["one", "two"] });
  expect(await reader.read(null, "a".repeat(40), "src/b.ts")).toMatchObject({ status: 404 });
});

describe("stepping through a sequence diagram", () => {
  const model = sequence([
    save,
    {
      id: "check",
      type: "alt",
      branches: [
        { id: "found", label: "row exists", items: [reply] },
        { id: "missing", label: "no row", items: [{ id: "fail", from: "db", to: "api", label: "404", style: "reply" }] },
      ],
    },
    { id: "done", from: "api", to: "api", label: "log it" },
  ]);
  if (model.type !== "sequence") {
    throw new Error("not a sequence");
  }

  test("takes the first branch of a fork unless another is chosen, and leaves the rest off the path", () => {
    const first = walkOf(model, {});
    expect(first.path).toEqual(["save", "found", "reply", "done"]);
    expect([...first.off].sort()).toEqual(["fail", "missing"]);
    const other = walkOf(model, { check: "missing" });
    expect(other.path).toEqual(["save", "missing", "fail", "done"]);
    expect([...other.off].sort()).toEqual(["found", "reply"]);
  });

  test("offers the fork's branches at the branch and at every step inside it, and nowhere else", () => {
    const { forks } = walkOf(model, {});
    expect(forks.get("found")).toEqual({
      block: "check",
      taken: "found",
      branches: [
        { id: "found", label: "row exists" },
        { id: "missing", label: "no row" },
      ],
    });
    expect(forks.get("reply")?.block).toBe("check");
    expect(forks.has("save") || forks.has("done")).toBe(false);
  });
});

test("a hunk is stood for by the parts that link it, its file or lines of the head that fall in it", () => {
  const data = loaded();
  const [layer] = data.response.layers;
  const file = layer?.files.find(found => found.hunks.length);
  const [hunk] = file?.hunks ?? [];
  if (!layer || !file || !hunk) {
    throw new Error("the fixture has no hunk");
  }
  const line = hunk.lines.find(row => row[2] !== null)?.[2] ?? 1;
  const at = (lines: [number, number]) => ({ sha: "a".repeat(40), path: file.path, lines, quote: "x" });
  const model = sequence([
    { ...save, code: [{ hunk: hunk.id }] },
    { ...reply, code: [{ hunk: file.id }] },
    { id: "near", from: "api", to: "db", label: "in the hunk", code: [at([line, line])] },
    { id: "far", from: "api", to: "db", label: "elsewhere", code: [at([line + 9000, line + 9001])] },
  ]);
  layer.diagrams = [{ title: "Saving", why: "", sections: [], source: "", allNew: false, model }];
  expect(
    partsByHunk(layer)
      .get(hunk.id)
      ?.map(found => found.part.id),
  ).toEqual(["save", "reply", "near"]);
});

// A repo with one function in it, and beside it a clone of another repo whose feature branch is ahead of its default.
function repos() {
  const parent = mkdtempSync(join(tmpdir(), "prg-mech-"));
  const git = (dir: string, ...args: string[]) =>
    spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
      encoding: "utf8",
    }).stdout.trim();
  const main = join(parent, "main");
  const upstream = join(parent, "upstream");
  const lib = join(parent, "lib");
  for (const dir of [main, upstream]) {
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
  }
  writeFileSync(
    join(main, "a.ts"),
    [
      "export function save(row) {",
      "  if (!row) {",
      "    return null;",
      "  }",
      "  if (row.bad) {",
      '    throw new Error("bad");',
      "  }",
      "  const done = db.insert(row);",
      "  return done;",
      "}",
      "",
    ].join("\n"),
  );
  // A status type, with the lines that set it far enough apart that a link to one doesn't take in the other.
  const filler = (n: number) => Array.from({ length: 5 }, (_, at) => `  step${n}${at}();`);
  writeFileSync(
    join(main, "status.ts"),
    [
      'export type Status = "idle" | "loading" | "ready" | "failed";',
      ...filler(1),
      '  store.status = "loading";',
      ...filler(2),
      '  store.status = "ready";',
      "",
    ].join("\n"),
  );
  // Each declaration far enough from the next that a link to one doesn't take in the other.
  const gap = (mark: string) => Array.from({ length: 5 }, (_, at) => `${mark} ${at}`);
  writeFileSync(
    join(main, "models.ts"),
    [
      "export interface Shape {",
      "  area(): number;",
      "}",
      ...gap("//"),
      "export class Square implements Shape {",
      "  side = 1;",
      "  area() { return this.side ** 2; }",
      "}",
      ...gap("//"),
      "export const useShapeStore = () => null;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(main, "schema.sql"),
    [
      "create table org (",
      "  id serial primary key",
      ");",
      ...gap("--"),
      "create table member (",
      "  id serial primary key,",
      "  org_id int references org(id)",
      ");",
      "",
    ].join("\n"),
  );
  git(main, "add", ".");
  git(main, "commit", "-qm", "one");
  writeFileSync(join(upstream, "lib.ts"), "export const insert = (row) => rows.push(row);\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "lib");
  spawnSync("git", ["clone", "-q", upstream, lib]);
  git(lib, "remote", "set-url", "origin", "https://github.com/acme/lib.git");
  git(lib, "checkout", "-qb", "feature");
  writeFileSync(join(lib, "extra.ts"), "export const extra = 1;\n");
  git(lib, "add", ".");
  git(lib, "commit", "-qm", "feature work");
  return {
    main,
    sha: git(main, "rev-parse", "HEAD"),
    feature: git(lib, "rev-parse", "HEAD"),
    merged: git(lib, "rev-parse", "origin/HEAD"),
  };
}

describe("what the script checks without reading the diagram's meaning", () => {
  const { main, sha, feature, merged } = repos();
  const at = (line: number, quote: string) => ({ sha, path: "a.ts", lines: [line, line], quote });
  const ins = { id: "ins", from: "api", to: "db", label: "insert", code: [at(8, "const done = db.insert(row);")] };
  const ret = { id: "ret", from: "db", to: "api", label: "row done", style: "reply", code: [at(9, "return done;")] };
  const err = { id: "err", from: "api", to: "api", label: "bad row", code: [at(6, 'throw new Error("bad");')] };
  const exits = [
    { line: 3, is: "nothing to save", skip: "unchanged" },
    { line: 6, is: "a bad row", part: "err" },
    { line: 9, is: "saved", part: "ret" },
  ];
  const fn = (list: unknown[] = exits) => ({
    id: "save",
    sha,
    path: "a.ts",
    lines: [1, 10],
    quote: "export function save(row) {",
    exits: list,
  });
  const block = (extra: object = { in: "save" }) => ({
    id: "outcome",
    type: "alt",
    ...extra,
    branches: [
      { id: "saved", label: "row is fine", items: [ret] },
      { id: "bad", label: "row is bad", items: [err] },
    ],
  });
  const model = (
    items: unknown[],
    functions: unknown[] = [fn()],
    actors: unknown[] = [
      { id: "api", label: "Api" },
      { id: "db", label: "Db", kind: "store" },
    ],
  ) => ({
    model: { type: "sequence", actors, items, functions },
  });
  const run = async (raw: { model: unknown }, hunks: unknown[] = []) => {
    const work = mkdtempSync(join(tmpdir(), "prg-mech-work-"));
    writeFileSync(join(work, "hunks.json"), JSON.stringify({ meta: {}, files: [{ id: "f1", path: "a.ts", hunks }] }));
    const result = await checker(work, main)(raw, false);
    return { problems: result.problems, warnings: result.notes.filter(note => note.startsWith("WARN")) };
  };

  test("a function's every return and throw must be in its exits, each drawn by a part that is there, and every block names its function", async () => {
    expect(await run(model([ins, block()]))).toEqual({ problems: [], warnings: [] });
    const unlisted = await run(model([ins, block()], [fn(exits.filter(exit => exit.line !== 6))]));
    expect(unlisted.problems).toEqual(['function "save" line 6 is a way out its exits don\'t list: throw new Error("bad");']);
    const nowhere = await run(model([ins, block()], [fn([...exits.slice(0, 2), { line: 9, is: "saved", part: "gone" }])]));
    expect(nowhere.problems[0]).toContain('says "gone" draws the exit at line 9, which isn\'t a part of the diagram');
    expect((await run(model([ins, block({})]))).problems[0]).toContain("blocks outcome name no function");
  });

  test("warns when steps run against the lines they link, a reply comes before any call, or a label's status isn't in its code", async () => {
    const reply = { ...ret, id: "early" };
    const backwards = await run(model([ins, { ...ins, id: "again", label: "check row", code: [at(2, "if (!row) {")] }, block()]));
    expect(backwards.warnings).toHaveLength(1);
    expect(backwards.warnings[0]).toContain('"again" is drawn after "ins", but its code (a.ts:2) comes before');
    const answered = await run(model([reply, ins, block()]));
    expect(answered.warnings.some(warning => warning.includes('reply "early" is drawn before any call it could answer'))).toBe(true);
    const status = await run(
      model([
        ins,
        {
          ...block(),
          branches: [
            { id: "saved", label: "row is fine", items: [ret] },
            { id: "bad", label: "row is bad", items: [{ ...err, label: "403 bad" }] },
          ],
        },
      ]),
    );
    expect(status.warnings).toEqual(['WARN step "err" says 403, but the code it links has no 403: check the status and the link']);
  });

  test("warns when no word of a label is in the lines it links, as when the link points at other code", async () => {
    const moved = await run(model([{ ...ins, code: [at(6, 'throw new Error("bad");')] }, block()]));
    expect(moved.warnings).toEqual(['WARN step "ins" says "insert", but no word of it is in the code it links: check the link']);
  });

  test("fails a mark the diff contradicts and a diagram too big to follow", async () => {
    const kept = [
      [" ", 1, 1, "a"],
      ["-", 2, null, "b"],
    ];
    const marked = await run(model([{ ...ins, mark: "added", code: [{ hunk: "f1h1" }] }, block()]), [{ id: "f1h1", lines: kept }]);
    expect(marked.problems).toEqual(['step "ins" is marked added, but the hunks it links add no line']);
    const many = Array.from({ length: 19 }, (_, n) => ({ ...ins, id: `ins${n}` }));
    expect((await run(model(many, []))).problems[0]).toContain("19 steps and notes (at most 18)");
  });

  test("a state diagram draws every value of the type its states come from, reaches every state, and lands where its code says", async () => {
    const where = (line: number, quote: string) => ({ sha, path: "status.ts", lines: [line, line], quote });
    const loads = { id: "loads", from: "idle", to: "loading", label: "load()", code: [where(7, 'store.status = "loading";')] };
    const lands = { id: "lands", from: "loading", to: "ready", label: "data arrives", code: [where(13, 'store.status = "ready";')] };
    const listed = ["idle", "loading", "ready"].map(value => ({ value, state: value }));
    const chart = (transitions: unknown[] = [loads, lands], is: unknown[] = [...listed, { value: "failed", skip: "not set here" }]) => ({
      model: {
        type: "state",
        initial: "idle",
        states: ["idle", "loading", "ready"].map(id => ({ id, label: id })),
        transitions,
        values: { sha, path: "status.ts", lines: [1, 1], quote: 'export type Status = "idle" | "loading" | "ready" | "failed";', is },
      },
    });
    expect(await run(chart())).toEqual({ problems: [], warnings: [] });
    expect((await run(chart([loads, lands], listed))).problems).toEqual([
      'values: "failed" is in status.ts lines 1-1 but isn\'t listed: give it a state, or say why it is skipped',
    ]);
    expect((await run(chart([loads]))).problems.join("\n")).toContain('nothing leads to state "ready" from "idle"');
    expect((await run(chart([loads, lands], listed.slice(0, 2)))).problems.join("\n")).toContain(
      'state "ready" stands for none of the values listed',
    );
    const astray = await run(chart([loads, { ...lands, code: loads.code }]));
    expect(astray.warnings).toEqual([
      'WARN transition "lands" goes to "ready", but its linked code doesn\'t mention "ready": check where it lands',
    ]);
  });

  test("a class diagram shows only members its classes' code has, and an inheritance line runs from the class that extends", async () => {
    const at2 = (path: string, from: number, to: number, quote: string) => ({ sha, path, lines: [from, to], quote });
    const shape = { id: "shape", label: "Shape", stereotype: "interface", members: [{ name: "area", kind: "method", type: "number" }] };
    const square = { id: "square", label: "Square", members: [{ name: "side", type: "number" }] };
    const shapeCode = [at2("models.ts", 1, 3, "export interface Shape {")];
    const squareCode = [at2("models.ts", 9, 12, "export class Square implements Shape {")];
    const chart = (classes: unknown[], relations: unknown[]) => ({ model: { type: "class", classes, relations } });
    const both = (extra: object = {}) => [
      { ...shape, code: shapeCode },
      { ...square, code: squareCode, ...extra },
    ];
    const implementsShape = { id: "is_shape", from: "square", to: "shape", kind: "implements" };
    expect(await run(chart(both(), [implementsShape]))).toEqual({ problems: [], warnings: [] });
    const invented = await run(chart(both({ members: [{ name: "perimeter", kind: "method" }] }), [implementsShape]));
    expect(invented.problems).toEqual([
      'class "square" shows the member or parameter "perimeter", which the code it links doesn\'t have: link its whole declaration, or drop or rename it',
    ]);
    const wrongParam = await run(chart(both({ members: [{ name: "area", kind: "method", args: "scale: number" }] }), [implementsShape]));
    expect(wrongParam.problems.join("\n")).toContain('shows the member or parameter "scale"');
    const backwards = await run(chart(both(), [{ ...implementsShape, from: "shape", to: "square" }]));
    expect(backwards.warnings.join("\n")).toContain('only "square"\'s code names the other: check the direction');
    // A type reached through a hook is named in it: "ShapeStore" is in useShapeStore.
    const store = { id: "store", label: "ShapeStore", code: [at2("models.ts", 18, 18, "export const useShapeStore = () => null;")] };
    const hooked = await run(
      chart([{ ...shape, code: shapeCode }, store], [{ id: "via", from: "store", to: "shape", kind: "dependency" }]),
    );
    expect(hooked.warnings.filter(warning => warning.includes("labelled"))).toEqual([]);
    const newSquare = (relationMark?: string) =>
      chart(both({ mark: "added", code: [{ hunk: "f1h1" }, ...squareCode] }), [
        { ...implementsShape, mark: relationMark, code: [{ hunk: "f1h1" }] },
      ]);
    const added = [["+", null, 9, "export class Square implements Shape {"]];
    expect((await run(newSquare(), [{ id: "f1h1", lines: added }])).problems).toEqual([
      'relation "is_shape" joins "square", which is new in this change, so it is new too: mark it added',
    ]);
    expect((await run(newSquare("added"), [{ id: "f1h1", lines: added }])).problems).toEqual([]);
    const misnamed = await run(chart(both({ label: "Rectangle" }), [implementsShape]));
    expect(misnamed.warnings.join("\n")).toContain('class "square" is labelled "Rectangle", but the code it links doesn\'t name it');
  });

  test("an ER diagram shows only columns its tables' code has", async () => {
    const entity = (id: string, from: number, to: number, quote: string, columns: unknown[]) => ({
      id,
      label: id,
      columns,
      code: [{ sha, path: "schema.sql", lines: [from, to], quote }],
    });
    const chart = (memberColumns: unknown[]) => ({
      model: {
        type: "er",
        entities: [
          entity("org", 1, 3, "create table org (", [{ name: "id", type: "serial", keys: ["PK"] }]),
          entity("member", 9, 12, "create table member (", memberColumns),
        ],
        relationships: [{ id: "has", from: "org", to: "member", fromHas: "zero-or-many", toHas: "one", label: "has" }],
      },
    });
    const kept = [{ name: "org_id", type: "int", keys: ["FK"] }];
    expect(await run(chart(kept))).toEqual({ problems: [], warnings: [] });
    expect((await run(chart([...kept, { name: "email", type: "text" }]))).problems).toEqual([
      'entity "member" shows the column "email", which the code it links doesn\'t have: link its whole declaration, or drop or rename it',
    ]);
  });

  test("a link into another repo must be on its default branch when the line is there, and an arrow's first link is the sender's code", async () => {
    const actors = [
      { id: "api", label: "Api" },
      { id: "db", label: "Lib", repo: "acme/lib" },
    ];
    const lib = (commit: string) => ({
      repo: "acme/lib",
      sha: commit,
      path: "lib.ts",
      lines: [1, 1],
      quote: "export const insert = (row) => rows.push(row);",
    });
    const off = await run(model([{ ...ins, from: "db", to: "api", code: [lib(feature)] }], [], actors));
    expect(off.problems).toEqual([
      `step "ins" links acme/lib@${feature.slice(0, 7)}, which isn't on its default branch, though the same line is, at ${merged.slice(0, 7)}: link that, or run with --fix`,
    ]);
    expect((await run(model([{ ...ins, from: "db", to: "api", code: [lib(merged)] }], [], actors))).problems).toEqual([]);
    const wrongWay = await run(model([{ ...ins, code: [lib(merged)] }], [], actors));
    expect(wrongWay.warnings[0]).toContain('step "ins" goes from api to db, but its first link is in acme/lib, where db lives');
  });
});
