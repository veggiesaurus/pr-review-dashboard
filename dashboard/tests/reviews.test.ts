import { describe, expect, test } from "bun:test";
import { Store } from "../server/store";
import type { Message } from "../shared/messages";
import type { FeedbackResponse } from "../shared/reviews";
import { loaded, rawReview, setup } from "./helpers";

// The PR with its hunk's signature, and the same PR after a commit that changes that hunk.
const withSig = (sig: string, sha: string) => {
  const raw = structuredClone(rawReview);
  raw.meta.headSha = sha.repeat(40);
  Object.assign(raw.files[0]?.hunks[0] ?? {}, { sig });
  return raw;
};
const first = withSig("trim-v1", "a");
const fixed = withSig("trim-v2", "c");

const findings = {
  findings: [
    {
      file: "src/slug.ts",
      line: 2,
      summary: "trim() drops a leading tab too",
      failure_scenario: "A title of '\\tx' loses its tab.",
      severity: "high",
      recommended: true,
      patch: "-  return title.trim().toLowerCase();\n+  return title.replace(/^ +| +$/g, '').toLowerCase();",
    },
    { file: "./src/slug.ts", line: "3", summary: "the brace is fine" },
    { file: "src/slug.ts", line: 90, summary: "past the end of the file" },
    { file: "src/other.ts", line: 4, summary: "a caller the diff doesn't touch" },
  ],
};

async function reviewed() {
  const made = setup({ raw: first, load: async () => loaded(fixed) });
  const frames: string[] = [];
  made.store.addSessionSink(frame => frames.push(frame));
  const request = (await (await made.page("/api/reviews", made.post({ layer: 12, effort: "xhigh" }))).json()) as Message;
  const threads = (await (await made.session("/api/reviews/1/findings", made.post(findings))).json()) as Message[];
  return { ...made, frames, request, threads };
}

