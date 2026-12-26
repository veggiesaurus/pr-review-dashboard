import { ChevronLeft, ChevronRight, FileSearch } from "lucide-react";
import { type ReactNode, type TouchEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Layer } from "shared/payload";

import { ClaudePanel, PermissionBar, useClaudeStatus } from "src/components/chat/ClaudePanel";
import { useChatStore } from "src/components/chat/chat.store";
import { SubmitReview } from "src/components/chat/GithubReview";
import { RebuildButton } from "src/components/chat/RebuildButton";
import { useThreads } from "src/components/chat/useThreads";
import { DeviceButton } from "src/components/devices/DeviceButton";
import { FileCard } from "src/components/diff/FileCard";
import { FileList } from "src/components/guide/DiffTab";
import { diagramHomes, SectionText } from "src/components/guide/Guide";
import { FilterNote, ViewMenu } from "src/components/guide/ViewMenu";
import { lineCounts, pad2, type ShownSection, shownSections, splitPath } from "src/components/guide/visible";
import { LostServer } from "src/components/LostServer";
import { Overview } from "src/components/overview/Overview";
import { forgetScroll, restoreScroll, useKeptScroll } from "src/components/phone/keptScroll";
import { ReadyPill } from "src/components/ready/ReadyChips";
import { ShutdownButton } from "src/components/ShutdownButton";
import { LayerNav } from "src/components/stack/LayerNav";
import { ThemeButton } from "src/components/ThemeButton";
import { Button } from "src/components/ui/button";
import { DiagramCard } from "src/components/visualize/DiagramCard";
import { useLayer, useReview } from "src/queries/review.query";
import { useSetTicks, useTicks } from "src/queries/ticks.query";
import { sectionTickKeys, tickKey } from "src/store/ticks.store";
import { useViewStore } from "src/store/view.store";
import { anchorKey, formatHash, parseTarget, sectionElementId } from "src/utils/anchors";
import { cn } from "src/utils/cn";
import { indexLayer } from "src/utils/payload";

const TOUCH = "min-h-11";
// On its side a phone has no height to spare, so there the header scrolls away.
const HEADER = "sticky top-0 [@media(max-height:500px)]:static";
const UNDER_HEADER = "top-[49px] [@media(max-height:500px)]:top-0";

// Which of the shown sections the address points into, and which of its files fills the screen: a section by number
// shows none, and a file, hunk or line opens the file that holds it. With nothing to point at, the first section.
function placeOf(layer: Layer, sections: ShownSection[], anchor: string | null): { step: number; file: number | null } {
  const target = anchor ? parseTarget(anchor) : null;
  if (!target?.file) {
    return {
      step: Math.max(
        0,
        sections.findIndex(section => section.index === target?.section),
      ),
      file: null,
    };
  }
  // A file can be split across sections, so a line goes by the hunk that holds it.
  const side = target.line?.startsWith("L") ? 1 : 2;
  const hunk =
    target.hunk ??
    indexLayer(layer)
      .files.get(target.file)
      ?.hunks.find(({ lines }) => target.line && lines.some(line => line[side] === Number(target.line?.slice(1))))?.id;
  const find = (holds: (part: ShownSection["parts"][number]) => boolean) => {
    const step = sections.findIndex(section => section.parts.some(holds));
    return step < 0 ? null : { step, file: sections[step]?.parts.findIndex(holds) ?? null };
  };
  return (hunk && find(part => part.hunks.includes(hunk))) || find(part => part.id === target.file) || { step: 0, file: null };
}

// Whether a touch began on something that scrolls sideways itself (a wide diagram, the readers' switch), which keeps
// the swipe rather than giving it to the section.
function scrollsSideways(target: EventTarget | null) {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowX;
    if ((overflow === "auto" || overflow === "scroll") && el.scrollWidth > el.clientWidth) {
      return true;
    }
  }
  return false;
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The space between a section and the one beside it while they slide.
const GAP = "2rem";

