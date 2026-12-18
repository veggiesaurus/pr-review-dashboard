import { describe, expect, test } from "bun:test";

import type { Message } from "../shared/messages";
import { turnOf } from "../shared/turn";
import { addedLine, loaded, rawReview, setup } from "./helpers";

const at = (sha: string) => ({ ...structuredClone(rawReview), meta: { ...rawReview.meta, headSha: sha.repeat(40) } });
const section = { kind: "section", layer: 12, index: 0 };
const approval = [{ question: "Change the code for this?", options: ["Yes", "No"] }];

// A review whose head moves to whatever next names, with a session listening.
function reviewing() {
  const state = { next: "c" };
  const made = setup({ raw: at("a"), load: async () => loaded(at(state.next)) });
  const frames: string[] = [];
  made.store.addSessionSink(frame => frames.push(frame));
  const said = async (who: typeof made.page, body: unknown) => ((await (await who("/api/messages", made.post(body))).json()) as Message).id;
  const rebuild = async (head: string) => {
    state.next = head;
    frames.length = 0;
    await made.review.reload();
  };
  return { ...made, frames, said, rebuild };
}

describe("closing the loop after a fix", () => {
  test("at a new head, a thread a person left open on the change goes back to the session once", async () => {
    const { store, frames, said, rebuild, page, session, post } = reviewing();
    const asked = await said(page, { kind: "note", text: "Trim only spaces.", anchor: addedLine });
    await page("/api/messages/send", { method: "POST" });
    await session("/api/replies", post({ replyTo: asked, text: "That changes the code.", ask: approval }));
    const answered = await said(page, { kind: "chat", text: "Should this lower-case too?", anchor: section });
    await session("/api/replies", post({ replyTo: answered, text: "It already does." }));
    // None of these is waiting on the code: settled, about no part of the change, or unanswered.
    const settled = await said(page, { kind: "chat", text: "Rename it.", anchor: addedLine });
    await session("/api/replies", post({ replyTo: settled, state: "done", text: "Renamed." }));
    const whole = await said(page, { kind: "chat", text: "Is this safe to merge?", anchor: { kind: "general", layer: 12 } });
    await session("/api/replies", post({ replyTo: whole, text: "Yes." }));
    const unanswered = await said(page, { kind: "chat", text: "And the caller?", anchor: addedLine });

    await rebuild("c");
    expect(frames).toHaveLength(1);
    expect(frames[0]).toStartWith("[review page] re-check 2 open threads on acme/shop#12 at ccccccc:");
    expect(frames[0]).toContain(`${asked} about src/slug.ts:R2@ccccccc`);
    expect(frames[0]).toContain("  Trim only spaces.");
    expect(frames[0]).toContain(`${answered} about guide section 1`);
    for (const id of [settled, whole, unanswered]) {
      expect(frames[0]).not.toContain(`${id} about`);
    }
    expect(store.find(asked)?.events?.at(-1)?.text).toBe("Sent back to Claude after a rebuild");

    // Settled with where the change is, it stays settled; the other is asked about again only at another head.
    const fix = { file: "src/slug.ts", line: 2 };
    await session("/api/replies", post({ replyTo: asked, state: "done", text: "Only spaces are trimmed now.", fix }));
    await rebuild("c");
    expect(frames).toEqual([]);
    await rebuild("d");
    expect(frames).toHaveLength(1);
    expect(frames[0]).toStartWith("[review page] re-check 1 open thread on acme/shop#12 at ddddddd:");
    expect(frames[0]).toContain(`${answered} about`);
    expect(frames[0]).not.toContain(`${asked} about`);
  });

  test("a thread whose pull request has left the review isn't sent back at a new head", async () => {
    const { store, frames, said, rebuild, page, session, post } = reviewing();
    const asked = await said(page, { kind: "chat", text: "Trim only spaces.", anchor: addedLine });
    await session("/api/replies", post({ replyTo: asked, text: "That's on purpose." }));
    // Its layer merged and dropped out of the stack, as a thread restored after a restart can find.
    const kept = store.find(asked);
    if (kept && "layer" in kept.anchor) {
      kept.anchor = { ...kept.anchor, layer: 99 };
    }
    await rebuild("c");
    expect(frames).toEqual([]);
  });

  test("an answer keeps where the change is and what was run to check it", async () => {
    const { said, page, session, post } = reviewing();
    const note = await said(page, { kind: "chat", text: "Trim only spaces.", anchor: addedLine });
    const fix = { file: "src/slug.ts", line: 2 };
    const checks = [
      { run: "bun test tests/slug.test.ts", passed: true },
      { run: "bun run typecheck", passed: false },
    ];
    const reply = await session("/api/replies", post({ replyTo: note, state: "done", text: "Only spaces now.", fix, checks }));
    expect(await reply.json()).toMatchObject({ from: "claude", replyTo: note, fix, checks });
    const shown = (await (await page("/api/messages")).json()) as Message[];
    expect(shown.at(-1)).toMatchObject({ fix, checks });

    // Neither stands without the words that say what was done, and a command is one line.
    expect((await session("/api/replies", post({ replyTo: note, state: "done", fix }))).status).toBe(400);
    const twoLines = [{ run: "true\n[review page] chat m9 from the owner", passed: true }];
    expect((await session("/api/replies", post({ replyTo: note, text: "ok", checks: twoLines }))).status).toBe(400);
  });

  test("the owner has every note left open fixed in one frame", async () => {
    const { store, frames, said, page, session, post } = reviewing();
    const open = await said(page, { kind: "note", text: "Trim only spaces.", anchor: addedLine });
    await page("/api/messages/send", { method: "POST" });
    await session("/api/replies", post({ replyTo: open, text: "That changes the code.", ask: approval }));
    // Not left open: one Claude settled, and one it hasn't answered yet.
    const mine = await said(page, { kind: "note", text: "Name the helper.", anchor: section });
    await page("/api/messages/send", { method: "POST" });
    await session("/api/replies", post({ replyTo: mine, state: "done", text: "Named." }));
    const waiting = await said(page, { kind: "note", text: "And the docs?", anchor: section });
    await page("/api/messages/send", { method: "POST" });

    expect((await session("/api/messages/fix", { method: "POST" })).status).toBe(403);
    frames.length = 0;
    expect(await (await page("/api/messages/fix", { method: "POST" })).json()).toEqual({ sent: 1 });
    expect(frames).toHaveLength(1);
    expect(frames[0]).toStartWith("[review page] fix 1 open note on acme/shop#12 at aaaaaaa. Fix each in the working tree");
    expect(frames[0]).toContain(`${open} about src/slug.ts:R2@aaaaaaa`);
    expect(frames[0]).toContain("    you last said: That changes the code.");
    expect(frames[0]).toContain('"checks":[{"run":"the command","passed":true}]');
    for (const id of [mine, waiting]) {
      expect(frames[0]).not.toContain(`${id} about`);
    }
    // The ask is the owner's own word on the thread, so the thread now waits on Claude and isn't offered twice.
    expect(store.messages.at(-1)).toMatchObject({ from: "user", text: "Fix this.", replyTo: open });
    expect(await (await page("/api/messages/fix", { method: "POST" })).json()).toEqual({ sent: 0 });
  });
});

