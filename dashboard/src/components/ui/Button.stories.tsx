import type { Meta, StoryObj } from "@storybook/react-vite";
import { Check, Reply } from "lucide-react";

import { Button } from "src/components/ui/button";

const meta = {
  title: "UI/Button",
  component: Button,
  args: { children: "Post to GitHub" },
  argTypes: {
    variant: { control: "select", options: ["default", "outline", "ghost"] },
    size: { control: "select", options: ["default", "sm", "icon"] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Button>Send to Claude</Button>
      <Button variant="outline" size="sm">
        <Reply />
        Reply
      </Button>
      <Button variant="ghost" size="sm">
        <Check />
        Resolve
      </Button>
      <Button variant="outline" disabled>
        Posting…
      </Button>
      <Button size="icon" variant="ghost" aria-label="Resolve">
        <Check />
      </Button>
    </div>
  ),
};