// A sideways drag moves the track of sections like a carousel's: the current one and, beside it, the one the drag is
// heading for. Let go past a third of the screen, or with a flick, and it settles on that one; otherwise it springs
// back. With nothing that way it drags stiffly. onPeek says when the neighbours are wanted beside it.
function useCarousel(canGo: (by: 1 | -1) => boolean, onGo: (by: 1 | -1) => void, onPeek: (on: boolean) => void) {
  const track = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; at: number; axis: "x" | "y" | null } | null>(null);
  const place = (x: string, animate: boolean) => {
    const el = track.current;
    if (el) {
      el.style.transition = animate && !still() ? "transform var(--motion-base) var(--motion-ease)" : "none";
      el.style.transform = x === "0" ? "" : `translateX(${x})`;
    }
  };
  const settle = () => {
    place("0", true);
    window.setTimeout(() => onPeek(false), still() ? 0 : 200);
  };
  const handlers = {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches[0];
      start.current =
        touch && event.touches.length === 1 && !scrollsSideways(event.target)
          ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp, axis: null }
          : null;
    },
    onTouchMove: (event: TouchEvent) => {
      const from = start.current;
      const touch = event.touches[0];
      if (!from || !touch) {
        return;
      }
      const dx = touch.clientX - from.x;
      const dy = touch.clientY - from.y;
      // The first few pixels decide whether this is a swipe or a scroll down the page.
      if (from.axis === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        from.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        if (from.axis === "x") {
          onPeek(true);
        }
      }
      if (from.axis === "x") {
        place(`${canGo(dx < 0 ? 1 : -1) ? dx : dx / 3}px`, false);
      }
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current;
      const touch = event.changedTouches[0];
      start.current = null;
      if (!from || !touch || from.axis !== "x") {
        return;
      }
      const dx = touch.clientX - from.x;
      const by = dx < 0 ? 1 : -1;
      const flick = Math.abs(dx) > 40 && Math.abs(dx) / Math.max(1, event.timeStamp - from.at) > 0.5;
      if (canGo(by) && (Math.abs(dx) > window.innerWidth / 3 || flick)) {
        place(by === 1 ? `calc(-100% - ${GAP})` : `calc(100% + ${GAP})`, true);
        window.setTimeout(
          () => {
            // The neighbour now in view becomes the section, where it already is.
            place("0", false);
            onGo(by);
          },
          still() ? 0 : 200,
        );
      } else {
        settle();
      }
    },
    onTouchCancel: () => {
      start.current = null;
      settle();
    },
  };
  return { track, handlers };
}

// One file's card on the whole screen, with the way back to its section and on to the next file.
function FileScreen({
  layer,
  title,
  part,
  section,
  onBack,
  onNext,
}: {
  layer: number;
  title: string;
  part: { id: string; hunks: string[] };
  section: number;
  onBack: () => void;
  onNext: (() => void) | null;
}) {
  const shown = useLayer(layer);
  const setTicks = useSetTicks();
  if (!shown) {
    return null;
  }
  const key = tickKey(shown, part.id, part.hunks);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-3 pb-4">
      {/* Stays in view, since a long file scrolls its own name away. */}
      <div className={cn("sticky z-20 -mx-4 -mt-3 flex items-center gap-2 border-b bg-background pr-4", UNDER_HEADER)}>
        <Button variant="ghost" className={TOUCH} onClick={onBack}>
          <ChevronLeft />
          {title}
        </Button>
        <span className="ml-auto min-w-0 truncate font-medium text-sm">
          {splitPath(indexLayer(shown).files.get(part.id)?.path ?? part.id).name}
        </span>
      </div>
      <FileCard layer={layer} file={part.id} hunkIds={part.hunks} section={section} />
      <Button
        className={cn("w-full", TOUCH)}
        onClick={() => {
          setTicks([key], true);
          (onNext ?? onBack)();
        }}
      >
        {onNext ? "Reviewed, next file" : "Reviewed, back to the section"}
      </Button>
    </div>
  );
}

