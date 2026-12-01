import type { HunkLine } from "shared/payload";

// How many lines of a hunk a part's panel shows.
export const HUNK_LINES = 16;

const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .match(/[a-z][a-z0-9]{2,}/g) ?? [];
const stem = (word: string) => word.replace(/(ing|ed|es|s)$/, "").slice(0, 5);
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;
// Whether one score beats another, compared item by item from the first.
const better = (a: number[], b: number[]) => {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && (a[at] ?? 0) > (b[at] ?? 0);
};

// Where a hunk's excerpt starts: at the changed code that carries the part's words, names it quotes such as X-Site-Id
// first, so a new file shows the lines the part is about rather than its imports; else just before the first change.
export function excerptStart(lines: HunkLine[], label: string) {
  const said = new Set(words(label).map(stem));
  const quoted = (label.match(/[\w./:{}-]+/g) ?? []).filter(name => name.length > 3 && /[-_./:{}]|[a-z][A-Z]/.test(name));
  const fallback = Math.max(0, lines.findIndex(row => row[0] !== " ") - 2);
  const code = (row: HunkLine) => row[0] !== " " && !COMMENT.test(row[3]);
  const hits = (row: HunkLine) => code(row) && (quoted.some(name => row[3].includes(name)) || words(row[3]).some(w => said.has(stem(w))));
  let best = [0, 0, 0];
  let window = -1;
  for (let at = 0; at < lines.length; at++) {
    const shown = lines.slice(at, at + HUNK_LINES).filter(code);
    const found = shown.flatMap(row => words(row[3]).map(stem));
    const text = shown.map(row => row[3]).join("\n");
    const score = [
      quoted.filter(name => text.includes(name)).length,
      new Set(found.filter(w => said.has(w))).size,
      found.filter(w => said.has(w)).length,
    ];
    if (better(score, best)) {
      best = score;
      window = at;
    }
  }
  if (!best[1]) {
    return fallback;
  }
  // The best window's first line that carries the part's words leads, with a line before it for context.
  const first = lines.findIndex((row, at) => at >= window && hits(row));
  return Math.max(0, first - 1);
}
