import type { Database } from "bun:sqlite";

import {
  ACTION_TEXT,
  type Activity,
  type AnchorKind,
  type Attention,
  type Finding,
  type Message,
  type NewMessage,
  type NoteState,
  type Person,
  type Push,
  type RatingRequest,
  type Reply,
  type SessionInfo,
  type SkillAction,
  settled,
  type ThreadEvent,
} from "../shared/messages";
import type { Layer } from "../shared/payload";
import {
  alike,
  covers,
  DISMISS_TEXT,
  type DismissReason,
  DOWN_TAG,
  type FeedbackResponse,
  fixable,
  type Miss,
  RATINGS,
  type Rated,
  type Rating,
  REVIEW_LIMIT_MS,
  type RepoFeedback,
  type ReviewEffort,
  type Reviewer,
  ratingOf,
  reviewerName,
  wasReviewed,
} from "../shared/reviews";
import { prKey, TICK_PREFIX } from "../shared/ticks";
import { awaitsTry, TRY_TEXT } from "../shared/tries";
import { leftOpen } from "../shared/turn";
import { findingAnchor, quotedLine, reanchor, resolveAnchor } from "./anchors";
import type { Judged } from "./check";
import { openDb } from "./db";
import {
  branchRule,
  chatFrame,
  fixFrames,
  recheckFrames,
  recheckThreadFrames,
  reviewFrame,
  runFrame,
  securityReviewFrame,
  simplifyFrame,
  stackReviewFrame,
  suggestFrames,
  tryFrames,
} from "./format";
import type { Review } from "./review";

// A frame for the session and the messages it carries; n is its row, kept until the session is heard from.
type Pending = { n: number; frame: string; ids: string[] };
// What a thread notes when the session settles it; starting work and answering show as steps and messages already.
const STATE_NOTES: Partial<Record<NoteState, string>> = { done: "Marked done", declined: "Declined" };

// What a thread has to be about for a new head to be able to deal with it: something in the change itself.
const ON_THE_CHANGE: AnchorKind[] = ["line", "hunk", "file", "section", "tell", "annotation", "claim"];

// The review as the session's frames name it, as the skill's page does.
function scopeOf(review: Review) {
  const { stack, layers } = review.response;
  if (stack) {
    return `${stack.repo} ${layers.map(layer => `#${layer.id}`).join(", ")}, a stack`;
  }
  const meta = layers[0]?.meta;
  if (!meta) {
    return "this review";
  }
  const sha = (meta.headSha ?? "").slice(0, 7);
  return meta.number ? `${meta.repo}#${meta.number} at ${sha}` : `${meta.repo} ${meta.head} at ${sha}`;
}

export type StoreOptions = {
  // Where messages and ticks are kept between runs; in memory when left out.
  db?: Database;
  // GitHub's number for the stack under review, which stays the same while its layers come and go.
  stack?: number;
  // The clone, named in a review request so the session knows where the code is.
  repo?: string;
  // How long the session's line on what it's doing stands before it lapses.
  activityMs?: number;
  // Where attached screenshots are kept, named in frames so the session can open them.
  attachments?: string;
  // Nudges the session when messages have waited with nothing listening.
  wake?: (waiting: number, scope: string) => void;
  wakeMs?: number;
};

// Who does a review the user asks for, and whether the server runs it rather than the session.
export type ReviewRunner = { by?: Reviewer; background?: boolean };

const BACKGROUND = { background: true, pid: process.pid };

