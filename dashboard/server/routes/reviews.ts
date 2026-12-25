import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import {
  actionRequestSchema,
  findingsSchema,
  fixRequestSchema,
  missSchema,
  ratingSchema,
  reviewRequestSchema,
  suggestSchema,
  triesRequestSchema,
} from "../../shared/messages";
import { REVIEWER_NAME, type Reviewer, type ReviewersInfo } from "../../shared/reviews";
import type { AppDeps } from "../app";
import { type Env, only, small } from "../guards";

const number = (param: string) => (/^\d{1,9}$/.test(param) ? Number(param) : 0);

export function reviewsRoutes({ store, reviewers }: AppDeps) {
  const app = new Hono<Env>();

  // Which reviewers this machine has, and the reviews running in the background now.
  app.get("/reviewers", only("owner"), c => c.json<ReviewersInfo>(reviewers?.info ?? { gemini: false, both: false, running: [] }));

  // The user asks for a review of one PR, or the whole stack; the request is a thread. The server runs it in the
  // background, except a security review and any this machine has no `claude` for, which the session is told how to answer.
  app.post("/reviews", only("owner"), small, zValidator("json", reviewRequestSchema), c => {
    const asked = c.req.valid("json");
    if ("security" in asked) {
      const request = store.requestSecurityReview();
      return request ? c.json(request, 201) : c.json({ error: "there is no pull request to review" }, 400);
    }
    const by: Reviewer = asked.by ?? "claude";
    const background = reviewers?.has(by) ?? false;
    if (by !== "claude" && !background) {
      const missing =
        by === "both" && !reviewers?.has("claude")
          ? "Claude Code, and there is no claude"
          : "Google's Antigravity CLI, and there is no agy";
      return c.json({ error: `${REVIEWER_NAME[by]} reviews need ${missing} on this machine's PATH` }, 409);
    }
    const request =
      "stack" in asked
        ? store.requestStackReview(asked.effort, { by, background })
        : store.requestReview(asked.layer, asked.effort, { by, background });
    if (!request) {
      return c.json({ error: "stack" in asked ? "this review isn't a stack" : "that pull request isn't in this review" }, 400);
    }
    if (background) {
      void reviewers?.start(request);
    }
    return c.json(request, 201);
  });

  app.post("/reviews/:n/cancel", only("owner"), c =>
    reviewers?.cancel(number(c.req.param("n"))) ? c.json({ ok: true }) : c.json({ error: "that review isn't running" }, 404),
  );

  // The session hands over what the review found; each finding becomes a thread Claude starts.
  app.post("/reviews/:n/findings", only("session"), small, zValidator("json", findingsSchema), c => {
    store.heard();
    const threads = store.addFindings(number(c.req.param("n")), c.req.valid("json").findings);
    return threads ? c.json(threads, 201) : c.json({ error: "no review with that number" }, 404);
  });

  // The user asks for every recommended finding still open to be fixed; they go to the session in one frame. On a
  // review of the whole stack the body names the layer, since a fix goes on the branch that is checked out.
  app.post("/reviews/:n/fix", only("owner"), small, async c => {
    const text = await c.req.text();
    const body = fixRequestSchema.safeParse(text.trim() ? JSON.parse(text) : {});
    if (!body.success) {
      return c.json({ error: "the body names no layer" }, 400);
    }
    const sent = store.fixRecommended(number(c.req.param("n")), body.data.layer);
    return sent === null ? c.json({ error: "no review with that number" }, 404) : c.json({ sent });
  });

  app.post("/reviews/:n/archive", only("owner"), c => {
    const archived = store.archiveReview(number(c.req.param("n")));
    return archived ? c.json({ archived }) : c.json({ error: "no review with that number" }, 404);
  });

  // The user votes a finding up, or down with a tag for why; a null vote takes it back.
  app.post("/findings/:id/rating", only("owner"), small, zValidator("json", ratingSchema), c => {
    const thread = store.rateFinding(c.req.param("id"), c.req.valid("json"));
    return thread ? c.json(thread) : c.json({ error: "no review finding with that id" }, 404);
  });

  // How this review's repos' findings were rated and what their reviews missed, and which threads are marked missed.
  app.get("/feedback", only("owner"), c => c.json(store.feedback()));

  // The user says a review missed a line people flagged, on a thread of the page's or on GitHub.
  app.post("/misses", only("owner"), small, zValidator("json", missSchema), c => {
    const body = c.req.valid("json");
    const miss = "thread" in body ? store.missThread(body.thread) : store.missGithub(body.layer, body.github);
    if (miss === "not code") {
      return c.json({ error: "only a thread on the code can be one a review missed" }, 400);
    }
    if (miss === "no review") {
      return c.json({ error: "no review of this pull request was asked for, so none missed it" }, 409);
    }
    return miss ? c.json(miss, 201) : c.json({ error: "no such thread" }, 404);
  });

  app.delete("/misses/:source", only("owner"), c =>
    store.unmiss(c.req.param("source")) ? c.json({ ok: true }) : c.json({ error: "that isn't marked missed" }, 404),
  );

  // The user asks for REVIEW.md changes for one PR's repo, from its ratings and misses; Claude opens a PR on the repo.
  app.post("/feedback/suggest", only("owner"), small, zValidator("json", suggestSchema), c => {
    const request = store.requestSuggestion(c.req.valid("json").layer);
    if (request === "nothing") {
      return c.json({ error: "nothing about this repo's reviews has been rated or marked missed yet" }, 409);
    }
    return request ? c.json(request, 201) : c.json({ error: "that pull request isn't in this review" }, 400);
  });

  // The user asks Claude to try the guide's steps by hand; what happened comes back as replies on each step's thread.
  app.post("/tries", only("owner"), small, zValidator("json", triesRequestSchema), c => {
    const sent = store.requestTries(c.req.valid("json").layer);
    return sent === null ? c.json({ error: "that pull request isn't in this review" }, 400) : c.json({ sent });
  });

  // The owner asks for Simplify or Run on one PR; Claude answers on the request's thread.
  app.post("/actions", only("owner"), small, zValidator("json", actionRequestSchema), c => {
    const { layer, skill } = c.req.valid("json");
    const request = store.requestAction(layer, skill);
    return request ? c.json(request, 201) : c.json({ error: "that pull request isn't in this review" }, 400);
  });

  return app;
}
