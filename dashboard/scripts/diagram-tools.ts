// What diagrams.mjs and diagram-edit.mjs share: checking a diagram written as data against the diff and the code it
// links to, and drawing diagrams with the page's own mermaid.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { chromium } from "playwright";
import { z } from "zod";

import { run } from "../server/exec.ts";
import { sourceReader } from "../server/source.ts";
import { diagramModelSchema } from "../shared/diagram.schema.ts";
import { compile, type DiagramModel, partsOf } from "../shared/diagram.ts";
import { MARKS, prepare } from "../src/components/visualize/source.ts";
import { type HunkLines, mechanical } from "./diagram-mechanical.ts";

export type Raw = { title?: string; source?: string; model?: unknown; edits?: string[]; sections?: number[] };
export type Checked = { model: DiagramModel | null; problems: string[]; notes: string[]; moved: number };

// work is the folder diagrams.json is in, beside its hunks.json; repo the clone the change is in, when there is one
// to read linked code from.
export function checker(work: string, repo: string | null) {
  type Diff = { ids: Set<string>; repo: string | null; hunks: Map<string, HunkLines> };
  const diffs = new Map<string, Diff>();
  const diff = (dir: string) => {
    if (!diffs.has(dir)) {
      const file = join(dir, "hunks.json");
      const data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { files: [] };
      const files: { id: string; path: string; status?: string; hunks: { id: string; lines: HunkLines["lines"] }[] }[] = data.files;
      const ids = new Set<string>(files.flatMap(f => [f.id, ...f.hunks.map(h => h.id)]));
      const hunks = new Map(
        files.flatMap(f => f.hunks.map(h => [h.id, { path: f.path, status: f.status ?? "", lines: h.lines ?? [] }] as const)),
      );
      diffs.set(dir, { ids, hunks, repo: typeof data.meta?.repo === "string" ? data.meta.repo.toLowerCase() : null });
    }
    return diffs.get(dir) as Diff;
  };
  const reader = repo ? sourceReader(run, repo) : null;
  const guides = new Map<string, [number, { title: string; items: string[] }][]>();
  const sectionsOf = (dir: string) => {
    if (!guides.has(dir)) {
      const file = join(dir, "guide.json");
      const sections: { title: string; items?: string[] }[] = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")).sections ?? [])
        : [];
      guides.set(
        dir,
        sections.map((section, at) => [at + 1, { title: section.title, items: section.items ?? [] }]),
      );
    }
    return guides.get(dir) ?? [];
  };

  // With fix, lines that moved are found again by their quote and the numbers put right in place.
  return async function check(raw: Raw, fix: boolean): Promise<Checked> {
    const parsed = diagramModelSchema.safeParse(raw.model);
    if (!parsed.success) {
      return { model: null, problems: z.prettifyError(parsed.error).split("\n"), notes: [], moved: 0 };
    }
    const model = parsed.data;
    const problems: string[] = [];
    const notes: string[] = [];
    let moved = 0;
    const parts = partsOf(model);
    for (const part of parts) {
      const at = `${part.kind} "${part.id}"`;
      if (part.mark && !part.code.some(target => "hunk" in target)) {
        problems.push(`${at} is marked ${part.mark} but links to no hunk of the diff: link the hunk that makes it so, or drop the mark`);
      }
      for (const target of part.code) {
        if ("hunk" in target) {
          const [, layer, id = ""] = /^(?:(\d+):)?(.+)$/.exec(target.hunk) ?? [];
          if (!diff(layer ? join(work, "..", layer) : work).ids.has(id)) {
            problems.push(`${at} links to ${target.hunk}, which the diff doesn't have`);
          }
          continue;
        }
        const where = `${target.repo ? `${target.repo} ` : ""}${target.path}@${target.sha.slice(0, 7)}`;
        if (!reader) {
          notes.push(`${at}: ${where} not checked, since no --repo was given`);
          continue;
        }
        const name = target.repo?.toLowerCase();
        const read = await reader.read(name && name !== diff(work).repo ? name : null, target.sha, target.path);
        if ("error" in read) {
          problems.push(`${at} links to ${where}: ${read.error}`);
          continue;
        }
        const [from, to] = target.lines;
        const quote = target.quote.trim();
        if (to <= read.lines.length && read.lines[from - 1]?.trim() === quote) {
          continue;
        }
        const found = read.lines.flatMap((line, index) => (line.trim() === quote ? [index + 1] : []));
        const [only] = found;
        if (found.length === 1 && only && fix) {
          target.lines = [only, only + to - from];
          moved++;
          notes.push(`${at}: ${where} moved to lines ${target.lines.join("-")}`);
        } else if (found.length === 1) {
          problems.push(
            `${at} links to ${where} lines ${from}-${to}, but its quote is at line ${only}: fix the numbers, or run with --fix`,
          );
        } else {
          problems.push(
            `${at} links to ${where} lines ${from}-${to}, whose first line isn't its quote${found.length ? `, which is on ${found.length} lines` : ", which is nowhere in the file"}: quote must be line ${from} as it is at that commit`,
          );
        }
      }
    }
    if (reader) {
      const other = (name: string | undefined) => (name && name.toLowerCase() !== diff(work).repo ? name.toLowerCase() : null);
      const found = await mechanical(model, parts, {
        hunk: id => diff(work).hunks.get(id),
        fix,
        read: async (name, sha, path) => {
          const got = await reader.read(other(name), sha, path);
          return "lines" in got ? got.lines : null;
        },
        // Null when the commit is on the default branch already, or no clone can say.
        onDefault: async (name, sha, path) => {
          const clone = await reader.clone(name.toLowerCase(), sha);
          const head = clone ? await run(["git", "-C", clone, "rev-parse", "origin/HEAD"], clone) : null;
          const tip = head?.code === 0 ? head.stdout.trim() : "";
          if (!clone || !tip || (await run(["git", "-C", clone, "merge-base", "--is-ancestor", sha, tip], clone)).code === 0) {
            return null;
          }
          const shown = await run(["git", "-C", clone, "show", `${tip}:${path}`], clone);
          return shown.code === 0 ? { sha: tip, lines: shown.stdout.split(/\r?\n/) } : null;
        },
      });
      problems.push(...found.problems);
      notes.push(...found.warnings.map(warning => `WARN ${warning}`));
      moved += found.moved;
    }
    // A section the diagram lists but links no hunk of is usually a wrong number, as after the guide's sections move.
    const hunks = parts.flatMap(part => part.code.flatMap(target => ("hunk" in target && !target.hunk.includes(":") ? [target.hunk] : [])));
    for (const [number, section] of sectionsOf(work)) {
      const within = (hunk: string) =>
        section.items.some(item => item === hunk || hunk.startsWith(`${item}h`) || item.startsWith(`${hunk}h`));
      if (raw.sections?.includes(number) && hunks.length && !hunks.some(within)) {
        notes.push(`WARN section ${number} ("${section.title}") is listed, but no part links a hunk of it: check the number`);
      }
    }
    const linked = parts.filter(part => part.code.length).length;
    notes.push(`${linked} of ${parts.length} parts link to code`);
    return { model, problems, notes, moved };
  };
}

