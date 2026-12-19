import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { Segmented } from "src/components/ui/segmented";

const meta = {
  title: "UI/Segmented",
  component: Segmented,
  args: {
    label: "Show the changes",
    value: "guide",
    segments: [
      { value: "guide", label: "Sections" },
      { value: "diff", label: "Files" },
    ],
    onChange: () => {},
  },
  // The pill follows the pick, so the story keeps it.
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return <Segmented {...args} value={value} onChange={setValue} />;
  },
} satisfies Meta<typeof Segmented<string>>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Buttons: Story = {};

export const Tabs: Story = {
  args: {
    label: "Views",
    tabs: true,
    value: "overview",
    segments: [
      { value: "overview", label: "Overview" },
      { value: "changes", label: "Changes" },
    ],
  },
};