// What a phone shows of one section: its title and text, the diagrams that begin there, its files as rows that each
// open one, and the button that marks it reviewed. A neighbour drawn beside it during a drag has no actions.
function SectionPane({
  layer,
  part,
  count,
  diagrams,
  last,
  onOpen,
  onDone,
}: {
  layer: number;
  part: ShownSection;
  count: number;
  diagrams: number[];
  last: boolean;
  onOpen?: (file: number) => void;
  onDone?: () => void;
}) {
  const shown = useLayer(layer);
  const ticked = useTicks();
  if (!shown) {
    return null;
  }
  const reviewed = sectionTickKeys(shown, part.index).every(ticked);
  // Each section is a screen of its own, and its first diagram with parts to explore says how.
  const first = diagrams.find(index => shown.diagrams[index]?.model);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">
      <h2 className="text-balance font-serif text-xl leading-tight">{part.section.title}</h2>
      <SectionText layer={layer} shown={part} count={count} files={false} />
      {diagrams.map(index => (
        <DiagramCard key={index} layer={layer} index={index} hint={index === first} />
      ))}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-label="Open a file">
        {part.parts.map((file, index) => {
          const reviewed = ticked(tickKey(shown, file.id, file.hunks));
          const found = indexLayer(shown).files.get(file.id);
          const { name, dir } = splitPath(found?.path ?? file.id);
          const { add, del } = found ? lineCounts(found, file.hunks) : { add: 0, del: 0 };
          return (
            <li key={file.id}>
              <button
                type="button"
                onClick={() => onOpen?.(index)}
                className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md border bg-card px-3 text-left text-sm"
              >
                <span className={cn("min-w-0 flex-1 truncate", reviewed && "text-muted-foreground")}>
                  {reviewed && <span className="text-success">✓ </span>}
                  <span className="font-medium">{name}</span>
                  {dir && <span className="ml-1.5 text-muted-foreground text-xs">{dir}</span>}
                </span>
                <span className="shrink-0 font-mono text-xs">
                  {add > 0 && <span className="text-success">+{add}</span>} {del > 0 && <span className="text-danger">−{del}</span>}
                </span>
                <ChevronRight className="size-4 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
      <Button variant={reviewed ? "outline" : "default"} className={cn("w-full", TOUCH)} onClick={onDone}>
        {reviewed ? (last ? "Back to the Overview" : "On to the next section") : last ? "Mark reviewed" : "Mark reviewed, next section"}
      </Button>
    </div>
  );
}

// Which part of the change to show, what that leaves, and the way to any file by name.
function PhoneControls({ layer }: { layer: number }) {
  const setJump = useViewStore(state => state.setJump);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex items-center gap-3">
        <ViewMenu layer={layer} />
        <Button variant="outline" size="icon" className="ml-auto" aria-label="Go to a file" onClick={() => setJump("file")}>
          <FileSearch />
        </Button>
      </div>
      <FilterNote layer={layer} />
    </div>
  );
}

// The Changes view on a phone: one section at a time, its explanation and its files as rows that each open a file
// on the whole screen.
function PhoneChanges({ layer }: { layer: number }) {
  const shown = useLayer(layer);
  const show = useViewStore(state => state.show);
  const formatting = useViewStore(state => state.formatting);
  const anchor = useViewStore(state => state.anchor);
  const setAnchor = useViewStore(state => state.setAnchor);
  const ticked = useTicks();
  const setTicks = useSetTicks();
  const sections = useMemo(() => (shown ? shownSections(shown, show, formatting) : []), [shown, show, formatting]);
  const homes = useMemo(() => diagramHomes(shown?.diagrams ?? [], sections), [shown, sections]);
  const tab = useViewStore(state => state.tab);
  const setTab = useViewStore(state => state.setTab);
  // The address says which section or file this is, so the browser's Back goes from a file to its section.
  const { step, file } = useMemo(() => (shown ? placeOf(shown, sections, anchor) : { step: 0, file: null }), [shown, sections, anchor]);
  const placeName = (to: string | null) => formatHash(layer, tab, to ?? `s${(sections[0]?.index ?? 0) + 1}`);
  const place = placeName(anchor);
  useKeptScroll(place);
  const open = (to: string) => {
    forgetScroll(placeName(to));
    setAnchor(to);
  };
  // Whether the neighbours are drawn beside the section, and how far down to draw them so that their tops show
  // where the reader is looking when the section has been scrolled.
  const [peek, setPeek] = useState<number | null>(null);
  // How far the page scrolls once a swipe has settled, so the section the reader dragged in stays where it was.
  const keep = useRef<number | null>(null);
  // The side the next section slides in from, when the arrows bring it rather than a drag.
  const enter = useRef<1 | -1 | null>(null);
  // A file or a section brought by the arrows starts at its top, and one come back to is where it was left; one dragged
  // in stays where it was dragged to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the scroll is to happen whenever these change
  useLayoutEffect(() => {
    if (keep.current === null) {
      restoreScroll(place);
    } else {
      window.scrollBy(0, keep.current);
      keep.current = null;
    }
    setPeek(null);
  }, [file, step]);
  // Hooks come before the returns below, so the swipe asks and calls whichever step is current.
  const steps = useRef<{ can: (by: 1 | -1) => boolean; move: (by: 1 | -1, dragged: boolean) => void }>({
    can: () => false,
    move: () => {},
  });
  const carousel = useCarousel(
    by => steps.current.can(by),
    by => steps.current.move(by, true),
    on => {
      const top = carousel.track.current?.getBoundingClientRect().top ?? 0;
      const header = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      setPeek(on ? Math.max(0, header - top) : null);
    },
  );
  if (!shown) {
    return null;
  }
  if (!sections.length) {
    return (
      <div className="grid gap-4 pb-4">
        <PhoneControls layer={layer} />
        {shown.sections.length ? (
          <p className="text-muted-foreground text-sm">Nothing in the guide is in this part of the change.</p>
        ) : (
          <FileList layer={layer} />
        )}
      </div>
    );
  }
  const current = sections[step];
  if (!current) {
    return null;
  }
  const count = shown.sections.filter(section => section.kind === "guide").length;
  const move = (by: 1 | -1, dragged = false) => {
    const next = sections[step + by];
    if (next) {
      enter.current = dragged ? null : by;
      keep.current = dragged ? -(peek ?? 0) : null;
      // Not a jump: a jump scrolls the section's top under the header, arrows and all.
      open(`s${next.index + 1}`);
    }
  };
  steps.current = { can: by => Boolean(sections[step + by]), move };
  const title = current.section.kind === "guide" ? `Section ${pad2(current.index + 1)}` : current.section.title;
  // A file split across sections has its own hunks in each, so the first of them names the part.
  const openFile = (index: number) => {
    const part = current.parts[index];
    if (part) {
      open(part.hunks[0] ?? part.id);
    }
  };
  if (file !== null && current.parts[file]) {
    return (
      <FileScreen
        layer={layer}
        title={title}
        part={current.parts[file]}
        section={current.index}
        onBack={() => setAnchor(`s${current.index + 1}`)}
        onNext={file + 1 < current.parts.length ? () => openFile(file + 1) : null}
      />
    );
  }
  const pane = (part: ShownSection, position: number) => (
    <SectionPane
      layer={layer}
      part={part}
      count={count}
      diagrams={homes.get(part.index) ?? []}
      last={position === sections.length - 1}
      onOpen={position === step ? openFile : undefined}
      onDone={
        position === step
          ? () => {
              const keys = sectionTickKeys(shown, current.index);
              if (position === sections.length - 1 && keys.every(ticked)) {
                setTab("overview");
                return;
              }
              setTicks(keys, true);
              move(1);
            }
          : undefined
      }
    />
  );
  const prev = sections[step - 1];
  const next = sections[step + 1];
  return (
    // The arrows and the count stay put; the sections slide beneath them, as a carousel's pages do.
    <section
      id={sectionElementId(layer, current.index)}
      data-section={current.index}
      className="grid touch-pan-y scroll-mt-16 grid-cols-[minmax(0,1fr)] content-start gap-4 pb-4"
      {...carousel.handlers}
    >
      <PhoneControls layer={layer} />
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label="Previous section"
          disabled={step === 0}
          onClick={() => move(-1)}
        >
          <ChevronLeft />
        </Button>
        <div className="grid flex-1 justify-items-center gap-1">
          <span className="relative flex gap-1" aria-hidden>
            {sections.map(section => (
              <span
                key={section.index}
                className={cn("h-1 w-6 rounded-full", sectionTickKeys(shown, section.index).every(ticked) ? "bg-primary/40" : "bg-muted")}
              />
            ))}
            {/* The one marker for where you are, sliding along the dots. */}
            <span
              className="absolute top-0 left-0 h-1 w-6 rounded-full bg-primary transition-[translate] duration-(--motion-base) ease-(--motion-ease)"
              style={{ translate: `calc(${step} * 1.75rem) 0` }}
            />
          </span>
          <span className="text-muted-foreground text-xs">
            Section {step + 1} of {sections.length}
          </span>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label="Next section"
          disabled={step === sections.length - 1}
          onClick={() => move(1)}
        >
          <ChevronRight />
        </Button>
      </div>
      <div ref={carousel.track} className="relative">
        {peek !== null && prev && (
          <div inert className="absolute w-full" style={{ top: peek, right: `calc(100% + ${GAP})` }}>
            {pane(prev, step - 1)}
          </div>
        )}
        <div key={current.index} className={cn(enter.current === 1 && "motion-slide-next", enter.current === -1 && "motion-slide-prev")}>
          {pane(current, step)}
        </div>
        {peek !== null && next && (
          <div inert className="absolute w-full" style={{ top: peek, left: `calc(100% + ${GAP})` }}>
            {pane(next, step + 1)}
          </div>
        )}
      </div>
    </section>
  );
}

// Claude covers the page without changing the address, so it gets an entry of its own for Back to leave it by.
function useClaudeHistory() {
  const chatOpen = useChatStore(state => state.chatOpen);
  const setChatOpen = useChatStore(state => state.setChatOpen);
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      // A reload on Claude stays there.
      if (history.state?.claude) {
        setChatOpen(true);
      }
    } else if (Boolean(history.state?.claude) !== chatOpen) {
      history.pushState({ visited: true, claude: chatOpen }, "", location.hash);
    }
  }, [chatOpen, setChatOpen]);
  useEffect(() => {
    const follow = () => setChatOpen(Boolean(history.state?.claude));
    // Each place is put back where it was left, which the browser's own try at it would undo.
    history.scrollRestoration = "manual";
    window.addEventListener("popstate", follow);
    return () => {
      history.scrollRestoration = "auto";
      window.removeEventListener("popstate", follow);
    };
  }, [setChatOpen]);
}

