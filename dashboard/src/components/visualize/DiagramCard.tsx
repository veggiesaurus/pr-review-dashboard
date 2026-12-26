import { ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Maximize2, Play, SearchCheck, Square } from "lucide-react";
import { Fragment, type KeyboardEvent, type MouseEvent, useMemo, useRef, useState } from "react";

import { changedLocally, compile, marksOf, type Part, partsOf, type Walk, walkOf } from "shared/diagram";
import type { Diagram, Layer } from "shared/payload";
import { AskClaude } from "src/components/chat/AskClaude";
import { useChatStore } from "src/components/chat/chat.store";
import { useThreadsAbout } from "src/components/chat/useThreads";
import { usePhone } from "src/components/diff/hooks";
import { LINK, Prose } from "src/components/links/Prose";
import { Badge } from "src/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "src/components/ui/dialog";
import { DiagramView } from "src/components/visualize/Diagram";
import { type Folds, NONE, outermost, parse, type Toggle } from "src/components/visualize/fold";
import { type DiagramTheme, useDiagramTheme } from "src/components/visualize/mermaid";
import { PartCard, useHoverPart } from "src/components/visualize/PartCard";
import { PartPanel } from "src/components/visualize/PartPanel";
import { usePartStore } from "src/components/visualize/parts";
import { diagramKind, KINDS, type Mark, marksIn } from "src/components/visualize/source";
import { useLocalChanges } from "src/queries/local.query";
import { useAddMessage } from "src/queries/messages.mutation";
import { useMessages } from "src/queries/messages.query";
import { useLayer, useReview } from "src/queries/review.query";
import { useViewStore } from "src/store/view.store";
import { diagramElementId } from "src/utils/anchors";
import { cn } from "src/utils/cn";

const LEGEND: Record<Mark, { label: string; swatch: string }> = {
  added: { label: "New", swatch: "bg-diff-add border-success" },
  changed: { label: "Changed", swatch: "bg-accent border-primary" },
  removed: { label: "Removed", swatch: "bg-diff-del border-danger border-dashed" },
};

// Short enough for the three to share a phone's row.
const ICON =
  "grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11";

// A diagram written as data is drawn from the mermaid its data compiles to.
const sourceOf = (diagram: Diagram) => (diagram.model ? compile(diagram.model).source : diagram.source);

function Legend({ diagram }: { diagram: Diagram }) {
  if (diagram.allNew) {
    return <Badge tone="success">All new in this PR</Badge>;
  }
  const marks = diagram.model ? marksOf(diagram.model) : marksIn(diagram.source);
  if (!marks.length) {
    return null;
  }
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs" aria-label="What this change did, by colour">
      {marks.map(mark => (
        <li key={mark} className="flex items-center gap-1.5">
          <span aria-hidden className={cn("size-3 rounded-sm border-2", LEGEND[mark].swatch)} />
          {LEGEND[mark].label}
        </li>
      ))}
    </ul>
  );
}

function SectionLinks({ layer, diagram }: { layer: Layer; diagram: Diagram }) {
  const goTo = useViewStore(state => state.goTo);
  const titled = diagram.sections.flatMap(n => {
    const section = layer.sections[n - 1];
    return section?.kind === "guide" ? [{ n, title: section.title }] : [];
  });
  if (!titled.length) {
    return null;
  }
  return (
    <p className="text-muted-foreground text-xs">
      In the guide:{" "}
      {titled.map(({ n, title }, index) => (
        <Fragment key={n}>
          {index > 0 && " · "}
          <button type="button" onClick={() => goTo(layer.id, `s${n}`)} className={cn("cursor-pointer", LINK)}>
            {title}
          </button>
        </Fragment>
      ))}
    </p>
  );
}

// What changed in the diagram since it was last built in full and checked against the code, newest last.
function Edits({ diagram }: { diagram: Diagram }) {
  const edits = diagram.edits ?? [];
  if (!edits.length) {
    return null;
  }
  return (
    <details className="text-muted-foreground text-xs" data-edits={edits.length}>
      <summary className="cursor-pointer">
        Edited {edits.length === 1 ? "once" : `${edits.length} times`} since it was last built in full. Rebuild the guide to have it checked
        again.
      </summary>
      <ul className="mt-1 list-disc pl-5">
        {edits.map((edit, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at its end
          <li key={at}>{edit}</li>
        ))}
      </ul>
    </details>
  );
}

