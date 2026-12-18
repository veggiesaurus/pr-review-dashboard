import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import {
  type CommentResult,
  type CommentsResponse,
  type IssueOption,
  lineCommentSchema,
  type PostPreview,
  postSchema,
  previewSchema,
  reactSchema,
  resolveSchema,
  threadReplySchema,
} from "../../shared/comments";
import type { Author } from "../../shared/messages";
import type { AppDeps } from "../app";
import {
  buildPreview,
  commentsFrame,
  githubLogin,
  inlinePlace,
  lineCommentBody,
  postLineComment,
  postReply,
  postReview,
  readIssueList,
  readThreads,
  repoOf,
  setReaction,
  setResolved,
  type ThreadsRead,
  unpingTyped,
} from "../comments";
import { run } from "../exec";
import { isGithubAvatarHost } from "../github";
import { type Env, findLayer, only, small } from "../guards";
import { type Avatar, avatarHeaders, fetchAvatar } from "../linear";

const THREADS_CACHE_MS = 60_000;
// How often the threads are read while a page is open, so the session hears of new comments.
const WATCH_MS = 60_000;
const OFF = "Posting to GitHub is off: the server was started with --no-github-comments.";
const MOVED =
  "The pull request has moved past the commit this guide was built from, so its line numbers may be wrong. Ask Claude to rebuild the guide first.";
const THREAD = /^[A-Za-z0-9_=-]{1,100}$/;

