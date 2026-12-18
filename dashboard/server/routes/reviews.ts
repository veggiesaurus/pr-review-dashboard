import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import { actionRequestSchema, findingsSchema, fixRequestSchema, reviewRequestSchema, triesRequestSchema } from "../../shared/messages";
import type { AppDeps } from "../app";
import { type Env, only, small } from "../guards";

const number = (param: string) => (/^\d{1,9}$/.test(param) ? Number(param) : 0);

export function reviewsRoutes({ store }: AppDeps) {
  const app = new Hono<Env>();

  // The user asks Claude to review one PR, or the whole stack; the request is a thread, and the session is told how to answer.
  app.post("/reviews", only("owner"), small, zValidator("json", reviewRequestSchema), c => {
    const asked = c.req.valid("json");
    if ("security" in asked) {
      const request = store.requestSecurityReview();
      return request ? c.json(request, 201) : c.json({ error: "there is no pull request to review" }, 400);
    }
    if ("stack" in asked) {
      const request = store.requestStackReview(asked.effort);
      return request ? c.json(request, 201) : c.json({ error: "this review isn't a stack" }, 400);
    }
    const request = store.requestReview(asked.layer, asked.effort);
    return request ? c.json(request, 201) : c.json({ error: "that pull request isn't in this review" }, 400);
  });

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