// The mermaid a diagram is drawn from, with the marks applied as the page applies them.
const grey = Object.fromEntries(MARKS.map(mark => [mark, { fill: [220, 220, 220], stroke: [90, 90, 90] }])) as Parameters<
  typeof prepare
>[1];
export const sourceOf = (raw: Raw, model: DiagramModel | null) => prepare(model ? compile(model).source : String(raw.source ?? ""), grey);

// Null for each source mermaid can draw, else what it said.
export async function draw(sources: string[]): Promise<(string | null)[]> {
  // Playwright's own Chromium when it has been installed, else the machine's Chrome.
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
  try {
    const page = await browser.newPage();
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ path: join(import.meta.dirname, "..", "node_modules", "mermaid", "dist", "mermaid.min.js") });
    const out: (string | null)[] = [];
    for (const [index, text] of sources.entries()) {
      out.push(
        await page.evaluate(
          async ({ text, id }) => {
            // biome-ignore lint/suspicious/noExplicitAny: mermaid is the page's global here
            const { mermaid } = globalThis as any;
            mermaid.initialize({
              startOnLoad: false,
              securityLevel: "strict",
              suppressErrorRendering: true,
              theme: "base",
              look: "classic",
            });
            try {
              const { svg } = await mermaid.render(id, text);
              return svg.includes("NaN") ? "drawn with NaN coordinates" : null;
            } catch (error) {
              return String((error as Error)?.message ?? error);
            }
          },
          { text, id: `d${index}` },
        ),
      );
    }
    return out;
  } finally {
    await browser.close();
  }
}

export const workOf = (file: string) => dirname(file);
