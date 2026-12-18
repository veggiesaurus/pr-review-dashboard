import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";

import type { Person } from "../shared/messages";
import type { Review } from "./review";

// The page in the user's browser, or the Claude session with its bearer token.
export type Who = "owner" | "session";
export type Env = { Variables: { who: Who; author: Person | null } };

// The error names the first caller allowed, so the session refused a page route reads "only the owner may do this".
export const only = (...allowed: Who[]) =>
  createMiddleware<Env>(async (c, next) => {
    if (!allowed.includes(c.get("who"))) {
      return c.json({ error: `only the ${allowed[0]} may do this` }, 403);
    }
    await next();
  });

export const small = bodyLimit({ maxSize: 64 * 1024 });

// The :layer of a route: a layer of this review, by its id.
export const findLayer = (review: Review, param: string) => (/^\d{1,9}$/.test(param) ? review.layer(Number(param)) : undefined);
