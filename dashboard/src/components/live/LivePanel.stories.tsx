import type { Meta, StoryObj } from "@storybook/react-vite";
import type { GithubLive } from "shared/live";

import { LivePanel } from "src/components/live/LivePanel";
import { data, failing, pending, serve } from "../../../.storybook/api";

const live = data["layers/128/github"] as GithubLive;
const withLive = (change: (live: GithubLive) => GithubLive) => serve({ "layers/128/github": change(structuredClone(live)) });

// The Overview's "Live from GitHub and Linear" column, for acme/blog#128.
const meta = {
  title: "Overview/LivePanel",
  component: LivePanel,
  args: { layer: 128 },
  decorators: [
    Story => (
      <div className="max-w-[22rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof LivePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Blocked: Story = {};

export const AllPassed: Story = {
  beforeEach: withLive(l => ({
    ...l,
    pr: l.pr && { ...l.pr, reviewDecision: "APPROVED", mergeState: "CLEAN" },
    checks: l.checks
      .filter(c => c.bucket !== "expected")
      .map(c => (c.bucket === "skipping" ? c : { ...c, bucket: "pass", state: "SUCCESS", completedAt: c.completedAt ?? c.startedAt })),
  })),
};

export const Draft: Story = { beforeEach: withLive(l => ({ ...l, pr: l.pr && { ...l.pr, isDraft: true, mergeState: "DRAFT" } })) };

export const Merged: Story = {
  beforeEach: withLive(l => ({ ...l, pr: l.pr && { ...l.pr, state: "MERGED", reviewDecision: "APPROVED", mergeState: "UNKNOWN" } })),
};

export const Conflicting: Story = {
  beforeEach: withLive(l => ({ ...l, pr: l.pr && { ...l.pr, mergeable: "CONFLICTING", mergeState: "DIRTY" } })),
};

export const NoChecks: Story = { beforeEach: withLive(l => ({ ...l, checks: [] })) };

export const Loading: Story = { beforeEach: serve({ "layers/128/github": pending }) };

export const GithubUnreachable: Story = {
  tags: ["http-errors"],
  beforeEach: serve({ "layers/128/github": failing(502, "error connecting to api.github.com") }),
};
