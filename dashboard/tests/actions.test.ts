import { describe, expect, test } from "bun:test";

import type { Message } from "../shared/messages";
import { loaded, rawReview, setup } from "./helpers";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const at = (sha: string) => ({
  ...structuredClone(rawReview),
  meta: { ...rawReview.meta, headSha: sha.repeat(40), mergeBase: "d".repeat(40) },
});

function asked() {
  const made = setup({ raw: at("a"), load: async () => loaded(at("c")) });
  const frames: string[] = [];
  made.store.addSessionSink(frame => frames.push(frame));
  const ask = async (skill: string, layer = 12) => made.page("/api/actions", made.post({ layer, skill }));
  return { ...made, frames, ask };
}

describe("Simplify and Run", () => {
  test("Simplify runs the skill in the clone, on this PR's branch and range only", async () => {
    const { frames, ask } = asked();
    const response = await ask("simplify");
    expect(response.status).toBe(201);
    const request = (await response.json()) as Message;
    expect(request).toMatchObject({
      from: "user",
      kind: "chat",
      text: "Simplify this pull request.",
      anchor: { kind: "general", layer: 12 },
      action: { skill: "simplify", head: "a".repeat(40) },
    });
    const frame = frames[0] ?? "";
    expect(frame).toStartWith(`[review page] simplify requested on acme/shop#12 at aaaaaaa, as chat ${request.id}`);
    expect(frame).toContain("branch --show-current");
    expect(frame).toContain("abc-12-slugs");
    expect(frame).toContain(`/simplify only the changes in ${"d".repeat(12)}..HEAD and the working tree`);
    expect(frame).toContain('"state":"declined"');
    expect(frame).toContain("commit nothing");
  });

  test("Run launches the app from a worktree at the head, and its answer keeps the head and screenshots", async () => {
    const { frames, ask, session, post, store, review } = asked();
    const request = (await (await ask("run")).json()) as Message;
    expect(request).toMatchObject({
      text: "Run the app and show this pull request working.",
      action: { skill: "run", head: "a".repeat(40) },
    });
    const frame = frames[0] ?? "";
    expect(frame).toStartWith(`[review page] run requested on acme/shop#12 at aaaaaaa, as chat ${request.id}`);
    expect(frame).toContain(": /run");
    expect(frame).toContain(`worktree add --detach <folder> ${"a".repeat(40)}`);
    expect(frame).toContain("Change no code");

    const shot = (await (await session("/api/attachments", { method: "POST", body: PNG })).json()) as { id: string };
    const reply = await session(
      "/api/replies",
      post({ replyTo: request.id, tried: "passed", text: "Started it and saw the slug.", images: [shot.id] }),
    );
    expect(reply.status).toBe(201);
    expect(store.messages.find(m => m.id === request.id)).toMatchObject({ state: "answered", resolved: true });
    expect(store.messages.at(-1)).toMatchObject({ tried: { outcome: "passed", head: "a".repeat(40) }, images: [shot.id] });

    // A rebuild leaves the request with the head it was asked at, and the next Run is at the new one.
    await review.reload();
    expect(store.messages.find(m => m.id === request.id)?.action?.head).toBe("a".repeat(40));
    const again = (await (await ask("run")).json()) as Message;
    expect(again.action?.head).toBe("c".repeat(40));
    expect(frames.at(-1)).toContain(`worktree add --detach <folder> ${"c".repeat(40)}`);
  });

  test("only the owner's page may ask, for a skill it knows and a PR in the review", async () => {
    const { ask, session, post } = asked();
    expect((await ask("simplify", 99)).status).toBe(400);
    expect((await ask("deploy")).status).toBe(400);
    expect((await session("/api/actions", post({ layer: 12, skill: "run" }))).status).toBe(403);
  });
});