describe("a review asked for from the page", () => {
  test("the request tells the session what to run and how to hand the findings back", async () => {
    const { store, frames, request, page, session, post } = await reviewed();
    // Sent when asked, delivered once the session came back with its findings.
    expect(request).toMatchObject({ id: "m1", from: "user", kind: "chat", review: { n: 1, effort: "xhigh" }, status: "sent" });
    expect(store.messages[0]?.status).toBe("delivered");
    expect(frames[0]).toStartWith("[review page] review 1 requested on acme/shop#12 at aaaaaaa, as chat m1");
    expect(frames[0]).toContain("/code-review xhigh #12");
    expect(frames[0]).toContain("Don't pass --comment or --fix");
    expect(frames[0]).toContain("POST /api/reviews/1/findings");

    expect((await page("/api/reviews", post({ layer: 12, effort: "max" }))).status).toBe(400);
    expect((await page("/api/reviews", post({ layer: 99, effort: "low" }))).status).toBe(400);
    expect((await session("/api/reviews", post({ layer: 12, effort: "low" }))).status).toBe(403);
    expect((await page("/api/reviews/1/findings", post(findings))).status).toBe(403);
    expect((await session("/api/reviews/7/findings", post(findings))).status).toBe(404);
  });

  test("each finding is a thread Claude starts, on its line when the diff can show it", async () => {
    const { threads } = await reviewed();
    expect(threads.map(t => [t.id, t.from, t.anchor.kind, t.anchor.loc, t.review?.recommended ?? false])).toEqual([
      ["m2", "claude", "line", "src/slug.ts:R2@aaaaaaa", true],
      ["m3", "claude", "line", "src/slug.ts:R3@aaaaaaa", false],
      ["m4", "claude", "file", "src/slug.ts@aaaaaaa", false],
      ["m5", "claude", "general", null, false],
    ]);
    expect(threads.map(t => t.review?.severity)).toEqual(["high", undefined, undefined, undefined]);
    expect(threads[0]?.text).toBe("trim() drops a leading tab too\n\nA title of '\\tx' loses its tab.");
    expect(threads[2]?.text).toBe("src/slug.ts:90: past the end of the file");
    expect(threads[3]?.text).toBe("src/other.ts:4: a caller the diff doesn't touch");
    expect(threads.every(t => t.review?.n === 1 && t.status === "delivered" && t.state === "open")).toBe(true);
  });

  test("asking for a fix quotes the finding, and the whole review archives at once", async () => {
    const { store, frames, page, post } = await reviewed();
    await page("/api/messages", post({ kind: "chat", text: "Fix this.", replyTo: "m2" }));
    expect(frames.at(-1)).toStartWith("[review page] chat m6 from @olive (owner) on acme/shop#12 at aaaaaaa, following up on m2");
    expect(frames.at(-1)).toContain("    the finding: trim() drops a leading tab too");

    expect(await (await page("/api/reviews/1/archive", { method: "POST" })).json()).toEqual({ archived: 5 });
    expect(store.messages.filter(m => !m.replyTo).every(m => m.archived)).toBe(true);
    expect((await page("/api/reviews/2/archive", { method: "POST" })).status).toBe(404);
  });

  test("after a rebuild, open findings whose code changed go back to the session once", async () => {
    const { store, review, frames, session, post } = await reviewed();
    await session("/api/replies", post({ replyTo: "m3", state: "done", text: "Nothing to do." }));
    frames.length = 0;
    await review.reload();

    expect(frames).toHaveLength(1);
    expect(frames[0]).toStartWith("[review page] re-check 3 review findings on acme/shop#12 at ccccccc");
    expect(frames[0]).toContain("m2 about src/slug.ts:R2@ccccccc");
    expect(frames[0]).not.toContain("m3 about");
    expect(frames[0]).toContain("m5 about");
    expect(store.find("m2")?.events?.map(event => event.text)).toEqual(["Sent back to Claude after a rebuild"]);

    await session("/api/replies", post({ replyTo: "m2", state: "done", text: "The trim is now only of spaces." }));
    expect(store.find("m2")).toMatchObject({ state: "done", resolved: true });
    frames.length = 0;
    await review.reload();
    expect(frames).toEqual([]);
  });

  test("a new head re-checks open findings whose own code didn't change, and settles one whose code is gone", async () => {
    // The same hunk signature at a new head, with the line the first finding is on rewritten.
    const rewritten = withSig("trim-v1", "d");
    const line = "  return title.replace(/^ +| +$/g, '').toLowerCase();";
    Object.assign(rewritten.files[0] ?? {}, { newText: ["export function slug(title: string) {", line, "}", ""] });
    rewritten.files[0]?.hunks[0]?.lines.splice(2, 1, ["+", null, 2, line]);
    const made = setup({ raw: first, load: async () => loaded(rewritten) });
    const frames: string[] = [];
    made.store.addSessionSink(frame => frames.push(frame));
    await made.page("/api/reviews", made.post({ layer: 12, effort: "low" }));
    await made.session("/api/reviews/1/findings", made.post(findings));
    frames.length = 0;
    await made.review.reload();

    expect(frames).toHaveLength(1);
    expect(frames[0]).toStartWith("[review page] re-check 3 review findings on acme/shop#12 at ddddddd");
    expect(frames[0]).toContain("m3 about src/slug.ts:R3@ddddddd");
    expect(frames[0]).not.toContain("m2 about");
    expect(made.store.find("m2")).toMatchObject({ state: "open", anchor: { outdated: true } });
    expect(made.store.find("m2")?.events?.map(event => event.text)).toEqual(["Outdated: its code is gone from the diff"]);
  });

  test("a dismissal keeps its reason, and the next review is told what was dismissed and what is still open", async () => {
    const { store, frames, page, post } = await reviewed();
    const dismiss = (id: string, reason: string) => page(`/api/messages/${id}/archive`, post({ archived: true, reason }));
    expect((await dismiss("m3", "bored")).status).toBe(400);
    await dismiss("m3", "false-positive");
    await dismiss("m4", "later");
    expect(store.find("m3")).toMatchObject({ archived: true, review: { dismissed: "false-positive" } });
    expect(store.find("m3")?.events?.map(event => event.text)).toEqual(["Dismissed: false positive"]);

    await page("/api/reviews", post({ layer: 12, effort: "low" }));
    const frame = frames.at(-1) ?? "";
    expect(frame).toContain("REVIEW.md");
    expect(frame).toContain("Drop any finding that repeats one");
    expect(frame).toContain("    - (false positive) src/slug.ts: the brace is fine");
    expect(frame).not.toContain("past the end of the file");
    expect(frame).toContain("don't report them again:\n    - src/slug.ts: trim() drops a leading tab too");

    await page("/api/messages", post({ kind: "chat", text: "Actually, look again.", replyTo: "m3" }));
    expect(store.find("m3")?.review?.dismissed).toBeUndefined();
    expect(store.find("m3")?.archived).toBeUndefined();
  });

  test("the recommended findings go to the session in one frame, each with its proposed patch", async () => {
    const { store, threads, frames, page, session, post } = await reviewed();
    expect(threads[0]?.review?.patch).toStartWith("-  return title.trim()");
    // A post between people never reaches Claude, so it leaves the finding to be fixed.
    await page("/api/messages", post({ kind: "post", text: "Agreed, worth fixing.", replyTo: "m2" }));
    expect(await (await page("/api/reviews/1/fix", { method: "POST" })).json()).toEqual({ sent: 1 });
    expect(frames.at(-1)).toStartWith("[review page] fix 1 recommended finding of review 1 on acme/shop#12 at aaaaaaa.");
    expect(frames.at(-1)).toContain("m2 about src/slug.ts:R2@aaaaaaa");
    expect(frames.at(-1)).toContain("    proposed patch:\n    -  return title.trim().toLowerCase();");
    expect(frames.at(-1)).not.toContain("m3 about");
    store.heard();
    expect(store.messages.at(-1)).toMatchObject({ from: "user", text: "Fix this.", replyTo: "m2", status: "delivered" });

    expect(await (await page("/api/reviews/1/fix", { method: "POST" })).json()).toEqual({ sent: 0 });
    expect((await page("/api/reviews/9/fix", { method: "POST" })).status).toBe(404);
    expect((await session("/api/reviews/1/fix", { method: "POST" })).status).toBe(403);
  });

  test("a later review's finding on code an earlier review read is marked as missed before", async () => {
    const { review, page, session, post } = await reviewed();
    await review.reload();
    await page("/api/reviews", post({ layer: 12, effort: "high" }));
    const onNewCode = (await (await session("/api/reviews/2/findings", post(findings))).json()) as Message[];
    expect(onNewCode.map(t => t.review?.missed ?? false)).toEqual([false, false, false, false]);

    await page("/api/reviews", post({ layer: 12, effort: "xhigh" }));
    const onSameCode = (await (await session("/api/reviews/3/findings", post(findings))).json()) as Message[];
    expect(onSameCode.map(t => t.review?.missed ?? false)).toEqual([true, true, false, false]);
  });
});

