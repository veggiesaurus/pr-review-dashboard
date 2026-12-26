// The dashboard's API as the stories see it: every GET answers from data/rich.json, which `bun run stories:capture`
// records from a real server on the e2e fixture (acme/blog#128 behind the fake gh), and every write is accepted. A story
// changes what a route answers with `beforeEach: serve({ "layers/128/github": … })`.
import type { StoryContext } from "@storybook/react-vite";
import { HttpResponse, http, ws } from "msw";

import captured from "./data/rich.json";

export type Routes = Record<string, unknown>;

export const data = captured as Routes;

// Routes the capture doesn't reach answer with these.
const FALLBACK: Routes = {
  skills: [],
  reviewers: { gemini: true, both: true, running: [] },
  "layers/128/usages": { matches: [], more: false, error: null },
  "layers/128/issues": [],
};

// A profile picture for any login: its initial on a colour picked from the login, as the page's own avatars are drawn
// from GitHub's pictures, which the stories don't fetch.
function avatar(login: string) {
  const hue = [...login].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="hsl(${hue} 45% 55%)"/><text x="16" y="21" font-family="sans-serif" font-size="15" fill="white" text-anchor="middle">${login[0]?.toUpperCase() ?? "?"}</text></svg>`;
  return new HttpResponse(svg, { headers: { "content-type": "image/svg+xml" } });
}

// A route set to this answers with that status and an error, as the server does when gh fails.
export const failing = (status: number, error: string) => ({ __failing: { status, error } });
// A route set to this never answers, for a loading state.
export const pending = { __pending: true };

export function api(overrides: Routes = {}) {
  const routes = { ...FALLBACK, ...data, ...overrides };
  return [
    http.get(/\/api\/.*\/avatar\/([^/?]+)/, ({ request }) => avatar(decodeURIComponent(request.url.match(/avatar\/([^/?]+)/)?.[1] ?? ""))),
    http.get("/api/*", async ({ request }) => {
      const url = new URL(request.url);
      const key = `${url.pathname.replace(/^\/api\//, "")}${url.search}`;
      const value = key in routes ? routes[key] : routes[url.pathname.replace(/^\/api\//, "")];
      if (value === undefined) {
        console.error(`the stories' data has no ${key}: add it to FALLBACK in .storybook/api.ts, or capture again`);
        return HttpResponse.json({ error: `${key} isn't in the stories' data` }, { status: 404 });
      }
      if (value && typeof value === "object" && "__pending" in value) {
        return new Promise<never>(() => {});
      }
      if (value && typeof value === "object" && "__failing" in value) {
        const { status, error } = (value as ReturnType<typeof failing>).__failing;
        return HttpResponse.json({ error }, { status });
      }
      return HttpResponse.json(value);
    }),
    http.post("/api/*", () => HttpResponse.json({ ok: true })),
    // The page's live socket connects and hears nothing.
    ws.link(/\/api\/ws/).addEventListener("connection", () => {}),
  ];
}

// A story's beforeEach that answers these routes its own way; the rest answer as everywhere else.
export const serve =
  (overrides: Routes) =>
  ({ msw }: StoryContext) => {
    msw.use(...api(overrides));
  };
