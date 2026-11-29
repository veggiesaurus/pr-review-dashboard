import { Hono } from "hono";
import { z } from "zod";

import { partsOf } from "../../shared/diagram";
import { pathSchema, repoSchema } from "../../shared/diagram.schema";
import type { SourceResponse } from "../../shared/live";
import type { AppDeps } from "../app";
import { run } from "../exec";
import { type Env, findLayer } from "../guards";
import { sourceReader } from "../source";

const MAX_LINES = 400;

const querySchema = z
  .object({
    // The name goes into a GitHub API path, so neither half may climb out of it.
    repo: repoSchema.refine(name => !name.split("/").some(half => half === "." || half === "..")).optional(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    path: pathSchema,
    from: z.coerce.number().int().min(1),
    to: z.coerce.number().int().min(1),
  })
  .refine(query => query.to >= query.from, { message: "to comes before from" });

export function sourceRoutes(deps: AppDeps) {
  const app = new Hono<Env>();
  const source = sourceReader(deps.runner ?? run, deps.repo, deps.sources);

  // With somewhere to keep them, every linked file is read as the review loads, while its commit is surely there.
  const warm = () => {
    for (const layer of deps.review.response.layers) {
      const own = layer.meta.repo?.toLowerCase();
      for (const part of layer.diagrams.flatMap(diagram => (diagram.model ? partsOf(diagram.model) : []))) {
        for (const target of part.code) {
          if (!("hunk" in target)) {
            const name = target.repo?.toLowerCase();
            void source.read(name && name !== own ? name : null, target.sha, target.path).catch(() => undefined);
          }
        }
      }
    }
  };
  if (deps.sources) {
    warm();
    deps.review.onChange(warm);
  }

  app.get("/layers/:layer/source", async c => {
    const layer = findLayer(deps.review, c.req.param("layer"));
    if (!layer) {
      return c.json({ error: "no such layer" }, 404);
    }
    const query = querySchema.safeParse(c.req.query());
    if (!query.success) {
      const issue = query.error.issues[0];
      return c.json({ error: [issue?.path.join("."), issue?.message].filter(Boolean).join(": ") }, 400);
    }
    const { sha, path, from, to } = query.data;
    const own = layer.meta.repo?.toLowerCase();
    // Another repo's name in lower case, or null for the reviewed one, however the link spelt it.
    const other = (name: string | undefined) => (name && name.toLowerCase() !== own ? name.toLowerCase() : null);
    const repo = other(query.data.repo);

    const linked = layer.diagrams.some(
      diagram =>
        diagram.model &&
        partsOf(diagram.model).some(part =>
          part.code.some(target => "sha" in target && target.sha === sha && target.path === path && other(target.repo) === repo),
        ),
    );
    if (!linked) {
      return c.json({ error: "the review doesn't link to that" }, 404);
    }

    // A guest was checked against the reviewed repo at sign-in, and against no other.
    const who = c.get("who");
    if (repo && who !== "owner" && who !== "session") {
      const login = c.get("author")?.login;
      if (!login || !(await source.collaborator(login, repo))) {
        return c.json({ error: `you don't have access to ${query.data.repo}` }, 403);
      }
    }

    const file = await source.read(repo, sha, path);
    if ("error" in file) {
      return c.json({ error: file.error }, file.status);
    }
    const lines = file.lines.slice(from - 1, Math.min(to, from + MAX_LINES - 1));
    const body: SourceResponse = {
      lines,
      from,
      to: from + lines.length - 1,
      total: file.lines.length,
      repo: repo ? (query.data.repo ?? null) : null,
      sha,
      path,
    };
    return c.json(body);
  });

  return app;
}