describe("rating findings and marking what a review missed", () => {
  test("a rating is the user's, or what became of the finding gives it, and noise or wrong ones are left out next time", async () => {
    const { store, frames, page, session, post } = await reviewed();
    const rate = (id: string, body: unknown) => page(`/api/findings/${id}/rating`, post(body));
    expect((await rate("m2", { rating: "meh" })).status).toBe(400);
    expect((await rate("m1", { rating: "useful" })).status).toBe(404);
    expect((await session("/api/findings/m2/rating", post({ rating: "useful" }))).status).toBe(403);

    await rate("m3", { rating: "noise", why: "braces are the formatter's job" });
    expect(store.find("m3")?.review).toMatchObject({ rating: "noise", ratingWhy: "braces are the formatter's job" });
    expect(store.find("m3")?.events?.map(e => e.text)).toEqual(["Rated noise: braces are the formatter's job"]);
    // A fix rates a finding useful by itself, and a dismissal as a false positive rates it wrong.
    await session("/api/replies", post({ replyTo: "m2", state: "done", text: "Fixed." }));
    await page("/api/messages/m4/archive", post({ archived: true, reason: "false-positive" }));
    // Taking a rating back drops its reason too.
    await rate("m5", { rating: "wrong", why: "no caller there" });
    await rate("m5", { rating: null });
    expect(store.find("m5")?.review?.rating).toBeUndefined();
    expect(store.find("m5")?.review?.ratingWhy).toBeUndefined();

    const feedback = await (await page("/api/feedback")).json();
    expect(feedback).toEqual({ repos: [{ repo: "acme/shop", ratings: { useful: 1, noise: 1, wrong: 1 }, misses: 0 }], misses: [] });

    await page("/api/reviews", post({ layer: 12, effort: "low" }));
    const frame = frames.at(-1) ?? "";
    expect(frame).toContain("or rated them noise or wrong");
    expect(frame).toContain("    - (noise: braces are the formatter's job) src/slug.ts: the brace is fine");
    expect(frame).toContain("    - (false positive) src/slug.ts:90: past the end of the file");
    expect(frame).toContain("don't report them again:\n    - src/other.ts:4: a caller the diff doesn't touch\nThen");
  });

  test("a line people flagged is marked missed, on the page or on GitHub, and only on a reviewed PR", async () => {
    const made = setup({ raw: first });
    const { page, post } = made;
    const flagged = (await (
      await page(
        "/api/messages",
        post({
          kind: "chat",
          text: "This drops tabs too.",
          anchor: { kind: "line", layer: 12, file: "f1", hunk: "f1h1", side: "R", line: 2 },
        }),
      )
    ).json()) as Message;
    expect((await page("/api/misses", post({ thread: flagged.id }))).status).toBe(409);

    await page("/api/reviews", post({ layer: 12, effort: "low" }));
    const general = (await (await page("/api/messages", post({ kind: "chat", text: "Looks fine overall." }))).json()) as Message;
    expect((await page("/api/misses", post({ thread: general.id }))).status).toBe(400);
    expect((await page("/api/misses", post({ thread: "m99" }))).status).toBe(404);
    expect(await (await page("/api/misses", post({ thread: flagged.id }))).json()).toMatchObject({
      source: flagged.id,
      repo: "acme/shop",
      pr: "acme/shop#12",
      path: "src/slug.ts",
      line: 2,
      text: "This drops tabs too.",
    });
    const github = {
      id: "PRRT_1",
      path: "src/slug.ts",
      line: 3,
      text: "@bea: this brace is off",
      author: "bea",
      url: "https://github.com/acme/shop/pull/12#discussion_r1",
    };
    expect((await page("/api/misses", post({ layer: 12, github }))).status).toBe(201);
    expect((await made.session("/api/misses", post({ layer: 12, github }))).status).toBe(403);

    const feedback = (await (await page("/api/feedback")).json()) as FeedbackResponse;
    expect(feedback.repos[0]?.misses).toBe(2);
    expect(feedback.misses.map(m => [m.source, m.layer]).sort()).toEqual([
      ["gh:PRRT_1", 12],
      [flagged.id, 12],
    ]);
    expect((await page(`/api/misses/${encodeURIComponent("gh:PRRT_1")}`, { method: "DELETE" })).status).toBe(200);
    expect((await page(`/api/misses/${encodeURIComponent("gh:PRRT_1")}`, { method: "DELETE" })).status).toBe(404);
    expect(((await (await page("/api/feedback")).json()) as FeedbackResponse).repos[0]?.misses).toBe(1);
  });

  test("the ask for REVIEW.md changes carries the ratings and misses, and goes again after a restart", async () => {
    const { store, frames, page, session, post } = await reviewed();
    expect((await page("/api/feedback/suggest", post({ layer: 12 }))).status).toBe(409);
    await page("/api/findings/m3/rating", post({ rating: "wrong", why: "the brace is fine" }));
    await session("/api/replies", post({ replyTo: "m2", state: "done", text: "Fixed." }));
    const flagged = (await (
      await page("/api/messages", post({ kind: "chat", text: "Tabs!\nAlso newlines.", anchor: { kind: "file", layer: 12, file: "f1" } }))
    ).json()) as Message;
    await page("/api/misses", post({ thread: flagged.id }));
    expect((await session("/api/feedback/suggest", post({ layer: 12 }))).status).toBe(403);
    expect((await page("/api/feedback/suggest", post({ layer: 99 }))).status).toBe(400);

    const ask = (await (await page("/api/feedback/suggest", post({ layer: 12 }))).json()) as Message;
    expect(ask).toMatchObject({ from: "user", kind: "chat", suggest: { repo: "acme/shop" } });
    const frame = frames.at(-1) ?? "";
    expect(frame).toStartWith(`[review page] suggest REVIEW.md changes for acme/shop, as chat ${ask.id}, asked for by the owner.`);
    expect(frame).toContain("1 findings rated useful, 0 noise and 1 wrong, and 1 line people flagged");
    expect(frame).toContain("git show origin/HEAD:REVIEW.md");
    expect(frame).toContain("- (wrong: the brace is fine) src/slug.ts\n    the brace is fine");
    expect(frame).toContain("- (useful, auto) high severity, src/slug.ts\n    trim() drops a leading tab too");
    expect(frame).toContain("- missed: acme/shop#12 src/slug.ts, flagged by @olive\n    Tabs!\n    Also newlines.");
    expect(frame).toContain(`"replyTo":"${ask.id}"`);

    // A session that never heard it gets the same ask, with what it is for, when the server starts again.
    const again = new Store(store["review"], { db: store["db"] });
    const resent: string[] = [];
    again.addSessionSink(f => resent.push(f));
    expect(resent.some(f => f.startsWith(`[review page] suggest REVIEW.md changes for acme/shop, as chat ${ask.id}`))).toBe(true);
  });
});
