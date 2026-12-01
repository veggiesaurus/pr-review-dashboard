import { describe, expect, test } from "bun:test";

import type { HunkLine } from "shared/payload";
import { excerptStart } from "src/components/visualize/excerpt";

const added = (texts: string[]): HunkLine[] => texts.map((text, at) => ["+", null, at + 1, text]);

describe("where a part's hunk excerpt starts", () => {
  test("a new file starts at the lines a part names, not at its imports", () => {
    const file = added([
      "package event",
      "",
      "import (",
      ...Array.from({ length: 20 }, (_, at) => `\t"pkg/${at}"`),
      ")",
      "",
      "func (e *RuleEngine) post(ctx context.Context) error {",
      '\treq.Header.Set("Content-Type", contentType)',
      '\treq.Header.Set("X-Site-Id", strconv.Itoa(siteID))',
      '\treq.Header.Set("X-Event-Key", eventKey)',
      "}",
    ]);
    const start = excerptStart(file, "go-ingest → go-rule-engine: POST /events with X-Site-Id and X-Event-Key");
    const shown = file.slice(start, start + 16).map(row => row[3]);
    expect(shown.some(text => text.includes("X-Site-Id"))).toBe(true);
    expect(shown.some(text => text.includes("X-Event-Key"))).toBe(true);
    expect(start).toBeGreaterThan(10);
  });

  test("with none of the part's words in it, a hunk starts just before its first change", () => {
    const hunk: HunkLine[] = [
      [" ", 1, 1, "a"],
      [" ", 2, 2, "b"],
      [" ", 3, 3, "c"],
      ["+", null, 4, "d"],
    ];
    expect(excerptStart(hunk, "Redis → Postgres: something else")).toBe(1);
  });
});
