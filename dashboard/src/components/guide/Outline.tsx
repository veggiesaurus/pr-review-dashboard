import { Workflow } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from "react";
import { jumpTo } from "src/components/chat/notes";
import { FileList } from "src/components/guide/DiffTab";
import { diagramHomes, SectionText } from "src/components/guide/Guide";
import { pad2, type ShownSection, shownSections } from "src/components/guide/visible";
import { Avatars } from "src/components/presence/Avatars";
import { Segmented } from "src/components/ui/segmented";
import { usePresenceList } from "src/queries/presence.query";
import { useLayer, useReview } from "src/queries/review.query";
import { sectionTickKeys, useTickedCount } from "src/store/ticks.store";
import { useViewStore } from "src/store/view.store";
import { cn } from "src/utils/cn";

function Row({ layer, shown, count, here }: { layer: number; shown: ShownSection; count: number; here: boolean }) {
  const review = useLayer(layer);
  const goTo = useViewStore(state => state.goTo);
  const readers = usePresenceList().filter(entry => entry.layer === layer && entry.tab === "guide" && entry.section === shown.index);
  const keys = review ? sectionTickKeys(review, shown.index) : [];
  const done = useTickedCount(keys) === keys.length && keys.length > 0;
  const { index, section } = shown;
  const guide = section.kind === "guide";
  const risky = guide && Boolean(section.risk);
  return (
    <li className={cn("rounded-md", here && "bg-card shadow-xs ring-1 ring-border")}>
      <button
        type="button"
        onClick={() => goTo(layer, `s${index + 1}`)}
        aria-current={here || undefined}
        aria-label={`${guide ? pad2(index + 1) : ""} ${section.title}${risky ? ", careful read" : ""}${done ? ", reviewed" : ""}`}
        className={cn(
          "flex w-full cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted pointer-coarse:min-h-11",
          here && "font-medium hover:bg-transparent",
          done && !here && "text-muted-foreground",
        )}
      >
        <span className="w-5 shrink-0 font-mono text-muted-foreground text-xs">
          {done ? <span className="text-success">✓</span> : guide ? pad2(index + 1) : "·"}
        </span>
        <span className={cn("min-w-0 flex-1", !here && "truncate")}>
          {section.title}
          {risky && <span className="ml-1.5 font-bold text-warning">!</span>}
        </span>
        {readers.length > 0 && <Avatars people={readers} size="sm" />}
      </button>
      {here && (
        <div className="motion-grow px-2 pt-1 pb-3">
          <SectionText layer={layer} shown={shown} count={count} />
        </div>
      )}
    </li>
  );
}

// A diagram in the outline, where the page draws it: a click scrolls to it, on its own PR in a stack.
function DiagramRow({ layer, index, title, pr }: { layer: number; index: number; title: string; pr?: number }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => jumpTo({ kind: "diagram", layer, index }, undefined)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-muted-foreground text-sm hover:bg-muted hover:text-foreground pointer-coarse:min-h-11"
      >
        <Workflow aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {pr !== undefined && <span className="shrink-0 font-mono text-xs">#{pr}</span>}
      </button>
    </li>
  );
}

const NARROWEST = 200;
const widest = () => Math.min(640, window.innerWidth * 0.45);
const clamp = (width: number) => Math.max(NARROWEST, Math.min(widest(), width));

// The outline's right edge: drag it, or use the arrow keys, to set its width; a double click puts it back.
function Resizer() {
  const width = useViewStore(state => state.outlineWidth);
  const setWidth = useViewStore(state => state.setOutlineWidth);
  const from = useRef<{ x: number; width: number } | null>(null);
  const edge = useRef<HTMLDivElement>(null);
  const current = () => edge.current?.parentElement?.offsetWidth ?? NARROWEST;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a splitter takes focus and the arrow keys, which an hr can't
    <div
      ref={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label="Outline width"
      aria-valuenow={width ?? current()}
      aria-valuemin={NARROWEST}
      aria-valuemax={Math.round(widest())}
      tabIndex={0}
      title="Drag to resize; double-click to reset"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width: current() };
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (from.current) {
          setWidth(clamp(from.current.width + event.clientX - from.current.x));
        }
      }}
      onPointerUp={() => {
        from.current = null;
      }}
      onDoubleClick={() => setWidth(null)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          setWidth(clamp(current() + (event.key === "ArrowRight" ? 16 : -16)));
        }
      }}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:transition-colors hover:after:bg-primary focus-visible:outline-none focus-visible:after:bg-primary"
    />
  );
}

// The left of the Changes view on a wide window: by section, every section with the one in view opened to its
// explanation and files; by file, the file list.
export function Outline({ layer, current }: { layer: number; current: number | null }) {
  const shown = useLayer(layer);
  const tab = useViewStore(state => state.tab);
  const setTab = useViewStore(state => state.setTab);
  const show = useViewStore(state => state.show);
  const formatting = useViewStore(state => state.formatting);
  const sections = useMemo(() => (shown ? shownSections(shown, show, formatting) : []), [shown, show, formatting]);
  const homes = useMemo(() => diagramHomes(shown?.diagrams ?? [], sections), [shown, sections]);
  const others = (useReview().data?.layers ?? []).filter(other => other.id !== layer && other.diagrams.length > 0);
  if (!shown) {
    return null;
  }
  const count = shown.sections.filter(section => section.kind === "guide").length;
  // Before the first section is reached, the first is the one to read.
  const here = current ?? sections[0]?.index ?? null;
  return (
    // The handle sits outside the scrolling list, so it stays put and isn't clipped.
    <div className="sticky top-12 h-[calc(100dvh-3rem)]">
      <nav
        aria-label="Outline"
        className="grid h-full grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-y-auto overscroll-contain border-r bg-muted/40 px-3 py-4"
      >
        {shown.sections.length > 0 && (
          <Segmented
            label="Show the changes"
            value={tab === "diff" ? "diff" : "guide"}
            onChange={setTab}
            className="justify-self-start"
            segments={[
              { value: "guide", label: "Sections", title: "By section (2)" },
              { value: "diff", label: "Files", title: "By file (3)" },
            ]}
          />
        )}
        {tab === "diff" || !shown.sections.length ? (
          <FileList layer={layer} />
        ) : (
          <>
            {/* Each diagram sits in the list where the page draws it, above the first section it covers. */}
            <ol aria-label="Sections" className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
              {(homes.get("top") ?? []).map(at => (
                <DiagramRow key={`d${at}`} layer={layer} index={at} title={shown.diagrams[at]?.title ?? ""} />
              ))}
              {sections.flatMap(section => [
                ...(homes.get(section.index) ?? []).map(at => (
                  <DiagramRow key={`d${at}`} layer={layer} index={at} title={shown.diagrams[at]?.title ?? ""} />
                )),
                <Row key={section.index} layer={layer} shown={section} count={count} here={section.index === here} />,
              ])}
            </ol>
            {others.length > 0 && (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5 border-t pt-3">
                <h3 className="px-2 text-muted-foreground text-xs">Diagrams in the stack's other PRs</h3>
                <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
                  {others.flatMap(other =>
                    other.diagrams.map((diagram, at) => (
                      <DiagramRow key={`${other.id}-${diagram.title}`} layer={other.id} index={at} title={diagram.title} pr={other.id} />
                    )),
                  )}
                </ul>
              </div>
            )}
          </>
        )}
      </nav>
      <Resizer />
    </div>
  );
}