export function commentsRoutes(deps: AppDeps) {
  const app = new Hono<Env>();
  const runner = deps.runner ?? run;
  const cache = new Map<number, { at: number; value: Promise<ThreadsRead> }>();
  const avatars = new Map<string, Promise<Avatar | null>>();
  let posting = false;
  // Whose login the owner's posts go under, asked of gh once it has answered.
  let login: Promise<string | null> | null = null;
  const loginOf = () => {
    login ??= githubLogin(runner, deps.repo).then(found => {
      if (!found) {
        login = null;
      }
      return found;
    });
    return login;
  };
  deps.review.onChange(() => cache.clear());

  // The threads each layer had at the last good read, so every read, the page's or the timer's, can tell the session
  // what is new. The first read of a layer only sets this.
  const known = new Map<number, ThreadsRead["threads"]>();
  const observe = async (layerId: number, read: ThreadsRead) => {
    const layer = deps.review.layer(layerId);
    if (read.error || !layer) {
      return;
    }
    const before = known.get(layerId);
    known.set(layerId, read.threads);
    const frame = before && deps.store.listening ? commentsFrame(layer, deps.review.stacked, before, read.threads, await loginOf()) : null;
    if (frame) {
      deps.store.tell(frame);
    }
  };

  const threadsOf = (layerId: number, fresh = false) => {
    const layer = deps.review.layer(layerId);
    if (!layer) {
      return null;
    }
    let entry = cache.get(layerId);
    if (!entry || fresh || Date.now() - entry.at > THREADS_CACHE_MS) {
      entry = { at: Date.now(), value: readThreads(runner, deps.repo, layer) };
      cache.set(layerId, entry);
      void entry.value.then(read => observe(layerId, read));
    }
    return entry.value;
  };

  // While a page is open, each PR's threads are read at least once a minute; the cache keeps it to one read.
  const watch = setInterval(() => {
    if (deps.store.watching) {
      for (const layer of deps.review.response.layers) {
        if (layer.meta.number) {
          void threadsOf(layer.id);
        }
      }
    }
  }, WATCH_MS);
  watch.unref();

  app.get("/layers/:layer/comments", async c => {
    const layer = findLayer(deps.review, c.req.param("layer"));
    if (!layer?.meta.number) {
      return c.json({ error: "this layer has no pull request" }, 404);
    }
    const read = (await threadsOf(layer.id, Boolean(c.req.query("fresh")))) as ThreadsRead;
    // Only the owner posts, as their own gh login; nobody else is told whose it is.
    const canPost = Boolean(deps.githubComments) && c.get("who") === "owner";
    const body: CommentsResponse = {
      threads: read.threads,
      more: read.more,
      headMoved: read.head !== null && read.head !== layer.meta.headSha,
      canPost,
      login: canPost ? await loginOf() : null,
      people: canPost ? read.people : [],
      error: read.error,
      at: new Date().toISOString(),
    };
    return c.json(body);
  });

  // The repo's recent issues and pull requests for # in the owner's boxes, kept five minutes.
  const issueLists = new Map<string, { at: number; value: Promise<IssueOption[] | null> }>();
  app.get("/layers/:layer/issues", only("owner"), async c => {
    const layer = findLayer(deps.review, c.req.param("layer"));
    const repo = layer ? repoOf(layer) : null;
    if (!repo) {
      return c.json({ error: "this layer has no repo on GitHub" }, 404);
    }
    let entry = issueLists.get(repo);
    if (!entry || Date.now() - entry.at > 5 * 60_000) {
      entry = { at: Date.now(), value: readIssueList(runner, deps.repo, repo) };
      issueLists.set(repo, entry);
    }
    const list = await entry.value;
    // No list is only no suggestions: # still writes a reference by hand.
    if (!list) {
      issueLists.delete(repo);
      return c.json([]);
    }
    return c.json(list);
  });

  // By login, and only for someone who wrote one of the threads read for this layer.
  app.get("/layers/:layer/comments/avatar/:login", async c => {
    const layer = findLayer(deps.review, c.req.param("layer"));
    const url = layer ? (await threadsOf(layer.id))?.avatars.get(c.req.param("login")) : undefined;
    if (!url) {
      return c.json({ error: "no picture" }, 404);
    }
    let image = avatars.get(url);
    if (!image) {
      image = fetchAvatar(url, deps.fetcher, isGithubAvatarHost);
      avatars.set(url, image);
    }
    const avatar = await image;
    if (!avatar) {
      avatars.delete(url);
      return c.json({ error: "no picture" }, 404);
    }
    return c.body(avatar.bytes, 200, avatarHeaders(avatar));
  });

  // What would be posted, worked out from the notes on the server, with the login it would go under.
  const preview = async (
    layerParam: string,
    request: { ids: string[]; mode: "pending" | "now"; summary: string },
    author: Author | null,
  ) => {
    const layer = findLayer(deps.review, layerParam);
    if (!layer?.meta.number) {
      return { status: 404 as const, error: "this layer has no pull request" };
    }
    const [login, read] = await Promise.all([githubLogin(runner, deps.repo), threadsOf(layer.id, true) as Promise<ThreadsRead>]);
    if (!login) {
      return { status: 502 as const, error: "gh didn't say who is logged in. Run gh auth status in a terminal." };
    }
    if (read.error) {
      return { status: 502 as const, error: `GitHub didn't answer: ${read.error}` };
    }
    // Someone else's draft is as missing here as it is from their page.
    const notes = deps.store.messagesFor(author);
    const built = buildPreview(deps.review, layer, id => notes.find(m => m.id === id), request, {
      login,
      head: read.head,
      pendingReviews: read.pendingReviews,
      // A guest who has left is still named on their own messages.
      people: [...deps.people.known(), ...deps.store.messages.flatMap(m => m.author ?? [])],
    });
    return typeof built === "string" ? { status: 409 as const, error: built } : { status: 200 as const, preview: built };
  };

  app.post("/layers/:layer/comments/preview", only("owner"), small, zValidator("json", previewSchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    const result = await preview(c.req.param("layer"), c.req.valid("json"), c.get("author"));
    return result.status === 200 ? c.json(result.preview) : c.json({ error: result.error }, result.status);
  });

  app.post("/layers/:layer/comments/post", only("owner"), small, zValidator("json", postSchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    if (posting) {
      return c.json({ error: "Already posting a review." }, 409);
    }
    posting = true;
    try {
      const request = c.req.valid("json");
      const result = await preview(c.req.param("layer"), request, c.get("author"));
      if (result.status !== 200) {
        return c.json({ error: result.error }, result.status);
      }
      const shown: PostPreview = result.preview;
      if (shown.confirm !== request.confirm) {
        return c.json({ error: "What would be posted has changed since you looked. Check it again." }, 409);
      }
      if (shown.comments.length === 0) {
        return c.json({ error: "None of these notes can go on GitHub." }, 400);
      }
      if (shown.mode === "pending" && shown.pendingExists) {
        return c.json({ error: "You already have a pending review on this pull request. Submit or discard it on GitHub first." }, 409);
      }
      const posted = await postReview(runner, deps.repo, shown);
      if (!posted.ok) {
        return c.json({ error: `GitHub refused it: ${posted.error}` }, 502);
      }
      deps.store.markPosted(
        shown.comments.map(comment => comment.id),
        { at: new Date().toISOString(), pending: shown.mode === "pending", url: posted.url },
        request.keep,
      );
      cache.delete(Number(c.req.param("layer")));
      return c.json({ posted: shown.comments.length, url: posted.url, pending: shown.mode === "pending" });
    } finally {
      posting = false;
    }
  });

  // The posting routes below are the owner's, each one click on the page: one comment, reply or resolve at a time.
  const busy = async <T>(work: () => Promise<T>) => {
    if (posting) {
      return null;
    }
    posting = true;
    try {
      return await work();
    } finally {
      posting = false;
    }
  };
  const people = () => [...deps.people.known(), ...deps.store.messages.flatMap(m => m.author ?? [])];

  app.post("/layers/:layer/comments/line", only("owner"), small, zValidator("json", lineCommentSchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    const layer = findLayer(deps.review, c.req.param("layer"));
    const repo = layer ? repoOf(layer) : null;
    const commit = layer?.meta.headSha;
    if (!layer?.meta.number || !repo || !commit || !/^[0-9a-f]{40}$/.test(commit)) {
      return c.json({ error: "this layer has no pull request on GitHub" }, 404);
    }
    const { anchor, body } = c.req.valid("json");
    if (anchor.kind !== "line") {
      return c.json({ error: "only a line can take a comment" }, 400);
    }
    const place = inlinePlace(deps.review, layer, anchor);
    if (typeof place === "string") {
      return c.json({ error: `This can't go on GitHub: ${place}.` }, 409);
    }
    const result = await busy(async () => {
      const read = (await threadsOf(layer.id, true)) as ThreadsRead;
      if (read.error) {
        return { status: 502 as const, error: `GitHub didn't answer: ${read.error}` };
      }
      if (read.head !== commit) {
        return { status: 409 as const, error: MOVED };
      }
      const posted = await postLineComment(
        runner,
        deps.repo,
        repo,
        layer.meta.number as number,
        lineCommentBody(commit, place, unpingTyped(body, people())),
      );
      return posted.ok ? { status: 200 as const, url: posted.url } : { status: 502 as const, error: `GitHub refused it: ${posted.error}` };
    });
    cache.delete(layer.id);
    if (!result) {
      return c.json({ error: "Already posting to GitHub." }, 409);
    }
    return result.status === 200 ? c.json({ url: result.url } satisfies CommentResult) : c.json({ error: result.error }, result.status);
  });

  // A thread is found among the ones read for this layer, so only a thread on this pull request can be answered.
  const threadFor = async (layerParam: string, threadParam: string) => {
    const layer = findLayer(deps.review, layerParam);
    const repo = layer ? repoOf(layer) : null;
    if (!layer?.meta.number || !repo || !THREAD.test(threadParam)) {
      return null;
    }
    const read = (await threadsOf(layer.id, true)) as ThreadsRead;
    const thread = read.threads.find(t => t.id === threadParam);
    return thread ? { layer, repo, number: layer.meta.number, thread, read } : null;
  };

  app.post("/layers/:layer/comments/threads/:thread/reply", only("owner"), small, zValidator("json", threadReplySchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    const result = await busy(async () => {
      const found = await threadFor(c.req.param("layer"), c.req.param("thread"));
      const commentId = found?.read.replyTo.get(found.thread.id);
      if (!found || !commentId) {
        return { status: 404 as const, error: "That thread isn't on this pull request any more." };
      }
      if (!found.thread.can.reply) {
        return { status: 403 as const, error: "GitHub doesn't let your login reply to this thread." };
      }
      const posted = await postReply(
        runner,
        deps.repo,
        found.repo,
        found.number,
        commentId,
        unpingTyped(c.req.valid("json").body, people()),
      );
      cache.delete(found.layer.id);
      return posted.ok ? { status: 200 as const, url: posted.url } : { status: 502 as const, error: `GitHub refused it: ${posted.error}` };
    });
    if (!result) {
      return c.json({ error: "Already posting to GitHub." }, 409);
    }
    return result.status === 200 ? c.json({ url: result.url } satisfies CommentResult) : c.json({ error: result.error }, result.status);
  });

  app.post("/layers/:layer/comments/threads/:thread/resolve", only("owner"), small, zValidator("json", resolveSchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    const { resolved } = c.req.valid("json");
    const result = await busy(async () => {
      const found = await threadFor(c.req.param("layer"), c.req.param("thread"));
      if (!found) {
        return { status: 404 as const, error: "That thread isn't on this pull request any more." };
      }
      if (!(resolved ? found.thread.can.resolve : found.thread.can.unresolve)) {
        return { status: 403 as const, error: `GitHub doesn't let your login ${resolved ? "resolve" : "reopen"} this thread.` };
      }
      const done = await setResolved(runner, deps.repo, found.thread.id, resolved);
      cache.delete(found.layer.id);
      return done.ok ? { status: 200 as const } : { status: 502 as const, error: `GitHub refused it: ${done.error}` };
    });
    if (!result) {
      return c.json({ error: "Already posting to GitHub." }, 409);
    }
    return result.status === 200 ? c.json({ resolved }) : c.json({ error: result.error }, result.status);
  });

  app.post("/layers/:layer/comments/reactions", only("owner"), small, zValidator("json", reactSchema), async c => {
    if (!deps.githubComments) {
      return c.json({ error: OFF }, 403);
    }
    const { comment, content, on } = c.req.valid("json");
    const layer = findLayer(deps.review, c.req.param("layer"));
    if (!layer?.meta.number) {
      return c.json({ error: "this layer has no pull request" }, 404);
    }
    // Only a comment read for this pull request, so the page can't react to anything else of the login's.
    const read = (await threadsOf(layer.id)) as ThreadsRead;
    if (!read.threads.some(thread => thread.comments.some(one => one.id === comment))) {
      return c.json({ error: "That comment isn't on this pull request any more." }, 404);
    }
    const done = await setReaction(runner, deps.repo, comment, content, on);
    cache.delete(layer.id);
    return done.ok ? c.json({ on }) : c.json({ error: `GitHub refused it: ${done.error}` }, 502);
  });

  return app;
}
