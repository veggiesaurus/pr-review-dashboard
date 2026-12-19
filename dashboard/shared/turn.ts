import type { Message } from "./messages";

// Who a thread waits on: Claude, the user, or nobody.
export type Turn = "claude" | "you" | null;

// Claude owes an answer while the user spoke to it last or it says it is working, and its question waits on the
// user, even one asked while it worked. A post left from an older shared review changes neither.
export function turnOf(root: Message, replies: Message[]): Turn {
  if (root.archived || root.resolved) {
    return null;
  }
  const said = [root, ...replies].findLast(m => m.kind !== "post");
  if (!said) {
    return null;
  }
  if (said.from === "user") {
    return "claude";
  }
  if (said.ask?.length) {
    return "you";
  }
  return root.state === "working" ? "claude" : null;
}

// A thread of the user's nobody has settled and nothing is in hand for: Claude spoke last on it.
export const leftOpen = (root: Message, replies: Message[]) =>
  root.from === "user" &&
  !root.review &&
  root.state === "open" &&
  !root.archived &&
  replies.findLast(m => m.kind !== "post")?.from === "claude";
