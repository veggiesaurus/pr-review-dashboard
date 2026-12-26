import type { Meta, StoryObj } from "@storybook/react-vite";

import { App } from "src/App";
import { useViewStore } from "src/store/view.store";
import { failing, serve } from "../.storybook/api";

// The whole page on acme/blog#128, as the e2e harness serves it, with each view opened from its hash.
const meta = {
  title: "Page",
  component: App,
  parameters: { layout: "fullscreen" },
  beforeEach: ({ parameters }) => {
    const hash = (parameters as { hash?: string }).hash ?? "#128/overview";
    history.replaceState(null, "", hash);
    useViewStore.setState({ layer: null });
  },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Overview: Story = {};

export const ChangesBySection: Story = { parameters: { hash: "#128/guide" } };

export const ChangesByFile: Story = { parameters: { hash: "#128/diff" } };

export const Dark: Story = { globals: { theme: "dark" } };

export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };

// gh can't reach GitHub: the live panel and the review threads say so, and the rest of the page is there.
export const GithubUnreachable: Story = {
  tags: ["http-errors"],
  beforeEach: serve({
    "layers/128/github": failing(502, "error connecting to api.github.com"),
    "layers/128/comments": failing(502, "error connecting to api.github.com"),
  }),
};