// No number of its own: it sits under a section's, and the viewer counts the diagrams.
function Heading({ diagram }: { diagram: Diagram }) {
  const kind = diagramKind(sourceOf(diagram));
  // A state diagram written as data is laid out as a flowchart, but is still a state diagram to its reader.
  const name = diagram.model?.type === "state" ? KINDS.stateDiagram : kind && KINDS[kind];
  return (
    <>
      <span className="min-w-0 flex-1 font-medium">{diagram.title}</span>
      {name && <Badge tone="outline">{name}</Badge>}
    </>
  );
}

function FoldButtons({ source, onFolds }: { source: string; onFolds: (folds: Folds) => void }) {
  const blocks = useMemo(() => (diagramKind(source) === "sequenceDiagram" ? outermost(parse(source)) : []), [source]);
  if (!blocks.length) {
    return null;
  }
  return (
    <>
      <button
        type="button"
        className={ICON}
        aria-label="Fold all"
        title="Fold every block"
        onClick={() => onFolds({ blocks, sections: [] })}
      >
        <ChevronsDownUp className="size-4" />
      </button>
      <button type="button" className={ICON} aria-label="Unfold all" title="Unfold every block" onClick={() => onFolds(NONE)}>
        <ChevronsUpDown className="size-4" />
      </button>
    </>
  );
}

type Shared = {
  layer: Layer;
  layers: Layer[];
  diagrams: Diagram[];
  theme: DiagramTheme;
  foldsOf: (index: number) => Folds;
  toggle: (index: number) => Toggle;
  setFolds: (index: number, folds: Folds) => void;
};

const NO_NOTES = new Set<string>();

// One diagram drawn with its parts to pick, and under or beside it the picked part's panel. A diagram written as
// mermaid text is only drawn.
// Starts and stops stepping through a sequence diagram written as data; nothing for any other diagram.
function StepButton({ layer, index, diagram, onStart }: { layer: number; index: number; diagram: Diagram; onStart: () => void }) {
  const stepping = usePartStore(state => state.stepping);
  const step = usePartStore(state => state.step);
  if (diagram.model?.type !== "sequence") {
    return null;
  }
  const on = stepping?.layer === layer && stepping.index === index;
  return (
    <button
      type="button"
      className={cn(ICON, on && "bg-muted text-foreground")}
      aria-pressed={on}
      aria-label={on ? "Stop stepping through" : "Step through"}
      title={on ? "Stop stepping through" : "Step through it, one step at a time"}
      onClick={() => {
        step(on ? null : { layer, index });
        if (!on) {
          onStart();
        }
      }}
    >
      {on ? <Square className="size-4" /> : <Play className="size-4" />}
    </button>
  );
}

// Stepping starts at the first step with every block open, since a folded step can't be shown.
function startSteps(layer: number, index: number, diagram: Diagram, setFolds: Shared["setFolds"]) {
  const [first] = diagram.model?.type === "sequence" ? walkOf(diagram.model, {}).path : [];
  setFolds(index, NONE);
  if (first) {
    usePartStore.getState().pick({ layer, index, part: first });
  }
}

const STEP =
  "inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-sm hover:bg-muted disabled:cursor-default disabled:opacity-40";

// Where the reader is on the way through, the way on and back, and at a fork the branches to take instead.
function StepBar({
  walk,
  at,
  onGo,
  onChoose,
  onStop,
}: {
  walk: Walk;
  at: string | null;
  onGo: (part: string) => void;
  onChoose: (block: string, branch: string) => void;
  onStop: () => void;
}) {
  const here = at ? walk.path.indexOf(at) : -1;
  const fork = at ? walk.forks.get(at) : undefined;
  const go = (by: number) => {
    const next = walk.path[here < 0 ? 0 : here + by];
    if (next) {
      onGo(next);
    }
  };
  // The arrows step while the bar has the focus; stopped here, they don't also switch the viewer's diagram.
  const keys = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      go(event.key === "ArrowRight" ? 1 : -1);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the buttons inside, handled once here
    <div data-steps className="flex flex-wrap items-center gap-2 pb-3" onKeyDown={keys}>
      <button type="button" className={STEP} disabled={here <= 0} onClick={() => go(-1)}>
        <ChevronLeft className="size-4" />
        Back
      </button>
      <button type="button" className={STEP} disabled={here >= walk.path.length - 1} onClick={() => go(1)}>
        Next
        <ChevronRight className="size-4" />
      </button>
      <span className="font-mono text-muted-foreground text-xs" data-step>
        {here < 0 ? "off this path" : `${here + 1} / ${walk.path.length}`}
      </span>
      {fork && (
        <fieldset className="flex flex-wrap items-center gap-1.5 text-xs">
          <legend className="sr-only">Which branch to follow</legend>
          <span className="text-muted-foreground">Follow:</span>
          {fork.branches.map(branch => (
            <button
              key={branch.id}
              type="button"
              aria-pressed={branch.id === fork.taken}
              className={cn(
                "cursor-pointer rounded-full border px-2 py-0.5 hover:bg-muted",
                branch.id === fork.taken && "border-primary bg-accent",
              )}
              onClick={() => {
                onChoose(fork.block, branch.id);
                onGo(branch.id);
              }}
            >
              {branch.label}
            </button>
          ))}
        </fieldset>
      )}
      <button type="button" className="ml-auto cursor-pointer text-muted-foreground text-xs hover:text-primary" onClick={onStop}>
        Stop stepping
      </button>
    </div>
  );
}