function Place({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-current={on ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "min-h-12 flex-1 cursor-pointer text-sm",
        on ? "font-medium text-foreground shadow-[inset_0_2px_0_var(--primary)]" : "text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}

// The page on a phone: the title and a menu at the top, one place at a time, and the places along the bottom where a
// thumb reaches them.
export function PhoneShell({ layer }: { layer: number }) {
  const shown = useLayer(layer);
  const stacked = Boolean(useReview().data?.stack);
  const tab = useViewStore(state => state.tab);
  const setTab = useViewStore(state => state.setTab);
  const { chatOpen, focus, setChatOpen, openChat } = useChatStore();
  const anchor = useViewStore(state => state.anchor);
  useClaudeHistory();
  const { prompting, permissions } = useClaudeStatus(useChatStore(state => state.connected));
  const place = chatOpen ? "claude" : tab === "overview" ? "overview" : "changes";
  // Where the reader was in the changes, for coming back to them from the Overview.
  const changes = useRef({ layer, tab: "guide" as typeof tab, anchor: null as string | null });
  if (tab !== "overview") {
    changes.current = { layer, tab, anchor };
  }
  const about = focus === null ? "" : focus.kind === "thread" ? focus.id : anchorKey(focus.anchor);
  // PhoneChanges keeps its own, by section and file.
  const name = place === "changes" ? null : place === "claude" ? `claude/${about}` : formatHash(layer, "overview");
  useKeptScroll(name);
  useLayoutEffect(() => {
    if (name !== null) {
      restoreScroll(name);
    }
  }, [name]);
  const { threads, yours } = useThreads();
  if (!shown) {
    return null;
  }
  const open = threads.filter(t => !t.root.resolved).length;
  return (
    <div className="flex min-h-dvh flex-col">
      {/* The title would only ever show cut short here, and the Overview leads with it in full. */}
      <header className={cn("z-30 flex items-center gap-0.5 border-b bg-background/95 py-0.5 pr-2 pl-4 backdrop-blur", HEADER)}>
        {stacked ? (
          // The picker takes what the icons leave, so a long title is cut short rather than squeezing them.
          <div className="flex min-w-0 flex-1">
            <LayerNav />
          </div>
        ) : (
          <h1 className="min-w-0 flex-1">
            {shown.meta.number ? <span className="font-mono text-muted-foreground text-xs">#{shown.meta.number}</span> : null}
            <span className="sr-only"> {shown.meta.title}</span>
          </h1>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <SubmitReview layer={layer} short />
          <ReadyPill layer={layer} icon />
          <DeviceButton />
          <RebuildButton />
          <ThemeButton />
          <ShutdownButton />
        </div>
      </header>
      <main className="min-w-0 flex-1 overflow-x-clip px-4 pt-3">
        {place === "claude" ? <ClaudePanel page /> : place === "overview" ? <Overview layer={layer} /> : <PhoneChanges layer={layer} />}
      </main>
      <div className="sticky bottom-0 z-30">
        <LostServer className="border-t px-4 py-2" />
        {/* The session is stopped until this is answered, and the Claude place is the only other one that says so. */}
        {prompting && permissions && place !== "claude" && (
          <div className="border-t bg-card px-4 py-2">
            <PermissionBar key={permissions.prompts[0]?.id} info={permissions} />
          </div>
        )}
        <nav aria-label="Places" className="flex border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          <Place
            on={place === "overview"}
            onClick={() => {
              setChatOpen(false);
              setTab("overview");
            }}
          >
            Overview
          </Place>
          <Place
            on={place === "changes"}
            onClick={() => {
              setChatOpen(false);
              if (tab === "overview") {
                useViewStore.setState(changes.current.layer === layer ? changes.current : { tab: "guide", anchor: null });
              }
            }}
          >
            Changes
          </Place>
          <Place on={place === "claude"} onClick={openChat}>
            Claude{open ? ` (${open})` : ""}
            {yours.length > 0 && <span className="ml-1 inline-block size-2 rounded-full bg-primary" />}
          </Place>
        </nav>
      </div>
    </div>
  );
}
