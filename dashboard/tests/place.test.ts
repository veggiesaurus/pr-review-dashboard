import { describe, expect, test } from "bun:test";
import type { ResolvedAnchor } from "shared/messages";
import type { ReviewResponse } from "shared/payload";
import { placeLabel } from "src/components/chat/place";

const on = (loc: string | null) =>
  ({ kind: "line", loc, label: "the line", detail: null, path: null, code: null, match: null }) as unknown as ResolvedAnchor;
const heads = (...shas: string[]) => ({ layers: shas.map(headSha => ({ meta: { headSha } })) }) as unknown as ReviewResponse;

describe("a thread's place", () => {
  test("leaves the commit off while a layer still shows it", () => {
    expect(placeLabel(on("src/posts.ts:R4@7877cc8"), heads("7877cc8f00d1"))).toBe("src/posts.ts:R4");
  });

  test("names the commit once the pull request has moved past it", () => {
    expect(placeLabel(on("src/posts.ts:R4@7877cc8"), heads("abcdef123456"))).toBe("src/posts.ts:R4@7877cc8");
  });

  test("looks at every layer of a stack", () => {
    expect(placeLabel(on("#2 src/a.ts:R1@1234567"), heads("aaaaaaa1", "12345678"))).toBe("#2 src/a.ts:R1");
  });

  test("keeps the commit while the review is still loading", () => {
    expect(placeLabel(on("src/posts.ts:R4@7877cc8"), undefined)).toBe("src/posts.ts:R4@7877cc8");
  });

  test("has no place for a thread that isn't on the code", () => {
    expect(placeLabel(on(null), heads("7877cc8"))).toBeNull();
  });
});