// SESSION.md's "Checking a diagram" starts from these words.
const CHECK = "Check this diagram against the code, and fix what it gets wrong.";

// Asks the session to check one diagram again, as a thread on the diagram so what it found shows there.
function CheckButton({ layer, index }: { layer: number; index: number }) {
  const anchor = useMemo(() => ({ kind: "diagram" as const, layer, index }), [layer, index]);
  const threads = useThreadsAbout(anchor);
  const add = useAddMessage();
  const openThread = useChatStore(state => state.openThread);
  const running = threads.find(t => t.root.text === CHECK && (t.root.state === "open" || t.root.state === "working"));
  const busy = running?.root.state === "working";
  const label = busy
    ? "Claude is checking this diagram; open its thread"
    : running
      ? "A check is waiting; open its thread"
      : "Check this diagram against the code";
  return (
    <button
      type="button"
      className={ICON}
      aria-label={label}
      title={label}
      disabled={add.isPending}
      onClick={() =>
        running ? openThread(running.root.id) : add.mutate({ text: CHECK, anchor }, { onSuccess: message => openThread(message.id) })
      }
    >
      {/* Not the shield: that is the security review's, beside Claude Review. */}
      <SearchCheck className={cn("size-4", busy && "animate-pulse text-primary")} />
    </button>
  );
}

