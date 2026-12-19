// Serves the built Storybook (storybook-static/) on 127.0.0.1:6007 for the stories check.
import { join, normalize } from "node:path";

const root = join(import.meta.dirname, "..", "storybook-static");
Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 6007),
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)).replace(/^(\.\.[/\\])+/, "");
    const file = Bun.file(join(root, path.endsWith("/") ? `${path}index.html` : path));
    return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
  },
});
