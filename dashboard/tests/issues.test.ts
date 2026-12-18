import { describe, expect, test } from "bun:test";

import { matchIssues } from "../src/components/chat/issues";

const issues = [
  { number: 142, title: "Slugs drop accents", state: "issue:open" },
  { number: 14, title: "Trim titles", state: "pr:open" },
  { number: 41, title: "Remove sharing", state: "pr:open" },
];

describe("# suggestions", () => {
  test("a number matches from its start, and words anywhere in a title", () => {
    expect(matchIssues(issues, "14").map(i => i.number)).toEqual([142, 14]);
    expect(matchIssues(issues, "shar").map(i => i.number)).toEqual([41]);
    expect(matchIssues(issues, "").map(i => i.number)).toEqual([142, 14, 41]);
  });
});
