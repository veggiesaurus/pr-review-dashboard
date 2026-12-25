import { expect, test } from "bun:test";
import type { ResolvedAnchor } from "shared/messages";
import type { ReviewResponse } from "shared/payload";

import { placeLabel } from "src/components/chat/place";

test("a thread's place drops its commit only while its own layer shows that commit", () => {
  const review = (heads: Record<number, string>) =>
    ({ layers: Object.entries(heads).map(([id, headSha]) => ({ id: Number(id), meta: { headSha } })) }) as unknown as ReviewResponse;
  const on = { kind: "file", layer: 12, file: "f1", loc: "#12 src/a.ts@abc1234" } as unknown as ResolvedAnchor;
  expect(placeLabel(on, review({ 11: "0".repeat(40), 12: "abc1234f" }))).toBe("#12 src/a.ts");
  // The layer has moved on, and the one under it now ends at the commit the thread was started on.
  expect(placeLabel(on, review({ 11: "abc1234f", 12: "f".repeat(40) }))).toBe("#12 src/a.ts@abc1234");
});