function Drawing({
  index,
  fit,
  side = false,
  layer,
  layers,
  diagrams,
  theme,
  foldsOf,
  toggle,
  hint = true,
}: Shared & { index: number; fit: "card" | "width"; side?: boolean; hint?: boolean }) {
  const diagram = diagrams[index];
  const model = diagram?.model ?? null;
  const picked = usePartStore(state => state.picked);
  const pick = usePartStore(state => state.pick);
  const { data: messages } = useMessages();
  const noted = useMemo(() => {
    const ids = (messages ?? []).flatMap(({ anchor, replyTo, archived }) =>
      !replyTo && !archived && anchor.kind === "diagram" && anchor.layer === layer.id && anchor.index === index && anchor.part
        ? [anchor.part]
        : [],
    );
    return ids.length ? new Set(ids) : NO_NOTES;
  }, [messages, layer.id, index]);
  const parts = useMemo(() => (model ? partsOf(model) : []), [model]);
  const stepping = usePartStore(state => state.stepping);
  const choices = usePartStore(state => state.choices);
  const step = usePartStore(state => state.step);
  const choose = usePartStore(state => state.choose);
  const walk = useMemo(() => (model?.type === "sequence" ? walkOf(model, choices) : null), [model, choices]);
  const local = useLocalChanges(layer.id).data;
  const stale = useMemo(() => (model ? changedLocally(model, layer, local) : NO_NOTES), [model, layer, local]);
  // The branch headings by part: a branch folds through the section of the compiled source that it is.
  const sections = useMemo(() => {
    if (model?.type !== "sequence") {
      return new Map<string, { ordinal: number; body: boolean }>();
    }
    const { source, ids } = compile(model);
    const all = parse(source).blocks.flatMap(block => block.sections);
    return new Map(
      all.flatMap(section =>
        ids[section.start] ? [[ids[section.start] as string, { ordinal: section.ordinal, body: section.end > section.start }]] : [],
      ),
    );
  }, [model]);
  const root = useRef<HTMLDivElement>(null);
  const mine = picked && picked.layer === layer.id && picked.index === index ? picked.part : null;
  // In the card a part shows in a card beside it, on a hover or pinned; full screen keeps the panel beside the drawing.
  const hovering = useHoverPart(mine, side);
  if (!diagram) {
    return null;
  }
  const stepped = stepping?.layer === layer.id && stepping.index === index && walk ? walk : null;
  const part: Part | undefined = mine ? parts.find(found => found.id === mine) : undefined;
  const shown: Part | undefined = side ? part : (part ?? parts.find(found => found.id === hovering.hover));
  const section = shown ? sections.get(shown.id) : undefined;
  const folds = foldsOf(index);
  const close = () => {
    hovering.clear();
    pick(null);
  };
  const panel = (found: Part, card?: { pinned: boolean }) => (
    <PartPanel
      layer={layer}
      layers={layers}
      index={index}
      part={found}
      stale={stale.has(found.id)}
      fold={
        section?.body
          ? { folded: folds.sections.includes(section.ordinal), toggle: () => toggle(index)("sections", section.ordinal) }
          : undefined
      }
      onClose={close}
      card={card}
    />
  );
  return (
    <div className={cn("grid gap-3", side && part && "xl:grid-cols-[minmax(0,1fr)_26rem]")}>
      <div className="min-w-0">
        {stepped && (
          <StepBar
            walk={stepped}
            at={mine}
            onGo={id => pick({ layer: layer.id, index, part: id })}
            onChoose={choose}
            onStop={() => step(null)}
          />
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the parts inside are the buttons; this only notices the pointer and a click between them */}
        <div
          ref={root}
          {...(side ? {} : hovering.handlers)}
          onClick={(event: MouseEvent) => {
            // A click between the parts lets a pinned card go.
            if (!side && mine && !(event.target as Element).closest("[data-part]")) {
              close();
            }
          }}
        >
          <DiagramView
            source={diagram.source}
            data={model}
            theme={theme}
            folds={folds}
            onToggle={toggle(index)}
            fit={fit}
            picked={mine}
            onPick={id => pick(id ? { layer: layer.id, index, part: id } : null)}
            noted={noted}
            stale={stale}
            off={stepped?.off}
            follow={Boolean(stepped)}
          />
        </div>
        {stale.size > 0 && (
          <p className="pt-2 text-center text-muted-foreground text-xs" data-stale-parts={stale.size}>
            {stale.size === 1 ? "One part links" : `${stale.size} parts link`} to code the checkout has changed since this was drawn. They
            are underlined with dashes.
          </p>
        )}
        {model && !part && !stepped && hint && (
          <p className="pt-2 text-center text-muted-foreground text-xs">
            <span className="pointer-coarse:hidden">
              {side
                ? "Click any part to see what it is and its code."
                : "Point at any part to see what it is and its code; click to keep it open."}
            </span>
            <span className="hidden pointer-coarse:inline">Tap any part to see what it is and its code.</span>
          </p>
        )}
      </div>
      {side && part && panel(part)}
      {!side && (
        <PartCard
          root={root}
          id={shown?.id ?? null}
          onClose={close}
          onEnter={hovering.keep}
          onLeave={hovering.leave}
          onPin={() => !mine && shown && pick({ layer: layer.id, index, part: shown.id })}
        >
          {shown && panel(shown, { pinned: Boolean(mine) })}
        </PartCard>
      )}
    </div>
  );
}

function Viewer({
  index,
  onIndex,
  onClose,
  ...shared
}: Shared & { index: number | null; onIndex: (index: number) => void; onClose: () => void }) {
  const { layer, diagrams, setFolds } = shared;
  const phone = usePhone();
  const diagram = index === null ? undefined : diagrams[index];
  const many = diagrams.length > 1;
  const step = (by: number) => index !== null && onIndex((index + by + diagrams.length) % diagrams.length);
  const onKeyDown = (event: KeyboardEvent) => {
    if (many && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  };
  return (
    <Dialog open={diagram !== undefined} onOpenChange={open => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        data-viewer
        className="flex h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-card p-0 max-lg:h-dvh max-lg:max-h-none max-lg:w-screen max-lg:rounded-none max-lg:border-0"
      >
        {diagram && index !== null && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b py-2 pr-12 pl-4">
              <DialogTitle className="flex min-w-[min(100%,18rem)] flex-1 items-baseline gap-2 pr-0 font-sans text-base">
                <Heading diagram={diagram} />
              </DialogTitle>
              {/* Fold on the left and the diagram switcher on the right, each icon lined up with the title and the close. */}
              <div className="-ml-2 -mr-10 pointer-coarse:-mr-11.5 pointer-coarse:-ml-3.5 flex grow basis-full items-center">
                <FoldButtons source={sourceOf(diagram)} onFolds={next => setFolds(index, next)} />
                <StepButton
                  layer={layer.id}
                  index={index}
                  diagram={diagram}
                  onStart={() => startSteps(layer.id, index, diagram, setFolds)}
                />
                {many && (
                  <div className="ml-auto flex items-center">
                    <span className="px-1 font-mono text-muted-foreground text-xs" data-count>
                      {index + 1} / {diagrams.length}
                    </span>
                    <button
                      type="button"
                      className={ICON}
                      aria-label="Previous diagram"
                      title="Previous diagram (←)"
                      onClick={() => step(-1)}
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <button type="button" className={ICON} aria-label="Next diagram" title="Next diagram (→)" onClick={() => step(1)}>
                      <ChevronRight className="size-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div key={index} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
              {diagram.why && (
                <p className="text-muted-foreground text-sm">
                  <Prose text={diagram.why} layer={layer.id} />
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionLinks layer={layer} diagram={diagram} />
                <Legend diagram={diagram} />
              </div>
              <div className="pt-2">
                {/* The whole of a wide drawing on a phone would be too small to read, so there it scrolls. */}
                <Drawing {...shared} index={index} fit={phone ? "card" : "width"} side />
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// One diagram as a card of its own, folding in place; its full-screen viewer steps through the layer's other diagrams.
// hint is the line on how to explore the drawing, which a page says under one diagram only, the first with a model to
// explore.
export function DiagramCard({ layer, index, hint = true }: { layer: number; index: number; hint?: boolean }) {
  const shown = useLayer(layer);
  const { data: review } = useReview();
  const theme = useDiagramTheme();
  const [folds, setFoldsState] = useState<Record<number, Folds>>({});
  const [viewing, setViewing] = useState<number | null>(null);
  const diagram = shown?.diagrams[index];
  if (!shown || !diagram) {
    return null;
  }

  const shared: Shared = {
    layer: shown,
    layers: review?.layers ?? [shown],
    diagrams: shown.diagrams,
    theme,
    foldsOf: at => folds[at] ?? NONE,
    toggle: at => (kind, ordinal) =>
      setFoldsState(all => {
        const was = all[at] ?? NONE;
        const list = was[kind];
        return { ...all, [at]: { ...was, [kind]: list.includes(ordinal) ? list.filter(o => o !== ordinal) : [...list, ordinal] } };
      }),
    setFolds: (at, next) => setFoldsState(all => ({ ...all, [at]: next })),
  };

  return (
    <article
      id={diagramElementId(layer, index)}
      data-diagram={index}
      className="flex min-w-0 scroll-mt-[calc(var(--bar)+1rem)] flex-col gap-3"
    >
      <h3 className="flex items-baseline gap-2">
        <Heading diagram={diagram} />
      </h3>
      {/* The first icon lines up with the title, past its button's own padding. */}
      <div className="-ml-2 pointer-coarse:-ml-3.5 flex flex-wrap items-center">
        <FoldButtons source={sourceOf(diagram)} onFolds={next => shared.setFolds(index, next)} />
        <StepButton layer={layer} index={index} diagram={diagram} onStart={() => startSteps(layer, index, diagram, shared.setFolds)} />
        <button
          type="button"
          className={ICON}
          aria-label={`Open ${diagram.title} full screen`}
          title="Full screen"
          onClick={() => setViewing(index)}
        >
          <Maximize2 className="size-4" />
        </button>
        <AskClaude anchor={{ kind: "diagram", layer, index }} hint="Ask Claude about this diagram" className={ICON} />
        <CheckButton layer={layer} index={index} />
        <div className="ml-auto">
          <Legend diagram={diagram} />
        </div>
      </div>
      {diagram.why && (
        <p className="text-muted-foreground text-sm">
          <Prose text={diagram.why} layer={layer} />
        </p>
      )}
      <SectionLinks layer={shown} diagram={diagram} />
      <Edits diagram={diagram} />
      <div className="pt-2">
        <Drawing {...shared} index={index} fit="card" hint={hint} />
      </div>
      <Viewer {...shared} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />
    </article>
  );
}
