import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge } from "src/components/ui/badge";

const meta = {
  title: "UI/Badge",
  component: Badge,
  args: { children: "Changes requested" },
  argTypes: { tone: { control: "select", options: ["neutral", "outline", "primary", "success", "warning", "danger"] } },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Neutral: Story = {};

export const Tones: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Badge>neutral</Badge>
      <Badge tone="outline">Outdated</Badge>
      <Badge tone="primary">Merged</Badge>
      <Badge tone="success">Resolved</Badge>
      <Badge tone="warning">Review required</Badge>
      <Badge tone="danger">Changes requested</Badge>
    </div>
  ),
};
