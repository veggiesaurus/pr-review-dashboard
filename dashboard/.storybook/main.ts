import type { StorybookConfig } from "@storybook/react-vite";

// The components with the page's own Vite config (Tailwind, the src/ and shared/ aliases), and the server mocked by
// MSW from what the page read off a real server in the e2e harness (see api.ts).
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(ts|tsx)"],
  addons: ["@storybook/addon-themes", "@storybook/addon-a11y", "msw-storybook-addon"],
  framework: { name: "@storybook/react-vite", options: {} },
  staticDirs: ["./public"],
  core: { disableTelemetry: true },
};

export default config;
