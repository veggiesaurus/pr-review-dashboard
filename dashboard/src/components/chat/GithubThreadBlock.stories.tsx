import type { Meta, StoryObj } from "@storybook/react-vite";
import type { GithubThread } from "shared/comments";

import { GithubThreadBlock } from "src/components/chat/ThreadBlock";
import { data, serve } from "../../../.storybook/api";

type Comments = { threads: GithubThread[]; canPost: boolean };
const comments = data["layers/128/comments"] as Comments;
const thread = (id: string) => comments.threads.find(t => t.id === id) as GithubThread;
const view = (id: string, where?: string) => ({ kind: "github" as const, root: { id }, layer: 128, thread: thread(id), where });

// A review thread already on the pull request, as it shows under its line.
const meta = {
  title: "Changes/GithubThreadBlock",
  component: GithubThreadBlock,
  decorators: [
    Story => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GithubThreadBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { view: view("T_1") } };

export const Resolved: Story = { args: { view: view("T_2") } };

export const OnTheFile: Story = { args: { view: view("T_3") } };

export const Outdated: Story = { args: { view: view("T_4", "on an earlier version of line 9") } };

// A comment waiting in the owner's own review: it can be reworded or deleted, and nobody can answer it yet.
const waiting: GithubThread = {
  ...thread("T_1"),
  id: "T_9",
  comments: thread("T_1")
    .comments.slice(1, 2)
    .map(comment => ({ ...comment, id: "C_9", pending: true, reactions: [] })),
};
export const InYourReview: Story = {
  args: { view: { kind: "github", root: { id: "T_9" }, layer: 128, thread: waiting } },
  beforeEach: serve({ "layers/128/comments": { ...comments, threads: [waiting], review: { count: 1, body: "" }, ownPr: true } }),
};

// Started with --no-github-comments: Reply only goes to Claude, and there is nothing to resolve or react with.
export const ReadOnly: Story = {
  args: { view: view("T_1") },
  beforeEach: serve({ "layers/128/comments": { ...comments, canPost: false } }),
};
