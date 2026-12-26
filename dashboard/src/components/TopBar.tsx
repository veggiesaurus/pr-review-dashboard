import { useRef } from "react";
import type { Layer } from "shared/payload";

import { ClaudeButton } from "src/components/chat/ClaudePanel";
import { SubmitReview } from "src/components/chat/GithubReview";
import { RebuildButton } from "src/components/chat/RebuildButton";
import { DeviceButton } from "src/components/devices/DeviceButton";
import { KeysHelp } from "src/components/guide/Keyboard";
import { ViewMenu } from "src/components/guide/ViewMenu";
import { LostServer } from "src/components/LostServer";
import { Prose } from "src/components/links/Prose";
import { ReadyPill } from "src/components/ready/ReadyChips";
import { ShutdownButton } from "src/components/ShutdownButton";
import { LayerNav } from "src/components/stack/LayerNav";
import { ThemeButton } from "src/components/ThemeButton";
import { Segmented } from "src/components/ui/segmented";
import { useLayer, useReview } from "src/queries/review.query";
import { progressFiles, useReviewedCount } from "src/store/ticks.store";
import { useViewStore } from "src/store/view.store";
import type { Tab } from "src/utils/anchors";

function Progress({ layer }: { layer: Layer }) {
  const files = progressFiles(layer);
  const done = useReviewedCount(files);
  if (!files.length) {
    return null;
  }
  return (
    <span className="shrink-0 whitespace-nowrap text-muted-foreground text-sm max-xl:hidden" title="Files reviewed">
      {done} of {files.length} files
    </span>
  );
}

// The outline and the Claude panel stick under the bar, so they start lower while it carries a notice.
function makeRoom(notice: HTMLElement | null) {
  if (!notice) {
    return;
  }
  const { style } = document.documentElement;
  const watch = new ResizeObserver(() => style.setProperty("--bar", `calc(3rem + ${notice.offsetHeight}px)`));
  watch.observe(notice);
  return () => {
    watch.disconnect();
    style.removeProperty("--bar");
  };
}

export function PageActions() {
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <DeviceButton />
      <RebuildButton />
      {/* A small touch screen gives its room to the rest; ? still opens the keys. */}
      <span className="max-[860px]:pointer-coarse:hidden">
        <KeysHelp />
      </span>
      <ThemeButton />
      <ShutdownButton />
    </span>
  );
}

// The page's one bar, always in view: which PR, its title cut to fit, where you are, what wants a look and how far
// through you are. The PR's other facts are on the Overview.
export function TopBar({ layer }: { layer: number }) {
  const shown = useLayer(layer);
  const stacked = Boolean(useReview().data?.stack);
  const tab = useViewStore(state => state.tab);
  const setTab = useViewStore(state => state.setTab);
  // Changes opens by section or by file, whichever was last used.
  const changes = useRef<Tab>("guide");
  if (tab !== "overview") {
    changes.current = tab;
  }
  if (!shown) {
    return null;
  }
  const { meta } = shown;
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
      <div className="flex h-12 items-center gap-3 px-4 min-[80rem]:px-6">
        {stacked ? (
          <LayerNav />
        ) : meta.url?.startsWith("https://") ? (
          <a
            href={meta.url}
            target="_blank"
            rel="noreferrer"
            title={`${meta.repo}#${meta.number}`}
            className="shrink-0 font-mono text-muted-foreground text-xs hover:text-foreground hover:underline"
          >
            #{meta.number}
          </a>
        ) : null}
        {!stacked && (
          <h1 className="min-w-24 flex-1 truncate font-serif text-base max-[860px]:min-w-0 max-[700px]:sr-only" title={meta.title}>
            <Prose text={meta.title || "Untitled review"} layer={layer} />
          </h1>
        )}
        {stacked && (
          <>
            <h1 className="sr-only">{meta.title}</h1>
            <span className="flex-1" />
          </>
        )}
        <Segmented
          tabs
          label="Views"
          className="max-[700px]:ml-auto"
          value={tab === "overview" ? "overview" : "changes"}
          onChange={value => setTab(value === "overview" ? "overview" : changes.current)}
          segments={[
            { value: "overview", label: "Overview", title: "Overview (1)" },
            { value: "changes", label: "Changes", title: "Changes (2 by section, 3 by file)" },
          ]}
        />
        <ReadyPill layer={layer} icon />
        <Progress layer={shown} />
        {tab !== "overview" && (
          <span className="flex shrink-0 items-center gap-3 max-xl:hidden">
            <ViewMenu layer={layer} />
          </span>
        )}
        <SubmitReview layer={layer} />
        <ClaudeButton />
        <PageActions />
      </div>
      <LostServer ref={makeRoom} className="border-t px-4 py-1.5 min-[80rem]:px-6" />
    </header>
  );
}