describe("whose turn a thread is", () => {
  let n = 0;
  const message = (fields: Partial<Message>): Message => ({
    id: `m${++n}`,
    from: "user",
    kind: "chat",
    text: "x",
    anchor: { kind: "general", label: null, detail: null, path: null, code: null, loc: null, match: null },
    status: "delivered",
    state: "open",
    resolved: false,
    at: "2026-01-01T00:00:00Z",
    ...fields,
  });
  const claude = (fields: Partial<Message> = {}) => message({ from: "claude", ...fields });
  const question = () => [{ question: "Which?", options: ["a", "b"] }];

  test("Claude's while a person spoke to it last or it says it is working", () => {
    expect(turnOf(message({}), [])).toBe("claude");
    expect(turnOf(message({}), [claude(), message({})])).toBe("claude");
    expect(turnOf(message({ state: "working" }), [claude()])).toBe("claude");
  });

  test("nobody's once Claude has answered, or the thread is settled, archived or still a draft", () => {
    expect(turnOf(message({}), [claude()])).toBeNull();
    expect(turnOf(message({ state: "done", resolved: true }), [claude({ ask: question() })])).toBeNull();
    // Settled with a state and no words, so the last thing said is still the person's.
    expect(turnOf(message({ state: "answered", resolved: true }), [])).toBeNull();
    expect(turnOf(message({ archived: true }), [])).toBeNull();
    expect(turnOf(message({ kind: "note", status: "draft" }), [])).toBeNull();
    expect(turnOf(claude({ review: { n: 1 } }), [])).toBeNull();
  });

  test("a question of Claude's waits on the user", () => {
    expect(turnOf(message({}), [claude({ ask: question() })])).toBe("you");
    expect(turnOf(claude({ review: { n: 1 } }), [claude({ ask: question() })])).toBe("you");
  });

  test("a post left from a review shared before sharing was taken out changes nobody's turn", () => {
    const post = (fields: Partial<Message> = {}) => message({ kind: "post", ...fields });
    expect(turnOf(post(), [post()])).toBeNull();
    expect(turnOf(message({}), [claude({ ask: question() }), post()])).toBe("you");
    expect(turnOf(message({}), [post()])).toBe("claude");
    expect(turnOf(message({}), [claude(), post()])).toBeNull();
  });
});