// One the server ran that failed, or was cancelled, read nothing.
const cameToNothing = ({ review }: Message) => review?.failed === true;

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class Store {
  messages: Message[] = [];

  private pending: Pending[] = [];
  // Written to a session that hasn't been heard from since: they go again if it leaves without a word.
  private unheard: Pending[] = [];
  private readonly pageSinks = new Set<(push: Push) => void>();
  private readonly sessionSinks = new Set<(frame: string) => void>();
  private readonly waiters = new Set<(text: string) => void>();
  private activity: Activity | null = null;
  private activityTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private woke = false;
  private readonly db: Database;
  // Every thread is kept with the PR it is about and, in a stack, the stack. A review shows the threads of its
  // PRs and of its stack, so they follow a PR into another review and stay with a stack whose layers change.
  private readonly stack: string | null;
  // What each row held when it was last written, so a save writes only the messages that changed.
  private readonly written = new Map<string, string>();

  constructor(
    private readonly review: Review,
    private readonly options: StoreOptions = {},
  ) {
    this.db = options.db ?? openDb();
    const { stack } = review.response;
    this.stack = stack && options.stack ? `${stack.repo} stack ${options.stack}` : null;
    this.restore();
    this.armWake();
    review.onChange(() => this.reanchorAll());
  }

  get listening() {
    return this.sessionSinks.size > 0 || this.waiters.size > 0;
  }

  // What the page is told about the session. Its last word on what it's doing only counts while it is listening.
  get session(): SessionInfo {
    return {
      listening: this.listening,
      activity: this.listening ? this.activity : null,
      // A session that has stopped listening, closed or interrupted, is no longer waiting on anyone.
      attention: this.listening ? this.attention : null,
    };
  }

  private attention: Attention | null = null;

  // A hook says the session is waiting at a prompt in its terminal; an empty text, or the session acting again, ends it.
  setAttention(text: string) {
    const line = text.replace(/\s+/g, " ").trim().slice(0, 300);
    if (line || this.attention) {
      this.attention = line ? { text: line, at: new Date().toISOString() } : null;
      this.notify("session");
    }
  }

  // The session's own line on what it is doing now. It lapses by itself, so a session that forgets to say it
  // has stopped, or dies, doesn't leave the page claiming it is still at work.
  setActivity(text: string, replyTo?: string) {
    clearTimeout(this.activityTimer);
    const line = text.replace(/\s+/g, " ").trim().slice(0, 200);
    const thread = replyTo ? this.root(replyTo) : null;
    this.activity = line ? { text: line, thread: thread?.id ?? null, at: new Date().toISOString() } : null;
    // A line said for a thread is also kept on it, so what Claude did can be read back once it has moved on.
    if (line && thread) {
      this.log(thread, "step", line);
      this.notify("messages");
    }
    if (this.activity) {
      this.activityTimer = setTimeout(() => this.setActivity(""), this.options.activityMs ?? 120_000);
      this.activityTimer.unref?.();
    }
    this.notify("session");
  }

  get connected() {
    return this.pageSinks.size > 0 || this.listening;
  }

  addPageSink(sink: (push: Push) => void) {
    this.pageSinks.add(sink);
    return () => {
      this.pageSinks.delete(sink);
    };
  }

  addSessionSink(sink: (frame: string) => void) {
    this.disarmWake();
    // A listener where there was none may be a new session: it gets what the last one never answered for.
    if (!this.listening) {
      this.requeue();
      this.reoffer();
    }
    this.sessionSinks.add(sink);
    this.flush();
    this.notify("session");
    return () => {
      this.sessionSinks.delete(sink);
      if (this.sessionSinks.size === 0) {
        this.requeue();
        this.flush();
      }
      this.notify("session");
    };
  }

  // Something came from the session after these frames went out, so it has them: a message on its socket for one
  // frame, a request of its own for all of them.
  heard(count = this.unheard.length) {
    const got = this.unheard.splice(0, count);
    if (got.length === 0) {
      return;
    }
    const remove = this.db.query("delete from frames where n = ?");
    for (const { n } of got) {
      remove.run(n);
    }
    const delivered = new Set(got.flatMap(p => p.ids));
    for (const message of this.messages) {
      if (delivered.has(message.id)) {
        message.status = "delivered";
      }
    }
    this.notify("messages");
  }

  private requeue() {
    this.pending.unshift(...this.unheard.splice(0));
  }

  // The long-poll: resolves with whatever is waiting, or with the next thing the page sends.
  wait(signal: AbortSignal): Promise<string> {
    // ponytail: coming back for more answers for the last poll, whoever polls; give polls a cursor if two sessions ever share one.
    this.heard();
    // A poll dropped before it got here has nobody to answer: registered, it would look like a listener and take frames.
    if (signal.aborted) {
      return Promise.resolve("");
    }
    this.disarmWake();
    return new Promise(resolve => {
      const waiter = (text: string) => {
        resolve(text);
        this.notify("session");
      };
      signal.addEventListener("abort", () => {
        if (this.waiters.delete(waiter)) {
          waiter("");
        }
      });
      this.waiters.add(waiter);
      this.notify("session");
      this.flush();
    });
  }

  find(id: string) {
    return this.messages.find(m => m.id === id);
  }

  addUserMessage(input: NewMessage, author: Person | null): Message | null {
    const parent = input.replyTo ? this.root(input.replyTo) : undefined;
    if (parent === null) {
      return null;
    }
    const anchor = parent ? parent.anchor : resolveAnchor(this.review, input.anchor ?? { kind: "general" });
    if (anchor === null) {
      return null;
    }
    // A follow-up goes at once, and reopens a thread the session had settled.
    const reopened = parent !== undefined && settled(parent.state);
    if (parent && reopened) {
      this.setState(parent, "open");
      this.log(parent, "note", "Reopened by a follow-up");
    }
    if (parent) {
      parent.archived = undefined;
      if (parent.review?.dismissed) {
        parent.review = { ...parent.review, dismissed: undefined };
      }
    }
    const head = parent ? undefined : this.layerOf(anchor)?.meta.headSha;
    const message = this.insert(
      {
        from: "user",
        ...(author && { author }),
        kind: "chat",
        text: input.text,
        anchor,
        replyTo: parent?.id,
        status: "sent",
        state: "open",
        resolved: false,
        ...(input.images?.length && { images: input.images }),
        ...(head && { head }),
        at: new Date().toISOString(),
      },
      parent,
    );
    this.deliver(
      [
        chatFrame(
          message,
          scopeOf(this.review),
          reopened,
          this.findingOf(message),
          this.options.attachments,
          this.branchRuleFor([this.findingOf(message)]),
          this.ranFor(message),
          this.askedBefore(message),
        ),
      ],
      [message.id],
    );
    this.notify("messages");
    return message;
  }

  // The user asks for a review of one PR. The request is a chat thread, so the wait and the reviewer's recommendation
  // show as any other thread does; the findings come back as threads of their own. In the background the server runs
  // it itself (reviewers.ts) and the session never hears of it.
  requestReview(layerId: number, effort: ReviewEffort, run: ReviewRunner = {}): Message | null {
    const anchor = resolveAnchor(this.review, { kind: "general", layer: layerId });
    if (!anchor) {
      return null;
    }
    const last = this.db.query<{ n: number | null }, []>("select max(review) as n from messages").get();
    const sigs = this.review.layer(layerId)?.files.flatMap(file => file.hunks.map(hunk => hunk.sig));
    const message = this.insert({
      from: "user",
      kind: "chat",
      text: `Review this pull request, at ${effort} effort.`,
      anchor,
      ...(run.by && run.by !== "claude" && { by: run.by }),
      status: run.background ? "delivered" : "sent",
      state: run.background ? "working" : "open",
      resolved: false,
      review: { n: (last?.n ?? 0) + 1, effort, sigs, ...(run.background && BACKGROUND) },
      at: new Date().toISOString(),
    });
    if (!run.background) {
      this.deliver([this.reviewFrameFor(message)], [message.id]);
    }
    this.notify("messages");
    return message;
  }

  // The user asks for a review of the whole stack in one run. The request is about no layer in particular; each finding
  // goes on the layer whose line it is about.
  requestStackReview(effort: ReviewEffort, run: ReviewRunner = {}): Message | null {
    const { stack, layers } = this.review.response;
    const anchor = resolveAnchor(this.review, { kind: "general" });
    if (!stack || layers.length < 2 || !anchor) {
      return null;
    }
    const last = this.db.query<{ n: number | null }, []>("select max(review) as n from messages").get();
    const sigs = layers.flatMap(layer => layer.files.flatMap(file => file.hunks.map(hunk => hunk.sig)));
    const message = this.insert({
      from: "user",
      kind: "chat",
      text: `Review the whole stack, at ${effort} effort.`,
      anchor,
      ...(run.by && run.by !== "claude" && { by: run.by }),
      status: run.background ? "delivered" : "sent",
      state: run.background ? "working" : "open",
      resolved: false,
      review: {
        n: (last?.n ?? 0) + 1,
        effort,
        sigs,
        stack: layers.map(layer => layer.id),
        ...(run.background && BACKGROUND),
      },
      at: new Date().toISOString(),
    });
    if (!run.background) {
      this.deliver([this.reviewFrameFor(message)], [message.id]);
    }
    this.notify("messages");
    return message;
  }

  // On a stack, which branch each finding's fix belongs on; nothing for a single PR.
  private branchRuleFor(findings: (Message | undefined)[]) {
    if (!this.review.response.stack) {
      return undefined;
    }
    const ids = new Set(findings.flatMap(finding => (finding ? [this.layerOf(finding.anchor)?.id] : [])));
    const layers = this.review.response.layers.filter(layer => ids.has(layer.id)).map(layer => layer.meta);
    return layers.length ? branchRule(layers, this.options.repo) : undefined;
  }

  // The user asks for the security-review skill. It reviews the checked-out branch against the default branch, so
  // on a stack one run covers every layer; each finding goes on the layer whose line it is about.
  requestSecurityReview(): Message | null {
    const { stack, layers } = this.review.response;
    const top = layers.at(-1);
    const anchor = resolveAnchor(this.review, stack ? { kind: "general" } : { kind: "general", layer: top?.id });
    if (!top || !anchor) {
      return null;
    }
    const last = this.db.query<{ n: number | null }, []>("select max(review) as n from messages").get();
    const sigs = layers.flatMap(layer => layer.files.flatMap(file => file.hunks.map(hunk => hunk.sig)));
    const message = this.insert({
      from: "user",
      kind: "chat",
      text: stack ? "Security review of the whole stack." : "Security review of this pull request.",
      anchor,
      status: "sent",
      state: "open",
      resolved: false,
      review: { n: (last?.n ?? 0) + 1, sigs, security: true, ...(stack && { stack: layers.map(layer => layer.id) }) },
      at: new Date().toISOString(),
    });
    this.deliver([this.reviewFrameFor(message)], [message.id]);
    this.notify("messages");
    return message;
  }

  // The owner asks for one of the built-in skills on one PR: simplify, which cleans up its code in the working tree,
  // or run, which shows it working at its head. Each is a thread on the PR that Claude answers.
  requestAction(layerId: number, skill: SkillAction): Message | null {
    const layer = this.review.layer(layerId);
    const anchor = resolveAnchor(this.review, { kind: "general", layer: layerId });
    if (!layer || !anchor) {
      return null;
    }
    const message = this.insert({
      from: "user",
      kind: "chat",
      text: ACTION_TEXT[skill],
      anchor,
      status: "sent",
      state: "open",
      resolved: false,
      action: { skill, head: layer.meta.headSha },
      at: new Date().toISOString(),
    });
    const frame = skill === "simplify" ? simplifyFrame : runFrame;
    this.deliver([frame(message, scopeOf(this.review), layer.meta, this.options.repo)], [message.id]);
    this.notify("messages");
    return message;
  }

  // The layers a review request covers, bottom first, and what earlier reviews leave for it. A reviewer is only told
  // what was left open from its own: what two find on their own is worth more for it. The two together are told all of it.
  briefFor(request: Message) {
    const { layers } = this.review.response;
    const covered = new Set(request.review?.stack ?? [this.layerOf(request.anchor)?.id ?? -1]);
    const mine = layers.filter(layer => covered.has(layer.id));
    return {
      layers: mine,
      dismissed: mine[0] ? this.dismissedIn(mine[0].meta.repo) : [],
      open: this.openFindings().filter(
        m =>
          m.review?.n !== request.review?.n && alike(m.by, request.by) && covered.has(this.layerOf(m.anchor)?.id ?? -1) && !this.leftOut(m),
      ),
    };
  }

  // What a review the server ran came back with: its findings, then its word on them as the answer to the request.
  // layers are the ones it read, as they were then. A rebuild since is made up for: the findings are found again by the
  // code they quote, and go to the session to be checked at the new head, as any open finding did at the rebuild.
  finishReview(request: Message, { summary, findings }: { summary: string; findings: Judged[] }, layers: Layer[]) {
    const read = new Map(layers.map(layer => [layer.id, layer.meta.headSha]));
    const moved = layers.some(layer => this.review.layer(layer.id)?.meta.headSha !== layer.meta.headSha);
    const placed = findings.map(({ code, line, ...finding }) => {
      const layer = this.layerForFinding([...read.keys()], finding, line);
      const quoted = code && line ? quotedLine(this.review, layer, finding.file, code, line) : undefined;
      return { ...finding, layer, line: quoted ?? (moved || layer !== layers.at(-1)?.id ? undefined : line) };
    });
    const threads = this.addFindings(request.review?.n ?? 0, placed) ?? [];
    for (const { anchor, review } of threads) {
      if (review) {
        review.seen = read.get(this.layerOf(anchor)?.id ?? -1);
      }
    }
    const gone = findings.length - threads.length;
    const lost =
      gone > 0 ? `${gone} more can't be shown: the pull request ${gone === 1 ? "it is" : "they are"} on has left this review.` : "";
    const word = summary || (findings.length ? "The findings are below." : "Nothing to report.");
    this.answerReview(request, "answered", [word, lost].filter(Boolean).join("\n\n"));
    if (moved) {
      this.recheck();
    }
  }

  // The server can't run this one after all, so the session is asked, as it is for a review it was always going to do.
  handOver(request: Message) {
    delete request.review?.background;
    delete request.review?.pid;
    request.status = "sent";
    this.setState(request, "open");
    this.deliver([this.reviewFrameFor(request)], [request.id]);
    this.notify("messages");
  }

  // A review the server ran that came to nothing, with why.
  failReview(request: Message, why: string) {
    request.review = { n: 0, ...request.review, failed: true };
    this.answerReview(request, "declined", why);
  }

  private answerReview(request: Message, state: "answered" | "declined", text: string) {
    this.setState(request, state);
    const answer = this.insert(
      {
        from: "claude",
        ...(request.by && { by: request.by }),
        kind: "chat",
        text,
        anchor: request.anchor,
        replyTo: request.id,
        status: "delivered",
        state: "open",
        resolved: false,
        at: new Date().toISOString(),
      },
      request,
    );
    request.review = { n: 0, ...request.review, answer: answer.id };
    this.notify("messages");
  }

  private layerOf(anchor: Message["anchor"]) {
    return "layer" in anchor && anchor.layer !== undefined ? this.review.layer(anchor.layer) : undefined;
  }

  private reviewFrameFor(request: Message) {
    const { stack } = this.review.response;
    if (request.review?.security) {
      const covered = new Set(request.review.stack ?? [this.layerOf(request.anchor)?.id ?? -1]);
      const layers = this.review.response.layers.filter(layer => covered.has(layer.id));
      const before = {
        dismissed: layers[0] ? this.dismissedIn(layers[0].meta.repo) : [],
        open: this.openFindings().filter(
          m => m.review?.n !== request.review?.n && covered.has(this.layerOf(m.anchor)?.id ?? -1) && !this.leftOut(m),
        ),
      };
      return securityReviewFrame(
        request,
        scopeOf(this.review),
        layers.map(layer => layer.meta),
        stack !== null,
        this.options.repo,
        before,
      );
    }
    if (request.review?.stack && stack) {
      const covered = new Set(request.review.stack);
      const before = {
        dismissed: this.dismissedIn(stack.repo),
        open: this.openFindings().filter(
          m => m.review?.n !== request.review?.n && covered.has(this.layerOf(m.anchor)?.id ?? -1) && !this.leftOut(m),
        ),
      };
      const layers = this.review.response.layers.filter(layer => covered.has(layer.id)).map(layer => layer.meta);
      return stackReviewFrame(request, scopeOf(this.review), layers, this.options.repo, before);
    }
    const layer = this.layerOf(request.anchor);
    const target = layer?.meta.url ?? (layer?.meta.number ? `#${layer.meta.number}` : (layer?.meta.head ?? "the current branch"));
    const before = {
      dismissed: layer ? this.dismissedIn(layer.meta.repo) : [],
      // One rated noise or wrong is in the list above, not this one.
      open: this.openFindings().filter(m => m.review?.n !== request.review?.n && this.layerOf(m.anchor) === layer && !this.leftOut(m)),
    };
    return reviewFrame(request, scopeOf(this.review), target, this.options.repo, before);
  }

  private leftOut = (finding: Message) => finding.review?.rating === "noise" || finding.review?.rating === "wrong";

  // What the user called wrong or intended in earlier reviews of this repo, or rated noise or wrong, newest first, for
  // the next review to leave out.
  private dismissedIn(repo: string) {
    return this.db
      .query<{ body: string }, [string, string, string]>(
        "select body from messages where substr(pr, 1, length(?) + 1) in (? || '#', ? || '@') " +
          "and (body ->> '$.review.dismissed' in ('false-positive', 'intentional') or body ->> '$.review.rating' in ('noise', 'wrong')) " +
          "order by n desc limit 20",
      )
      .all(repo, repo, repo)
      .map(row => JSON.parse(row.body) as Message);
  }

  // Every finding of every review of this repo kept on this machine that has a rating, the user's or one what became
  // of it gives, newest first.
  private ratedIn(repo: string) {
    // A finding in this review is read as it is now, which a save may not have written yet.
    const here = new Map(this.messages.map(m => [m.id, m]));
    return this.db
      .query<{ n: number; body: string }, [string, string, string]>(
        "select n, body from messages where substr(pr, 1, length(?) + 1) in (? || '#', ? || '@') " +
          "and sender = 'claude' and reply_to is null and review is not null order by n desc",
      )
      .all(repo, repo, repo)
      .map(row => here.get(`m${row.n}`) ?? { ...(JSON.parse(row.body) as Message), id: `m${row.n}` })
      .flatMap(finding => {
        const rated = ratingOf(finding);
        return rated ? [{ finding, rated }] : [];
      });
  }

  private missesWhere(where: string, ...params: string[]) {
    return this.db
      .query<{ body: string }, string[]>(`select body from misses where ${where} order by body ->> '$.at' desc`)
      .all(...params)
      .map(row => JSON.parse(row.body) as Miss);
  }

  // The repos of this review, each with how its findings were rated and how many lines its reviews missed, and the
  // misses on this review's PRs, so the page can show which of its threads are marked.
  feedback(): FeedbackResponse {
    const { layers } = this.review.response;
    const repos = [...new Set(layers.map(layer => layer.meta.repo))].map((repo): RepoFeedback => {
      const ratings = Object.fromEntries(RATINGS.map(rating => [rating, 0])) as Record<Rating, number>;
      for (const { rated } of this.ratedIn(repo)) {
        ratings[rated.rating] += 1;
      }
      return { repo, ratings, misses: this.missesWhere("repo = ?", repo).length };
    });
    const prs = JSON.stringify(layers.map(layer => prKey(layer.meta)));
    const misses = this.missesWhere("pr in (select value from json_each(?))", prs).map(miss => {
      const layer = layers.find(l => prKey(l.meta) === miss.pr);
      return layer ? { ...miss, layer: layer.id } : miss;
    });
    return { repos, misses };
  }

  // The user votes a finding up, or down with a tag for why, or takes the vote back; the thread notes it.
  rateFinding(id: string, vote: RatingRequest) {
    const thread = this.root(id);
    if (thread?.from !== "claude" || !thread.review) {
      return null;
    }
    const { rating: _rating, ratingTag: _tag, ratingWhy: _why, ...rest } = thread.review;
    if (vote.vote === "up") {
      thread.review = { ...rest, rating: "useful" };
      this.log(thread, "note", "Rated useful");
    } else if (vote.vote === "down") {
      const { tag, why } = vote;
      thread.review = { ...rest, rating: DOWN_TAG[tag].rating, ratingTag: tag, ...(why && { ratingWhy: why }) };
      this.log(thread, "note", `Rated ${DOWN_TAG[tag].text.toLowerCase()}${why ? `: ${why}` : ""}`);
    } else {
      thread.review = rest;
      this.log(thread, "note", "Rating taken back");
    }
    this.notify("messages");
    return thread;
  }

  // The user says a review missed what a thread of the page's flags on the code.
  missThread(id: string): Miss | "not code" | "no review" | null {
    const thread = this.root(id);
    if (!thread || thread.from !== "user" || thread.review || thread.suggest) {
      return null;
    }
    const layer = this.layerOf(thread.anchor);
    const { anchor } = thread;
    if (!layer || !anchor.path || !(anchor.kind === "line" || anchor.kind === "hunk" || anchor.kind === "file")) {
      return "not code";
    }
    if (!wasReviewed(this.messages, layer.id)) {
      return "no review";
    }
    return this.keepMiss({
      source: thread.id,
      repo: layer.meta.repo,
      pr: prKey(layer.meta),
      path: anchor.path,
      line: anchor.kind === "line" ? anchor.line : null,
      text: thread.text.slice(0, 2000),
      author: thread.author?.login ?? null,
      url: null,
      at: new Date().toISOString(),
    });
  }

  // The same for a review thread on GitHub, as the page shows it.
  missGithub(
    layerId: number,
    github: { id: string; path: string; line: number | null; text: string; author: string | null; url: string | null },
  ): Miss | "no review" | null {
    const layer = this.review.layer(layerId);
    if (!layer) {
      return null;
    }
    if (!wasReviewed(this.messages, layer.id)) {
      return "no review";
    }
    return this.keepMiss({
      source: `gh:${github.id}`,
      repo: layer.meta.repo,
      pr: prKey(layer.meta),
      path: github.path,
      line: github.line,
      text: github.text.slice(0, 2000),
      author: github.author,
      url: github.url,
      at: new Date().toISOString(),
    });
  }

  private keepMiss(miss: Miss) {
    this.db
      .query("insert into misses (source, repo, pr, body) values (?, ?, ?, ?) on conflict (source) do update set body = excluded.body")
      .run(miss.source, miss.repo, miss.pr, JSON.stringify(miss));
    this.notify("messages");
    return miss;
  }

  unmiss(source: string) {
    const gone = this.db.query("delete from misses where source = ?").run(source).changes > 0;
    if (gone) {
      this.notify("messages");
    }
    return gone;
  }

  // The user asks for REVIEW.md changes for the repo of one PR. The ask is a chat thread, so Claude's answer, with
  // the pull request it opens, shows as any other thread does.
  requestSuggestion(layerId: number): Message | "nothing" | null {
    const anchor = resolveAnchor(this.review, { kind: "general", layer: layerId });
    const repo = this.review.layer(layerId)?.meta.repo;
    if (!anchor || !repo) {
      return null;
    }
    if (this.ratedIn(repo).length === 0 && this.missesWhere("repo = ?", repo).length === 0) {
      return "nothing";
    }
    const message = this.insert({
      from: "user",
      kind: "chat",
      text: `Suggest changes to REVIEW.md for ${repo}, from how its reviews were rated and what they missed.`,
      anchor,
      status: "sent",
      state: "open",
      resolved: false,
      suggest: { repo },
      at: new Date().toISOString(),
    });
    this.deliver(this.suggestFramesFor(message, repo), [message.id]);
    this.notify("messages");
    return message;
  }

  private suggestFramesFor(message: Message, repo: string) {
    const rated: { finding: Message; rated: Rated }[] = this.ratedIn(repo).slice(0, 60);
    return suggestFrames(message, repo, this.options.repo, rated, this.missesWhere("repo = ?", repo).slice(0, 30));
  }

  // What the review found, each as a thread Claude starts on the line, the file or the PR it is about.
  // by and checked are for a review the server ran: who found it, when two reviewed, and what the check made of it. One
  // it refuted is kept, archived, so the page can fold it away and the user can still bring it back.
  addFindings(n: number, findings: (Finding & Pick<Judged, "by" | "checked">)[]): Message[] | null {
    const request = this.messages.find(m => m.review?.n === n && m.from === "user" && !m.replyTo);
    const covered =
      request?.review?.stack ?? (request && "layer" in request.anchor && request.anchor.layer !== undefined ? [request.anchor.layer] : []);
    if (!request || covered.length === 0) {
      return null;
    }
    // What earlier reviews of the same kind read on each PR: a finding on a hunk they had too is one they missed.
    const security = Boolean(request.review?.security);
    const earlier = (layer: number) =>
      new Set(
        this.messages.flatMap(m =>
          m.from === "user" &&
          m.review &&
          m.review.n < n &&
          Boolean(m.review.security) === security &&
          alike(m.by, request.by) &&
          !cameToNothing(m) &&
          covers(m, layer)
            ? (m.review.sigs ?? [])
            : [],
        ),
      );
    const sigOf = (anchor: Message["anchor"]) =>
      anchor.kind === "line"
        ? this.review
            .layer(anchor.layer)
            ?.files.find(file => file.id === anchor.file)
            ?.hunks.find(hunk => hunk.id === anchor.hunk)?.sig
        : undefined;
    const threads = findings.flatMap(finding => {
      const line = Number.parseInt(String(finding.line ?? ""), 10);
      const layer = this.layerForFinding(covered, finding, line > 0 ? line : undefined);
      const anchor = findingAnchor(this.review, layer, finding.file, line > 0 ? line : undefined);
      if (!anchor) {
        return [];
      }
      // A finding the diff can't show on its line still says where it is.
      const where = anchor.kind === "line" ? "" : `${finding.file}${line > 0 ? `:${line}` : ""}: `;
      const sig = sigOf(anchor);
      const by = finding.by ?? request.by;
      return this.insert({
        from: "claude",
        ...(by && (request.by === "both" || by !== "claude") && { by }),
        kind: "chat",
        text: `${where}${finding.summary}${finding.failure_scenario ? `\n\n${finding.failure_scenario}` : ""}`,
        anchor,
        status: "delivered",
        state: "open",
        resolved: false,
        review: {
          n,
          severity: finding.severity,
          recommended: finding.recommended || undefined,
          patch: finding.patch?.trim() ? finding.patch : undefined,
          seen: this.layerOf(anchor)?.meta.headSha,
          missed: (sig && earlier(layer).has(sig)) || undefined,
          ...(finding.checked && { checked: finding.checked }),
        },
        ...(finding.checked?.verdict === "refuted" && { archived: true }),
        at: new Date().toISOString(),
      });
    });
    this.notify("messages");
    return threads;
  }

  // The layer a finding goes on: the one it names, when the review covered it; else, top first, one whose diff has
  // the line, then one that changes the file; else the top layer, where it shows on the PR as a whole.
  private layerForFinding(covered: number[], finding: Pick<Finding, "file" | "layer">, line?: number): number {
    const named = Number.parseInt(String(finding.layer ?? "").replace(/^#/, ""), 10);
    if (covered.includes(named)) {
      return named;
    }
    const path = finding.file.replace(/^\.\//, "");
    const files = [...covered].reverse().flatMap(id => {
      const file = this.review.layer(id)?.files.find(f => f.path === path);
      return file ? [{ id, file }] : [];
    });
    const onLine =
      line === undefined
        ? undefined
        : files.find(({ file }) => file.hunks.some(hunk => hunk.lines.some(([kind, , number]) => kind !== "-" && number === line)));
    return (onLine ?? files[0])?.id ?? covered.at(-1) ?? 0;
  }

  archiveReview(n: number) {
    const threads = this.messages.filter(m => m.review?.n === n && !m.replyTo);
    for (const thread of threads) {
      thread.archived = true;
    }
    this.notify("messages");
    return threads.length;
  }

  // Findings nobody has settled or put away, on code the diff still has.
  private openFindings() {
    return this.messages.filter(m => m.from === "claude" && !m.replyTo && m.review && !m.resolved && !m.archived && !m.anchor.outdated);
  }

  // The recommended findings of a review with no ask still waiting on them, sent to the session to fix in one go.
  fixRecommended(n: number, layer?: number) {
    if (!this.messages.some(m => m.review?.n === n && !m.replyTo)) {
      return null;
    }
    const findings = this.openFindings().filter(
      m =>
        m.review?.n === n &&
        (layer === undefined || this.layerOf(m.anchor)?.id === layer) &&
        m.review.recommended &&
        fixable(
          m,
          this.messages.filter(reply => reply.replyTo === m.id),
        ),
    );
    if (findings.length > 0) {
      const at = new Date().toISOString();
      const asks = findings.map(finding =>
        this.insert(
          {
            from: "user",
            kind: "chat",
            text: "Fix this.",
            anchor: finding.anchor,
            replyTo: finding.id,
            status: "sent",
            state: "open",
            resolved: false,
            at,
          },
          finding,
        ),
      );
      this.deliver(
        fixFrames(findings, n, scopeOf(this.review), this.branchRuleFor(findings)),
        asks.map(ask => ask.id),
      );
      this.notify("messages");
    }
    return findings.length;
  }

  // The user asks Claude to try the guide's steps by hand. Each ask is a thread on its step, and one frame carries
  // them all. A step is left out while an ask waits on it, and once it has been tried at this head.
  requestTries(layerId: number) {
    const layer = this.review.layer(layerId);
    if (!layer) {
      return null;
    }
    const at = new Date().toISOString();
    const asks = (layer.try ?? []).flatMap((_, index) => {
      const anchor = resolveAnchor(this.review, { kind: "try", layer: layerId, index });
      const onStep = this.messages.filter(m => m.anchor.kind === "try" && m.anchor.layer === layerId && m.anchor.index === index);
      if (!anchor || onStep.some(awaitsTry) || onStep.some(m => m.tried?.head === layer.meta.headSha)) {
        return [];
      }
      return [this.insert({ from: "user", kind: "chat", text: TRY_TEXT, anchor, status: "sent", state: "open", resolved: false, at })];
    });
    if (asks.length > 0) {
      this.deliver(
        tryFrames(asks, scopeOf(this.review)),
        asks.map(ask => ask.id),
      );
      this.notify("messages");
    }
    return asks.length;
  }

  // At a new head every finding still open goes back to the session once: its fix may be anywhere in the PR.
  // So does every thread a person left open on the change, which the new head may have dealt with.
  private recheck() {
    const head = (m: Message) => this.layerOf(m.anchor)?.meta.headSha;
    const stale = this.openFindings().filter(m => m.review?.seen !== head(m));
    for (const finding of stale) {
      finding.review = { n: 0, ...finding.review, seen: head(finding) };
    }
    const open = this.messages.filter(m => !m.replyTo && ON_THE_CHANGE.includes(m.anchor.kind) && leftOpen(m, this.repliesTo(m)));
    // A thread from before heads were kept has none, and only takes this one.
    const moved = open.filter(m => m.head !== undefined && head(m) !== undefined && m.head !== head(m));
    for (const thread of open) {
      thread.head = head(thread);
    }
    for (const thread of [...stale, ...moved]) {
      this.log(thread, "note", "Sent back to Claude after a rebuild");
    }
    if (stale.length > 0) {
      this.deliver(recheckFrames(stale, scopeOf(this.review)), []);
    }
    if (moved.length > 0) {
      this.deliver(recheckThreadFrames(moved, scopeOf(this.review)), []);
    }
  }

  private repliesTo(root: Message) {
    return this.messages.filter(m => m.replyTo === root.id);
  }

  // The frames that ask the session for what one message of the user's wants.
  private framesFor(ask: Message) {
    if (ask.kind === "post") {
      return [];
    }
    const scope = scopeOf(this.review);
    if (ask.suggest && !ask.replyTo) {
      return this.suggestFramesFor(ask, ask.suggest.repo);
    }
    return [
      ask.review && !ask.replyTo
        ? this.reviewFrameFor(ask)
        : chatFrame(
            ask,
            scope,
            false,
            this.findingOf(ask),
            this.options.attachments,
            this.branchRuleFor([this.findingOf(ask)]),
            this.ranFor(ask),
            this.askedBefore(ask),
          ),
    ];
  }

  // A thread a session said it was working on and never settled is asked again: that session may be gone.
  private reoffer() {
    const left = this.messages.filter(m => !m.replyTo && m.state === "working" && !this.unfinished(m));
    for (const thread of left) {
      this.setState(thread, "open");
      this.log(thread, "note", "Offered again: the session working on it stopped listening");
      const ask = this.messages.findLast(m => (m.id === thread.id || m.replyTo === thread.id) && m.from === "user" && m.kind !== "post");
      for (const frame of ask ? this.framesFor(ask) : []) {
        this.queue(`${frame}\n(offered again: it was being worked on when the session stopped listening; carry on if that was you)`, []);
      }
    }
    if (left.length > 0) {
      this.notify("messages");
    }
  }

  // A review the server took on and hasn't answered. The session may have said something on its thread meanwhile.
  private unfinished({ from, review }: Message) {
    return from === "user" && review?.background === true && review.answer === undefined;
  }

  // A follow-up on a review the server ran is on something the session never saw, so its frame quotes the answer.
  private ranFor(message: Message) {
    const request = message.replyTo ? this.find(message.replyTo) : undefined;
    const answer = request?.review?.answer ? this.find(request.review.answer) : undefined;
    return answer ? { by: reviewerName(answer), text: answer.text } : undefined;
  }

  // What the user answers when Claude's last word before theirs was a question: the thread's first message and that
  // question, quoted in the frame, since the session that asked may be gone and an answer can be one word.
  private askedBefore(message: Message) {
    const root = message.replyTo ? this.find(message.replyTo) : undefined;
    const said = root ? this.repliesTo(root).filter(m => m.kind !== "post") : [];
    const question = said[said.indexOf(message) - 1];
    return root && question?.from === "claude" && question.ask?.length ? { root, question } : undefined;
  }

  // The review finding a follow-up is on, quoted in its frame.
  private findingOf(message: Message) {
    const thread = message.replyTo ? this.find(message.replyTo) : undefined;
    return thread?.from === "claude" && thread.review ? thread : undefined;
  }

  // Reviewed ticks for this review's PRs. They are kept by PR, so the same PR in another review shows them too.
  // Keys an older review kept for a guest carry the guest's id in front, so they match no scope and stay unread.
  ticksFor(): string[] {
    const mine = this.tickScopes();
    return this.db
      .query<{ key: string }, []>("select key from ticks")
      .all()
      .map(row => row.key)
      .filter(key => mine.some(scope => key.startsWith(scope)));
  }

  setTicks(keys: string[], done: boolean) {
    const mine = this.tickScopes();
    const change = this.db.query(done ? "insert or ignore into ticks (key) values (?)" : "delete from ticks where key = ?");
    this.db.transaction(() => {
      for (const key of keys.filter(key => mine.some(scope => key.startsWith(scope)))) {
        change.run(key);
      }
    })();
    this.notify("ticks");
    return this.ticksFor();
  }

  private tickScopes() {
    return this.review.response.layers.map(layer => `${TICK_PREFIX}${prKey(layer.meta)}:`);
  }

  // The thread has been on the user's screen, so nothing in it so far is news to them.
  markSeen(id: string) {
    const thread = this.root(id);
    if (!thread) {
      return null;
    }
    thread.seen = this.messages.findLast(m => m.id === thread.id || m.replyTo === thread.id)?.id;
    this.notify("messages");
    return thread;
  }

  setArchived(id: string, archived: boolean, reason?: DismissReason) {
    const thread = this.root(id);
    if (!thread) {
      return null;
    }
    thread.archived = archived || undefined;
    if (thread.review && thread.from === "claude") {
      thread.review = { ...thread.review, dismissed: archived ? reason : undefined };
      if (archived && reason) {
        this.log(thread, "note", `Dismissed: ${DISMISS_TEXT[reason].toLowerCase()}`);
      }
    }
    this.notify("messages");
    return thread;
  }

  // Text adds Claude's message to the thread; a state (or the older resolved flag) says what it did with it.
  addReply(reply: Reply): { message: Message | null; thread: Message | null } | null {
    const parent = reply.replyTo ? this.root(reply.replyTo) : undefined;
    if (parent === null) {
      return null;
    }
    // A step that was tried is answered however it went; how it went is on the message.
    const given: NoteState | undefined = reply.state ?? (reply.tried && "answered");
    const told = given ?? (reply.resolved === undefined ? undefined : reply.resolved ? "done" : "open");
    // A question hands the thread back to the user, so one the session is working on is open again until they answer.
    const state = reply.ask?.length && (told ?? parent?.state) === "working" ? "open" : told;
    const became = parent && state && parent.state !== state ? STATE_NOTES[state] : undefined;
    if (parent && state) {
      this.setState(parent, state);
    }
    let message: Message | null = null;
    if (reply.text !== undefined) {
      message = this.insert(
        {
          from: "claude",
          kind: "chat",
          text: reply.text,
          anchor: parent?.anchor ?? { kind: "general", label: null, detail: null, path: null, code: null, loc: null, match: null },
          replyTo: parent?.id,
          status: "delivered",
          state: "open",
          resolved: false,
          ask: reply.ask,
          ...(reply.images?.length && { images: reply.images }),
          ...(reply.tried && parent && { tried: { outcome: reply.tried, head: this.layerOf(parent.anchor)?.meta.headSha ?? "" } }),
          ...(reply.fix && { fix: reply.fix }),
          ...(reply.checks && { checks: reply.checks }),
          at: new Date().toISOString(),
        },
        parent,
      );
      // An answer ends the work the session said it was doing on that thread.
      if (this.activity?.thread && this.activity.thread === parent?.id) {
        this.setActivity("");
      }
    }
    // After the message, so the note sits under what Claude said about it.
    if (parent && became) {
      this.log(parent, "note", became);
    }
    this.notify("messages");
    return { message, thread: parent ?? null };
  }

  // Kept short: the last hundred are what a thread shows.
  private log(thread: Message, kind: ThreadEvent["kind"], text: string) {
    const events = thread.events ?? [];
    if (kind === "step" && events.at(-1)?.kind === "step" && events.at(-1)?.text === text) {
      return;
    }
    thread.events = [...events, { kind, text, at: new Date().toISOString() }].slice(-100);
  }

  private setState(root: Message, state: NoteState) {
    root.state = state;
    root.resolved = settled(state);
  }

  private root(id: string): Message | null {
    const message = this.find(id);
    if (!message) {
      return null;
    }
    return message.replyTo ? (this.find(message.replyTo) ?? message) : message;
  }

  // After a reload each thread looks for what it was about; a reply follows its thread.
  private reanchorAll() {
    if (this.messages.length === 0) {
      return;
    }
    const roots = new Map<string, Message["anchor"]>();
    for (const message of this.messages) {
      if (!message.replyTo) {
        const was = message.anchor.outdated;
        message.anchor = reanchor(this.review, message.anchor);
        // A finding on code the diff no longer has is settled here; the session isn't asked about it.
        if (!was && message.anchor.outdated && message.from === "claude" && message.review && !message.resolved) {
          this.log(message, "note", "Outdated: its code is gone from the diff");
        }
        roots.set(message.id, message.anchor);
      }
    }
    for (const message of this.messages) {
      if (message.replyTo) {
        message.anchor = roots.get(message.replyTo) ?? message.anchor;
      }
    }
    this.recheck();
    this.notify("messages");
  }

  // Kept in the database as well, so a restart sends what no session has answered for.
  private queue(frame: string, ids: string[]) {
    const top = this.review.response.layers.at(-1);
    const row = this.db
      .query<{ n: number }, [string, string | null, string, string]>(
        "insert into frames (pr, stack, frame, ids) values (?, ?, ?, ?) returning n",
      )
      .get(top ? prKey(top.meta) : "", this.stack, frame, JSON.stringify(ids));
    if (!row) {
      throw new Error("the frame wasn't kept");
    }
    this.pending.push({ n: row.n, frame, ids });
  }

  private deliver(frames: string[], ids: string[]) {
    for (const frame of frames) {
      this.queue(frame, ids);
    }
    this.flush();
  }

  // Frames wait here until a session is watching the socket or holding the long-poll open. Going out isn't
  // delivery: a message is delivered once the session is heard from.
  // A last word to whatever listens, sent straight out: the server is about to stop and won't wait to hear back.
  tellSession(frame: string) {
    for (const sink of this.sessionSinks) {
      sink(frame);
    }
    const waiters = [...this.waiters];
    this.waiters.clear();
    for (const waiter of waiters) {
      waiter(frame);
    }
  }

  private flush() {
    if (this.pending.length === 0 || !this.listening) {
      this.armWake();
      return;
    }
    const batch = this.pending;
    this.pending = [];
    this.unheard.push(...batch);
    if (this.sessionSinks.size > 0) {
      for (const { frame } of batch) {
        for (const sink of this.sessionSinks) {
          sink(frame);
        }
      }
    } else {
      const waiters = [...this.waiters];
      this.waiters.clear();
      for (const waiter of waiters) {
        waiter(batch.map(p => p.frame).join("\n\n"));
      }
    }
  }

  private disarmWake() {
    clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    this.woke = false;
  }

  // Once per lapse: messages waiting with nothing listening for wakeMs.
  private armWake() {
    const { wake, wakeMs = 30_000 } = this.options;
    if (!wake || this.pending.length === 0 || this.listening || this.woke || this.wakeTimer) {
      return;
    }
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      if (this.pending.length > 0 && !this.listening) {
        this.woke = true;
        wake(this.pending.length, scopeOf(this.review));
      }
    }, wakeMs);
    this.wakeTimer.unref?.();
  }

  notify(type: Push["type"], layer?: number) {
    if (type === "messages") {
      this.save();
    }
    for (const sink of this.pageSinks) {
      sink(layer === undefined ? { type } : { type, layer });
    }
  }

  // Whether a page has its socket open; the CI poller only runs while one does.
  get watching() {
    return this.pageSinks.size > 0;
  }

  // A frame that isn't a message, such as a CI change the page asked the session to hear about.
  tell(frame: string) {
    this.deliver([frame], []);
  }

  // The PR a new thread is kept under: the layer it names, or the top of the review when it is about no one layer.
  private prOf(anchor: Message["anchor"]) {
    const { layers } = this.review.response;
    const named = "layer" in anchor && anchor.layer !== undefined ? this.review.layer(anchor.layer) : undefined;
    const layer = named ?? layers.at(-1);
    return layer ? prKey(layer.meta) : "";
  }

  // The database numbers a message as it goes in, so ids never repeat across reviews. A reply is kept with its thread.
  private insert(fields: Omit<Message, "id">, thread?: Message): Message {
    const body = JSON.stringify(fields);
    const row = thread
      ? this.db
          .query<{ n: number }, [string, number]>(
            "insert into messages (pr, stack, body) select pr, stack, ? from messages where n = ? returning n",
          )
          .get(body, Number(thread.id.slice(1)))
      : this.db
          .query<{ n: number }, [string, string | null, string]>("insert into messages (pr, stack, body) values (?, ?, ?) returning n")
          .get(this.prOf(fields.anchor), this.stack, body);
    if (!row) {
      throw new Error("the message wasn't kept");
    }
    const message = { ...fields, id: `m${row.n}` };
    this.messages.push(message);
    return message;
  }

  private save() {
    const update = this.db.query("update messages set body = ? where n = ?");
    const remove = this.db.query("delete from messages where n = ?");
    const now = new Map(this.messages.map(message => [message.id, JSON.stringify(message)]));
    this.db.transaction(() => {
      for (const [id, body] of now) {
        if (this.written.get(id) !== body) {
          update.run(body, Number(id.slice(1)));
          this.written.set(id, body);
        }
      }
      for (const id of [...this.written.keys()].filter(id => !now.has(id))) {
        remove.run(Number(id.slice(1)));
        this.written.delete(id);
      }
    })();
  }

  // Threads from earlier runs about this review's PRs or its stack, found again in what is loaded now.
  private restore() {
    const prs = JSON.stringify(this.review.response.layers.map(layer => prKey(layer.meta)));
    this.messages = this.db
      .query<{ n: number; body: string }, [string, string | null]>(
        "select n, body from messages where pr in (select value from json_each(?)) or stack = ? order by n",
      )
      .all(prs, this.stack)
      .map(row => ({ ...(JSON.parse(row.body) as Message), id: `m${row.n}` }));
    // The quiz is gone, so its requests, questions, replies to them and unsent frames kept from before are left unread.
    const quiz = new Set<string>();
    for (const m of this.messages) {
      if ("quiz" in m || (m.replyTo && quiz.has(m.replyTo))) {
        quiz.add(m.id);
      }
    }
    // So are notes: a draft never sent stays in the database, unread, and goes nowhere.
    this.messages = this.messages.filter(m => !quiz.has(m.id) && (m.status as string) !== "draft");
    for (const message of this.messages) {
      this.written.set(message.id, JSON.stringify(message));
    }
    // What no session answered for waits for the next one, as it did before the restart.
    this.pending = this.db
      .query<{ n: number; frame: string; ids: string }, [string, string | null]>(
        "select n, frame, ids from frames where pr in (select value from json_each(?)) or stack = ? order by n",
      )
      .all(prs, this.stack)
      .map(row => ({ n: row.n, frame: row.frame, ids: JSON.parse(row.ids) as string[] }))
      .filter(p => !p.ids.some(id => quiz.has(id)));
    this.reanchorAll();
    // A message sent before frames were kept has none; it gets one made now.
    const kept = new Set(this.pending.flatMap(p => p.ids));
    for (const ask of this.messages.filter(m => m.status === "sent" && !kept.has(m.id))) {
      for (const frame of this.framesFor(ask)) {
        this.queue(frame, [ask.id]);
      }
    }
    this.reoffer();
    // A review the server was running went with the server that ran it, unless that is another dashboard, still up, that
    // shares the database. A process id is used again in time, by this server too, so a live one only counts for as long
    // as a review can run.
    const running = ({ at, review }: Message) =>
      review?.pid !== undefined && review.pid !== process.pid && alive(review.pid) && Date.now() - Date.parse(at) < REVIEW_LIMIT_MS;
    for (const request of this.messages.filter(m => this.unfinished(m) && !running(m))) {
      this.failReview(request, `The dashboard stopped before ${reviewerName(request)} finished. Ask again to run it.`);
    }
  }
}
